// tools/check-faults.js — 障害注入テスト
// 使い方: node tools/check-faults.js
'use strict';
const path = require('path');
const netsim = require('./netsim');

netsim.loadLTS();

let violations = 0, checks = 0;
function check(cond, msg) {
  checks++;
  if (!cond) { if (violations < 30) console.log('✘ ' + msg); violations++; }
}

const COUNTS = [2, 4];
const SEEDS = [1, 2, 3];
const GUESTS = 2;
const MAX_NET_FRAMES = 30 * 60 * 20;

function pickResult(r) {
  return { frame: r.frame, ended: r.ended, winner: r.winner, personalities: r.personalities, crashes: r.crashes };
}

function runCase(name, count, seed, faultScript, hubSeed, expectWaitOrStall, syncEveryFrame, ackRequired, syncMode, graceCycles) {
  let stalledObserved = 0;
  const wrappedFaultScript = function(netFrame, hub, ctx) {
    if (faultScript) faultScript(netFrame, hub, ctx);
    for (let gi = 0; gi < ctx.clients.length; gi++) {
      if (ctx.clients[gi].stalled) stalledObserved++;
    }
  };
  const raw = netsim.runRaw(count, seed);
  const net = netsim.runNetMatch({
    count, seed, guests: GUESTS,
    syncMode: syncMode || 'strict',
    hubSeed: hubSeed !== undefined ? hubSeed : 1,
    faultScript: wrappedFaultScript,
    maxNetFrames: MAX_NET_FRAMES,
    syncEveryFrame: syncEveryFrame !== undefined ? syncEveryFrame : false,
    ackRequired: ackRequired !== undefined ? ackRequired : true,
    graceCycles: graceCycles
  });
  check(JSON.stringify(pickResult(net)) === JSON.stringify(pickResult(raw)), name + ' result 一致 count=' + count + ' seed=' + seed);
  check(net.timedOut === false, name + ' timedOut===false count=' + count + ' seed=' + seed);
  check(net.stats.syncOkAccepted > 0, name + ' syncOkAccepted>0 count=' + count + ' seed=' + seed + ' accepted=' + net.stats.syncOkAccepted);
  check(net.stats.syncOkRejected === 0, name + ' syncOkRejected===0 count=' + count + ' seed=' + seed);
  if (expectWaitOrStall === 'none') {
    check(net.waitFrames === 0, name + ' waitFrames===0 (障害なし) count=' + count + ' seed=' + seed + ' waitFrames=' + net.waitFrames);
  } else if (expectWaitOrStall === 'wait') {
    check(net.waitFrames > 0, name + ' waitFrames>0 (必須) count=' + count + ' seed=' + seed + ' waitFrames=' + net.waitFrames);
  } else if (expectWaitOrStall === 'waitOrStall') {
    const hasWaitOrStall = net.waitFrames > 0 || stalledObserved > 0;
    check(hasWaitOrStall, name + ' waitFrames>0 または stalledObserved>0 count=' + count + ' seed=' + seed + ' waitFrames=' + net.waitFrames + ' stalledObserved=' + stalledObserved);
  }
  return { raw, net, stalledObserved };
}

let totalGames = 0;
let totalWaitFrames = 0;
let caseWaitFrames = {};

function addCaseWait(name, r) {
  if (!caseWaitFrames[name]) caseWaitFrames[name] = 0;
  caseWaitFrames[name] += r.net.waitFrames;
}

// ---------- (A) 障害なし ----------
console.log('=== (A) 障害なし ===');
for (const count of COUNTS) {
  for (const seed of SEEDS) {
    const r = runCase('(A)', count, seed, null, undefined, 'none');
    totalGames++;
    totalWaitFrames += r.net.waitFrames;
    addCaseWait('(A)', r);
  }
}
console.log('(A) 試合数=' + (COUNTS.length * SEEDS.length) + ' waitFrames合計=' + caseWaitFrames['(A)']);

