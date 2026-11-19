// tools/measure-sync-size.js — sync / full sync / init のメッセージサイズ実測（段階5-0）
// src/* / js/* / index.html は変更しない。tools/ のみ。
// 使い方: node tools/measure-sync-size.js   (console に結果を出すだけ、ファイルへは書き出さない)
// 既定の tools/check-host-equiv.js の makeHostWithGuest 相当の構成を参考にする。
'use strict';
const path = require('path');
const OUT_DIR = path.join(__dirname, '..', 'js');
const FILES = ['config.js', 'rules.js', 'rng.js', 'ai.js', 'game.js', 'driver.js', 'protocol.js', 'snapshot.js', 'transport.js', 'extrapolate.js', 'netutil.js', 'validate.js', 'client.js', 'host.js'];

// ブラウザ環境の最小限の代用(ソースは `window.LTS = window.LTS || {}` で始まるため)
globalThis.window = globalThis;
globalThis.LTS = {};
for (var i = 0; i < FILES.length; i++) require(path.join(OUT_DIR, FILES[i]));

// シード付き乱数 (mulberry32) — check-host-equiv.js / headless.js と同じ実装
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MAX_FRAMES = 30 * 60 * 10;   // 1試合のフレーム上限(タイムアウト扱い)
const COUNTS = [2, 4, 6];
const SEEDS = 10;                  // seed 1..10
const MAX_MSG_BYTES_DOWN = LTS.config.MAX_MSG_BYTES_DOWN;  // 262144

var violations = 0;
function check(cond, msg) {
  if (!cond) { console.log('✘ ' + msg); violations++; }
}

function avg(arr) {
  if (arr.length === 0) return 0;
  var s = 0;
  for (var i = 0; i < arr.length; i++) s += arr[i];
  return s / arr.length;
}
function maxArr(arr) {
  if (arr.length === 0) return 0;
  var m = arr[0];
  for (var i = 1; i < arr.length; i++) if (arr[i] > m) m = arr[i];
  return m;
}
function percentile(sorted, p) {
  var n = sorted.length;
  if (n === 0) return 0;
  var idx = Math.min(n - 1, Math.ceil(n * p) - 1);
  return sorted[idx];
}

