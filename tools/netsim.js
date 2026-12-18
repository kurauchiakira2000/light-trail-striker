// tools/netsim.js — 段階4-3b 共有ライブラリ（require して使う。console 出力はしない）
'use strict';

const path = require('path');
const OUT_DIR = path.join(__dirname, '..', 'js');

let loaded = false;
function loadLTS() {
  if (loaded) return;
  loaded = true;
  globalThis.window = globalThis;
  globalThis.LTS = {};
  // roomui.js は ui/netutil に依存する純部品。node 環境で LTS.roomui を参照する check-roomui.js から読めるよう、
  // 固定の読込リストに roomui.js を追加する（js/ に出力された後、index.html の script 順とは別管理）。
  const FILES = ['config.js', 'rules.js', 'rng.js', 'ai.js', 'game.js', 'driver.js', 'protocol.js', 'snapshot.js', 'transport.js', 'extrapolate.js', 'netutil.js', 'validate.js', 'client.js', 'host.js', 'roomui.js'];
  for (const f of FILES) require(path.join(OUT_DIR, f));
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MAX_FRAMES = 30 * 60 * 10;

function newPlayers(count) {
  const players = [];
  for (let i = 0; i < count; i++) players.push({ name: 'CPU-' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
  return players;
}

function summaryOf(state) {
  return {
    frame: state.frame, ended: state.ended,
    winner: state.winner ? state.winner.id : null,
    personalities: state.players.map(p => p.personality),
    crashes: (state.crashLog || []).map(c => [c.frame, c.id, c.cause])
  };
}

function staticPlayersOf(state) {
  return state.players.map(p => ({ id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman }));
}

function runRaw(count, seed) {
  LTS.rng.setSource(mulberry32(seed * 100 + count));
  const players = newPlayers(count);
  const state = LTS.game.createGame({ count, showPersonality: false, players });
  while (!state.ended && state.frame < MAX_FRAMES) {
    if (LTS.game.beginFrame(state)) LTS.game.advance(state, LTS.driver.collectCommands(state));
    state.events.length = 0;
  }
  return { count, seed, ...summaryOf(state) };
}

function runNetMatch(opts) {
  const count = opts.count;
  const seed = opts.seed;
  const guests = opts.guests;
  const syncMode = opts.syncMode || 'strict';
  const graceCycles = opts.graceCycles;
  const syncEveryFrame = opts.syncEveryFrame !== undefined ? opts.syncEveryFrame : false;
  const ackRequired = opts.ackRequired !== undefined ? opts.ackRequired : true;
  const hubSeed = opts.hubSeed !== undefined ? opts.hubSeed : 1;
  const faultScript = opts.faultScript;
  const maxNetFrames = opts.maxNetFrames || 30 * 60 * 20;
  const peerYourIds = opts.peerYourIds;      // ゲストごとの yourIds（省略時は空配列）
  const onHostSend = opts.onHostSend;        // 各ホスト送信の直前に呼ばれる (peerId, msg)
  const endedLoops = opts.endedLoops !== undefined ? opts.endedLoops : 5;  // ended 後ループ数（テスト用）

  LTS.rng.setSource(mulberry32(seed * 100 + count));
  const players = newPlayers(count);
  const settings = { count, showPersonality: false, players };

  const hub = LTS.transport.createLoopbackHub({ seed: hubSeed });

  // onHostMessage ラップ（ホストが受信したメッセージを観測：クライアント→ホスト方向）。
  // host.create 内で transport.onMessage を呼ぶため、host 作成の前にラップを適用する必要がある。
  if (opts.onHostMessage) {
    const _hostOnMessage = hub.host.onMessage;
    hub.host.onMessage = function (cb) {
      _hostOnMessage(function (peerId, msg) {
        opts.onHostMessage(peerId, msg);
        cb(peerId, msg);
      });
    };
  }

  const conns = [];
  const clients = [];
  const peerIds = [];
  // ゲストごとの linkState 遷移履歴（onLinkChange で記録）
  const linkHistory = [];
  for (let g = 0; g < guests; g++) linkHistory.push([]);
  for (let g = 0; g < guests; g++) {
    const conn = hub.connect();
    peerIds.push(conn.peerId);
    // opts.clientOpts をマージし、onLinkChange は履歴記録用にラップする
    const guestClientOpts = {
      transport: conn.transport,
      sendAck: true,
      extrapolate: true,
      ...(opts.clientOpts || {}),
      onLinkChange: function (state) {
        linkHistory[g].push(state);
        if (opts.clientOpts && opts.clientOpts.onLinkChange) {
          opts.clientOpts.onLinkChange(state);
        }
      }
    };
    const client = LTS.client.create(guestClientOpts);
    // クライアント→ホスト方向の送信を観測（ホスト側の onMessage は up 方向の欠落でマスクされうるため）
    if (opts.onClientSend) {
      const _clientSend = conn.transport.send;
      conn.transport.send = function (msg) {
        opts.onClientSend(g, msg);
        _clientSend.call(conn.transport, msg);
      };
    }
    conns.push(conn);
    clients.push(client);
  }

  const peers = [];
  for (let g = 0; g < guests; g++) {
    peers.push({
      peerId: peerIds[g],
      yourIds: (peerYourIds && peerYourIds[g]) ? peerYourIds[g].slice() : [],
      syncEveryFrame: syncEveryFrame,
      ackRequired: ackRequired,
      remoteControl: false
    });
  }

  const host = LTS.host.create({
    transport: hub.host,
    settings,
    peers,
    syncMode,
    graceCycles,
    now: function () { return frameClock; },  // ネットフレーム毎に進める偽時計（ヘッドレス高速実行でレート制限が誤作動しないよう）
    onKick: opts.onKick
  });

  // onHostSend ラップ（send 前に呼ばれる。テスト用に各送信メッセージを観測できる）
  if (onHostSend) {
    const _hostSend = hub.host.send;
    hub.host.send = function (peerId, msg) {
      onHostSend(peerId, msg);
      _hostSend.call(hub.host, peerId, msg);
    };
  }

  for (let gi = 0; gi < guests; gi++) {
    hub.host.send(peerIds[gi], {
      type: 'init', version: '0.0.0',
      players: staticPlayersOf(host.state),
      yourIds: peers[gi].yourIds, showPersonality: false
    });
  }
  hub.pump();

  let netFrames = 0;
  let timedOut = false;
  let hostEnded = false;
  let endedExtraLoops = 0;
  var needResyncEver = [];
  for (var g = 0; g < guests; g++) needResyncEver.push(false);
  var frameClock = 0;  // シミュレーション時刻（ms）。1 netFrame あたり約33ms（30fps）進める。

  for (let netFrame = 0; netFrame < maxNetFrames; netFrame++) {
    netFrames = netFrame + 1;
    frameClock += 33;  // 約30fps でシミュレーション時刻を進める
    hub.frameTick();
    hub.pump();
    host.tick();
    // ホストが終了したら障害を解除（ended sync が確実に届くように）
    if (host.state.ended) hub.clearFaults();
    hub.pump();
    for (let gi = 0; gi < guests; gi++) {
      clients[gi].tick();
      hub.pump();
      if (clients[gi].needResync) needResyncEver[gi] = true;
    }
    if (faultScript) {
      faultScript(netFrame, hub, { host, clients, peerIds, hostEnded: host.state.ended });
    }
    if (host.state.ended && !hostEnded) {
      hostEnded = true;
      endedExtraLoops = 0;
    }
    if (hostEnded) {
      endedExtraLoops++;
      if (endedExtraLoops >= endedLoops) break;
    }
  }

  if (netFrames >= maxNetFrames) timedOut = true;

  const hostStatsCopy = {
    syncSent: host.stats.syncSent,
    syncOkAccepted: host.stats.syncOkAccepted,
    syncOkRejected: host.stats.syncOkRejected,
    takeCalls: host.stats.takeCalls,
    takeOnNonRide: host.stats.takeOnNonRide,
    waitFrames: host.stats.waitFrames,
    holdSent: host.stats.holdSent,
    resendSent: host.stats.resendSent,
    keepAliveSent: host.stats.keepAliveSent,
    kicks: host.stats.kicks
  };

  return {
    count, seed, netFrames, timedOut,
    ...summaryOf(host.state),
    stats: hostStatsCopy,
    waitFrames: host.stats.waitFrames,
    needResyncEver: needResyncEver,
    syncApplied: clients.map(function (c) { return c.syncApplied; }),
    guestViews: clients.map(function (c) { return JSON.parse(JSON.stringify(c.view)); }),
    linkHistory: linkHistory,
    hostState: host.state,
    host, clients
  };
}

module.exports = { loadLTS, mulberry32, runRaw, runNetMatch };