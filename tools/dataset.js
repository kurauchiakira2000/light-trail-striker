/* tools/dataset.js - 生存予測に有効な指標を特定するためのデータセット生成
 *
 * 2人CPUゲームを再現し、クラッシュしたプレイヤーについて:
 *   - クラッシュ直前の決定フレーム候補（螺旋の連続同方向旋回の先頭turn を含む）
 *   - 各フレームの3候補の指標（safes / deepS / areas / selfAhead / regions）
 *   - 各候補（直進・左折・右折すべて）を強制したときの生存結果（forked simulation）
 *   - そのプレイヤーこれまでの旋回符号履歴（螺旋判定用）
 * を出力する。
 */
'use strict';
var M = require('./model.js');
var C = M.C;
var Tron = global.Tron;
var ARENA = C.ARENA;

var origDecide = Tron.ai.decide;
var cellIdx = function (x, y) { return y * ARENA + x; };
var cellOf = function (v) { return Math.floor(v + 0.5); };
var CAP = 2200;
var MAXFRAMES = 8000;

// ---- 連結成分サイズ（トレイル＝壁として扱う） ----
var vg = new Int32Array(ARENA * ARENA);
var qb = new Int32Array(ARENA * ARENA);
var cg = 0;
function regionSize(seed, state, cap) {
  if (!seed) return 0;
  var sx = cellOf(seed.x), sy = cellOf(seed.y);
  if (sx < 0 || sx >= ARENA || sy < 0 || sy >= ARENA) return 0;
  var si = cellIdx(sx, sy);
  if (state.grid[si] !== 0) return 0;
  cg++; var gen = cg, head = 0, tail = 0, count = 0;
  qb[tail++] = si; vg[si] = gen;
  while (head < tail) {
    var idx = qb[head++];
    count++;
    if (count >= cap) return cap;
    var x = idx % ARENA, y = (idx - x) / ARENA;
    if (x > 0) ps(idx - 1);
    if (x < ARENA - 1) ps(idx + 1);
    if (y > 0) ps(idx - ARENA);
    if (y < ARENA - 1) ps(idx + ARENA);
  }
  function ps(n) {
    if (vg[n] === gen) return;
    if (state.grid[n] !== 0) return;
    vg[n] = gen; qb[tail++] = n;
  }
  return count;
}

// ai.js と同じ floodSeed（壁で打ち切り、飛び越えない）
function floodSeed(nxt, dir, state) {
  var d = C.DIRS[dir];
  for (var k = 0; k <= C.AI_FAR_LOOKAHEAD; k++) {
    var px = nxt.x + d.x * (C.BIKE_LEN + k);
    var py = nxt.y + d.y * (C.BIKE_LEN + k);
    var cx = cellOf(px), cy = cellOf(py);
    if (cx < 0 || cx >= ARENA || cy < 0 || cy >= ARENA) return null;
    if (state.grid[cellIdx(cx, cy)] === 0) return { x: px, y: py };
    return null;
  }
  return null;
}

// 旋回符号: +1 = 右旋回, -1 = 左旋回
function rotSign(from, to) {
  var d = (to - from + 4) % 4;
  if (d === 1) return 1;
  if (d === 3) return -1;
  return 0;
}

// 候補順: [直進, 左折, 右折]
function candsOf(dir) { return [dir, (dir + 3) % 4, (dir + 1) % 4]; }

// ---- 旋回履歴（プレイヤー別） ----
var turnHist = {};
function pushTurn(id, sign) {
  if (!turnHist[id]) turnHist[id] = [];
  turnHist[id].push(sign);
  if (turnHist[id].length > 12) turnHist[id].shift();
}
function histOf(id) { return (turnHist[id] || []).slice(); }
// ---- 1ゲームの実行 ----
// force: {frame, id, dir}  そのフレームで指定方向を強制
// wantReg: {id:{frame:true}}  そのフレームで領域サイズを計算する
function runGame(seed, force, wantReg) {
  turnHist = {};
  var decisions = [];
  var forceUsed = false;

  Tron.ai.decide = function (self, state) {
    var chosen;
    if (force && !forceUsed && state.frame === force.frame &&
        self.id === force.id && self.state === 'ride' &&
        force.dir !== (self.dir + 2) % 4) {
      forceUsed = true;
      chosen = force.dir;
      self.lastDecisionDir = chosen;
      self.lastDecisionFrame = state.frame;
      self.nextTurnFrame = state.frame + C.AI_TURN_COOLDOWN;
    } else {
      chosen = origDecide(self, state);
    }

    var dir = self.dir;
    var cands = candsOf(dir);
    var idx = cands.indexOf(chosen);
    if (idx < 0) idx = 0;
    var sign = rotSign(dir, chosen);

    var rec = {
      f: state.frame, id: self.id, dir: dir, chose: chosen, choseIdx: idx,
      sign: sign,
      safes: (self.lastEvalSafes || []).slice(),
      deepS: (self.lastEvalDeepSafes || []).slice(),
      areas: (self.lastEvalAreas || []).slice(),
      selfAhead: (self.lastEvalSelfAhead || []).slice(),
      stage: self.lastEvalStage,
      evaluated: !!self.lastEvalEvaluated,
      hist: histOf(self.id),
      regions: null
    };

    // 領域サイズ（重いので必要なフレームのみ）
    if (wantReg && wantReg[self.id] && wantReg[self.id][state.frame]) {
      var regs = [];
      for (var i = 0; i < 3; i++) {
        var np;
        if (cands[i] === dir) {
          np = { x: self.x + C.DIRS[dir].x, y: self.y + C.DIRS[dir].y };
        } else {
          var a = C.DIRS[dir], b = C.DIRS[cands[i]], h = C.BIKE_LEN / 2;
          np = { x: self.x + a.x * h - b.x * (h - 1), y: self.y + a.y * h - b.y * (h - 1) };
        }
        regs.push(regionSize(floodSeed(np, cands[i], state), state, CAP));
      }
      rec.regions = regs;
    }

    decisions.push(rec);
    if (sign !== 0) pushTurn(self.id, sign);
    return chosen;
  };

  M.seedRandom(seed);
  var st = Tron.game.createGame(M.makeSettings(2));
  var fr = 0;
  while (!st.ended && fr < MAXFRAMES) { Tron.game.step(st); fr++; }
  Tron.ai.decide = origDecide;

  var crashes = (st.crashLog || []).map(function (c) {
    return { id: c.id, cause: String(c.cause).replace(/:\d+$/, ''), frame: c.frame };
  });
  return { crashes: crashes, decisions: decisions, frames: fr };
}