// ---------- (B1) 一定遅延 down ----------
console.log('=== (B1) 一定遅延 down ===');
for (const count of COUNTS) {
  for (const seed of SEEDS) {
    const r = runCase('(B1)', count, seed, function(netFrame, hub, ctx) {
      if (netFrame === 0) hub.setFault('all', 'down', { delayFrames: 2 });
    }, undefined, 'waitOrStall');
    totalGames++;
    totalWaitFrames += r.net.waitFrames;
    addCaseWait('(B1)', r);
  }
}
console.log('(B1) 試合数=' + (COUNTS.length * SEEDS.length) + ' waitFrames合計=' + caseWaitFrames['(B1)']);

// ---------- (B2) 一定遅延 up ----------
console.log('=== (B2) 一定遅延 up ===');
for (const count of COUNTS) {
  for (const seed of SEEDS) {
    const r = runCase('(B2)', count, seed, function(netFrame, hub, ctx) {
      if (netFrame === 0) hub.setFault('all', 'up', { delayFrames: 3 });
    }, undefined, 'wait');
    totalGames++;
    totalWaitFrames += r.net.waitFrames;
    addCaseWait('(B2)', r);
  }
}
console.log('(B2) 試合数=' + (COUNTS.length * SEEDS.length) + ' waitFrames合計=' + caseWaitFrames['(B2)']);

// ---------- (B3) 往復遅延 ----------
console.log('=== (B3) 往復遅延 ===');
for (const count of COUNTS) {
  for (const seed of SEEDS) {
    const r = runCase('(B3)', count, seed, function(netFrame, hub, ctx) {
      if (netFrame === 0) hub.setFault('all', 'both', { delayFrames: 2 });
    }, undefined, 'wait');
    totalGames++;
    totalWaitFrames += r.net.waitFrames;
    addCaseWait('(B3)', r);
  }
}
console.log('(B3) 試合数=' + (COUNTS.length * SEEDS.length) + ' waitFrames合計=' + caseWaitFrames['(B3)']);

// ---------- (B4) ジッタ (hubSeed を 1,2,3 の3通り) ----------
console.log('=== (B4) ジッタ ===');
for (const count of COUNTS) {
  for (const seed of SEEDS) {
    for (let hs = 1; hs <= 3; hs++) {
      const r = runCase('(B4)', count, seed, function(netFrame, hub, ctx) {
        if (netFrame === 0) hub.setFault('all', 'both', { delayFrames: 1, jitterFrames: 3 });
      }, hs, 'wait');
      totalGames++;
      totalWaitFrames += r.net.waitFrames;
      addCaseWait('(B4)', r);
    }
  }
}
console.log('(B4) 試合数=' + (COUNTS.length * SEEDS.length * 3) + ' waitFrames合計=' + caseWaitFrames['(B4)']);

// ---------- (B5) ピア1だけ遅延 ----------
console.log('=== (B5) ピア1だけ遅延 ===');
for (const count of COUNTS) {
  for (const seed of SEEDS) {
    const r = runCase('(B5)', count, seed, function(netFrame, hub, ctx) {
      if (netFrame === 0) hub.setFault(1, 'both', { delayFrames: 4 });
    }, undefined, 'wait');
    totalGames++;
    totalWaitFrames += r.net.waitFrames;
    addCaseWait('(B5)', r);
  }
}
console.log('(B5) 試合数=' + (COUNTS.length * SEEDS.length) + ' waitFrames合計=' + caseWaitFrames['(B5)']);

// ---------- (B6) バースト stall ----------
console.log('=== (B6) バースト stall ===');
for (const count of COUNTS) {
  for (const seed of SEEDS) {
    const r = runCase('(B6)', count, seed, function(netFrame, hub, ctx) {
      if (netFrame === 90) hub.stall(1, 'up', 45);
      if (netFrame === 300) hub.stall(2, 'down', 50);
    }, undefined, 'wait');
    totalGames++;
    totalWaitFrames += r.net.waitFrames;
    addCaseWait('(B6)', r);
  }
}
console.log('(B6) 試合数=' + (COUNTS.length * SEEDS.length) + ' waitFrames合計=' + caseWaitFrames['(B6)']);

