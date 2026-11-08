/* tools/region.js - 「生存領域（連結成分サイズ）」指標の識別力を検証する
 *
 * 仮説: 現行の面積指標 floodArea は「シード周辺の局所ブロブ」を数えるため
 *       開けた空間でも袋路口でも ~1100 に飽和し、螺旋の判断材料にならない。
 *       一方「シードから到達可能な自由セルの連結成分サイズ」を数えれば、
 *       袋路口（小さい）と開放空間（大きい）が明確に区別できるはず。
 */
'use strict';
var M = require('./model.js');
var C = M.C;
var Tron = global.Tron;
var ARENA = C.ARENA;

function cellIdx(x, y) { return y * ARENA + x; }
function cellOf(v) { return Math.floor(v + 0.5); }

var visitGen = new Int32Array(ARENA * ARENA);
var queueBuf = new Int32Array(ARENA * ARENA);
var curGen = 0;

/* シードから到達可能な自由セルの連結成分サイズ（全トレイル＝壁）。 */
function regionSize(seed, state, cap) {
  if (!seed) return 0;
  var sx = cellOf(seed.x), sy = cellOf(seed.y);
  if (sx < 0 || sx >= ARENA || sy < 0 || sy >= ARENA) return 0;
  var startIdx = cellIdx(sx, sy);
  if (state.grid[startIdx] !== 0) return 0;
  curGen++;
  var gen = curGen;
  var head = 0, tail = 0, count = 0;
  queueBuf[tail++] = startIdx;
  visitGen[startIdx] = gen;
  while (head < tail) {
    var idx = queueBuf[head++];
    count++;
    if (count >= cap) return cap;
    var x = idx % ARENA, y = (idx - x) / ARENA;
    if (x > 0) push(idx - 1);
    if (x < ARENA - 1) push(idx + 1);
    if (y > 0) push(idx - ARENA);
    if (y < ARENA - 1) push(idx + ARENA);
  }
  function push(n) {
    if (visitGen[n] === gen) return;
    if (state.grid[n] !== 0) return;
    visitGen[n] = gen;
    queueBuf[tail++] = n;
  }
  return count;
}

// ai.js の floodSeed と同じ条件（壁で打ち切り）で再現
function floodSeed(nxt, dir, state) {
  var d = C.DIRS[dir];
  for (var k = 0; k <= C.AI_FAR_LOOKAHEAD; k++) {
    var px = nxt.x + d.x * (C.BIKE_LEN + k);
    var py = nxt.y + d.y * (C.BIKE_LEN + k);
    var cx = cellOf(px), cy = cellOf(py);
    if (cx < 0 || cx >= ARENA || cy < 0 || cy >= ARENA) return null;
    if (state.grid[cellIdx(cx, cy)] === 0) return { x: px, y: py };
    return null;   // 壁で打ち切り（現行 ai.js と同じ）
  }
  return null;
}

// ai.js の floodArea 相当（局所ブロブ）
var vg2 = new Int32Array(ARENA * ARENA);
var db2 = new Int32Array(ARENA * ARENA);
var qb2 = new Int32Array(ARENA * ARENA);
var g2 = 0;
function localArea(seed, state, self) {
  if (!seed) return 0;
  var sx = cellOf(seed.x), sy = cellOf(seed.y);
  if (sx < 0 || sx >= ARENA || sy < 0 || sy >= ARENA) return 0;
  g2++;
  var gen = g2, head = 0, tail = 0, count = 0;
  var startIdx = cellIdx(sx, sy);
  qb2[tail++] = startIdx; vg2[startIdx] = gen; db2[startIdx] = 0;
  while (head < tail) {
    var idx = qb2[head++], d = db2[idx];
    if (d >= C.AI_FLOOD_RADIUS) continue;
    count++;
    if (count >= C.AI_FLOOD_CAP) return C.AI_FLOOD_CAP;
    var x = idx % ARENA, y = (idx - x) / ARENA;
    if (x > 0) push2(idx - 1, d + 1);
    if (x < ARENA - 1) push2(idx + 1, d + 1);
    if (y > 0) push2(idx - ARENA, d + 1);
    if (y < ARENA - 1) push2(idx + ARENA, d + 1);
  }
  function push2(n, nd) {
    if (vg2[n] === gen) return;
    var owner = state.grid[n];
    if (owner !== 0) {
      if (!self || owner !== self.id + 1) return;
      var age = ((state.playFrame) - state.trailSeq[n]) & 0xFFFF;
      if (age > C.TAIL_WINDOW) return;
    }
    vg2[n] = gen; db2[n] = nd; qb2[tail++] = n;
  }
  return count;
}