function newPlayers(count) {
  var players = [];
  for (var i = 0; i < count; i++) players.push({ name: 'CPU-' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
  return players;
}

function staticPlayersOf(state) {
  var out = [];
  for (var i = 0; i < state.players.length; i++) {
    var p = state.players[i];
    out.push({ id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman });
  }
  return out;
}

// ---------- 1試合を実行し、sync/init のサイズを記録 ----------
function runMatch(count, seed) {
  // 乱数は count と seed の組ごとに設定。時計は偽時計のみ。Date.now は使わない。
  LTS.rng.setSource(mulberry32(seed * 100 + count));
  var players = newPlayers(count);
  var settings = { count: count, showPersonality: false, players: players };
  var hub = LTS.transport.createLoopbackHub();
  var conn = hub.connect(); // peerId 1

  var normalSyncs = []; // { length, full, playFrame, ended } (全syncレコード)
  var inits = [];       // init の JSON 長
  var triggers = [];    // resync を送信した時の playFrame (順序保持)

  // hub.host.send を呼び出し時参照でラップし、sync / init の長さと full・playFrame・ended を記録
  var origHostSend = hub.host.send;
  hub.host.send = function (peerId, msg) {
    if (msg.type === 'sync') {
      normalSyncs.push({ length: JSON.stringify(msg).length, full: !!msg.full, playFrame: msg.playFrame, ended: !!msg.ended });
    } else if (msg.type === 'init') {
      inits.push(JSON.stringify(msg).length);
    }
    return origHostSend.call(hub.host, peerId, msg);
  };

  var client = LTS.client.create({
    transport: conn.transport,
    sendAck: true,
    extrapolate: false,
    onEvent: function () { /* スキップ */ }
  });
  client.yourIds = [0];

  var clock = 0;
  var host = LTS.host.create({
    transport: hub.host,
    settings: settings,
    peers: [{ peerId: 1, yourIds: [0], syncEveryFrame: false, ackRequired: true, remoteControl: false }],
    now: function () { return clock; }
  });
  // host.create 内でピアへ init が1件送信される(ラップ済みのためここで記録される)

  hub.pump();

  var prevPlayFrame = -1;
  var fadeResyncSent = false;

  var frames = 0;
  while (!host.state.ended && frames < MAX_FRAMES) {
    var pf = host.state.playFrame;

    // playFrame が 150 の倍数に達するたび (前フレームと異なる) resync を送る
    if (pf >= 150 && pf % 150 === 0 && pf !== prevPlayFrame) {
      conn.transport.send({ type: 'resync' });
      hub.pump();
      triggers.push(pf);
    }

    // どれかのプレイヤーが fade に入った時点で resync を送る (ended の直前、1試合1回)
    if (!fadeResyncSent) {
      var fadeNow = false;
      for (var i = 0; i < host.state.players.length; i++) {
        if (host.state.players[i].state === 'fade') { fadeNow = true; break; }
      }
      if (fadeNow) {
        conn.transport.send({ type: 'resync' });
        hub.pump();
        triggers.push(pf);
        fadeResyncSent = true;
      }
    }
    prevPlayFrame = pf;

    // 1フレームの進め方
    host.tick();
    clock += 33;
    hub.pump();
    client.tick();
    hub.pump();
    frames++;
  }

  // トリガーごとに、その後にホストが送る最初の full:true sync の長さを記録
  var fullLengths = [];
  var si = 0;
  for (var ti = 0; ti < triggers.length; ti++) {
    while (si < normalSyncs.length && !normalSyncs[si].full) si++;
    if (si < normalSyncs.length) {
      fullLengths.push(normalSyncs[si].length);
      si++;
    }
  }

  return {
    count: count, seed: seed,
    ended: host.state.ended,
    frames: host.state.frame,
    normalSyncs: normalSyncs,
    fullLengths: fullLengths,
    inits: inits,
    clientRejectedMsgs: client.rejectedMsgs
  };
}

// ---------- 合成の最悪値（参考） ----------
function makeSyntheticSnap(id, pathAddCount) {
  var pathAdd = [];
  for (var j = 0; j < pathAddCount; j++) pathAdd.push({ x: 210, y: 210 }); // 2桁〜3桁整数
  return {
    id: id, x: 105, y: 105, dir: 0, state: 'ride',
    spinCX: null, spinCY: null, spinMoved: 0, spinDist: 0, spinStartFrame: null,
    expl: null, fadeT: -1,
    personality: '標準型', kimagureSub: null,
    pathFrom: 0, pathAdd: pathAdd,
    spinCellsFrom: -1, spinCellsAdd: []
  };
}

function syntheticLengths() {
  var counts = [500, 1000, 2000, 4900];
  var results = [];
  for (var c = 0; c < counts.length; c++) {
    var n = counts[c];
    var players = [];
    for (var i = 0; i < 6; i++) players.push(makeSyntheticSnap(i, n));
    var syncMsg = {
      type: 'sync', cycle: 1, frame: 500, playFrame: 500, countFrame: 0,
      phase: 'playing', ended: false, winnerId: null, full: true,
      players: players, events: []
    };
    results.push({ n: n, len: JSON.stringify(syncMsg).length });
  }
  return results;
}
// ---------- メイン ----------
function main() {
  var allResults = [];
  for (var c = 0; c < COUNTS.length; c++) {
    for (var s = 1; s <= SEEDS; s++) {
      allResults.push(runMatch(COUNTS[c], s));
    }
  }

  var allNormal = [], allFull = [], allInits = [], allFrames = [];
  var perCount = {};
  for (var c = 0; c < COUNTS.length; c++) {
    var count = COUNTS[c];
    var rs = allResults.filter(function (r) { return r.count === count; });
    var normal = [], full = [];
    for (var i = 0; i < rs.length; i++) {
      for (var j = 0; j < rs[i].normalSyncs.length; j++) {
        var rec = rs[i].normalSyncs[j];
        if (rec.full) full.push(rec.length);
        else normal.push(rec.length);
      }
      allInits.push.apply(allInits, rs[i].inits);
      allFrames.push(rs[i].frames);
    }
    allNormal.push.apply(allNormal, normal);
    allFull.push.apply(allFull, full);

    var normalSorted = normal.slice().sort(function (a, b) { return a - b; });
    var fullSorted = full.slice().sort(function (a, b) { return a - b; });
    var matchMax = maxArr(normal.concat(full));
    for (var i = 0; i < rs.length; i++) {
      for (var j = 0; j < rs[i].inits.length; j++) if (rs[i].inits[j] > matchMax) matchMax = rs[i].inits[j];
    }

    perCount[count] = {
      normal: normal, full: full,
      inits: rs.map(function (r) { return r.inits; }).reduce(function (a, b) { return a.concat(b); }, []),
      frames: rs.map(function (r) { return r.frames; }), maxLen: matchMax
    };

    console.log('--- count=' + count + ' (seed=1..' + SEEDS + ') ---');
    console.log('通常 sync:  件数=' + normal.length + ' 平均=' + avg(normal).toFixed(1) + ' 最大=' + maxArr(normal) + ' p99=' + percentile(normalSorted, 0.99));
    console.log('full sync:  件数=' + full.length + ' 平均=' + avg(full).toFixed(1) + ' 最大=' + maxArr(full));
    console.log('init: 最大=' + maxArr(rs.map(function (r) { return r.inits; }).reduce(function (a, b) { return a.concat(b); }, [])) + ' (1試合1件)');
    console.log('試合の最大 frame: ' + maxArr(rs.map(function (r) { return r.frames; })));
    console.log('MAX_MSG_BYTES_DOWN(' + MAX_MSG_BYTES_DOWN + ') に対する最大値の割合: ' + ((matchMax / MAX_MSG_BYTES_DOWN * 100).toFixed(2)) + '%');
  }

  // 全体
  var allNormalSorted = allNormal.slice().sort(function (a, b) { return a - b; });
  var allFullSorted = allFull.slice().sort(function (a, b) { return a - b; });
  var allMax = maxArr(allNormal.concat(allFull).concat(allInits));
  console.log('--- 全体 (count=2,4,6 × seed=1..' + SEEDS + ') ---');
  console.log('通常 sync:  件数=' + allNormal.length + ' 平均=' + avg(allNormal).toFixed(1) + ' 最大=' + maxArr(allNormal) + ' p99=' + percentile(allNormalSorted, 0.99));
  console.log('full sync:  件数=' + allFull.length + ' 平均=' + avg(allFull).toFixed(1) + ' 最大=' + maxArr(allFull));
  console.log('init: 最大=' + maxArr(allInits));
  console.log('試合の最大 frame: ' + maxArr(allFrames));
  console.log('MAX_MSG_BYTES_DOWN(' + MAX_MSG_BYTES_DOWN + ') に対する最大値の割合: ' + ((allMax / MAX_MSG_BYTES_DOWN * 100).toFixed(2)) + '%');

  // 合成の最悪値（参考）
  console.log('--- 合成の最悪値（参考、6人フル sync, pathAdd 点数別）---');
  var synth = syntheticLengths();
  for (var i = 0; i < synth.length; i++) {
    console.log('pathAdd=' + synth[i].n + ': len=' + synth[i].len + '  MAX_MSG_BYTES_DOWN 比=' + ((synth[i].len / MAX_MSG_BYTES_DOWN * 100).toFixed(2)) + '%');
  }

  // ---------- ガード判定 ----------
  console.log('--- ガード判定 ---');
  var guardOk = true;

  // 1) 全試合が ended になっていること (timeout 0)
  var timeoutCount = 0;
  for (var i = 0; i < allResults.length; i++) if (!allResults[i].ended) timeoutCount++;
  check(timeoutCount === 0, '全試合が ended になっていること (timeout 0, 実際=' + timeoutCount + ')');
  if (timeoutCount !== 0) guardOk = false;

  // 2) 通常 sync の記録が 各 count で 1000 件以上
  for (var c = 0; c < COUNTS.length; c++) {
    var count = COUNTS[c];
    var normalLen = perCount[count].normal.length;
    check(normalLen >= 1000, '通常 sync 件数 count=' + count + ' が 1000 件以上 (実際=' + normalLen + ')');
    if (normalLen < 1000) guardOk = false;
  }

  // 3) full:true の sync が各 count で 5 件以上
  for (var c = 0; c < COUNTS.length; c++) {
    var count = COUNTS[c];
    var fullLen = perCount[count].full.length;
    check(fullLen >= 5, 'full sync 件数 count=' + count + ' が 5 件以上 (実際=' + fullLen + ')');
    if (fullLen < 5) guardOk = false;
  }

  // 4) init が各試合で 1 件
  var initOk = true;
  for (var i = 0; i < allResults.length; i++) {
    if (allResults[i].inits.length !== 1) { initOk = false; break; }
  }
  check(initOk, 'init が各試合で 1 件');
  if (!initOk) guardOk = false;

  // 5) full sync の最大が、同 count の通常 sync の平均より大きい
  for (var c = 0; c < COUNTS.length; c++) {
    var count = COUNTS[c];
    var pc = perCount[count];
    check(pc.full.length > 0 && pc.normal.length > 0 && maxArr(pc.full) > avg(pc.normal),
      'full 最大(' + maxArr(pc.full) + ') > 通常平均(' + avg(pc.normal).toFixed(1) + ') count=' + count);
    if (!(pc.full.length > 0 && pc.normal.length > 0 && maxArr(pc.full) > avg(pc.normal))) guardOk = false;
  }

  // 6) 全試合で client.rejectedMsgs === 0
  var rejectedOk = true;
  var rejectedDetail = [];
  for (var i = 0; i < allResults.length; i++) {
    if (allResults[i].clientRejectedMsgs !== 0) { rejectedOk = false; rejectedDetail.push(allResults[i].count + '-' + allResults[i].seed + '=' + allResults[i].clientRejectedMsgs); }
  }
  check(rejectedOk, '全試合で client.rejectedMsgs === 0 (' + (rejectedOk ? 'OK' : rejectedDetail.join(',')) + ')');
  if (!rejectedOk) guardOk = false;

  if (guardOk) {
    console.log('✔ 測定完了');
  } else {
    console.log('✘ ガード違反: 上記のガードのいずれかに違反');
    process.exit(1);
  }
}

main();

