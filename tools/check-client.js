// tools/check-client.js — 使い方: node tools/check-client.js
'use strict';
const fs = require('fs');
const path = require('path');
const OUT_DIR = path.join(__dirname, '..', 'js');
const FILES = ['config.js', 'rules.js', 'rng.js', 'ai.js', 'game.js', 'driver.js', 'protocol.js', 'snapshot.js', 'transport.js', 'extrapolate.js', 'netutil.js', 'validate.js', 'client.js', 'host.js'];
globalThis.window = globalThis;
globalThis.LTS = {};
for (const f of FILES) require(path.join(OUT_DIR, f));

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MAX_FRAMES = 30 * 60 * 10;
let violations = 0, checks = 0;
function check(cond, msg) {
  checks++;
  if (!cond) { if (violations < 20) console.log('✘ ' + msg); violations++; }
}

// (9) createGame を呼んでいないこと
{
  const src = fs.readFileSync(path.join(OUT_DIR, 'client.js'), 'utf8');
  if (src.indexOf('createGame') >= 0) {
    check(false, '(9) client.js に createGame が含まれている');
  } else {
    check(true, '(9) client.js に createGame が含まれていない');
  }
}

// ===== 試合シミュレーション =====
function runMatch(count, seed, mode, yourIdsList, inputSeed) {
  LTS.rng.setSource(mulberry32(seed * 100 + count));
  const hub = LTS.transport.createLoopbackHub();
  const clients = [];
  const hostSyncOks = [];

  const got = [];   // onEvent で受けた {frame, ev} の配列（クライアントごと）
  const exp = [];   // 期待イベント列（クライアントごと）
  const held = [];  // setInput で保持した非0値（クライアントごと）

  for (let ci = 0; ci < count; ci++) {
    const conn = hub.connect();
    const client = LTS.client.create({
      transport: conn.transport,
      sendAck: true,
      extrapolate: false,
      onEvent: function (ev, frame) {
        got[ci].push({ frame: frame, ev: ev });
      }
    });
    const yids = yourIdsList[ci] || [ci];
    clients.push({ conn, client, yids });
    got[ci] = [];
    exp[ci] = [];
    held[ci] = 0;
  }

  hub.host.onMessage(function (peerId, msg) {
    if (msg.type === 'syncOk') {
      let clientIdx = -1;
      for (let ci = 0; ci < clients.length; ci++) {
        if (clients[ci].conn.peerId === peerId) { clientIdx = ci; break; }
      }
      hostSyncOks.push({ clientIdx: clientIdx, frame: state.frame, playFrame: state.playFrame, cycle: state.cycle, msgCycle: msg.cycle, input: msg.input });
    }
  });

  const players = [];
  for (let i = 0; i < count; i++) {
    players.push({ name: 'CPU-' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
  }
  var state = LTS.game.createGame({ count, showPersonality: false, players });

  const staticPlayers = state.players.map(p => ({
    id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman
  }));

  for (let ci = 0; ci < clients.length; ci++) {
    hub.host.send(clients[ci].conn.peerId, {
      type: 'init', version: '0.0.0', players: staticPlayers,
      yourIds: clients[ci].yids, showPersonality: false
    });
  }
  hub.pump();

  for (let ci = 0; ci < clients.length; ci++) {
    var c = clients[ci];
    check(c.client.inited === true, '(1) inited===true count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ci);
    check(c.client.view.players.length === count, '(1) view.players 長 count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ci);
    var yidsOk = true;
    if (c.client.yourIds.length !== c.yids.length) yidsOk = false;
    else {
      for (var k = 0; k < c.yids.length; k++) {
        if (c.client.yourIds[k] !== c.yids[k]) { yidsOk = false; break; }
      }
    }
    check(yidsOk, '(1) yourIds 一致 count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ci);
  }

  var pendingEvents = [];
  var lastSyncFrame = -1;

  while (!state.ended && state.frame < MAX_FRAMES) {
    var beginOk = LTS.game.beginFrame(state);
    if (beginOk) {
      LTS.game.advance(state, LTS.driver.collectCommands(state));
      for (var i = 0; i < state.events.length; i++) {
        pendingEvents.push(state.events[i]);
      }
      state.events.length = 0;
    }

    var sendSync = false;
    if (mode === 'full') {
      sendSync = true;
    } else if (mode === 'cycle') {
      if (state.phase === 'countdown') {
        sendSync = true;
      } else if (state.phase === 'playing' && (state.playFrame - 1) % LTS.config.CYCLE_FRAMES === 0) {
        sendSync = true;
      } else if (state.ended) {
        sendSync = true;
      }
    }

    if (sendSync) {
      // 各クライアントごとに個別の acks と syncMsg を作成
      for (var ci = 0; ci < clients.length; ci++) {
        var acks = clients[ci].client.ackLens();
        // exp に期待イベントを追加（turn は yids に含まれるものだけ、それ以外は全部）
        for (var ei = 0; ei < pendingEvents.length; ei++) {
          var ev = pendingEvents[ei];
          var isTurnForMe = false;
          if (ev.type === 'turn') {
            for (var yi = 0; yi < clients[ci].yids.length; yi++) {
              if (clients[ci].yids[yi] === ev.id) { isTurnForMe = true; break; }
            }
          }
          if (ev.type === 'turn' && !isTurnForMe) {
            continue;  // 他クライアントの turn は期待しない
          }
          exp[ci].push({ frame: state.frame, ev: ev });
        }

        var syncMsg = {
          type: 'sync',
          cycle: state.cycle,
          frame: state.frame,
          playFrame: state.playFrame,
          countFrame: state.countFrame,
          phase: state.phase,
          ended: state.ended,
          winnerId: state.winner ? state.winner.id : null,
          full: false,
          players: LTS.snapshot.makePlayers(state, acks),
          events: pendingEvents.slice()
        };

        hub.host.send(clients[ci].conn.peerId, syncMsg);
      }
      pendingEvents = [];
      lastSyncFrame = state.frame;
    }

    hub.pump();

    var ackCountBefore = hostSyncOks.length;

    for (var ci = 0; ci < clients.length; ci++) {
      if (inputSeed !== null) {
        var r = mulberry32(inputSeed + state.frame * 100 + ci)();
        var rel = r < 0.33 ? -1 : (r < 0.66 ? 0 : 1);
        clients[ci].client.setInput(rel);
        if (rel !== 0) {
          held[ci] = rel;
        }
      }
      clients[ci].client.tick();
    }

    hub.pump();

    // (6) ack の input 検証：このフレームの tick 後に新しい syncOk が記録されていたら input をチェック
    for (var i = ackCountBefore; i < hostSyncOks.length; i++) {
      var ack = hostSyncOks[i];
      var ci = ack.clientIdx;
      if (ci >= 0 && ci < count) {
        check(ack.input === held[ci], '(6) ack input 不一致 count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ci + ' cycle=' + ack.cycle + ' input=' + ack.input + ' held=' + held[ci]);
        held[ci] = 0;
      }
    }

    for (var ci = 0; ci < clients.length; ci++) {
      var c = clients[ci];
      var shouldCheck = (mode === 'full') || (sendSync && lastSyncFrame === state.frame);
      if (shouldCheck) {
        // (2) 全クライアントの全プレイヤーを project と比較
        for (var pi = 0; pi < state.players.length; pi++) {
          var p = state.players[pi];
          var proj = LTS.snapshot.project(p);
          var v = c.client.view.players[pi];
          if (v) {
            check(JSON.stringify(v) === JSON.stringify(proj),
              '(2/3) view 不一致 count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ci + ' pi=' + pi + ' f=' + state.frame);
          }
        }
        check(c.client.view.frame === state.frame, '(2) view.frame 不一致 count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ci);
        check(c.client.view.countFrame === state.countFrame, '(2) view.countFrame 不一致 count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ci);
        check(c.client.view.ended === state.ended, '(2) view.ended 不一致 count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ci);
        check(c.client.cycle === state.cycle, '(2) client.cycle 不一致 count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ci);
        check(c.client.phase === state.phase, '(2) client.phase 不一致 count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ci);
      }
    }
  }

  var ackByCycle = {};
  for (var i = 0; i < hostSyncOks.length; i++) {
    var ack = hostSyncOks[i];
    check((ack.playFrame - 1) % LTS.config.CYCLE_FRAMES === LTS.config.SYNC_ACK_FRAME - 1, '(5) ack playFrame条件 count=' + count + ' seed=' + seed + ' mode=' + mode + ' pf=' + ack.playFrame);
    check(ack.msgCycle === ack.cycle, '(5) ack msgCycle===ack.cycle(受信時 state.cycle) count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ack.clientIdx + ' msgCycle=' + ack.msgCycle + ' ack.cycle=' + ack.cycle);
    var cycKey = ack.clientIdx + '-' + ack.msgCycle;
    if (!ackByCycle[cycKey]) ackByCycle[cycKey] = 0;
    ackByCycle[cycKey]++;
  }
  for (var cyc in ackByCycle) {
    check(ackByCycle[cyc] === 1, '(5) client=' + cyc.split('-')[0] + ' cycle=' + cyc.split('-')[1] + ' の ack が 1回 count=' + count + ' seed=' + seed + ' mode=' + mode + ' 実際=' + ackByCycle[cyc]);
  }

  // (5C) クライアントごとに cycle 1..(state.cycle-1) で ack がちょうど1回（欠落チェック）
  var lastCycle = state.cycle;
  if (lastCycle > 1) {
    for (var ci = 0; ci < count; ci++) {
      for (var cyc = 1; cyc < lastCycle; cyc++) {
        var cycKey2 = ci + '-' + cyc;
        var cnt = ackByCycle[cycKey2] || 0;
        check(cnt === 1, '(5C) client=' + ci + ' cycle=' + cyc + ' の ack が 欠落/重複 count=' + count + ' seed=' + seed + ' mode=' + mode + ' 実際=' + cnt);
      }
    }
  }

  // (4) イベント列の比較
  var totalExp = 0;
  for (var ci = 0; ci < count; ci++) {
    totalExp += exp[ci].length;
    check(JSON.stringify(got[ci]) === JSON.stringify(exp[ci]),
      '(4) イベント列 不一致 count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ci + ' got=' + got[ci].length + ' exp=' + exp[ci].length);
  }
  check(totalExp > 0, '(4) 期待イベント列が空（検証が空振り） count=' + count + ' seed=' + seed + ' mode=' + mode);

  // yids=[0] のクライアントで、id!==0 の turn が got に1つも無いこと
  for (var ci = 0; ci < count; ci++) {
    if (clients[ci].yids.length === 1 && clients[ci].yids[0] === 0) {
      var otherTurn = false;
      for (var gi = 0; gi < got[ci].length; gi++) {
        if (got[ci][gi].ev.type === 'turn' && got[ci][gi].ev.id !== 0) {
          otherTurn = true;
          break;
        }
      }
      check(!otherTurn, '(4B) yids=[0] クライアントに他プレイヤーの turn が届いた count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ci);
    }
  }

  return { count, seed, mode, frame: state.frame, ended: state.ended };
}

// ===== (7) 古い sync の無視 =====
function runOldSync() {
  const hub = LTS.transport.createLoopbackHub();
  const clients = [];
  var oldSyncEvents = [];

  for (let ci = 0; ci < 2; ci++) {
    var onEventCb = undefined;
    if (ci === 0) {
      onEventCb = function (ev, frame) {
        oldSyncEvents.push({ frame: frame, ev: ev });
      };
    }
    const conn = hub.connect();
    const client = LTS.client.create({ transport: conn.transport, sendAck: true, extrapolate: false, onEvent: onEventCb });
    clients.push({ conn, client });
  }

  hub.host.onMessage(function (peerId, msg) {
    /* syncOk は記録不要 */
  });

  const players = [
    { name: 'CPU-1', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  var state = LTS.game.createGame({ count: 2, showPersonality: false, players });

  const staticPlayers = state.players.map(p => ({
    id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman
  }));

  for (let ci = 0; ci < 2; ci++) {
    hub.host.send(clients[ci].conn.peerId, {
      type: 'init', version: '0.0.0', players: staticPlayers, yourIds: [ci], showPersonality: false
    });
  }
  hub.pump();

  // playFrame > 100 まで進める（毎フレームクライアントに sync を送る）
  while (state.playFrame <= 100 && state.frame < MAX_FRAMES) {
    var beginOk = LTS.game.beginFrame(state);
    if (beginOk) {
      LTS.game.advance(state, LTS.driver.collectCommands(state));
      state.events.length = 0;
    }
    // 各クライアントに sync を送信
    for (var ci = 0; ci < 2; ci++) {
      var cv = clients[ci].client.view;
      var acks = [];
      for (var pi = 0; pi < state.players.length; pi++) {
        var myPlayer = cv.players[pi];
        acks[pi] = { pathLen: myPlayer ? myPlayer.path.length : 0, spinLen: 0 };
      }
      hub.host.send(clients[ci].conn.peerId, {
        type: 'sync', cycle: state.cycle, frame: state.frame, playFrame: state.playFrame,
        countFrame: state.countFrame, phase: state.phase, ended: state.ended,
        winnerId: null, full: false,
        players: LTS.snapshot.makePlayers(state, acks), events: []
      });
    }
    hub.pump();
    for (var ci = 0; ci < 2; ci++) clients[ci].client.tick();
    hub.pump();
  }

  // 変更前のスナップショット
  var viewBefore = JSON.stringify(clients[0].client.view);
  var cycleBefore = clients[0].client.cycle;
  var phaseBefore = clients[0].client.phase;
  var winnerBefore = clients[0].client.winnerId;

  // 壊れた sync の送信前にイベント記録を空にする
  oldSyncEvents.length = 0;

  // 壊れた sync をクライアント0に送る
  hub.host.send(clients[0].conn.peerId, {
    type: 'sync',
    frame: state.frame - 5,
    cycle: 99999,
    playFrame: state.playFrame,
    countFrame: state.countFrame,
    phase: 'ended',
    ended: true,
    winnerId: 0,
    full: false,
    players: [],
    events: [{ type: 'stopAll' }]
  });
  hub.pump();

  // クライアント0の tick
  clients[0].client.tick();
  hub.pump();

  check(oldSyncEvents.length === 0, '(7) 古い sync 受信後 stopAll イベントが届かない（oldSyncEvents.length=' + oldSyncEvents.length + '）');

  check(JSON.stringify(clients[0].client.view) === viewBefore, '(7) 古い sync 受信後 view 不変');
  check(clients[0].client.cycle === cycleBefore, '(7) 古い sync 受信後 cycle 不変');
  check(clients[0].client.phase === phaseBefore, '(7) 古い sync 受信後 phase 不変');
  check(clients[0].client.winnerId === winnerBefore, '(7) 古い sync 受信後 winnerId 不変');
}

// ===== (8) 取りこぼし検出 =====
function runResync() {
  const hub = LTS.transport.createLoopbackHub();
  const clients = [];

  for (let ci = 0; ci < 2; ci++) {
    const conn = hub.connect();
    const client = LTS.client.create({ transport: conn.transport, sendAck: true });
    clients.push({ conn, client });
  }

  const players = [
    { name: 'CPU-1', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  var state = LTS.game.createGame({ count: 2, showPersonality: false, players });

  const staticPlayers = state.players.map(p => ({
    id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman
  }));

  for (let ci = 0; ci < 2; ci++) {
    hub.host.send(clients[ci].conn.peerId, {
      type: 'init', version: '0.0.0', players: staticPlayers, yourIds: [ci], showPersonality: false
    });
  }
  hub.pump();

  // playFrame > 60 まで進める（毎フレームクライアントに sync を送る）
  while (state.playFrame <= 60 && state.frame < MAX_FRAMES) {
    var beginOk = LTS.game.beginFrame(state);
    if (beginOk) {
      LTS.game.advance(state, LTS.driver.collectCommands(state));
      state.events.length = 0;
    }
    // 各クライアントに sync を送信
    for (var ci = 0; ci < 2; ci++) {
      var cv = clients[ci].client.view;
      var acks = [];
      for (var pi = 0; pi < state.players.length; pi++) {
        var myPlayer = cv.players[pi];
        acks[pi] = { pathLen: myPlayer ? myPlayer.path.length : 0, spinLen: 0 };
      }
      hub.host.send(clients[ci].conn.peerId, {
        type: 'sync', cycle: state.cycle, frame: state.frame, playFrame: state.playFrame,
        countFrame: state.countFrame, phase: state.phase, ended: state.ended,
        winnerId: null, full: false,
        players: LTS.snapshot.makePlayers(state, acks), events: []
      });
    }
    hub.pump();
    for (var ci = 0; ci < 2; ci++) clients[ci].client.tick();
    hub.pump();
  }

  check(clients[0].client.needResync === false, '(8) 取りこぼし前 needResync===false');

  // 次のフレームで pathLen を実際+5 にした sync をクライアント0に送る
  var cv = clients[0].client.view;
  var myPlayer = cv.players[0];
  var actualPathLen = myPlayer ? myPlayer.path.length : 0;
  var ack = clients[0].client.ackLens();
  ack[0].pathLen += 5;
  var snapPlayers = LTS.snapshot.makePlayers(state, ack);
  // makePlayers 内で pathFrom がクリップされるため、テスト用に水増しして取りこぼしを検出
  snapPlayers[0].pathFrom = actualPathLen + 5;
  var syncMsg = {
    type: 'sync',
    cycle: state.cycle,
    frame: state.frame,
    playFrame: state.playFrame,
    countFrame: state.countFrame,
    phase: state.phase,
    ended: state.ended,
    winnerId: null,
    full: false,
    players: snapPlayers,
    events: []
  };
  hub.host.send(clients[0].conn.peerId, syncMsg);
  hub.pump();

  check(clients[0].client.needResync === true, '(8) 取りこぼし後 needResync===true');
}

// ===== 補間検証 (runExtrapolate) =====
function runExtrapolate(count, seed) {
  const hub = LTS.transport.createLoopbackHub();
  const conn = hub.connect();
  const client = LTS.client.create({
    transport: conn.transport,
    sendAck: true,
    extrapolate: true
  });
  client.yourIds = [0, 1, 2, 3].slice(0, count);

  const players = [];
  for (let i = 0; i < count; i++) {
    players.push({ name: 'CPU-' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
  }
  var state = LTS.game.createGame({ count, showPersonality: false, players });

  const staticPlayers = state.players.map(p => ({
    id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman
  }));

  hub.host.send(conn.peerId, {
    type: 'init', version: '0.0.0', players: staticPlayers,
    yourIds: client.yourIds, showPersonality: false
  });
  hub.pump();

  check(client.inited === true, '(runExtrapolate) inited===true count=' + count + ' seed=' + seed);
  check(client.view.players.length === count, '(runExtrapolate) view.players 長 count=' + count + ' seed=' + seed);

  var compareCount = 0;
  var excludeCount = 0;
  var mismatchCount = 0;
  var noSyncFrameCompareCount = 0;
  var prevSyncFrame = -1;
  var prevHostState = [];  // 前回 sync 時点の各プレイヤーの state

  var stateCounts = {ride:0, spin:0, explode:0, fade:0, gone:0};

  var lastSyncFrame = -1;

  while (!state.ended && state.frame < MAX_FRAMES) {
    var beginOk = LTS.game.beginFrame(state);
    if (beginOk) {
      LTS.game.advance(state, LTS.driver.collectCommands(state));
      state.events.length = 0;
    }

    // cycle モードで sync を送るか判定
    var sendSync = false;
    if (state.phase === 'countdown') {
      sendSync = true;
    } else if (state.phase === 'playing' && (state.playFrame - 1) % LTS.config.CYCLE_FRAMES === 0) {
      sendSync = true;
    } else if (state.ended) {
      sendSync = true;
    }

    if (sendSync) {
      var acks = client.ackLens();
      hub.host.send(conn.peerId, {
        type: 'sync',
        cycle: state.cycle,
        frame: state.frame,
        playFrame: state.playFrame,
        countFrame: state.countFrame,
        phase: state.phase,
        ended: state.ended,
        winnerId: null,
        full: false,
        players: LTS.snapshot.makePlayers(state, acks),
        events: []
      });
      prevSyncFrame = state.frame;
      prevHostState = [];
      for (var pi = 0; pi < state.players.length; pi++) {
        prevHostState[pi] = state.players[pi].state;
      }
      lastSyncFrame = state.frame;
    }

    hub.pump();
    client.tick();
    hub.pump();

    // 比較（sync を送ったかどうかに関わらず毎frame）
    var isNoSyncFrame = !sendSync;
    for (var pi = 0; pi < state.players.length; pi++) {
      // 除外判定: 前回 sync 時点の host state と現frame の host state が異なる場合は除外
      var excluded = false;
      if (prevSyncFrame >= 0 && prevHostState[pi] !== undefined) {
        if (prevHostState[pi] !== state.players[pi].state) {
          excluded = true;
        }
      }
      if (excluded) {
        excludeCount++;
        continue;
      }

      compareCount++;
      if (isNoSyncFrame) {
        noSyncFrameCompareCount++;
      }
      // state別比較回数を集計
      var pState = state.players[pi].state;
      if (stateCounts.hasOwnProperty(pState)) {
        stateCounts[pState]++;
      }

      var p = state.players[pi];
      var proj = LTS.snapshot.project(p);
      var v = client.view.players[pi];
      if (!v) {
        mismatchCount++;
        if (mismatchCount <= 20) {
          console.log('✘ (runExtrapolate) view.players[' + pi + '] が undefined count=' + count + ' seed=' + seed + ' f=' + state.frame);
        }
        continue;
      }

      // view.frame / countFrame / ended 比較
      if (client.view.frame !== state.frame) {
        mismatchCount++;
        if (mismatchCount <= 20) {
          console.log('✘ (runExtrapolate) view.frame 不一致 count=' + count + ' seed=' + seed + ' pi=' + pi + ' f=' + state.frame + ' view=' + client.view.frame + ' host=' + state.frame);
        }
      }
      if (client.view.countFrame !== state.countFrame) {
        mismatchCount++;
        if (mismatchCount <= 20) {
          console.log('✘ (runExtrapolate) view.countFrame 不一致 count=' + count + ' seed=' + seed + ' pi=' + pi + ' f=' + state.frame);
        }
      }
      if (client.view.ended !== state.ended) {
        mismatchCount++;
        if (mismatchCount <= 20) {
          console.log('✘ (runExtrapolate) view.ended 不一致 count=' + count + ' seed=' + seed + ' pi=' + pi + ' f=' + state.frame);
        }
      }

      // player 比較（expl.max は除外。path/spinCells も比較する）
      var vCopy = JSON.parse(JSON.stringify(v));
      var projCopy = JSON.parse(JSON.stringify(proj));
      if (vCopy.expl) delete vCopy.expl.max;
      if (projCopy.expl) delete projCopy.expl.max;

      if (JSON.stringify(vCopy) !== JSON.stringify(projCopy)) {
        mismatchCount++;
        if (mismatchCount <= 20) {
          console.log('✘ (runExtrapolate) player 不一致 count=' + count + ' seed=' + seed + ' pi=' + pi + ' f=' + state.frame);
          console.log('  view=' + JSON.stringify(vCopy));
          console.log('  proj=' + JSON.stringify(projCopy));
        }
      }
    }
  }

  console.log('(runExtrapolate) count=' + count + ' seed=' + seed + ' 比較回数=' + compareCount + ' 除外回数=' + excludeCount + ' 不一致数=' + mismatchCount + ' noSyncFrame比較回数=' + noSyncFrameCompareCount);
  console.log('  state別: ride=' + stateCounts.ride + ' spin=' + stateCounts.spin + ' explode=' + stateCounts.explode + ' fade=' + stateCounts.fade + ' gone=' + stateCounts.gone);
  check(compareCount > 0, '(runExtrapolate) 比較回数が0 count=' + count + ' seed=' + seed);
  check(noSyncFrameCompareCount > 0, '(runExtrapolate) syncを送らないframeでの比較が0 count=' + count + ' seed=' + seed);
  check(mismatchCount === 0, '(runExtrapolate) 不一致あり count=' + count + ' seed=' + seed + ' 不一致数=' + mismatchCount);
  check(stateCounts.spin >= 1, '(runExtrapolate) spin の比較が1回も行われていない count=' + count + ' seed=' + seed);
  check(stateCounts.explode >= 1, '(runExtrapolate) explode の比較が1回も行われていない count=' + count + ' seed=' + seed);
  check(stateCounts.fade >= 1, '(runExtrapolate) fade の比較が1回も行われていない count=' + count + ' seed=' + seed);

  // 試合終了後に client.tick() をさらに5回呼び、view.frame が変化しないことをチェック
  var frameAfterEnd = client.view.frame;
  for (var ti = 0; ti < 5; ti++) {
    client.tick();
  }
  check(client.view.frame === frameAfterEnd, '(runExtrapolate) 試合終了後も tick で frame が進まない count=' + count + ' seed=' + seed);
}

// ===== メイン検証ループ =====
for (const count of [2, 4]) {
  for (let seed = 1; seed <= 3; seed++) {
    for (const mode of ['full', 'cycle']) {
      runMatch(count, seed, mode, [[0], [0, 1, 2, 3].slice(0, count)], seed * 1000);
      runMatch(count, seed, mode, [[0, 1, 2, 3].slice(0, count), [0, 1, 2, 3].slice(0, count)], seed * 1000 + 1);
    }
  }
}

runOldSync();
runResync();

for (const count of [2, 4, 6]) {
  for (let seed = 1; seed <= 6; seed++) {
    runExtrapolate(count, seed);
  }
}

// ===== 古い sync の判定テスト (runLateSync) =====
function runLateSync() {
  const hub = LTS.transport.createLoopbackHub();
  const conn = hub.connect();
  const client = LTS.client.create({
    transport: conn.transport,
    sendAck: true,
    extrapolate: true,
    onEvent: function (ev, frame) { /* スキップ */ }
  });
  client.yourIds = [0, 1];

  const players = [
    { name: 'CPU-1', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  var state = LTS.game.createGame({ count: 2, showPersonality: false, players });

  const staticPlayers = state.players.map(p => ({
    id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman
  }));

  hub.host.send(conn.peerId, {
    type: 'init', version: '0.0.0', players: staticPlayers,
    yourIds: [0, 1], showPersonality: false
  });
  hub.pump();

  check(client.inited === true, '(runLateSync) inited===true');
  check(client.view.players.length === 2, '(runLateSync) view.players 長=2');

  var pendingEvents = [];
  var lateSyncSent = false;
  var lateFrame = -1;

  while (!state.ended && state.frame < MAX_FRAMES && !lateSyncSent) {
    var beginOk = LTS.game.beginFrame(state);
    if (beginOk) {
      LTS.game.advance(state, LTS.driver.collectCommands(state));
      for (var i = 0; i < state.events.length; i++) {
        pendingEvents.push(state.events[i]);
      }
      state.events.length = 0;
    }

    // playFrame > 100 まで進める（毎frame sync を送る）
    if (state.playFrame > 100) {
      // 通常の sync(frame=F)を送って pump し tick する
      var cv = client.view;
      var acks = client.ackLens();
      var syncMsg = {
        type: 'sync',
        cycle: state.cycle,
        frame: state.frame,
        playFrame: state.playFrame,
        countFrame: state.countFrame,
        phase: state.phase,
        ended: state.ended,
        winnerId: null,
        full: false,
        players: LTS.snapshot.makePlayers(state, acks),
        events: pendingEvents.slice()
      };
      hub.host.send(conn.peerId, syncMsg);
      pendingEvents = [];
      hub.pump();
      client.tick();
      hub.pump();

      lateFrame = state.frame;

      // 続けて、同じ host 状態から client.ackLens() を ack にして makePlayers した sync メッセージ late(frame=F)を作る
      var lateMsg = {
        type: 'sync',
        cycle: state.cycle,
        frame: state.frame,
        playFrame: state.playFrame,
        countFrame: state.countFrame,
        phase: state.phase,
        ended: state.ended,
        winnerId: null,
        full: false,
        players: LTS.snapshot.makePlayers(state, acks),
        events: []
      };

      // その後、sync を送らずに client.tick() を2回呼ぶ(view.frame は F+2 になる)
      client.tick();
      hub.pump();
      client.tick();
      hub.pump();

      // late を送って pump し、tick する
      hub.host.send(conn.peerId, lateMsg);
      hub.pump();
      client.tick();
      hub.pump();

      // 検証: late が適用されたこと
      check(client.view.frame === lateFrame,
        '(runLateSync) late 適用後 view.frame=' + lateFrame + ' 実際=' + client.view.frame);
      check(client.needResync === false, '(runLateSync) needResync===false');
      for (var pi = 0; pi < state.players.length; pi++) {
        var p = state.players[pi];
        var proj = LTS.snapshot.project(p);
        var v = client.view.players[pi];
        if (v) {
          check(JSON.stringify(v) === JSON.stringify(proj),
            '(runLateSync) player 不一致 pi=' + pi + ' f=' + state.frame);
        }
      }

      lateSyncSent = true;
      break;
    }

    // 毎frame sync を送る
    var cv2 = client.view;
    var acks2 = client.ackLens();
    var syncMsg2 = {
      type: 'sync',
      cycle: state.cycle,
      frame: state.frame,
      playFrame: state.playFrame,
      countFrame: state.countFrame,
      phase: state.phase,
      ended: state.ended,
      winnerId: null,
      full: false,
      players: LTS.snapshot.makePlayers(state, acks2),
      events: pendingEvents.slice()
    };
    hub.host.send(conn.peerId, syncMsg2);
    pendingEvents = [];
    hub.pump();
    client.tick();
    hub.pump();
  }

  check(lateSyncSent, '(runLateSync) late sync を送信できた');
}

runLateSync();

// ===== 遅延 sync 配送テスト (runDelayedSyncs) =====
function runDelayedSyncs() {
  var hub = LTS.transport.createLoopbackHub();
  var conn = hub.connect();
  var client = LTS.client.create({
    transport: conn.transport,
    sendAck: false,
    extrapolate: true,
    onEvent: function (ev, frame) { /* スキップ */ }
  });
  client.yourIds = [0, 1];

  var players = [
    { name: 'CPU-1', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  var state = LTS.game.createGame({ count: 2, showPersonality: false, players });

  var staticPlayers = state.players.map(function (p) {
    return { id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman };
  });

  hub.host.send(conn.peerId, {
    type: 'init', version: '0.0.0', players: staticPlayers,
    yourIds: [0, 1], showPersonality: false
  });
  hub.pump();

  check(client.inited === true, '(runDelayedSyncs) inited===true');
  check(client.view.players.length === 2, '(runDelayedSyncs) view.players 長=2');

  var pendingEvents = [];
  var delayQueue = [];   // {deliverFrame, msg}
  var deliveredCount = 0;
  var pathLenIncreasedCount = 0;
  var prevPathLens = null;

  while (!state.ended && state.frame < MAX_FRAMES) {
    var beginOk = LTS.game.beginFrame(state);
    if (beginOk) {
      LTS.game.advance(state, LTS.driver.collectCommands(state));
      for (var i = 0; i < state.events.length; i++) {
        pendingEvents.push(state.events[i]);
      }
      state.events.length = 0;
    }

    // cycle モードの sync 送信規則
    var sendSync = false;
    if (state.phase === 'countdown') {
      sendSync = true;
    } else if (state.phase === 'playing' && (state.playFrame - 1) % 3 === 0) {
      sendSync = true;
    } else if (state.ended) {
      sendSync = true;
    }

    if (sendSync) {
      var cv = client.view;
      var acks = client.ackLens();
      var syncMsg = {
        type: 'sync',
        cycle: state.cycle,
        frame: state.frame,
        playFrame: state.playFrame,
        countFrame: state.countFrame,
        phase: state.phase,
        ended: state.ended,
        winnerId: null,
        full: false,
        players: LTS.snapshot.makePlayers(state, acks),
        events: pendingEvents.slice()
      };
      // すぐ送らず、2frame後に配送するキューに積む
      delayQueue.push({ deliverFrame: state.frame + 2, msg: syncMsg });
      pendingEvents = [];
    }

    // キューから deliverFrame <= state.frame のものを順に送信
    var deliveredThisFrame = [];
    var nextQueue = [];
    for (var qi = 0; qi < delayQueue.length; qi++) {
      var item = delayQueue[qi];
      if (item.deliverFrame <= state.frame) {
        hub.host.send(conn.peerId, item.msg);
        deliveredThisFrame.push(item);
      } else {
        nextQueue.push(item);
      }
    }
    delayQueue = nextQueue;

    // pump して配送した sync をクライアントに届ける
    hub.pump();

    // 配送前の ackLens を記録（pathLen 増加チェック用）
    var acksBefore = client.ackLens();

    // 各frame、client.tick() を呼ぶ（sync が届かないframeは補間が走る）
    client.tick();

    hub.pump();

    // 配送後の ackLens をチェック
    if (deliveredThisFrame.length > 0) {
      deliveredCount += deliveredThisFrame.length;
      var acksAfter = client.ackLens();
      var allIncreased = true;
      for (var pi = 0; pi < acksBefore.length; pi++) {
        if (acksAfter[pi].pathLen < acksBefore[pi].pathLen) {
          allIncreased = false;
          break;
        }
      }
      if (allIncreased) {
        pathLenIncreasedCount++;
      } else {
        check(false, '(runDelayedSyncs) pathLen が減少した deliveredCount=' + deliveredCount);
      }
    }
  }

  // 試合終了後、キューを全部配送する
  while (delayQueue.length > 0) {
    var nextQueue2 = [];
    for (var qi = 0; qi < delayQueue.length; qi++) {
      var item = delayQueue[qi];
      hub.host.send(conn.peerId, item.msg);
      deliveredCount++;
    }
    delayQueue = [];
    hub.pump();
    client.tick();
    hub.pump();
  }

  // 検証 (2) view の各プレイヤーが project(host の p) と一致
  for (var pi = 0; pi < state.players.length; pi++) {
    var p = state.players[pi];
    var proj = LTS.snapshot.project(p);
    var v = client.view.players[pi];
    if (v) {
      check(JSON.stringify(v) === JSON.stringify(proj),
        '(runDelayedSyncs) player 不一致 pi=' + pi + ' f=' + state.frame);
    }
  }

  // 検証 (3) 配送した sync の総数が 20 以上
  check(deliveredCount >= 20, '(runDelayedSyncs) 配送sync総数が20未満 deliveredCount=' + deliveredCount);

  // 検証 (4) 届けた sync 数に対して pathLen が増えた回数が半分以上
  check(pathLenIncreasedCount >= deliveredCount / 2,
    '(runDelayedSyncs) pathLen増加回数が半分未満 deliveredCount=' + deliveredCount +
    ' 増加回数=' + pathLenIncreasedCount);

  // 検証 (5) syncApplied === deliveredCount
  check(client.syncApplied === deliveredCount,
    '(runDelayedSyncs) syncApplied === deliveredCount syncApplied=' + client.syncApplied +
    ' deliveredCount=' + deliveredCount);

  console.log('(runDelayedSyncs) deliveredCount=' + deliveredCount +
    ' pathLenIncreasedCount=' + pathLenIncreasedCount +
    ' syncApplied=' + client.syncApplied);
}

runDelayedSyncs();

// ===== 補間上限でストールするテスト (runStall) =====
function runStall() {
  const hub = LTS.transport.createLoopbackHub();
  const conn = hub.connect();
  const client = LTS.client.create({
    transport: conn.transport,
    sendAck: false,
    extrapolate: true,
    onEvent: function (ev, frame) { /* スキップ */ }
  });
  client.yourIds = [0, 1];

  const players = [
    { name: 'CPU-1', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  var state = LTS.game.createGame({ count: 2, showPersonality: false, players });

  var staticPlayers = state.players.map(function (p) {
    return { id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman };
  });

  hub.host.send(conn.peerId, { type: 'init', version: '0.0.0', players: staticPlayers, yourIds: [0, 1], showPersonality: false });
  hub.pump();

  check(client.inited === true, '(runStall) inited===true');

  var pendingEvents = [];

  // cycle モードの sync 規則で playFrame > 60 まで進める
  while (!state.ended && state.playFrame <= 60 && state.frame < MAX_FRAMES) {
    var beginOk = LTS.game.beginFrame(state);
    if (beginOk) {
      LTS.game.advance(state, LTS.driver.collectCommands(state));
      for (var i = 0; i < state.events.length; i++) {
        pendingEvents.push(state.events[i]);
      }
      state.events.length = 0;
    }

    var sendSync = false;
    if (state.phase === 'countdown') {
      sendSync = true;
    } else if (state.phase === 'playing' && (state.playFrame - 1) % LTS.config.CYCLE_FRAMES === 0) {
      sendSync = true;
    } else if (state.ended) {
      sendSync = true;
    }

    if (sendSync) {
      var cv = client.view;
      var acks = client.ackLens();
      var syncMsg = {
        type: 'sync', cycle: state.cycle, frame: state.frame, playFrame: state.playFrame,
        countFrame: state.countFrame, phase: state.phase, ended: state.ended,
        winnerId: null, full: false,
        players: LTS.snapshot.makePlayers(state, acks), events: pendingEvents.slice()
      };
      hub.host.send(conn.peerId, syncMsg);
      pendingEvents = [];
    }

    hub.pump();
    client.tick();
    hub.pump();
  }

  var lastSyncFrame = client.view.frame;

  // host 側の進行は止めたまま（sync を送らない）、client.tick() を10回呼ぶ
  var frameHistory = [];
  for (var ti = 0; ti < 10; ti++) {
    hub.pump();
    client.tick();
    hub.pump();
    frameHistory.push(client.view.frame);
  }

  // 最初の2回で +1 ずつ
  check(frameHistory[0] === lastSyncFrame + 1, '(runStall) 1回目の tick で +1 frame=' + frameHistory[0] + ' last=' + lastSyncFrame);
  check(frameHistory[1] === lastSyncFrame + 2, '(runStall) 2回目の tick で +2 frame=' + frameHistory[1] + ' last=' + lastSyncFrame);
  // 3回目以降は変化しない
  for (var ti = 2; ti < 10; ti++) {
    check(frameHistory[ti] === lastSyncFrame + 2, '(runStall) ' + (ti + 1) + '回目の tick で frame 変化なし frame=' + frameHistory[ti]);
  }
  // client.stalled が 3回目以降 true
  for (var ti = 2; ti < 10; ti++) {
    check(client.stalled === true, '(runStall) stalled=true at tick ' + (ti + 1));
  }

  // 以降 sync を送らないまま host を1frame進めてから sync を送る
  hub.pump();
  var beginOk2 = LTS.game.beginFrame(state);
  if (beginOk2) {
    LTS.game.advance(state, LTS.driver.collectCommands(state));
    for (var i = 0; i < state.events.length; i++) {
      pendingEvents.push(state.events[i]);
    }
    state.events.length = 0;
  }
  var syncMsg2 = {
    type: 'sync', cycle: state.cycle, frame: state.frame, playFrame: state.playFrame,
    countFrame: state.countFrame, phase: state.phase, ended: state.ended,
    winnerId: null, full: false,
    players: LTS.snapshot.makePlayers(state, client.ackLens()), events: []
  };
  hub.host.send(conn.peerId, syncMsg2);
  hub.pump();
  client.tick();
  hub.pump();

  check(client.view.frame === state.frame, '(runStall) sync 適用後 view.frame が host frame に frame=' + client.view.frame + ' host=' + state.frame);
  check(client.stalled === false, '(runStall) sync 適用後 stalled===false');
}

// ===== 補間上限でストールしないテスト (match 終了後) (runStallEnded) =====
function runStallEnded(seed) {
  const hub = LTS.transport.createLoopbackHub();
  const conn = hub.connect();
  const client = LTS.client.create({
    transport: conn.transport,
    sendAck: false,
    extrapolate: true,
    onEvent: function (ev, frame) { /* スキップ */ }
  });
  client.yourIds = [0, 1];

  // 乱数を固定
  LTS.rng.setSource(mulberry32(seed));

  const players = [
    { name: 'CPU-1', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  var state = LTS.game.createGame({ count: 2, showPersonality: false, players });

  var staticPlayers = state.players.map(function (p) {
    return { id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman };
  });

  hub.host.send(conn.peerId, { type: 'init', version: '0.0.0', players: staticPlayers, yourIds: [0, 1], showPersonality: false });
  hub.pump();

  check(client.inited === true, '(runStallEnded) inited===true');

  var pendingEvents = [];

  // 試合が ended になるまで cycle モードの sync 規則で進める
  while (!state.ended && state.frame < MAX_FRAMES) {
    var beginOk = LTS.game.beginFrame(state);
    if (beginOk) {
      LTS.game.advance(state, LTS.driver.collectCommands(state));
      for (var i = 0; i < state.events.length; i++) {
        pendingEvents.push(state.events[i]);
      }
      state.events.length = 0;
    }

    var sendSync = false;
    if (state.phase === 'countdown') {
      sendSync = true;
    } else if (state.phase === 'playing' && (state.playFrame - 1) % LTS.config.CYCLE_FRAMES === 0) {
      sendSync = true;
    } else if (state.ended) {
      sendSync = true;
    }

    if (sendSync) {
      var cv = client.view;
      var acks = client.ackLens();
      var syncMsg = {
        type: 'sync', cycle: state.cycle, frame: state.frame, playFrame: state.playFrame,
        countFrame: state.countFrame, phase: state.phase, ended: state.ended,
        winnerId: null, full: false,
        players: LTS.snapshot.makePlayers(state, acks), events: pendingEvents.slice()
      };
      hub.host.send(conn.peerId, syncMsg);
      pendingEvents = [];
    }

    hub.pump();
    client.tick();
    hub.pump();
  }

  // b. 空振り防止: 試合が ended になっていることを check
  var endedOk = state.ended;
  check(endedOk, '(runStallEnded) 試合が ended になった (ended=' + state.ended + ' frame=' + state.frame + ')');
  check(client.view.ended === true, '(runStallEnded) client.view.ended === true');

  if (endedOk) {
    // c. sync を送らずに tick 10回、stalled === false かつ frame 不変
    var frameAtEnd = client.view.frame;
    for (var ti = 0; ti < 10; ti++) {
      hub.pump();
      client.tick();
      hub.pump();
      check(client.stalled === false, '(runStallEnded) stalled===false at tick ' + (ti + 1) + ' (ended後のストールチェック)');
      check(client.view.frame === frameAtEnd, '(runStallEnded) frame 変化なし at tick ' + (ti + 1));
    }
  }

  // d. 対比: 試合途中(playFrame>60)で sync を止めて tick 10回、3回目以降 stalled===true
  var hub2 = LTS.transport.createLoopbackHub();
  var conn2 = hub2.connect();
  var client2 = LTS.client.create({
    transport: conn2.transport,
    sendAck: false,
    extrapolate: true,
    onEvent: function (ev, frame) { /* スキップ */ }
  });
  client2.yourIds = [0, 1];

  // 乱数を再設定（別シードで）
  LTS.rng.setSource(mulberry32(seed + 1));

  var players2 = [
    { name: 'CPU-1', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  var state2 = LTS.game.createGame({ count: 2, showPersonality: false, players: players2 });

  var staticPlayers2 = state2.players.map(function (p) {
    return { id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman };
  });

  hub2.host.send(conn2.peerId, { type: 'init', version: '0.0.0', players: staticPlayers2, yourIds: [0, 1], showPersonality: false });
  hub2.pump();

  check(client2.inited === true, '(runStallEnded d) inited===true');

  var pendingEvents2 = [];

  // playFrame > 60 まで進める（cycle モードの sync 規則）
  while (!state2.ended && state2.playFrame <= 60 && state2.frame < MAX_FRAMES) {
    var beginOk = LTS.game.beginFrame(state2);
    if (beginOk) {
      LTS.game.advance(state2, LTS.driver.collectCommands(state2));
      for (var i = 0; i < state2.events.length; i++) {
        pendingEvents2.push(state2.events[i]);
      }
      state2.events.length = 0;
    }

    var sendSync = false;
    if (state2.phase === 'countdown') {
      sendSync = true;
    } else if (state2.phase === 'playing' && (state2.playFrame - 1) % LTS.config.CYCLE_FRAMES === 0) {
      sendSync = true;
    } else if (state2.ended) {
      sendSync = true;
    }

    if (sendSync) {
      var cv = client2.view;
      var acks = client2.ackLens();
      var syncMsg = {
        type: 'sync', cycle: state2.cycle, frame: state2.frame, playFrame: state2.playFrame,
        countFrame: state2.countFrame, phase: state2.phase, ended: state2.ended,
        winnerId: null, full: false,
        players: LTS.snapshot.makePlayers(state2, acks), events: pendingEvents2.slice()
      };
      hub2.host.send(conn2.peerId, syncMsg);
      pendingEvents2 = [];
    }

    hub2.pump();
    client2.tick();
    hub2.pump();
  }

  check(state2.playFrame > 60, '(runStallEnded d) playFrame > 60 (playFrame=' + state2.playFrame + ')');

  // sync を送らないまま client.tick() を10回
  for (var ti = 0; ti < 10; ti++) {
    hub2.pump();
    client2.tick();
    hub2.pump();
  }
  // 3回目以降 stalled === true
  for (var ti = 2; ti < 10; ti++) {
    check(client2.stalled === true, '(runStallEnded d) stalled=true at tick ' + (ti + 1));
  }
}

// ===== (a) runLens: syncOk に lens が含まれること =====
function runLens() {
  const hub = LTS.transport.createLoopbackHub();
  const conn = hub.connect();
  const syncOks = [];
  const client = LTS.client.create({
    transport: conn.transport,
    sendAck: true,
    extrapolate: false,
    onEvent: function (ev, frame) { /* スキップ */ }
  });
  client.yourIds = [0, 1];

  const players = [
    { name: 'CPU-1', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  var state = LTS.game.createGame({ count: 2, showPersonality: false, players });

  var staticPlayers = state.players.map(function (p) {
    return { id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman };
  });

  hub.host.send(conn.peerId, { type: 'init', version: '0.0.0', players: staticPlayers, yourIds: [0, 1], showPersonality: false });
  hub.pump();

  check(client.inited === true, '(runLens) inited===true');

  hub.host.onMessage(function (peerId, msg) {
    if (msg.type === 'syncOk') {
      syncOks.push(msg);
    }
  });

  var pendingEvents = [];
  var compared = 0;

  while (!state.ended && state.playFrame <= 60 && state.frame < MAX_FRAMES) {
    var beginOk = LTS.game.beginFrame(state);
    if (beginOk) {
      LTS.game.advance(state, LTS.driver.collectCommands(state));
      for (var i = 0; i < state.events.length; i++) {
        pendingEvents.push(state.events[i]);
      }
      state.events.length = 0;
    }

    var sendSync = false;
    if (state.phase === 'countdown') {
      sendSync = true;
    } else if (state.phase === 'playing' && (state.playFrame - 1) % LTS.config.CYCLE_FRAMES === 0) {
      sendSync = true;
    } else if (state.ended) {
      sendSync = true;
    }

    if (sendSync) {
      var acks = client.ackLens();
      var syncMsg = {
        type: 'sync', cycle: state.cycle, frame: state.frame, playFrame: state.playFrame,
        countFrame: state.countFrame, phase: state.phase, ended: state.ended,
        winnerId: null, full: false,
        players: LTS.snapshot.makePlayers(state, acks), events: pendingEvents.slice()
      };
      hub.host.send(conn.peerId, syncMsg);
      hub.pump();  // sync 送信直後に pump
      pendingEvents = [];
    }

    // sync 受信 (ホスト→クライアント)
    hub.pump();

    // 送信直前(sync 適用後)の値
    var acksBeforeTick = client.ackLens();

    // tick の前に取る
    var syncOksBefore = syncOks.length;

    // ここで syncOk が送られる
    client.tick();

    // ホストが受信
    hub.pump();

    // lens を acksBeforeTick と比較
    for (var si = syncOksBefore; si < syncOks.length; si++) {
      compared++;
      var so = syncOks[si];
      if (!so.lens || !Array.isArray(so.lens) || so.lens.length !== 2) {
        check(false, '(runLens) syncOk に lens が含まれない (件数=' + syncOks.length + ')');
      } else {
        var lensMatch = true;
        for (var pi = 0; pi < so.lens.length; pi++) {
          if (typeof so.lens[pi].pathLen !== 'number' || so.lens[pi].pathLen < 0 ||
              typeof so.lens[pi].spinLen !== 'number' || so.lens[pi].spinLen < 0 ||
              so.lens[pi].pathLen !== acksBeforeTick[pi].pathLen ||
              so.lens[pi].spinLen !== acksBeforeTick[pi].spinLen) {
            lensMatch = false;
          }
        }
        check(lensMatch, '(runLens) syncOk の lens が送信直前の client.ackLens() と一致すること');
      }
    }
  }

  check(syncOks.length > 0, '(runLens) syncOk 件数>0 (件数=' + syncOks.length + ')');
  check(compared > 0, '(runLens) 比較対象の syncOk が1件以上あること (compared=' + compared + ')');
  check(compared === syncOks.length, '(runLens) 全 syncOk を比較したこと (compared=' + compared + ' syncOks.length=' + syncOks.length + ')');

  // sendAck:false のクライアントは syncOk を1件も送らないこと
  const hubNoAck = LTS.transport.createLoopbackHub();
  const connNoAck = hubNoAck.connect();
  const clientNoAck = LTS.client.create({
    transport: connNoAck.transport,
    sendAck: false,
    extrapolate: false,
    onEvent: function (ev, frame) { /* スキップ */ }
  });
  clientNoAck.yourIds = [0, 1];

  var playersNoAck = [
    { name: 'CPU-1', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  var stateNoAck = LTS.game.createGame({ count: 2, showPersonality: false, players: playersNoAck });
  var staticPlayersNoAck = stateNoAck.players.map(function (p) {
    return { id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman };
  });

  var syncOkCountNoAck = 0;
  hubNoAck.host.onMessage(function (peerId, msg) {
    if (msg.type === 'syncOk') {
      syncOkCountNoAck++;
    }
  });

  hubNoAck.host.send(connNoAck.peerId, { type: 'init', version: '0.0.0', players: staticPlayersNoAck, yourIds: [0, 1], showPersonality: false });
  hubNoAck.pump();

  var pendingEventsNoAck = [];
  while (!stateNoAck.ended && stateNoAck.playFrame <= 60 && stateNoAck.frame < MAX_FRAMES) {
    var beginOk = LTS.game.beginFrame(stateNoAck);
    if (beginOk) {
      LTS.game.advance(stateNoAck, LTS.driver.collectCommands(stateNoAck));
      for (var i = 0; i < stateNoAck.events.length; i++) {
        pendingEventsNoAck.push(stateNoAck.events[i]);
      }
      stateNoAck.events.length = 0;
    }

    var sendSync = false;
    if (stateNoAck.phase === 'countdown') {
      sendSync = true;
    } else if (stateNoAck.phase === 'playing' && (stateNoAck.playFrame - 1) % LTS.config.CYCLE_FRAMES === 0) {
      sendSync = true;
    } else if (stateNoAck.ended) {
      sendSync = true;
    }

    if (sendSync) {
      var acks = clientNoAck.ackLens();
      var syncMsg = {
        type: 'sync', cycle: stateNoAck.cycle, frame: stateNoAck.frame, playFrame: stateNoAck.playFrame,
        countFrame: stateNoAck.countFrame, phase: stateNoAck.phase, ended: stateNoAck.ended,
        winnerId: null, full: false,
        players: LTS.snapshot.makePlayers(stateNoAck, acks), events: pendingEventsNoAck.slice()
      };
      hubNoAck.host.send(connNoAck.peerId, syncMsg);
      pendingEventsNoAck = [];
    }

    hubNoAck.pump();
    clientNoAck.tick();
    hubNoAck.pump();
  }

  check(syncOkCountNoAck === 0, '(runLens) sendAck:false のクライアントは syncOk を送らない (件数=' + syncOkCountNoAck + ')');
}

// ===== (b) runResyncRecovery: needResync から resync 送信と full 解除 =====
function runResyncRecovery() {
  const hub = LTS.transport.createLoopbackHub();
  const conn = hub.connect();
  const client = LTS.client.create({
    transport: conn.transport,
    sendAck: false,
    extrapolate: true,
    onEvent: function (ev, frame) { /* スキップ */ }
  });
  client.yourIds = [0, 1];

  const players = [
    { name: 'CPU-1', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  var state = LTS.game.createGame({ count: 2, showPersonality: false, players });

  var staticPlayers = state.players.map(function (p) {
    return { id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman };
  });

  hub.host.send(conn.peerId, { type: 'init', version: '0.0.0', players: staticPlayers, yourIds: [0, 1], showPersonality: false });
  hub.pump();

  check(client.inited === true, '(runResyncRecovery) inited===true');

  var pendingEvents = [];
  var resyncs = [];

  hub.host.onMessage(function (peerId, msg) {
    if (msg.type === 'resync') {
      resyncs.push(msg);
    }
  });

  while (!state.ended && state.playFrame <= 60 && state.frame < MAX_FRAMES) {
    var beginOk = LTS.game.beginFrame(state);
    if (beginOk) {
      LTS.game.advance(state, LTS.driver.collectCommands(state));
      for (var i = 0; i < state.events.length; i++) {
        pendingEvents.push(state.events[i]);
      }
      state.events.length = 0;
    }

    var sendSync = false;
    if (state.phase === 'countdown') {
      sendSync = true;
    } else if (state.phase === 'playing' && (state.playFrame - 1) % LTS.config.CYCLE_FRAMES === 0) {
      sendSync = true;
    } else if (state.ended) {
      sendSync = true;
    }

    if (sendSync) {
      var acks = client.ackLens();
      var syncMsg = {
        type: 'sync', cycle: state.cycle, frame: state.frame, playFrame: state.playFrame,
        countFrame: state.countFrame, phase: state.phase, ended: state.ended,
        winnerId: null, full: false,
        players: LTS.snapshot.makePlayers(state, acks), events: pendingEvents.slice()
      };
      hub.host.send(conn.peerId, syncMsg);
      pendingEvents = [];
    }

    hub.pump();
    client.tick();
    hub.pump();
  }

  var acks = client.ackLens();
  acks[0].pathLen += 5;
  var snapPlayers = LTS.snapshot.makePlayers(state, acks);
  snapPlayers[0].pathFrom = client.view.players[0].path.length + 5;
  var badSync = {
    type: 'sync', cycle: state.cycle, frame: state.frame, playFrame: state.playFrame,
    countFrame: state.countFrame, phase: state.phase, ended: state.ended,
    winnerId: null, full: false,
    players: snapPlayers, events: []
  };
  hub.host.send(conn.peerId, badSync);
  hub.pump();
  client.tick();
  hub.pump();

  check(client.needResync === true, '(runResyncRecovery) needResync===true (取りこぼし後)');

  // 取りこぼし直後のtickで即座に送られたresyncは除き、間隔制限を検証するため配列をリセット
  resyncs = [];

  var cycleFrames = LTS.config.CYCLE_FRAMES;
  for (var ti = 0; ti < cycleFrames * 4; ti++) {
    hub.pump();
    client.tick();
    hub.pump();
  }

  check(resyncs.length >= 1 && resyncs.length <= 4, '(runResyncRecovery) resync 件数が 1 以上 4 以下 (件数=' + resyncs.length + ')');

  var zeroAcks = [];
  for (var pi = 0; pi < state.players.length; pi++) {
    zeroAcks.push({ pathLen: 0, spinLen: 0 });
  }
  var fullSync = {
    type: 'sync', cycle: state.cycle, frame: state.frame, playFrame: state.playFrame,
    countFrame: state.countFrame, phase: state.phase, ended: state.ended,
    winnerId: null, full: true,
    players: LTS.snapshot.makePlayers(state, zeroAcks), events: []
  };
  hub.host.send(conn.peerId, fullSync);
  hub.pump();
  client.tick();
  hub.pump();

  check(client.needResync === false, '(runResyncRecovery) full===true 適用後 needResync===false');

  // view の各プレイヤーが project と JSON 一致することを check
  for (var pi = 0; pi < state.players.length; pi++) {
    var p = state.players[pi];
    var proj = LTS.snapshot.project(p);
    var v = client.view.players[pi];
    if (v) {
      check(JSON.stringify(v) === JSON.stringify(proj),
        '(runResyncRecovery) view.player JSON 一致 pi=' + pi);
    }
  }

  // 対照: full===false の通常 sync(正しい ack)を送っても needResync が true のまま
  // 先に実際に needResync を立てる（上記の badSync と同じ手法で）
  acks[0].pathLen += 5;
  snapPlayers = LTS.snapshot.makePlayers(state, acks);
  snapPlayers[0].pathFrom = client.view.players[0].path.length + 5;
  var badSync2 = {
    type: 'sync', cycle: state.cycle, frame: state.frame, playFrame: state.playFrame,
    countFrame: state.countFrame, phase: state.phase, ended: state.ended,
    winnerId: null, full: false,
    players: snapPlayers, events: []
  };
  hub.host.send(conn.peerId, badSync2);
  hub.pump();
  client.tick();
  hub.pump();
  check(client.needResync === true, '(runResyncRecovery) 再取りこぼし後 needResync===true');

  // 正しい ack の通常 sync(full:false)を送って true のままであることを check
  var normalSync = {
    type: 'sync', cycle: state.cycle, frame: state.frame, playFrame: state.playFrame,
    countFrame: state.countFrame, phase: state.phase, ended: state.ended,
    winnerId: null, full: false,
    players: LTS.snapshot.makePlayers(state, client.ackLens()), events: []
  };
  hub.host.send(conn.peerId, normalSync);
  hub.pump();
  client.tick();
  hub.pump();

  check(client.needResync === true, '(runResyncRecovery) full===false 適用後 needResync は true のまま');
}

// ===== (c) runSyncApplied: syncApplied カウンタ =====
function runSyncApplied() {
  const hub = LTS.transport.createLoopbackHub();
  const conn = hub.connect();
  const client = LTS.client.create({
    transport: conn.transport,
    sendAck: false,
    extrapolate: true,
    onEvent: function (ev, frame) { /* スキップ */ }
  });
  client.yourIds = [0, 1];

  const players = [
    { name: 'CPU-1', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  var state = LTS.game.createGame({ count: 2, showPersonality: false, players });

  var staticPlayers = state.players.map(function (p) {
    return { id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman };
  });

  hub.host.send(conn.peerId, { type: 'init', version: '0.0.0', players: staticPlayers, yourIds: [0, 1], showPersonality: false });
  hub.pump();

  check(client.inited === true, '(runSyncApplied) inited===true');

  var pendingEvents = [];
  var delayQueue = [];   // {deliverFrame, msg}
  var delivered = 0;

  while (!state.ended && state.frame < MAX_FRAMES) {
    var beginOk = LTS.game.beginFrame(state);
    if (beginOk) {
      LTS.game.advance(state, LTS.driver.collectCommands(state));
      for (var i = 0; i < state.events.length; i++) {
        pendingEvents.push(state.events[i]);
      }
      state.events.length = 0;
    }

    // cycle モードの sync 送信規則
    var sendSync = false;
    if (state.phase === 'countdown') {
      sendSync = true;
    } else if (state.phase === 'playing' && (state.playFrame - 1) % LTS.config.CYCLE_FRAMES === 0) {
      sendSync = true;
    } else if (state.ended) {
      sendSync = true;
    }

    if (sendSync) {
      var acks = client.ackLens();
      var syncMsg = {
        type: 'sync', cycle: state.cycle, frame: state.frame, playFrame: state.playFrame,
        countFrame: state.countFrame, phase: state.phase, ended: state.ended,
        winnerId: null, full: false,
        players: LTS.snapshot.makePlayers(state, acks), events: pendingEvents.slice()
      };
      // すぐ送らず、2frame後に配送するキューに積む
      delayQueue.push({ deliverFrame: state.frame + 2, msg: syncMsg });
      pendingEvents = [];
    }

    // キューから deliverFrame <= state.frame のものを順に送信
    var deliveredThisFrame = [];
    var nextQueue = [];
    for (var qi = 0; qi < delayQueue.length; qi++) {
      var item = delayQueue[qi];
      if (item.deliverFrame <= state.frame) {
        hub.host.send(conn.peerId, item.msg);
        deliveredThisFrame.push(item);
        delivered++;
      } else {
        nextQueue.push(item);
      }
    }
    delayQueue = nextQueue;

    // pump して配送した sync をクライアントに届ける
    hub.pump();

    // 各frame、client.tick() を呼ぶ（sync が届かないframeは補間が走る）
    client.tick();

    hub.pump();
  }

  // 試合終了後、キューを全部配送する
  while (delayQueue.length > 0) {
    var nextQueue2 = [];
    for (var qi = 0; qi < delayQueue.length; qi++) {
      var item = delayQueue[qi];
      hub.host.send(conn.peerId, item.msg);
      delivered++;
    }
    delayQueue = [];
    hub.pump();
    client.tick();
    hub.pump();
  }

  check(client.syncApplied > 0, '(runSyncApplied) syncApplied>0 (値=' + client.syncApplied + ')');
  check(client.syncApplied === delivered, '(runSyncApplied) syncApplied === delivered syncApplied=' + client.syncApplied + ' delivered=' + delivered);
}

// ===== (b-2) runResyncCountdown: カウントダウン中に取りこぼしを作っても resync が送られる =====
function runResyncCountdown() {
  const hub = LTS.transport.createLoopbackHub();
  const conn = hub.connect();
  const client = LTS.client.create({
    transport: conn.transport,
    sendAck: false,
    extrapolate: true,
    onEvent: function (ev, frame) { /* スキップ */ }
  });
  client.yourIds = [0, 1];

  const players = [
    { name: 'CPU-1', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  var state = LTS.game.createGame({ count: 2, showPersonality: false, players });

  var staticPlayers = state.players.map(function (p) {
    return { id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman };
  });

  hub.host.send(conn.peerId, { type: 'init', version: '0.0.0', players: staticPlayers, yourIds: [0, 1], showPersonality: false });
  hub.pump();

  check(client.inited === true, '(runResyncCountdown) inited===true');

  var pendingEvents = [];
  var resyncs = [];

  hub.host.onMessage(function (peerId, msg) {
    if (msg.type === 'resync') {
      resyncs.push(msg);
    }
  });

  // カウントダウン中(phase==='countdown')に取りこぼしを作る
  while (!state.ended && state.phase === 'countdown' && state.frame < MAX_FRAMES) {
    var beginOk = LTS.game.beginFrame(state);
    if (beginOk) {
      LTS.game.advance(state, LTS.driver.collectCommands(state));
      for (var i = 0; i < state.events.length; i++) {
        pendingEvents.push(state.events[i]);
      }
      state.events.length = 0;
    }

    var sendSync = false;
    if (state.phase === 'countdown') {
      sendSync = true;
    }

    if (sendSync) {
      var acks = client.ackLens();
      var syncMsg = {
        type: 'sync', cycle: state.cycle, frame: state.frame, playFrame: state.playFrame,
        countFrame: state.countFrame, phase: state.phase, ended: state.ended,
        winnerId: null, full: false,
        players: LTS.snapshot.makePlayers(state, acks), events: pendingEvents.slice()
      };
      hub.host.send(conn.peerId, syncMsg);
      pendingEvents = [];
    }

    hub.pump();
    client.tick();
    hub.pump();
  }

  // カウントダウン中に取りこぼしを送る
  var acks = client.ackLens();
  acks[0].pathLen += 5;
  var snapPlayers = LTS.snapshot.makePlayers(state, acks);
  snapPlayers[0].pathFrom = client.view.players[0].path.length + 5;
  var badSync = {
    type: 'sync', cycle: state.cycle, frame: state.frame, playFrame: state.playFrame,
    countFrame: state.countFrame, phase: state.phase, ended: state.ended,
    winnerId: null, full: false,
    players: snapPlayers, events: []
  };
  hub.host.send(conn.peerId, badSync);
  hub.pump();
  client.tick();
  hub.pump();

  check(client.needResync === true, '(runResyncCountdown) needResync===true (カウントダウン中取りこぼし後)');

  // 5回 tick して resync が1件以上送られること
  for (var ti = 0; ti < 5; ti++) {
    hub.pump();
    client.tick();
    hub.pump();
  }

  check(resyncs.length >= 1, '(runResyncCountdown) カウントダウン中取りこぼし後 resync 件数>=1 (件数=' + resyncs.length + ')');
}

// ===== (d) 受信メッセージの検証 (validate) =====
function runValidation() {
  const hub = LTS.transport.createLoopbackHub();
  const conn = hub.connect();
  const client = LTS.client.create({
    transport: conn.transport,
    sendAck: true,
    extrapolate: false,
    onEvent: function () { /* skip */ }
  });
  client.yourIds = [0];
  const players = [
    { name: 'P0', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-1', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  const settings = { count: 2, showPersonality: false, players };
  const state = LTS.game.createGame(settings);
  const staticPlayers = state.players.map(function (p) {
    return { id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman };
  });
  hub.host.send(conn.peerId, { type: 'init', version: '0.0.0', players: staticPlayers, yourIds: [0], showPersonality: false });
  hub.pump();
  check(client.inited === true, '(d) inited===true');

  const frameBefore = client.view.frame;
  const cycleBefore = client.cycle;
  const rejectedMsgsBefore = client.rejectedMsgs;

  // 不正メッセージを直接クライアント宛てに送信
  const invalid = [
    null,
    { type: 'bogus' },
    { type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true,
      players: Array.from({ length: 7 }, function (_, i) { return { id: i, path: [], spinCells: [], color: '#000', colorIdx: i }; }), events: [] },
    { type: 'sync', cycle: 1.5, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [], events: [] }
  ];
  for (let i = 0; i < invalid.length; i++) {
    hub.host.send(conn.peerId, invalid[i]);
    hub.pump();
  }
  check(client.rejectedMsgs === rejectedMsgsBefore + invalid.length, '(d) 不正メッセージ ' + invalid.length + ' 件で rejectedMsgs 増 (rejectedMsgs=' + client.rejectedMsgs + ')');
  check(client.view.frame === frameBefore, '(d) 不正メッセージ後も view.frame 不変 (frame=' + client.view.frame + ')');
  check(client.cycle === cycleBefore, '(d) 不正メッセージ後も cycle 不変 (cycle=' + client.cycle + ')');

  // 正常運用: 短い試合で rejectedMsgs === 0
  const hub2 = LTS.transport.createLoopbackHub();
  const conn2 = hub2.connect();
  const client2 = LTS.client.create({ transport: conn2.transport, sendAck: true, extrapolate: false });
  client2.yourIds = [0];
  let hClock = 0;
  const host2 = LTS.host.create({
    transport: hub2.host,
    settings,
    peers: [{ peerId: conn2.peerId, yourIds: [0], syncEveryFrame: false, ackRequired: true }],
    now: function () { return hClock; }
  });
  hub2.host.send(conn2.peerId, { type: 'init', version: '0.0.0', players: host2.state.players.map(function (p) { return { id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman }; }), yourIds: [0], showPersonality: false });
  hub2.pump();
  let frames = 0;
  while (!host2.state.ended && frames < 500) {
    host2.tick();
    hub2.pump();
    client2.tick();
    hub2.pump();
    hClock += 33;
    frames++;
  }
  check(client2.rejectedMsgs === 0, '(d) 正常運用 rejectedMsgs===0 (rejectedMsgs=' + client2.rejectedMsgs + ')');
}
// ===== (e) 不正な players 要素を持つ sync のクライアント拒絶 =====
function runInvalidPlayersTest() {
  const hub = LTS.transport.createLoopbackHub();
  const conn = hub.connect();
  const client = LTS.client.create({
    transport: conn.transport,
    sendAck: true,
    extrapolate: false,
    onEvent: function () { /* skip */ }
  });
  client.yourIds = [0];
  const players = [
    { name: 'P0', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-1', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  const settings = { count: 2, showPersonality: false, players };
  const state = LTS.game.createGame(settings);
  const staticPlayers = state.players.map(function (p) {
    return { id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman };
  });
  hub.host.send(conn.peerId, { type: 'init', version: '0.0.0', players: staticPlayers, yourIds: [0], showPersonality: false });
  hub.pump();
  check(client.inited === true, '(e) inited===true');

  // 通常 sync を数回適用して view を初期状態でなくする（path などが非空になることをガード）
  let appliedCount = 0;
  for (let ti = 0; ti < 30 && !state.ended && appliedCount < 3; ti++) {
    const beginOk = LTS.game.beginFrame(state);
    if (beginOk) {
      LTS.game.advance(state, LTS.driver.collectCommands(state));
      state.events.length = 0;
    }
    const acks = client.ackLens();
    const syncMsg = {
      type: 'sync', cycle: state.cycle, frame: state.frame, playFrame: state.playFrame,
      countFrame: state.countFrame, phase: state.phase, ended: state.ended,
      winnerId: null, full: false,
      players: LTS.snapshot.makePlayers(state, acks), events: []
    };
    hub.host.send(conn.peerId, syncMsg);
    hub.pump();
    client.tick();
    hub.pump();
    if (client.syncApplied > appliedCount) {
      appliedCount = client.syncApplied;
    }
  }
  check(appliedCount > 0, '(e) 通常 sync が適用済み (appliedCount=' + appliedCount + ')');
  const viewJsonBefore = JSON.stringify(client.view);
  const hasPath = client.view.players.some(function (vp) { return vp.path.length > 0; });
  check(hasPath, '(e) view.path が非空（初期状態ではない）');

  const rejectedBefore = client.rejectedMsgs;

  // 不正な players 要素（players[0] が null）を持つ sync を送信
  const badSync = {
    type: 'sync', cycle: state.cycle, frame: state.frame, playFrame: state.playFrame,
    countFrame: state.countFrame, phase: state.phase, ended: state.ended,
    winnerId: null, full: false,
    players: [null, { id: 1, x: 0, y: 0, dir: 0, state: 'ride', spinCX: null, spinCY: null, spinMoved: 0, spinDist: 0, spinStartFrame: null, expl: null, fadeT: -1, personality: null, kimagureSub: null, pathFrom: 0, pathAdd: [], spinCellsFrom: 0, spinCellsAdd: [] }],
    events: []
  };
  hub.host.send(conn.peerId, badSync);
  hub.pump();
  client.tick();
  hub.pump();

  // (a) rejectedMsgs が +1
  check(client.rejectedMsgs === rejectedBefore + 1, '(e) 不正 players で rejectedMsgs +1 (rejectedMsgs=' + client.rejectedMsgs + ')');
  // (b) view JSON が変更されていない
  check(JSON.stringify(client.view) === viewJsonBefore, '(e) 不正 players 後も view JSON 不変');
  // syncApplied は不正 sync でも +1 される（applyPlayers 前にインクリメントされるため）
  const syncAppliedAfterBad = client.syncApplied;

  // (c) 直後の正常な sync は通常どおり適用される（syncApplied が +1 される）
  const acks2 = client.ackLens();
  const goodSync = {
    type: 'sync', cycle: state.cycle, frame: state.frame, playFrame: state.playFrame,
    countFrame: state.countFrame, phase: state.phase, ended: state.ended,
    winnerId: null, full: false,
    players: LTS.snapshot.makePlayers(state, acks2), events: []
  };
  hub.host.send(conn.peerId, goodSync);
  hub.pump();
  client.tick();
  hub.pump();
  check(client.syncApplied === syncAppliedAfterBad + 1, '(e) 正常 sync 後 syncApplied 増 (syncApplied=' + client.syncApplied + ' afterBad=' + syncAppliedAfterBad + ')');
}

// 全テストを実行
runLens();
runResyncRecovery();
runResyncCountdown();
runSyncApplied();
runStall();
runStallEnded(1);
runValidation();
runInvalidPlayersTest();

console.log('検証項目数=' + checks + ' 違反=' + violations);
console.log(violations === 0 ? '✔ クライアントOK' : '✘ 違反あり');
process.exit(violations === 0 ? 0 : 1);
