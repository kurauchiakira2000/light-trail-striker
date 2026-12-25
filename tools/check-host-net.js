// tools/check-host-net.js — 使い方: node tools/check-host-net.js
// 段階5-5a: host の RTT 計測と sync.pings を検証（ローカル Session は挙動不変）
// 変更対象は src/host.ts のみ。client.ts / session.ts / main.ts / index.html は触らない。
'use strict';
const netsim = require('./netsim');
netsim.loadLTS();
const { mulberry32 } = netsim;

// 検証カウンタ。違反は先頭20件まで表示する。
let violations = 0;
let checks = 0;
function check(cond, msg) {
  checks++;
  if (!cond) {
    if (violations < 20) {
      console.log('✘ ' + msg);
    }
    violations++;
  }
}

// ---- 共通セットアップ ----
// guest 側の client は作らず、conn.transport.send で手動の syncOk を送る（'syncOk' は {type:'syncOk', cycle, input:0}）。
// host の now は clk={v:0} を参照するクロージャ（Date.now 不使用）。
function createEnv(peerSpecs, opts) {
  opts = opts || {};
  // 乱数は netsim の mulberry32（固定seed）。LTS.rng はテストの setSource 経由のみ。
  LTS.rng.setSource(mulberry32(opts.seed !== undefined ? opts.seed : 1));
  var count = opts.count !== undefined ? opts.count : 2;
  var players = [];
  for (var i = 0; i < count; i++) {
    players.push({ name: 'CPU-' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
  }
  var settings = { count: count, showPersonality: false, players: players };
  var hub = LTS.transport.createLoopbackHub();
  var clk = { v: 0 };
  var conns = [];
  var peers = [];
  for (var pi = 0; pi < peerSpecs.length; pi++) {
    var spec = peerSpecs[pi];
    var conn = hub.connect();
    conns.push(conn);
    peers.push({
      peerId: conn.peerId,
      yourIds: spec.yourIds ? spec.yourIds.slice() : [],
      syncEveryFrame: spec.syncEveryFrame !== undefined ? spec.syncEveryFrame : false,
      ackRequired: spec.ackRequired !== undefined ? spec.ackRequired : true,
      remoteControl: spec.remoteControl !== undefined ? spec.remoteControl : false
    });
  }
  var host = LTS.host.create({
    transport: hub.host,
    settings: settings,
    peers: peers,
    syncMode: opts.syncMode !== undefined ? opts.syncMode : 'grace',
    graceCycles: opts.graceCycles !== undefined ? opts.graceCycles : 100,
    now: function () { return clk.v; },
    onInRoom: opts.onInRoom,
    onKick: opts.onKick
  });
  hub.pump();  // init を届ける
  // カウントダウン（約90frame）を playing になるまで回す（clk は動かさない。playing 開始時に lastAckTick が初期化されるため ack 無しは kick 対象外）
  var safety = 0;
  while (host.state.phase !== 'playing' && safety < 500) {
    host.tick();
    hub.pump();
    safety++;
  }
  return { hub: hub, clk: clk, conns: conns, host: host, state: host.state };
}

// host.tick() を host.stats.syncSent が増える（＝新しい cycle の sync が送られる）まで繰り返し（clk は動かさない。最大5回）。
// その時点の cycle を cyc とし、clk.v += delta して手動の syncOk を送って pump する。
function nextSample(env, delta, ci) {
  if (ci === undefined) ci = 0;
  var before = env.host.stats.syncSent;
  var tried = 0;
  while (env.host.stats.syncSent === before && tried < 5) {
    env.host.tick();
    env.hub.pump();
    tried++;
  }
  var cyc = env.state.cycle;
  env.clk.v += delta;
  env.conns[ci].transport.send({ type: 'syncOk', cycle: cyc, input: 0 });
  env.hub.pump();
}

// ============================================================
// (A) 厳密な RTT 値
// ============================================================
{
  var aChecks = 0;
  function aCheck(cond, msg) { check(cond, msg); aChecks++; }
  var env = createEnv([{ yourIds: [1] }], { count: 2, seed: 101 });
  nextSample(env, 300);   // sample = 300 - 0 = 300（SYNC_ACK_FRAME=1 で補正0ms）
  aCheck(env.host.pings()[1] === 300, '(A) pings[1] === 300（300 - 0 を丸め）');
  aCheck(env.host.pings()[0] === -1, '(A) pings[0] === -1（ホスト自身・owner なし）');
  aCheck(env.host.stats.pingSamples === 1, '(A) pingSamples === 1');
  nextSample(env, 100);   // sample = 100、移動平均 200
  aCheck(env.host.pings()[1] === 200, '(A) 2サンプル目 pings[1] === 200');
  aCheck(env.host.stats.pingSamples === 2, '(A) pingSamples === 2');
}

// ============================================================
// (B) 重複 ack（同じ cycle の二重計上防止）
// ============================================================
{
  var bChecks = 0;
  function bCheck(cond, msg) { check(cond, msg); bChecks++; }
  var env = createEnv([{ yourIds: [1] }], { count: 2, seed: 102 });
  nextSample(env, 300);
  var pingSamplesBefore = env.host.stats.pingSamples;
  var syncOkAcceptedBefore = env.host.stats.syncOkAccepted;
  var cyc = env.state.cycle;
  env.conns[0].transport.send({ type: 'syncOk', cycle: cyc, input: 0 });
  env.hub.pump();
  bCheck(env.host.stats.pingSamples === pingSamplesBefore, '(B) 重複 ack で pingSamples 不変');
  bCheck(env.host.stats.syncOkAccepted > syncOkAcceptedBefore, '(B) 重複 ack で syncOkAccepted 増加');
}

// ============================================================
// (C) 補正のクランプ
// ============================================================
{
  var cChecks = 0;
  function cCheck(cond, msg) { check(cond, msg); cChecks++; }
  var env = createEnv([{ yourIds: [1] }], { count: 2, seed: 103 });
  nextSample(env, 50);    // 50 - 0 = 50（SYNC_ACK_FRAME=1 で補正0ms、クランクされない）
  cCheck(env.host.pings()[1] === 50, '(C) pings[1] === 50（50 - 0 = 50）');
  cCheck(env.host.stats.pingSamples === 1, '(C) pingSamples === 1');
}

// ============================================================
// (D) 移動平均の窓(10)
// ============================================================
{
  var dChecks = 0;
  function dCheck(cond, msg) { check(cond, msg); dChecks++; }
  var env = createEnv([{ yourIds: [1] }], { count: 2, seed: 104 });
  nextSample(env, 10000);
  nextSample(env, 10000);
  var i;
  for (i = 0; i < 9; i++) { nextSample(env, 167); }  // 合計11サンプル
  dCheck(env.host.pings()[1] > 100, '(D) 11サンプル目 pings[1] > 100');
  nextSample(env, 167);   // 合計12サンプル（全サンプル167、補正0ms）
  dCheck(env.host.pings()[1] === 167, '(D) 12サンプル目 pings[1] === 167');
  dCheck(env.host.stats.pingSamples === 12, '(D) pingSamples === 12');
}

// ============================================================
// (E) -1/-2 と所有（playerId 添字）
// ============================================================
{
  var eChecks = 0;
  function eCheck(cond, msg) { check(cond, msg); eChecks++; }
  var env = createEnv([{ yourIds: [1] }, { yourIds: [2] }], { count: 3, seed: 105 });
  eCheck(JSON.stringify(env.host.pings()) === JSON.stringify([-1, -2, -2]), '(E) 測定前 pings === [-1,-2,-2]');
  nextSample(env, 300, 0);  // ピア1 (yourIds [1]) だけ ack
  var p1 = env.host.pings();
  eCheck(p1[0] === -1, '(E) ピア1 ack 後 pings[0] === -1');
  eCheck(p1[2] === -2, '(E) ピア1 ack 後 pings[2] === -2');
  eCheck(p1[1] >= 0, '(E) ピア1 ack 後 pings[1] >= 0');
  nextSample(env, 300, 1);  // ピア2 (yourIds [2]) も ack
  var p2 = env.host.pings();
  eCheck(p2[0] === -1, '(E) 両方 ack 後 pings[0] === -1');
  eCheck(p2[1] >= 0 && p2[2] >= 0, '(E) 両方 ack 後 pings[1],pings[2] >= 0');
}

// ============================================================
// (F) 無応答（PING_NO_RESPONSE_MS = 1000ms で -2）
// ============================================================
{
  var fChecks = 0;
  function fCheck(cond, msg) { check(cond, msg); fChecks++; }
  var env = createEnv([{ yourIds: [1] }], { count: 2, seed: 106 });
  nextSample(env, 300);   // 1サンプル、lastRttAt = 300
  fCheck(env.host.pings()[1] >= 0, '(F) 1サンプル後 pings[1] >= 0');
  env.clk.v += 999;       // 1299ms、diff=999 < 1000
  fCheck(env.host.pings()[1] >= 0, '(F) +999ms 後 pings[1] >= 0');
  env.clk.v += 1;         // 1300ms、diff=1000 >= 1000 → -2
  fCheck(env.host.pings()[1] === -2, '(F) 1000ms 経過で pings[1] === -2');
  // 次の通常 sync が送られたとき、その sync の pings[1] === -2
  var captured = [];
  var origSend = env.hub.host.send;
  env.hub.host.send = function (peerId, msg) {
    captured.push({ peerId: peerId, msg: msg });
    return origSend.call(env.hub.host, peerId, msg);
  };
  var syncSentBefore = env.host.stats.syncSent;
  var tried = 0;
  while (env.host.stats.syncSent === syncSentBefore && tried < 5) {
    env.host.tick();
    env.hub.pump();
    tried++;
  }
  env.hub.host.send = origSend;
  var syncMsgs = captured.filter(function (c) { return c.msg.type === 'sync'; });
  fCheck(syncMsgs.length > 0, '(F) 通常 sync が1件以上送信された');
  var lastSync = syncMsgs[syncMsgs.length - 1].msg;
  fCheck(Array.isArray(lastSync.pings) && lastSync.pings[1] === -2, '(F) 送信 sync の pings[1] === -2');
}

// ============================================================
// (G) 拒否された ack は RTT に計上しない
// ============================================================
{
  var gChecks = 0;
  function gCheck(cond, msg) { check(cond, msg); gChecks++; }
  var env = createEnv([{ yourIds: [1] }], { count: 2, seed: 107 });
  nextSample(env, 300);
  var before = env.host.stats.pingSamples;
  var cyc = env.state.cycle;
  env.conns[0].transport.send({ type: 'syncOk', cycle: cyc + 1000, input: 0 });
  env.hub.pump();
  gCheck(env.host.stats.pingSamples === before, '(G) 不正 cycle の syncOk で pingSamples 不変');
  env.conns[0].transport.send({ type: 'syncOk', cycle: cyc, input: 5 });
  env.hub.pump();
  gCheck(env.host.stats.pingSamples === before, '(G) input:5 の syncOk で pingSamples 不変');
}

// ============================================================
// (H) ackRequired:false のピアには pings を付けない
// ============================================================
{
  var hChecks = 0;
  function hCheck(cond, msg) { check(cond, msg); hChecks++; }
  var env = createEnv([
    { yourIds: [0], ackRequired: false, syncEveryFrame: true, remoteControl: false },
    { yourIds: [1], ackRequired: true, syncEveryFrame: false, remoteControl: false }
  ], { count: 2, seed: 108 });
  var sent = [];
  var origSend = env.hub.host.send;
  env.hub.host.send = function (peerId, msg) {
    sent.push({ peerId: peerId, msg: msg });
    return origSend.call(env.hub.host, peerId, msg);
  };
  var ticks = 0;
  while (ticks < 8) {
    env.host.tick();
    env.hub.pump();
    ticks++;
  }
  env.hub.host.send = origSend;
  var peer1Id = env.conns[0].peerId;
  var peer2Id = env.conns[1].peerId;
  var peer1Syncs = sent.filter(function (c) { return c.peerId === peer1Id && c.msg.type === 'sync'; });
  var peer2Syncs = sent.filter(function (c) { return c.peerId === peer2Id && c.msg.type === 'sync'; });
  hCheck(peer1Syncs.length > 0, '(H) peer1(ackRequired:false) 宛 sync が1件以上');
  hCheck(peer1Syncs.every(function (c) { return !('pings' in c.msg); }), '(H) peer1 宛 sync に pings キーなし');
  hCheck(peer2Syncs.length > 0, '(H) peer2(ackRequired:true) 宛 sync が1件以上');
  hCheck(peer2Syncs.every(function (c) {
    var p = c.msg.pings;
    return Array.isArray(p) && p.length === 2 && p.every(function (v) { return typeof v === 'number' && isFinite(v) && Math.floor(v) === v; });
  }), '(H) peer2 宛 sync の pings は整数配列 length=2');
  hCheck(peer2Syncs.every(function (c) {
    var bytes = JSON.stringify(c.msg).length;
    return LTS.validate.checkDown(c.msg, bytes).ok;
  }), '(H) peer2 宛 sync は checkDown（pings 検証）を通る');
}

// ============================================================
// (I) 待機中の再送 sync には pings を付けない
// ============================================================
{
  var iChecks = 0;
  function iCheck(cond, msg) { check(cond, msg); iChecks++; }
  var env = createEnv([{ yourIds: [1] }], { count: 2, seed: 109, syncMode: 'strict', graceCycles: 1 });
  var sent = [];
  var sendIndex = 0;
  var origSend = env.hub.host.send;
  env.hub.host.send = function (peerId, msg) {
    if (msg.type === 'sync') {
      sent.push({ msg: msg, index: sendIndex++ });
    }
    return origSend.call(env.hub.host, peerId, msg);
  };
  var resendBefore = env.host.stats.resendSent;
  var ticks = 0;
  var resendTriggerIndex = -1;
  while (env.host.stats.resendSent === resendBefore && ticks < 60) {
    var indexBefore = sendIndex;
    env.host.tick();
    env.hub.pump();
    ticks++;
    if (resendTriggerIndex < 0 && env.host.stats.resendSent > resendBefore) {
      // この tick で resend が初めて増えた。この tick で送られた sync が再送 sync（send は resendSent++ の直前）
      resendTriggerIndex = indexBefore;
    }
  }
  env.hub.host.send = origSend;
  iCheck(env.host.stats.resendSent >= 1, '(I) resendSent >= 1');
  iCheck(resendTriggerIndex >= 0, '(I) 再送が発生した tick が検出された');
  var resendSyncs = sent.filter(function (c) { return c.index >= resendTriggerIndex; });
  iCheck(resendSyncs.length > 0, '(I) 待機中再送 sync が1件以上');
  iCheck(resendSyncs.every(function (c) { return !('pings' in c.msg); }), '(I) 再送 sync に pings キーなし');
}


// ============================================================
// (J) 実試合での整合（runRaw と runNetMatch の一致、pings 範囲）
// ============================================================
{
  var jChecks = 0;
  function jCheck(cond, msg) { check(cond, msg); jChecks++; }
  function pickResult(r) {
    return { frame: r.frame, ended: r.ended, winner: r.winner, personalities: r.personalities, crashes: r.crashes };
  }
  var raw = netsim.runRaw(3, 1);
  var jPings = [];
  var onHostSend = function (peerId, msg) {
    if (msg.type === 'sync' && Array.isArray(msg.pings)) {
      for (var pi = 0; pi < msg.pings.length; pi++) {
        var v = msg.pings[pi];
        if (typeof v === 'number' && v >= 0) {
          jPings.push({ peerId: peerId, value: v });
        }
      }
    }
  };
  // (1) 障害なし
  var net1 = netsim.runNetMatch({ count: 3, seed: 1, guests: 2, peerYourIds: [[1], [2]], syncMode: 'strict', onHostSend: onHostSend });
  jCheck(JSON.stringify(pickResult(net1)) === JSON.stringify(pickResult(raw)), '(J-1) 結果一致（障害なし）');
  jCheck(net1.timedOut === false, '(J-1) timedOut === false（障害なし）');
  jCheck(net1.host.stats.pingSamples > 0, '(J-1) pingSamples > 0（障害なし）');
  var nonNeg1 = jPings.filter(function (p) { return p.value >= 0; });
  jCheck(nonNeg1.length > 0, '(J-1) 非負 pings が1件以上');
  jCheck(nonNeg1.every(function (p) { return p.value <= 100; }), '(J-1) 全非負 pings <= 100');
  // (2) faultScript で netFrame===0 に delayFrames:2（up/down 両方）
  jPings.length = 0;
  var net2 = netsim.runNetMatch({ count: 3, seed: 1, guests: 2, peerYourIds: [[1], [2]], syncMode: 'strict', onHostSend: onHostSend,
    faultScript: function (netFrame, hub) {
      if (netFrame === 0) { hub.setFault('all', 'both', { delayFrames: 2 }); }
    }
  });
  jCheck(JSON.stringify(pickResult(net2)) === JSON.stringify(pickResult(raw)), '(J-2) 結果一致（遅延）');
  jCheck(net2.timedOut === false, '(J-2) timedOut === false（遅延）');
  jCheck(net2.host.stats.pingSamples > 0, '(J-2) pingSamples > 0（遅延）');
  var nonNeg2 = jPings.filter(function (p) { return p.value >= 0; });
  jCheck(nonNeg2.length > 0, '(J-2) 非負 pings が1件以上');
  var sum = 0;
  for (var k = 0; k < nonNeg2.length; k++) { sum += nonNeg2[k].value; }
  var avg2 = sum / nonNeg2.length;
  var vals = nonNeg2.map(function (p) { return p.value; });
  var min2 = Math.min.apply(null, vals);
  var max2 = Math.max.apply(null, vals);
  if (avg2 < 90 || avg2 > 200) {
    console.log('(J-2) 範囲外(実測): avg=' + avg2 + ' min=' + min2 + ' max=' + max2 + ' n=' + nonNeg2.length);
  }
  jCheck(avg2 >= 90 && avg2 <= 200, '(J-2) 非負 pings 平均 90〜200');
}

// ============================================================
// (K) inRoom 通知（段階5-11g-1b：host.ts）
// ============================================================
{
  var kChecks = 0;
  function kCheck(cond, msg) { check(cond, msg); kChecks++; }

  // K-1: 受理済みゲストから {type:'inRoom'} で onInRoom が 1 回、その peerId で呼ばれる。
  // stats.rejectedMsgs は増えない。onKick は呼ばれない。
  (function () {
    var onInRoomCalls = [];
    var onKickCalls = [];
    var env = createEnv([{ yourIds: [1] }], {
      count: 2, seed: 201,
      onInRoom: function (pid) { onInRoomCalls.push(pid); },
      onKick: function (pid, ids) { onKickCalls.push(pid); }
    });
    var peerId = env.conns[0].peerId;
    var rejectedBefore = env.host.stats.rejectedMsgs;

    env.conns[0].transport.send({ type: 'inRoom' });
    env.hub.pump();

    kCheck(onInRoomCalls.length === 1, 'K-1 onInRoom 1 回呼ばれる (実際=' + onInRoomCalls.length + '回)');
    kCheck(onInRoomCalls[0] === peerId, 'K-1 onInRoom の引数が peerId (実際=' + onInRoomCalls[0] + ')');
    kCheck(env.host.stats.rejectedMsgs === rejectedBefore, 'K-1 rejectedMsgs 増えない');
    kCheck(onKickCalls.length === 0, 'K-1 onKick 呼ばれない');
  })();

  // K-2: 同じメッセージを 3 回送ると、3 回呼ばれる（重複排除は上位の責務）。
  (function () {
    var onInRoomCalls = [];
    var env = createEnv([{ yourIds: [1] }], {
      count: 2, seed: 202,
      onInRoom: function (pid) { onInRoomCalls.push(pid); }
    });
    var peerId = env.conns[0].peerId;

    env.conns[0].transport.send({ type: 'inRoom' });
    env.conns[0].transport.send({ type: 'inRoom' });
    env.conns[0].transport.send({ type: 'inRoom' });
    env.hub.pump();

    kCheck(onInRoomCalls.length === 3, 'K-2 3回送信で3回呼ばれる (実際=' + onInRoomCalls.length + '回)');
    kCheck(onInRoomCalls.every(function (pid) { return pid === peerId; }), 'K-2 全て同じ peerId');
  })();

  // K-3: 未知の peerId からの inRoom では呼ばれない（peer 特定で無視される）。
  // 到達の証明として、まず bogus メッセージで rejectedMsgs が 1 増えることを確認する。
  (function () {
    var onInRoomCalls = [];
    var env = createEnv([{ yourIds: [1] }], {
      count: 2, seed: 203,
      onInRoom: function (pid) { onInRoomCalls.push(pid); }
    });

    // 追加接続（host.create の opts.peers に含まれない peerId）
    var extra = env.hub.connect();

    // bogus メッセージ：ホストのハンドラまで届き、validate で拒否される
    var rejectedBefore = env.host.stats.rejectedMsgs;
    extra.transport.send({ type: 'bogus' });
    env.hub.pump();
    kCheck(env.host.stats.rejectedMsgs === rejectedBefore + 1, 'K-3 bogus は拒否され rejectedMsgs が 1 増える (実際=' + env.host.stats.rejectedMsgs + ')');

    // inRoom：有効な型だが未知 peer なので拒否ではなく peer 特定で無視（onInRoom 未呼出し、rejectedMsgs 不変）
    extra.transport.send({ type: 'inRoom' });
    env.hub.pump();
    kCheck(onInRoomCalls.length === 0, 'K-3 未知 peerId からの inRoom では呼ばれない');
    kCheck(env.host.stats.rejectedMsgs === rejectedBefore + 1, 'K-3 inRoom は拒否されず rejectedMsgs は増えない (実際=' + env.host.stats.rejectedMsgs + ')');

    // 比較：登録済みゲストから inRoom を送ると onInRoom が 1 回呼ばれる（同じ env で未知/既知を区別）
    var guestRejectedBefore = env.host.stats.rejectedMsgs;
    env.conns[0].transport.send({ type: 'inRoom' });
    env.hub.pump();
    kCheck(onInRoomCalls.length === 1, 'K-3 登録済みゲストからの inRoom で onInRoom 1 回 (実際=' + onInRoomCalls.length + '回)');
    kCheck(onInRoomCalls[0] === env.conns[0].peerId, 'K-3 onInRoom の引数がゲスト peerId (実際=' + onInRoomCalls[0] + ')');
    kCheck(env.host.stats.rejectedMsgs === guestRejectedBefore, 'K-3 ゲスト inRoom は拒否されず rejectedMsgs 不変 (実際=' + env.host.stats.rejectedMsgs + ')');
  })();

  // K-4: onInRoom が例外を投げても、その後の syncOk が従来どおり受理される(syncOkAccepted が増える)。
  (function () {
    var onInRoomCalls = [];
    var env = createEnv([{ yourIds: [1] }], {
      count: 2, seed: 204,
      onInRoom: function (pid) { onInRoomCalls.push(pid); throw new Error('boom'); }
    });
    var peerId = env.conns[0].peerId;
    var syncOkAcceptedBefore = env.host.stats.syncOkAccepted;

    env.conns[0].transport.send({ type: 'inRoom' });
    env.hub.pump();

    kCheck(onInRoomCalls.length === 1, 'K-4 onInRoom 1 回呼ばれる (例外投げる)');

    var cyc = env.state.cycle;
    env.conns[0].transport.send({ type: 'syncOk', cycle: cyc, input: 0 });
    env.hub.pump();

    kCheck(env.host.stats.syncOkAccepted === syncOkAcceptedBefore + 1, 'K-4 例外後も syncOk 受理される (syncOkAccepted 増加)');
  })();

  // K-5: onInRoom を渡さない場合に、inRoom を送っても例外にならず、rejectedMsgs が増えない。
  (function () {
    var env = createEnv([{ yourIds: [1] }], { count: 2, seed: 205 });
    var rejectedBefore = env.host.stats.rejectedMsgs;

    env.conns[0].transport.send({ type: 'inRoom' });
    env.hub.pump();

    kCheck(env.host.stats.rejectedMsgs === rejectedBefore, 'K-5 onInRoom なしでも rejectedMsgs 増えない');
  })();
}

// ============================================================
// (L) 開始時キック(kickedAtStart)
// ============================================================
{
  var lChecks = 0;
  function lCheck(cond, msg) { check(cond, msg); lChecks++; }

  function lMakeSettings() {
    var players = [];
    for (var i = 0; i < 3; i++) {
      players.push({ name: 'CPU-' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
    }
    return { count: 3, showPersonality: false, players: players };
  }

  // L-1: count=3、ゲスト2人([1],[2])のうち1人(peer 0)を kickedAtStart:true にして host を作る
  (function () {
    LTS.rng.setSource(mulberry32(301));
    var settings = lMakeSettings();
    var hub = LTS.transport.createLoopbackHub();
    var clk = { v: 0 };
    var conns = [];
    var peers = [];
    var specs = [ { yourIds: [1], kickedAtStart: true }, { yourIds: [2] } ];
    for (var pi = 0; pi < specs.length; pi++) {
      var spec = specs[pi];
      var conn = hub.connect();
      conns.push(conn);
      peers.push({
        peerId: conn.peerId,
        yourIds: spec.yourIds.slice(),
        syncEveryFrame: false,
        ackRequired: true,
        remoteControl: false,
        kickedAtStart: spec.kickedAtStart === true
      });
    }
    var onKickCalls = [];
    var inits = [];
    var syncKickedPlaying = 0;
    var syncOtherPlaying = 0;
    var kickEventsToOther = 0;
    var host;
    var origSend = hub.host.send;
    hub.host.send = function (peerId, msg) {
      if (msg.type === 'init') { inits.push(peerId); }
      else if (msg.type === 'sync' && host) {
        if (host.state.phase === 'playing' && msg.ended !== true) {
          if (peerId === conns[0].peerId) { syncKickedPlaying++; }
          else if (peerId === conns[1].peerId) {
            syncOtherPlaying++;
            for (var ei = 0; ei < msg.events.length; ei++) {
              var ev = msg.events[ei];
              if (ev.type === 'kick' && ev.id === 1) { kickEventsToOther++; }
            }
          }
        }
        if (peerId === conns[1].peerId) {
          for (var ei = 0; ei < msg.events.length; ei++) {
            var ev = msg.events[ei];
            if (ev.type === 'kick' && ev.id === 1) { kickEventsToOther++; }
          }
        }
      }
      return origSend.call(hub.host, peerId, msg);
    };
    host = LTS.host.create({
      transport: hub.host,
      settings: settings,
      peers: peers,
      syncMode: 'grace',
      graceCycles: 100,
      now: function () { return clk.v; },
      onKick: function (pid, ids) { onKickCalls.push({ peerId: pid, ids: ids.slice() }); }
    });
    hub.pump();
    // ラッパーは観測窓（playing 中の 40 tick）まで維持する

    lCheck(host.stats.kicks === 1, 'L-1 host.stats.kicks===1 (実際=' + host.stats.kicks + ')');
    lCheck(onKickCalls.length === 1, 'L-1 onKick 1 回 (実際=' + onKickCalls.length + '回)');
    lCheck(onKickCalls.length === 1 && onKickCalls[0].peerId === conns[0].peerId && JSON.stringify(onKickCalls[0].ids) === JSON.stringify([1]), 'L-1 onKick(peerId, [1]) (実際=' + JSON.stringify(onKickCalls) + ')');
    lCheck(host.state.players[1].kicked === true, 'L-1 players[1].kicked===true');
    lCheck(host.state.players[2].kicked !== true, 'L-1 players[2].kicked!==true');
    lCheck(host.state.ended === false, 'L-1 ended===false (実際=' + host.state.ended + ')');

    // init は両ゲストに届く
    var initPeerIds = [];
    for (var k = 0; k < inits.length; k++) { initPeerIds.push(inits[k]); }
    initPeerIds.sort(function (a, b) { return a - b; });
    var expectPeerIds = [conns[0].peerId, conns[1].peerId].sort(function (a, b) { return a - b; });
    lCheck(inits.length === 2, 'L-1 init 2件 (実際=' + inits.length + '件)');
    lCheck(JSON.stringify(initPeerIds) === JSON.stringify(expectPeerIds), 'L-1 init 送信先=両ゲスト (実際=' + JSON.stringify(initPeerIds) + ')');

    // playing になるまで進める
    var safety = 0;
    while (host.state.phase !== 'playing' && safety < 500) { host.tick(); hub.pump(); safety++; }
    lCheck(host.state.phase === 'playing', 'L-1 phase===playing (実際=' + host.state.phase + ')');

    // さらに 40 tick 進め、playing 中の非終了 sync 配送を観測（KICK_SEC*FPS=60 未満なので通常キックは発生しない）
    var t = 0;
    while (t < 40 && !host.state.ended) { host.tick(); hub.pump(); t++; }

    lCheck(syncKickedPlaying === 0, 'L-1 playing 中 kickedAtStart ピアへ sync 届かず (件数=' + syncKickedPlaying + ')');
    lCheck(syncOtherPlaying > 0, 'L-1 playing 中他ゲストへ sync 届く (件数=' + syncOtherPlaying + ')');
    lCheck(kickEventsToOther > 0, 'L-1 他ゲスト sync に kick イベント(id:1) (件数=' + kickEventsToOther + ')');
    lCheck(host.state.frame > 0, 'L-1 試合が進行する (frame=' + host.state.frame + ')');
  })();
  // L-2: count=2、ゲスト1人([1]) を kickedAtStart:true → 生存者1人で aborted 終了
  (function () {
    LTS.rng.setSource(mulberry32(302));
    var settings = { count: 2, showPersonality: false, players: [
      { name: 'CPU-1', colorIdx: 0, control: 'arrows', isHuman: false },
      { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
    ] };
    var hub = LTS.transport.createLoopbackHub();
    var clk = { v: 0 };
    var conn = hub.connect();
    var onKickCalls = [];
    var inits = 0;
    var origSend = hub.host.send;
    hub.host.send = function (peerId, msg) {
      if (msg.type === 'init') inits++;
      return origSend.call(hub.host, peerId, msg);
    };
    var host = LTS.host.create({
      transport: hub.host,
      settings: settings,
      peers: [{ peerId: conn.peerId, yourIds: [1], syncEveryFrame: false, ackRequired: true, remoteControl: false, kickedAtStart: true }],
      syncMode: 'grace',
      graceCycles: 100,
      now: function () { return clk.v; },
      onKick: function (pid, ids) { onKickCalls.push({ peerId: pid, ids: ids.slice() }); }
    });
    hub.pump();
    hub.host.send = origSend;

    lCheck(host.state.ended === true, 'L-2 ended===true (実際=' + host.state.ended + ')');
    lCheck(host.state.aborted === true, 'L-2 aborted===true (実際=' + host.state.aborted + ')');
    lCheck(host.state.winner === null, 'L-2 winner===null');
    lCheck(host.state.players[1].kicked === true, 'L-2 players[1].kicked===true');
    lCheck(host.stats.kicks === 1, 'L-2 host.stats.kicks===1 (実際=' + host.stats.kicks + ')');
    lCheck(onKickCalls.length === 1 && onKickCalls[0].peerId === conn.peerId && JSON.stringify(onKickCalls[0].ids) === JSON.stringify([1]), 'L-2 onKick(peerId, [1]) (実際=' + JSON.stringify(onKickCalls) + ')');
    lCheck(inits === 1, 'L-2 init がゲストに届く (件数=' + inits + ')');
  })();
  // L-3: kickedAtStart 未指定は従来どおり（kickPlayer も onKick も呼ばれない）
  (function () {
    LTS.rng.setSource(mulberry32(303));
    var settings = lMakeSettings();
    var hub = LTS.transport.createLoopbackHub();
    var clk = { v: 0 };
    var conns = [];
    var peers = [];
    for (var pi = 0; pi < 2; pi++) {
      var conn = hub.connect();
      conns.push(conn);
      peers.push({ peerId: conn.peerId, yourIds: [pi + 1], syncEveryFrame: false, ackRequired: true, remoteControl: false });
    }
    var onKickCalls = [];
    var host = LTS.host.create({
      transport: hub.host,
      settings: settings,
      peers: peers,
      syncMode: 'grace',
      graceCycles: 100,
      now: function () { return clk.v; },
      onKick: function (pid, ids) { onKickCalls.push({ peerId: pid, ids: ids.slice() }); }
    });
    hub.pump();
    var t = 0;
    while (t < 30 && !host.state.ended) { host.tick(); hub.pump(); t++; }

    lCheck(host.stats.kicks === 0, 'L-3 host.stats.kicks===0 (実際=' + host.stats.kicks + ')');
    lCheck(onKickCalls.length === 0, 'L-3 onKick 未呼出 (実際=' + onKickCalls.length + '回)');
    lCheck(host.state.players[1].kicked !== true, 'L-3 players[1].kicked!==true');
    lCheck(host.state.players[2].kicked !== true, 'L-3 players[2].kicked!==true');
  })();
  // L-4: 開始時キック → 生存ゲストの client に kick イベント(id:1) が1件届く
  (function () {
    var l4Checks = 0;
    function l4Check(cond, msg) { check(cond, msg); l4Checks++; }

    LTS.rng.setSource(mulberry32(304));
    var settings = lMakeSettings();
    var hub = LTS.transport.createLoopbackHub();
    var clk = { v: 0 };
    var conns = [];
    var peers = [];
    var specs = [ { yourIds: [1], kickedAtStart: true }, { yourIds: [2] } ];
    for (var pi = 0; pi < specs.length; pi++) {
      var spec = specs[pi];
      var conn = hub.connect();
      conns.push(conn);
      peers.push({
        peerId: conn.peerId,
        yourIds: spec.yourIds.slice(),
        syncEveryFrame: false,
        ackRequired: true,
        remoteControl: false,
        kickedAtStart: spec.kickedAtStart === true
      });
    }
    var kickEvents = [];
    var client = LTS.client.create({
      transport: conns[1].transport,
      sendAck: true,
      extrapolate: false,
      onEvent: function (ev, frame) {
        if (ev.type === 'kick') { kickEvents.push({ id: ev.id, frame: frame }); }
      }
    });
    client.yourIds = [2];
    var host = LTS.host.create({
      transport: hub.host,
      settings: settings,
      peers: peers,
      syncMode: 'grace',
      graceCycles: 100,
      now: function () { return clk.v; }
    });
    hub.pump();  // init を届ける（client も init を受け取る）

    // playing になるまで進める
    var safety = 0;
    while (host.state.phase !== 'playing' && safety < 500) { host.tick(); hub.pump(); safety++; }
    l4Check(host.state.phase === 'playing', 'L-4 phase===playing (実際=' + host.state.phase + ')');

    // さらに 40 tick 進める（playing 中の非終了 sync 配送を観測）
    var t = 0;
    while (t < 40 && !host.state.ended) { host.tick(); hub.pump(); t++; }

    l4Check(kickEvents.length === 1, 'L-4 生存ゲスト client に kick イベント 1件 (実際=' + kickEvents.length + '件)');
    l4Check(kickEvents.length === 1 && kickEvents[0].id === 1, 'L-4 kick イベント id===1 (実際=' + JSON.stringify(kickEvents) + ')');

    l4Check(l4Checks > 0, 'L-4 開始時キック(客側イベント) グループ 空振り防止');
  })();

  lCheck(lChecks > 0, 'L 開始時キック グループ 空振り防止');
}
// ============================================================
// 結果出力（最後の2行）
// ============================================================
console.log('検証項目数=' + checks + ' 違反=' + violations);
if (violations === 0) {
  console.log('✔ ホスト通信OK');
  process.exit(0);
} else {
  console.log('✘ 違反あり');
  process.exit(1);
}