// ---------- (C) sync 欠落 ----------
console.log('=== (C) sync 欠落 ===');
var caseCLostTotal = 0;
var caseCCompared = 0;
// (4') ended 後の guestViews 比較は削除。ended の sync 欠落は 4-5b で解決するため、
// ここでは試合中の sync 適用タイミングで view と project の一致を検証する。
for (const count of COUNTS) {
  for (const seed of SEEDS) {
    for (let hs = 1; hs <= 2; hs++) {
      // ゲストごとの前回 syncApplied を保持し、増えた瞬間に試合中比較を行う
      var prevSyncApplied = [0, 0];
      var inGameCompared = 0;
      var inGameSkipped = 0;
      var inGameMismatched = 0;
      var r = runCase('(C)', count, seed, function(netFrame, hub, ctx) {
        if (netFrame === 0) hub.setFault('all', 'down', { dropRate: 0.10 });
        // (4') 試合中の復元比較: syncApplied が増えたゲストについて比較
        for (var gi = 0; gi < GUESTS; gi++) {
          var cli = ctx.clients[gi];
          if (cli.syncApplied > prevSyncApplied[gi]) {
            prevSyncApplied[gi] = cli.syncApplied;
            // client.view.frame === host.state.frame のときだけ比較
            if (cli.view.frame === ctx.host.state.frame) {
              inGameCompared++;
              for (var pi = 0; pi < ctx.host.state.players.length; pi++) {
                var proj = LTS.snapshot.project(ctx.host.state.players[pi]);
                var vp = cli.view.players[pi];
                if (vp) {
                  if (JSON.stringify(vp) !== JSON.stringify(proj)) {
                    inGameMismatched++;
                    console.log('    (C) 不一致 count=' + count + ' seed=' + seed + ' hubSeed=' + hs + ' frame=' + netFrame + ' guest=' + gi + ' player=' + pi);
                  }
                }
              }
            } else {
              inGameSkipped++;
            }
          }
        }
      }, hs, undefined, false, true, 'grace', 4);
      totalGames++;
      totalWaitFrames += r.net.waitFrames;
      addCaseWait('(C)', r);

      // (1) raw と結果一致 / timedOut===false
      check(JSON.stringify(pickResult(r.net)) === JSON.stringify(pickResult(r.raw)), '(C) result 一致 count=' + count + ' seed=' + seed + ' hubSeed=' + hs);
      check(r.net.timedOut === false, '(C) timedOut===false count=' + count + ' seed=' + seed + ' hubSeed=' + hs);

      // (2) 欠落が効いた: syncSent - syncApplied[gi] >= 1 となるゲストが少なくとも1つ
      var lossFound = false;
      for (var gi = 0; gi < GUESTS; gi++) {
        if (r.net.stats.syncSent - r.net.syncApplied[gi] >= 1) lossFound = true;
      }
      check(lossFound, '(C) 欠落が効いた (syncSent - syncApplied >= 1) count=' + count + ' seed=' + seed + ' hubSeed=' + hs);

      // (3) needResyncEver 全ゲスト false
      var allFalse = true;
      for (var gi = 0; gi < GUESTS; gi++) {
        if (r.net.needResyncEver[gi]) { allFalse = false; break; }
      }
      check(allFalse, '(C) needResyncEver 全ゲスト false count=' + count + ' seed=' + seed + ' hubSeed=' + hs);

      // (4') 試合中の復元比較
      check(inGameCompared >= 20, '(C) 試合中比較件数 >= 20 count=' + count + ' seed=' + seed + ' hubSeed=' + hs + ' compared=' + inGameCompared + ' skipped=' + inGameSkipped);
      check(inGameMismatched === 0, '(C) 試合中 guestViews と project 不一致なし count=' + count + ' seed=' + seed + ' hubSeed=' + hs + ' mismatched=' + inGameMismatched);
      caseCCompared += inGameCompared;
      console.log('    (C) count=' + count + ' seed=' + seed + ' hubSeed=' + hs + ' compared=' + inGameCompared + ' skipped=' + inGameSkipped + ' mismatched=' + inGameMismatched);

      // (5) syncOkRejected===0
      check(r.net.stats.syncOkRejected === 0, '(C) syncOkRejected===0 count=' + count + ' seed=' + seed + ' hubSeed=' + hs);

      // 欠落件数の合計を出力
      var totalLoss = 0;
      for (var gi = 0; gi < GUESTS; gi++) {
        totalLoss += r.net.stats.syncSent - r.net.syncApplied[gi];
      }
      caseCLostTotal += totalLoss;

      // (6) waitFrames と timedOut を console に出す
      console.log('    (C) count=' + count + ' seed=' + seed + ' hubSeed=' + hs + ' waitFrames=' + r.net.waitFrames + ' timedOut=' + r.net.timedOut + ' cycle=' + r.net.hostState.cycle + ' loss=' + totalLoss);
      if (r.net.timedOut) {
        check(false, '(C) timedOut 構成 count=' + count + ' seed=' + seed + ' hubSeed=' + hs + ' 欠落件数=' + totalLoss + ' 最終 cycle=' + r.net.hostState.cycle);
      }
    }
  }
}
console.log('(C) 試合数=' + (COUNTS.length * SEEDS.length * 2) + ' 欠落件数合計=' + caseCLostTotal + ' 比較件数=' + caseCCompared);