// ================= データ収集 =================
var SEEDS = [];
for (var s = 0; s < 40; s++) SEEDS.push(100000000 + s * 7919);
var OUT = [];

SEEDS.forEach(function (seed) {
  var base = runGame(seed, null, null);
  if (!base.crashes.length) return;
  var cl = base.crashes[0];
  var pid = cl.id;

  var decs = base.decisions.filter(function (d) { return d.id === pid; });
  var turnLog = decs.filter(function (d) { return d.sign !== 0; });
  var last3 = turnLog.slice(-3).map(function (d) { return d.sign; });
  var spiral = last3.length === 3 && last3[0] === last3[1] && last3[1] === last3[2];
  var signs = last3.map(function (x) { return x > 0 ? 'R' : 'L'; }).join('');

  // 分岐対象の決定フレーム: 直近の旋回フレーム（最大4件）
  var cand = turnLog.filter(function (d) { return d.f < cl.frame; });
  cand = cand.slice(-4);
  // 螺旋なら「連続同方向旋回の先頭」も対象にする（初手での介入が必要）
  if (spiral && turnLog.length >= 3) {
    var firstOfRun = turnLog[turnLog.length - 3];
    if (cand.indexOf(firstOfRun) < 0) cand.unshift(firstOfRun);
  }
  if (!cand.length) return;

  // 領域サイズを計算するフレーム指定
  var wantReg = {};
  wantReg[pid] = {};
  cand.forEach(function (d) { wantReg[pid][d.f] = true; });

  // 領域付き再実行（決定列は同一: 同じシード・同じ乱数系列）
  var regRun = runGame(seed, null, wantReg);
  var regMap = {};
  regRun.decisions.forEach(function (d) {
    if (d.regions) regMap[d.f] = d.regions;
  });

  cand.forEach(function (d) {
    var cands = candsOf(d.dir);
    var choseIdx = cands.indexOf(d.chose);
    if (choseIdx < 0) choseIdx = 0;

    // 3候補すべて（直進含む）を強制して生存結果を調べる
    var outcomes = [];
    for (var ci = 0; ci < 3; ci++) {
      var res = runGame(seed, { frame: d.f, id: pid, dir: cands[ci] }, null);
      var still = res.crashes.some(function (c) { return c.id === pid; });
      outcomes.push({
        idx: ci, dir: cands[ci], survived: !still,
        sign: rotSign(d.dir, cands[ci])
      });
    }

    OUT.push({
      seed: seed, pid: pid, cause: cl.cause, crashFrame: cl.frame,
      spiral: spiral, signs: signs,
      frame: d.f, stage: d.stage, evaluated: d.evaluated,
      dir: d.dir, cands: cands, choseIdx: choseIdx,
      hist: d.hist,
      safes: d.safes, deepS: d.deepS, areas: d.areas,
      selfAhead: d.selfAhead,
      regions: regMap[d.f] || null,
      outcomes: outcomes
    });
  });
});

require('fs').writeFileSync(__dirname + '/_dataset.json', JSON.stringify(OUT));
console.log('レコード数: ' + OUT.length);
var nSurv = 0, nTot = 0, recWithSurv = 0;
OUT.forEach(function (r) {
  var has = false;
  r.outcomes.forEach(function (o) { nTot++; if (o.survived) { nSurv++; has = true; } });
  if (has) recWithSurv++;
});
console.log('候補総数: ' + nTot + ' / 生存: ' + nSurv +
  ' / 生存候補のあるレコード: ' + recWithSurv);
