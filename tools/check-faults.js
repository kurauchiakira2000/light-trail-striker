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

function runCase(name, count, seed, faultScript, hubSeed, expectWaitOrStall) {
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
    syncMode: 'strict',
    hubSeed: hubSeed !== undefined ? hubSeed : 1,
    faultScript: wrappedFaultScript,
    maxNetFrames: MAX_NET_FRAMES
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

// 最終判定
if (checks === 0) {
  check(false, '検証が1件も行われなかった');
}
console.log('総試合数=' + totalGames);
console.log('waitFrames 合計=' + totalWaitFrames);
console.log('検証項目数=' + checks + ' 違反=' + violations);
console.log(violations === 0 ? '✔ 障害注入OK' : '✘ 違反あり');
process.exit(violations === 0 ? 0 : 1);