// ---------- (C2) strict版回帰テスト（再送/holdで永久待機が解消するか）----------
console.log('=== (C2) strict版回帰テスト ===');
for (const count of COUNTS) {
  for (const seed of SEEDS) {
    var dropSetFrame = null;
    var r = netsim.runNetMatch({
      count, seed, guests: GUESTS,
      syncMode: 'strict', hubSeed: 1,
      maxNetFrames: MAX_NET_FRAMES,
      syncEveryFrame: false, ackRequired: true,
      peerYourIds: [[1], [2]],
      onHostSend: function (peerId, msg) {
        // hold/resend の観測（stats と併用）
      },
      faultScript: function (netFrame, hub, ctx) {
        if (dropSetFrame === null && netFrame === 0) {
          hub.setFault(1, 'down', { dropRate: 0.10 });
          dropSetFrame = netFrame;
        }
      }
    });
    var raw = netsim.runRaw(count, seed);
    check(JSON.stringify(pickResult(r)) === JSON.stringify(pickResult(raw)), '(C2) result 一致 count=' + count + ' seed=' + seed);
    check(r.timedOut === false, '(C2) timedOut===false count=' + count + ' seed=' + seed);
    check(r.stats.resendSent >= 1, '(C2) resendSent>=1 count=' + count + ' seed=' + seed + ' resendSent=' + r.stats.resendSent);
    check(r.waitFrames > 0, '(C2) waitFrames>0 count=' + count + ' seed=' + seed + ' waitFrames=' + r.waitFrames);
    console.log('    (C2) count=' + count + ' seed=' + seed + ' waitFrames=' + r.waitFrames + ' holdSent=' + r.stats.holdSent + ' resendSent=' + r.stats.resendSent + ' kicks=' + r.stats.kicks + ' timedOut=' + r.timedOut + ' ended=' + r.hostState.ended);
  }
}

// ---------- (D) キック ----------
console.log('=== (D) キック ===');

