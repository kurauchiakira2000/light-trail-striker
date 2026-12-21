'use strict';
var path = require('path');
var OUT_DIR = path.join(__dirname, '..', 'js');
var FILES = ['config.js', 'rules.js', 'rng.js', 'ai.js', 'game.js', 'driver.js', 'protocol.js', 'snapshot.js', 'transport.js', 'extrapolate.js', 'netutil.js', 'validate.js', 'client.js', 'host.js'];

globalThis.window = globalThis;
globalThis.LTS = {};
for (var i = 0; i < FILES.length; i++) require(path.join(OUT_DIR, FILES[i]));

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    var t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (a >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

var MAX_FRAMES = 30 * 60 * 10;
var COUNTS = [2, 4, 6];
var SEEDS = [1, 2, 3, 4, 5];
var CONDITIONS = [
  { id: 'A', label: '遅延なし' },
  { id: 'B', label: '遅延1frame' },
  { id: 'C', label: '遅延2frame' },
  { id: 'D', label: '欠落10%' },
  { id: 'E', label: '欠落30%' },
  { id: 'F', label: 'stall3frame/100frame' }
];

function newPlayers(count) {
  var players = [];
  for (var i = 0; i < count; i++) players.push({ name: 'CPU-' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
  return players;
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
function pushAll(dst, src) {
  for (var i = 0; i < src.length; i++) dst.push(src[i]);
}
function setupFault(hub, condId) {
  if (condId === 'B') hub.setFault('all', 'down', { delayFrames: 1 });
  else if (condId === 'C') hub.setFault('all', 'down', { delayFrames: 2 });
  else if (condId === 'D') hub.setFault('all', 'down', { dropRate: 0.10 });
  else if (condId === 'E') hub.setFault('all', 'down', { dropRate: 0.30 });
}
function makeMaxSample(seed, frame, playerId, hostX, hostY, viewX, viewY, state, hostFrame, viewFrame, dev) {
  return { seed: seed, frame: frame, playerId: playerId, hostX: hostX, hostY: hostY, viewX: viewX, viewY: viewY, state: state, hostFrame: hostFrame, viewFrame: viewFrame, dev: dev };
}

// 1試合を実行し、ゲスト client(extrapolate 有効) の view と host state の同一 frame サンプルを採取する。
function runMatch(count, seed, condId) {
  // ゲーム用乱数は count と seed の組ごとに設定。時計は偽時計のみ。Date.now は使わない。
  LTS.rng.setSource(mulberry32(seed * 100 + count));
  var players = newPlayers(count);
  var settings = { count: count, showPersonality: false, players: players };
  var hubSeed = seed * 100 + count;
  var hub = LTS.transport.createLoopbackHub({ seed: hubSeed });
  setupFault(hub, condId);

  var conn = hub.connect(); // peerId 1
  var client = LTS.client.create({
    transport: conn.transport,
    sendAck: true,
    extrapolate: true,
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
  hub.pump(); // init 配信

  var netFrame = 0;
  var prevNeedResync = client.needResync;
  var stalledFrames = 0;
  var needResyncCount = 0;
  var nonMatchFrames = 0;
  var samples = [];
  var samplesWithSync = [];   // そのフレームで sync を受信し、かつ view.frame === host.state.frame
  var samplesWithoutSync = []; // そのフレームで sync を受信せず、かつ view.frame === host.state.frame
  var samplesLatest = [];     // (b) view と「現在のホスト state(最新)」との差 (体感のずれ、遅延分を含む)
  var maxSamples = [];        // (a) のずれ > 0 サンプル (遅延1frame・6人 / 欠落30%・6人のみ記録)

  while (!host.state.ended && netFrame < MAX_FRAMES) {
    hub.frameTick();
    hub.pump();
    host.tick();
    clock += 33;

    // 最新のホスト位置を (b) 用に保存 (host.tick() 後の state)
    var latestHostPlayers = [];
    var ps = host.state.players;
    for (var i = 0; i < ps.length; i++) {
      var st = ps[i];
      latestHostPlayers.push({ id: st.id, x: st.x, y: st.y, state: st.state });
    }

    // このフレームで届く sync を適用する直前のカウンタを保持し、sync 受信の有無を判定する
    var beforeSyncApplied = client.syncApplied;
    var beforeNeedResync = client.needResync;
    hub.pump(); // down 方向(sync) を配信 → client が sync を適用し view.frame = syncMsg.frame にする
    client.tick(); // 補間 or 同期で view を進める
    hub.pump();

    var synced = client.syncApplied > beforeSyncApplied;
    if (client.needResync && !beforeNeedResync) needResyncCount++;
    prevNeedResync = client.needResync;
    if (client.stalled) stalledFrames++;

    var hostFrame = host.state.frame;
    var viewFrame = client.view.frame;
    var vs = client.view.players;

    // (b) view と 最新ホスト state の差 (体感のずれ。遅延分を含む)。毎フレーム記録。
    var latestDev = 0;
    for (var i = 0; i < ps.length; i++) {
      var st = ps[i];
      if (st.state === 'ride' || st.state === 'spin' || st.state === 'explode') {
        var vp = vs[i];
        if (vp) latestDev += Math.abs(vp.x - st.x) + Math.abs(vp.y - st.y);
      }
    }
    samplesLatest.push(latestDev);

    if (viewFrame === hostFrame) {
      // (a) frame 一致サンプル: 補間の実際のずれ
      var dev = 0;
      for (var i = 0; i < ps.length; i++) {
        var st = ps[i];
        if (st.state === 'ride' || st.state === 'spin' || st.state === 'explode') {
          var vp = vs[i];
          if (vp) dev += Math.abs(vp.x - st.x) + Math.abs(vp.y - st.y);
        }
      }
      samples.push(dev);
      if (synced) samplesWithSync.push(dev);
      else samplesWithoutSync.push(dev);

      // 最大ずれサンプル記録 (遅延1frame・6人 / 欠落30%・6人のみ、dev > 0 の個別プレイヤー)
      if (dev > 0 && (condId === 'B' || condId === 'E') && count === 6) {
        for (var i = 0; i < ps.length; i++) {
          var st = ps[i];
          if (st.state === 'ride' || st.state === 'spin' || st.state === 'explode') {
            var vp = vs[i];
            if (vp) {
              var d = Math.abs(vp.x - st.x) + Math.abs(vp.y - st.y);
              if (d > 0) {
                maxSamples.push(makeMaxSample(seed, hostFrame, st.id, st.x, st.y, vp.x, vp.y, st.state, hostFrame, viewFrame, d));
              }
            }
          }
        }
      }
    } else {
      nonMatchFrames++;
    }

    // F: 100フレームごとに down 方向を 3frame stall する(netFrame 起算)
    if (condId === 'F' && netFrame > 0 && netFrame % 100 === 0) {
      hub.stall(1, 'down', 3);
    }

    netFrame++;
  }

  // maxSamples を dev 降順ソートして上位 5 件に絞る
  maxSamples.sort(function (a, b) { return b.dev - a.dev; });
  if (maxSamples.length > 5) maxSamples.length = 5;

  return {
    count: count, seed: seed, cond: condId,
    frames: netFrame, ended: host.state.ended,
    samples: samples, samplesWithSync: samplesWithSync, samplesWithoutSync: samplesWithoutSync,
    samplesLatest: samplesLatest,
    maxSamples: maxSamples,
    nonMatchFrames: nonMatchFrames, stalledFrames: stalledFrames, needResyncCount: needResyncCount
  };
}

function main() {
  // 結果: conditions × counts の各セルに seed=1..5 の試合を集約
  var cells = [];
  for (var c = 0; c < CONDITIONS.length; c++) {
    for (var k = 0; k < COUNTS.length; k++) {
      var count = COUNTS[k];
      var cond = CONDITIONS[c].id;
      var allSamples = [];
      var allWith = [];
      var allWithout = [];
      var allLatest = [];   // (b) 最新ホストとの差
      var allMaxSamples = []; // (a) の最大ずれサンプル生集約
      var stalled = 0;
      var resync = 0;
      var nonMatch = 0;
      var totalFrames = 0;
      var endedAll = true;
      for (var s = 0; s < SEEDS.length; s++) {
        var r = runMatch(count, SEEDS[s], cond);
        pushAll(allSamples, r.samples);
        pushAll(allWith, r.samplesWithSync);
        pushAll(allWithout, r.samplesWithoutSync);
        pushAll(allLatest, r.samplesLatest);
        pushAll(allMaxSamples, r.maxSamples);
        stalled += r.stalledFrames;
        resync += r.needResyncCount;
        nonMatch += r.nonMatchFrames;
        totalFrames += r.frames;
        if (!r.ended) endedAll = false;
      }
      cells.push({
        cond: cond, label: CONDITIONS[c].label, count: count,
        samples: allSamples, with: allWith, without: allWithout, latest: allLatest,
        maxSamples: allMaxSamples,
        stalled: stalled, resync: resync, nonMatch: nonMatch,
        totalFrames: totalFrames, endedAll: endedAll
      });
    }
  }

  console.log('=== 補間ずれ 定量計測 (tools/measure-interp.js, 計測のみ・合否判定なし) ===');
  console.log('設定: 人数=' + COUNTS.join(',') + '  seed=1..' + SEEDS.length + ' (ゲーム乱数 mulberry32(seed*100+count), hub 種=同値)');
  console.log('ゲスト: sendAck=true, extrapolate=true, yourIds=[0]  /  MAX_FRAMES=' + MAX_FRAMES + ' 1試合');
  console.log('比較: (a) host.state.frame === client.view.frame のサンプルのみ。対象: state ∈ {ride, spin, explode}。ずれ=|dx|+|dy|(px)');
  console.log('      (b) view と「現在のホスト state(最新)」との差 (体感のずれ、遅延分を含む)');
  console.log('条件: A=遅延なし B=遅延1frame C=遅延2frame D=欠落10% E=欠落30% F=stall3frame/100frame (すべて down 方向)');

  console.log('');
  console.log('--- (a) 条件×人数ごとの統計 (seed=1..5 の合計, frame 一致サンプルのみ) ---');
  console.log('条件  人数  サンプル数  最大   平均    p95    ずれ>0割合  stalledフレーム  resync回数  非対応frame  試合frame計  ended全件');
  for (var i = 0; i < cells.length; i++) {
    var cell = cells[i];
    var sorted = cell.samples.slice().sort(function (a, b) { return a - b; });
    var nz = 0;
    for (var j = 0; j < cell.samples.length; j++) if (cell.samples[j] > 0) nz++;
    var nzPct = cell.samples.length === 0 ? 0 : nz / cell.samples.length * 100;
    console.log(
      cell.label + ' ' +
      String(cell.count).padStart(4) + '  ' +
      String(cell.samples.length).padStart(8) + '  ' +
      String(maxArr(cell.samples)).padStart(6) + '  ' +
      avg(cell.samples).toFixed(2).padStart(8) + '  ' +
      percentile(sorted, 0.95).toFixed(2).padStart(8) + '  ' +
      nzPct.toFixed(1).padStart(7) + '%  ' +
      String(cell.stalled).padStart(9) + '  ' +
      String(cell.resync).padStart(7) + '  ' +
      String(cell.nonMatch).padStart(10) + '  ' +
      String(cell.totalFrames).padStart(9) + '  ' +
      (cell.endedAll ? 'true' : 'false')
    );
  }

  // (a) 条件ごと合計(人数全体)
  console.log('');
  console.log('--- (a) 条件ごと合計(人数 2,4,6 の合計, seed=1..5, frame 一致サンプルのみ) ---');
  console.log('条件  サンプル数  最大   平均    p95    ずれ>0割合  stalledフレーム  resync回数  非対応frame');
  for (var c = 0; c < CONDITIONS.length; c++) {
    var cond = CONDITIONS[c].id;
    var allSamples = [];
    var stalled = 0, resync = 0, nonMatch = 0;
    for (var i = 0; i < cells.length; i++) {
      if (cells[i].cond !== cond) continue;
      pushAll(allSamples, cells[i].samples);
      stalled += cells[i].stalled;
      resync += cells[i].resync;
      nonMatch += cells[i].nonMatch;
    }
    var sorted = allSamples.slice().sort(function (a, b) { return a - b; });
    var nz = 0;
    for (var j = 0; j < allSamples.length; j++) if (allSamples[j] > 0) nz++;
    var nzPct = allSamples.length === 0 ? 0 : nz / allSamples.length * 100;
    console.log(
      CONDITIONS[c].label + '  ' +
      String(allSamples.length).padStart(8) + '  ' +
      String(maxArr(allSamples)).padStart(6) + '  ' +
      avg(allSamples).toFixed(2).padStart(8) + '  ' +
      percentile(sorted, 0.95).toFixed(2).padStart(8) + '  ' +
      nzPct.toFixed(1).padStart(7) + '%  ' +
      String(stalled).padStart(9) + '  ' +
      String(resync).padStart(7) + '  ' +
      String(nonMatch).padStart(10)
    );
  }

  // (b) 最新ホスト state との差 (体感のずれ、遅延分を含む) 条件ごと合計
  console.log('');
  console.log('--- (b) 最新ホストstateとの差 条件ごと合計(人数 2,4,6 の合計, seed=1..5) ---');
  console.log('条件  サンプル数  最大   平均    p95');
  for (var c = 0; c < CONDITIONS.length; c++) {
    var cond = CONDITIONS[c].id;
    var allLatest = [];
    for (var i = 0; i < cells.length; i++) {
      if (cells[i].cond !== cond) continue;
      pushAll(allLatest, cells[i].latest);
    }
    var sorted = allLatest.slice().sort(function (a, b) { return a - b; });
    console.log(
      CONDITIONS[c].label + '  ' +
      String(allLatest.length).padStart(8) + '  ' +
      String(maxArr(allLatest)).padStart(6) + '  ' +
      avg(allLatest).toFixed(2).padStart(8) + '  ' +
      percentile(sorted, 0.95).toFixed(2).padStart(8)
    );
  }

  // 最大ずれサンプル詳細 (遅延1frame・6人 / 欠落30%・6人, 各最大 5 件)
  console.log('');
  console.log('--- 最大ずれサンプル詳細 (dev > 0, dev 降順, 最大 5 件) ---');
  console.log('条件  人数  seed  frame  playerId  hostX  hostY  viewX  viewY  state  hostFrame  viewFrame  dev(px)');
  for (var c = 0; c < CONDITIONS.length; c++) {
    var cond = CONDITIONS[c].id;
    if (cond !== 'B' && cond !== 'E') continue;
    for (var k = 0; k < COUNTS.length; k++) {
      if (COUNTS[k] !== 6) continue;
      var cell = null;
      for (var i = 0; i < cells.length; i++) {
        if (cells[i].cond === cond && cells[i].count === 6) { cell = cells[i]; break; }
      }
      if (!cell) continue;
      var merged = [];
      for (var m = 0; m < cell.maxSamples.length; m++) merged.push(cell.maxSamples[m]);
      merged.sort(function (a, b) { return b.dev - a.dev; });
      if (merged.length > 5) merged.length = 5;
      for (var m = 0; m < merged.length; m++) {
        var sm = merged[m];
        console.log(
          CONDITIONS[c].label + '  ' +
          String(cell.count).padStart(4) + '  ' +
          String(sm.seed).padStart(4) + '  ' +
          String(sm.frame).padStart(5) + '  ' +
          String(sm.playerId).padStart(8) + '  ' +
          String(sm.hostX).padStart(6) + '  ' +
          String(sm.hostY).padStart(6) + '  ' +
          String(sm.viewX).padStart(6) + '  ' +
          String(sm.viewY).padStart(6) + '  ' +
          sm.state + '  ' +
          String(sm.hostFrame).padStart(9) + '  ' +
          String(sm.viewFrame).padStart(9) + '  ' +
          sm.dev
        );
      }
    }
  }

  // 同期有無別の平均ずれ
  console.log('');
  console.log('--- 同期有無別の平均ずれ (条件ごと, seed=1..5 の合計) ---');
  console.log('条件  同期ありサンプル  同期あり平均  同期なしサンプル  同期なし平均');
  for (var c = 0; c < CONDITIONS.length; c++) {
    var cond = CONDITIONS[c].id;
    var withSamples = [];
    var withoutSamples = [];
    for (var i = 0; i < cells.length; i++) {
      if (cells[i].cond !== cond) continue;
      pushAll(withSamples, cells[i].with);
      pushAll(withoutSamples, cells[i].without);
    }
    var withAvg = withSamples.length === 0 ? 0 : avg(withSamples);
    var withoutAvg = withoutSamples.length === 0 ? 0 : avg(withoutSamples);
    console.log(
      CONDITIONS[c].label + '  ' +
      String(withSamples.length).padStart(10) + '  ' +
      withAvg.toFixed(2).padStart(9) + '  ' +
      String(withoutSamples.length).padStart(11) + '  ' +
      withoutAvg.toFixed(2).padStart(9)
    );
  }

  // 全体タイムアウト数
  var timedOut = 0;
  var totalSamples = 0;
  for (var i = 0; i < cells.length; i++) {
    if (!cells[i].endedAll) timedOut++;
    totalSamples += cells[i].samples.length;
  }
  console.log('');
  console.log('合計試合数=' + (CONDITIONS.length * COUNTS.length * SEEDS.length) + '  サンプル総数=' + totalSamples + '  MAX_FRAMES 打ち切りの条件数=' + timedOut);
}

main();