// ---- AI決定をフックし、各候補の指標を記録 ----
var CAP = 40000;
var lastInfo = {};
var origDecide = Tron.ai.decide;
Tron.ai.decide = function (self, state) {
  var chosen = origDecide(self, state);
  if (self.state === 'ride') {
    var dir = self.dir;
    var cands = [dir, (dir + 3) % 4, (dir + 1) % 4];
    var curPos = { x: self.x, y: self.y };
    var seeds = [], areas = [], regions = [];
    for (var i = 0; i < 3; i++) {
      var np;
      if (cands[i] === dir) {
        np = { x: curPos.x + C.DIRS[dir].x, y: curPos.y + C.DIRS[dir].y };
      } else {
        var a = C.DIRS[dir], b = C.DIRS[cands[i]], h = C.BIKE_LEN / 2;
        np = { x: curPos.x + a.x * h - b.x * (h - 1), y: curPos.y + a.y * h - b.y * (h - 1) };
      }
      var sd = floodSeed(np, cands[i], state);
      seeds.push(sd);
      areas.push(localArea(sd, state, self));
      regions.push(regionSize(sd, state, CAP));
    }
    lastInfo[self.id] = {
      f: state.frame, dir: dir, chose: chosen, cands: cands,
      safes: (self.lastEvalSafes || []).slice(),
      deepS: (self.lastEvalDeepSafes || []).slice(),
      stage: self.lastEvalStage,
      areas: areas, regions: regions
    };
  }
  return chosen;
};

// ---- ゲームを実行し、クラッシュ時の指標を収集 ----
var agg = {
  crashes: 0, trail: 0,
  regionDiscrim: 0, areaDiscrim: 0,
  regionCapHit: 0,
  rBestTurn: 0, rBestTurnTrail: 0,
  aBestTurn: 0, aBestTurnTrail: 0,
  rChoseBest: 0, aChoseBest: 0
};
var samples = [];

for (var s = 0; s < 40; s++) {
  var seed = 100000000 + s * 7919;
  M.seedRandom(seed);
  lastInfo = {};
  var state = Tron.game.createGame(M.makeSettings(2));
  var frames = 0;
  while (!state.ended && frames < 8000) { Tron.game.step(state); frames++; }
  (state.crashLog || []).forEach(function (cl) {
    agg.crashes++;
    var cause = String(cl.cause).replace(/:\d+$/, '');
    var isTrail = (cause === 'other-trail' || cause === 'self-trail');
    if (isTrail) agg.trail++;
    var info = lastInfo[cl.id];
    if (!info) return;
    var regions = info.regions, areas = info.areas;
    var maxR = Math.max.apply(null, regions), minR = Math.min.apply(null, regions);
    var maxA = Math.max.apply(null, areas), minA = Math.min.apply(null, areas);
    if (maxR !== minR) agg.regionDiscrim++;
    if (maxA !== minA) agg.areaDiscrim++;
    if (maxR >= CAP) agg.regionCapHit++;
    var rBest = regions.indexOf(maxR), aBest = areas.indexOf(maxA);
    var idx = info.cands.indexOf(info.chose);
    if (rBest !== 0) { agg.rBestTurn++; if (isTrail) agg.rBestTurnTrail++; }
    if (aBest !== 0) { agg.aBestTurn++; if (isTrail) agg.aBestTurnTrail++; }
    if (idx === rBest) agg.rChoseBest++;
    if (idx === aBest) agg.aChoseBest++;
    if (samples.length < 10 && isTrail) {
      samples.push('p' + cl.id + ' ' + cause + '@' + cl.frame +
        ' stage=' + info.stage + ' D[' + info.deepS.join(',') + ']' +
        ' area[' + areas.join(',') + '] region[' + regions.join(',') + ']' +
        ' choseIdx=' + idx + ' rBest=' + rBest + ' aBest=' + aBest);
    }
  });
}

console.log('2P 40ゲーム: crashes=' + agg.crashes + ' trail=' + agg.trail);
console.log('  region指標が候補を区別できた: ' + agg.regionDiscrim +
            ' / area指標: ' + agg.areaDiscrim);
console.log('  region がCAP(40000)到達: ' + agg.regionCapHit);
console.log('  region最大が「旋回」を支持: ' + agg.rBestTurn +
            '（軌跡衝突 ' + agg.rBestTurnTrail + '）');
console.log('  area最大が「旋回」を支持  : ' + agg.aBestTurn +
            '（軌跡衝突 ' + agg.aBestTurnTrail + '）');
console.log('  AIの選択がregion最大と一致: ' + agg.rChoseBest +
            ' / area最大と一致: ' + agg.aChoseBest);
console.log('--- 軌跡衝突の例 ---');
samples.forEach(function (x) { console.log('  ' + x); });