// (D1) ゲスト1だけ up 方向を完全停止: playFrame>90 初回で hub.setFault(1,'up',{dropRate:1})
for (const seed of SEEDS) {
  var dropSetFrame = null;
  var kickNetFrame = null;
  var lastAckCycle = null;
  var lastAckNetFrame = null;
  var waitFramesAtKick = null;
  var prevKicks = 0;
  var onKickCalls = [];
  var syncAppliedAtKick = 0;
  var r = netsim.runNetMatch({
    count: 3, seed: seed, guests: GUESTS,
    syncMode: 'strict', hubSeed: 1,
    maxNetFrames: MAX_NET_FRAMES,
    syncEveryFrame: false, ackRequired: true,
    peerYourIds: [[1], [2]],
    onKick: function (peerId, ids) {
      onKickCalls.push({ peerId: peerId, ids: ids.slice() });
    },
    faultScript: function (netFrame, hub, ctx) {
      if (dropSetFrame === null && ctx.host.state.playFrame > 90) {
        hub.setFault(1, 'up', { dropRate: 1 });
        dropSetFrame = netFrame;
      }
      // 最後の ack 受理フレームを基準にする: peerAckCycle(1) が変化した netFrame を記録し、
      // 変化しなくなった後は最後の値を保持する（＝ kick 判定の基準となる最終 ack フレーム）。
      var ac = ctx.host.peerAckCycle(1);
      if (lastAckCycle === null || ac !== lastAckCycle) {
        lastAckCycle = ac;
        lastAckNetFrame = netFrame;
      }
      if (kickNetFrame === null && ctx.host.stats.kicks > prevKicks) {
        kickNetFrame = netFrame;
        syncAppliedAtKick = ctx.clients[0].syncApplied;
        waitFramesAtKick = ctx.host.stats.waitFrames;  // キック前の waitFrames
      }
      prevKicks = ctx.host.stats.kicks;
    }
  });
  var kickDiff = (lastAckNetFrame !== null && kickNetFrame !== null) ? kickNetFrame - lastAckNetFrame : null;
  check(onKickCalls.length === 1, '(D1) onKick が1回呼ばれる count=3 seed=' + seed + ' called=' + onKickCalls.length);
  check(onKickCalls.length === 1 && onKickCalls[0].peerId === 1, '(D1) onKick peerId===1 count=3 seed=' + seed);
  check(onKickCalls.length === 1 && JSON.stringify(onKickCalls[0].ids) === JSON.stringify([1]), '(D1) onKick ids===yourIds [1] count=3 seed=' + seed);
  check(r.stats.kicks === 1, '(D1) stats.kicks===1 count=3 seed=' + seed + ' kicks=' + r.stats.kicks);
  check(r.timedOut === false, '(D1) timedOut===false count=3 seed=' + seed);
  check(r.hostState.ended === true, '(D1) hostState.ended===true count=3 seed=' + seed);
  check(r.hostState.players[1].kicked === true, '(D1) hostState.players[1].kicked===true count=3 seed=' + seed);
  check(waitFramesAtKick !== null && waitFramesAtKick > 0, '(D1) キック前 waitFrames>0 (ゲスト1欠落で待機) count=3 seed=' + seed + ' waitFrames=' + waitFramesAtKick);
  // 最後の ack 受理フレーム(lastAckNetFrame)を基準に、kick までの netFrame 差を 60..70 で check する。
  // kick 判定は tickCount - lastAckTick === KICK_SEC*FPS(60) で、成立しない場合は緩めず値を報告して止まる。
  check(kickDiff !== null && kickDiff >= 60 && kickDiff <= 70, '(D1) キックまで netFrame 差 60..70(count 60tick 以上) count=3 seed=' + seed + ' diff=' + kickDiff + ' lastAck=' + lastAckNetFrame + ' kick=' + kickNetFrame);
  check((r.syncApplied[0] - syncAppliedAtKick) <= 1, '(D1) キック後ゲスト1 sync 増加は ended の1件まで count=3 seed=' + seed + ' diff=' + (r.syncApplied[0] - syncAppliedAtKick));
  console.log('    (D1) count=3 seed=' + seed + ' kicks=' + r.stats.kicks + ' waitFrames=' + waitFramesAtKick + ' kickDiff=' + kickDiff + ' lastAck=' + lastAckNetFrame + ' kick=' + kickNetFrame + ' syncApplied=' + JSON.stringify(r.syncApplied) + ' ended=' + r.hostState.ended + ' aborted=' + r.hostState.aborted);
}

// (D2) 2人戦で唯一のゲストを黙らせる: ホストのキックにより残り非キックが1人以下 → ended/aborted
{
  var onKickCalls = [];
  var r = netsim.runNetMatch({
    count: 2, seed: 1, guests: 1,
    syncMode: 'strict', hubSeed: 1,
    maxNetFrames: MAX_NET_FRAMES,
    syncEveryFrame: false, ackRequired: true,
    peerYourIds: [[1]],
    onKick: function (peerId, ids) {
      onKickCalls.push({ peerId: peerId, ids: ids.slice() });
    },
    faultScript: function (netFrame, hub, ctx) {
      if (netFrame === 0) hub.setFault(1, 'up', { dropRate: 1 });
    }
  });
  check(onKickCalls.length === 1, '(D2) onKick が1回呼ばれる called=' + onKickCalls.length);
  check(onKickCalls.length === 1 && onKickCalls[0].peerId === 1, '(D2) onKick peerId===1');
  check(r.stats.kicks === 1, '(D2) stats.kicks===1 kicks=' + r.stats.kicks);
  check(r.timedOut === false, '(D2) timedOut===false');
  check(r.hostState.ended === true, '(D2) hostState.ended===true');
  check(r.hostState.aborted === true, '(D2) hostState.aborted===true');
  check(r.hostState.winner === null, '(D2) winner===null');
  console.log('    (D2) count=2 kicks=' + r.stats.kicks + ' ended=' + r.hostState.ended + ' aborted=' + r.hostState.aborted + ' winner=' + r.hostState.winner);
}

// (D3) 健全な構成(A と同じ、欠落なし)では kicks===0
for (const seed of SEEDS) {
  var onKickCalls = [];
  var r = netsim.runNetMatch({
    count: 3, seed: seed, guests: GUESTS,
    syncMode: 'strict', hubSeed: 1,
    maxNetFrames: MAX_NET_FRAMES,
    syncEveryFrame: false, ackRequired: true,
    peerYourIds: [[1], [2]],
    onKick: function (peerId, ids) {
      onKickCalls.push({ peerId: peerId, ids: ids.slice() });
    }
  });
  var raw = netsim.runRaw(3, seed);
  check(r.stats.kicks === 0, '(D3) kicks===0 count=3 seed=' + seed + ' kicks=' + r.stats.kicks);
  check(onKickCalls.length === 0, '(D3) onKick 未呼び出し count=3 seed=' + seed + ' called=' + onKickCalls.length);
  check(r.timedOut === false, '(D3) timedOut===false count=3 seed=' + seed);
  check(JSON.stringify(pickResult(r)) === JSON.stringify(pickResult(raw)), '(D3) result 一致 count=3 seed=' + seed);
  console.log('    (D3) count=3 seed=' + seed + ' kicks=' + r.stats.kicks + ' ended=' + r.hostState.ended + ' frame=' + r.frame);
}

// ---------- (E) 他ゲスト保護: ゲスト1のupを40frame停止、待機中にゲスト2へholdが届く -----------
console.log('=== (E) 他ゲスト保護 ===');
for (const seed of SEEDS) {
  var dropSetFrame = null;
  var holdByPeer = {};
  var r = netsim.runNetMatch({
    count: 3, seed: seed, guests: 2,
    syncMode: 'strict', hubSeed: 1,
    maxNetFrames: MAX_NET_FRAMES,
    syncEveryFrame: false, ackRequired: true,
    peerYourIds: [[1], [2]],
    onHostSend: function (peerId, msg) {
      if (msg.type === 'hold') { holdByPeer[peerId] = (holdByPeer[peerId] || 0) + 1; }
    },
    faultScript: function (netFrame, hub, ctx) {
      if (dropSetFrame === null && ctx.host.state.playFrame > 90) {
        hub.stall(1, 'up', 40);  // ゲスト1のupを40frame停止（playing中に発動して待機を誘発）
        dropSetFrame = netFrame;
      }
    }
  });
  var raw = netsim.runRaw(3, seed);
  var p1hold = holdByPeer[1] || 0;
  var p2hold = holdByPeer[2] || 0;
  check(JSON.stringify(pickResult(r)) === JSON.stringify(pickResult(raw)), '(E) result 一致 seed=' + seed);
  check(r.stats.kicks === 0, '(E) kicks===0 seed=' + seed + ' kicks=' + r.stats.kicks);
  check(p1hold === 0, '(E) peer1宛てhold===0 (遅れた本人にはholdを送らない) seed=' + seed + ' p1hold=' + p1hold);
  check(p2hold >= 1, '(E) peer2宛てhold>=1 (健全ゲストへholdを送る) seed=' + seed + ' p2hold=' + p2hold);
  console.log('    (E) seed=' + seed + ' p1hold=' + p1hold + ' p2hold=' + p2hold + ' waitFrames=' + r.waitFrames + ' kicks=' + r.stats.kicks + ' ended=' + r.hostState.ended);
}

// ---------- (F) キック後keepAlive: kickedピアへ1秒おきにkeepAlive、ended後も送る ----------
console.log('=== (F) キック後keepAlive ===');
for (const seed of SEEDS) {
  var dropSetFrame = null;
  var keepAliveByPeer = {};
  var kaAtEnd = null;
  var r = netsim.runNetMatch({
    count: 3, seed: seed, guests: 2,
    syncMode: 'strict', hubSeed: 1,
    maxNetFrames: MAX_NET_FRAMES,
    syncEveryFrame: false, ackRequired: true,
    peerYourIds: [[1], [2]],
    endedLoops: 130,
    onHostSend: function (peerId, msg) {
      if (msg.type === 'keepAlive') { keepAliveByPeer[peerId] = (keepAliveByPeer[peerId] || 0) + 1; }
    },
    faultScript: function (netFrame, hub, ctx) {
      if (dropSetFrame === null && ctx.host.state.playFrame > 90) {
        hub.setFault(1, 'up', { dropRate: 1 });
        dropSetFrame = netFrame;
      }
      if (ctx.host.state.ended && kaAtEnd === null) {
        kaAtEnd = keepAliveByPeer[1] || 0;
      }
    }
  });
  var p1ka = keepAliveByPeer[1] || 0;
  var p2ka = keepAliveByPeer[2] || 0;
  check(r.stats.kicks === 1, '(F) kicks===1 seed=' + seed + ' kicks=' + r.stats.kicks);
  check(r.hostState.ended === true, '(F) hostState.ended===true seed=' + seed);
  check(p1ka >= 1, '(F) peer1宛てkeepAlive>=1 (キック後endedまでに送信) seed=' + seed + ' p1ka=' + p1ka);
  check(p2ka === 0, '(F) peer2宛てkeepAlive===0 seed=' + seed + ' p2ka=' + p2ka);
  check(p1ka > kaAtEnd, '(F) peer1宛てkeepAlive が ended 後も送信される (kaAtEnd=' + kaAtEnd + ' < p1ka=' + p1ka + ') seed=' + seed);
  check(r.stats.keepAliveSent >= 1, '(F) keepAliveSent>=1 seed=' + seed + ' keepAliveSent=' + r.stats.keepAliveSent);
  console.log('    (F) seed=' + seed + ' p1ka=' + p1ka + ' p2ka=' + p2ka + ' keepAliveSent=' + r.stats.keepAliveSent + ' kicks=' + r.stats.kicks + ' ended=' + r.hostState.ended);
}

// 最終判定
if (checks === 0) {
  check(false, '検証が1件も行われなかった');
}
console.log('総試合数=' + totalGames);
console.log('waitFrames 合計=' + totalWaitFrames);
console.log('検証項目数=' + checks + ' 違反=' + violations);
console.log(violations === 0 ? '✔ 障害注入OK' : '✘ 違反あり');
process.exit(violations === 0 ? 0 : 1);