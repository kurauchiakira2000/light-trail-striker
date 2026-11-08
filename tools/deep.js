/* tools/deep.js - 深い先読み(AI_SAFE_LOOKAHEAD)が効果の検証プローブ
 * 各決定フレームで「直進/左折/右折」の
 *   - shallow safety (AI_LOOKAHEAD=24)
 *   - deep safety    (AI_SAFE_LOOKAHEAD=48)
 *   - 自機軌跡前瞻距離
 * を追加計測し、self-trail 自滅時に
 * 「深見なら回避できたはず」の機会がどこで失われたかを報告する。
 */
'use strict';
var M = require('./model.js');
var C = M.C;

// ---- ai.js の内部関数を再現（ai.js は private スコープのため再実装する） ----
function cellOf(v) { return Math.floor(v + 0.5); }
function bikeBox(pos, dir) {
  var horiz = (dir === 1 || dir === 3);
  var hl = horiz ? C.BIKE_LEN / 2 : C.BIKE_WID / 2;
  var hw = horiz ? C.BIKE_WID / 2 : C.BIKE_LEN / 2;
  var cx = pos.x + C.DIRS[dir].x * (C.BIKE_LEN / 2);
  var cy = pos.y + C.DIRS[dir].y * (C.BIKE_LEN / 2);
  return { x1: cx - hl, x2: cx + hl, y1: cy - hw, y2: cy + hw };
}
function step(pos, dir) {
  var d = C.DIRS[dir];
  return { x: pos.x + d.x, y: pos.y + d.y };
}
function turnStep(pos, fromDir, toDir) {
  var a = C.DIRS[fromDir], b = C.DIRS[toDir], h = C.BIKE_LEN / 2;
  return { x: pos.x + a.x * h - b.x * (h - 1), y: pos.y + a.y * h - b.y * (h - 1) };
}
// 静的衝突判定（軌跡グリッドのみ。他機・爆発は deep 計測では無視してよい）
function hitsTrail(pos, dir, self, state, frameOffset) {
  var b = bikeBox(pos, dir);
  if (b.x1 <= 0 || b.x2 >= C.ARENA || b.y1 <= 0 || b.y2 >= C.ARENA) return true;
  var cx1 = cellOf(b.x1), cx2 = cellOf(b.x2);
  var cy1 = cellOf(b.y1), cy2 = cellOf(b.y2);
  for (var cy = cy1; cy <= cy2; cy++) {
    if (cy < 0 || cy >= C.ARENA) return true;
    for (var cx = cx1; cx <= cx2; cx++) {
      if (cx < 0 || cx >= C.ARENA) return true;
      var idx = cy * C.ARENA + cx;
      var owner = state.grid[idx];
      if (owner === 0) continue;
      if (owner === self.id + 1) {
        var age = ((state.playFrame + (frameOffset || 0)) - state.trailSeq[idx]) & 0xFFFF;
        if (age <= C.TAIL_WINDOW) continue;
      }
      return true;
    }
  }
  return false;
}
function safeStepsLimit(fromPos, dir, self, state, limit) {
  var pos = fromPos;
  if (hitsTrail(pos, dir, self, state, 0)) return 0;
  for (var i = 1; i <= limit; i++) {
    pos = step(pos, dir);
    if (hitsTrail(pos, dir, self, state, i)) return i - 1;
  }
  return limit;
}
function selfAheadLimit(pos, dir, self, state, limit) {
  var p = pos;
  for (var i = 1; i <= limit; i++) {
    p = step(p, dir);
    var b = bikeBox(p, dir);
    var cx1 = cellOf(b.x1), cx2 = cellOf(b.x2);
    var cy1 = cellOf(b.y1), cy2 = cellOf(b.y2);
    for (var cy = cy1; cy <= cy2; cy++) {
      if (cy < 0 || cy >= C.ARENA) continue;
      for (var cx = cx1; cx <= cx2; cx++) {
        if (cx < 0 || cx >= C.ARENA) continue;
        var idx = cy * C.ARENA + cx;
        if (state.grid[idx] !== self.id + 1) continue;
        var age = ((state.playFrame + i) - state.trailSeq[idx]) & 0xFFFF;
        if (age <= C.TAIL_WINDOW) continue;
        return i - 1;
      }
    }
  }
  return -1;
}


// ---- decide をラップし、deep 計測値をフレームごとに記録 ----
var hist = {};        // id -> [{f, dir, deep:[3], ahead:[3], chose}]
var origDecide = Tron.ai.decide;
Tron.ai.decide = function (self, state) {
  var d = origDecide(self, state);
  if (self.state !== 'ride') return d;
  var cands = [self.dir, (self.dir + 3) % 4, (self.dir + 1) % 4];
  var cur = { x: self.x, y: self.y };
  var deep = [], ahead = [];
  for (var i = 0; i < 3; i++) {
    var np = cands[i] === self.dir ? step(cur, cands[i]) : turnStep(cur, self.dir, cands[i]);
    deep.push(safeStepsLimit(np, cands[i], self, state, C.AI_SAFE_LOOKAHEAD));
    ahead.push(selfAheadLimit(np, cands[i], self, state, C.AI_FAR_LOOKAHEAD));
  }
  if (!hist[self.id]) hist[self.id] = [];
  hist[self.id].push({ f: state.frame, dir: self.dir, deep: deep, ahead: ahead, chose: d });
  if (hist[self.id].length > 200) hist[self.id].shift();
  return d;
};

function runGame(seed, n) {
  M.seedRandom(seed);
  hist = {};
  var state = Tron.game.createGame(M.makeSettings(n));
  var frames = 0, crashes = [];
  while (!state.ended && frames < 6000) {
    var before = state.crashLog ? state.crashLog.length : 0;
    Tron.game.step(state);
    frames++;
    if (state.crashLog && state.crashLog.length > before) {
      for (var ci = before; ci < state.crashLog.length; ci++) {
        var cl = state.crashLog[ci];
        crashes.push({
          cause: cl.cause, frame: cl.frame, pi: cl.id,
          h: (hist[cl.id] || []).slice()
        });
      }
    }
  }
  return crashes;
}

var nCrash = 0, nMissed = 0, nDeepHelps = 0;
var samples = [];
for (var s = 1; s <= 20; s++) {
  runGame(s * 7919, 4).forEach(function (c) {
    if (c.cause !== 'self-trail') return;
    nCrash++;
    // 直進(self.dir)之外的候補に、deep で明確に安全な代替があるか
    var cands = null;
    for (var k = c.h.length - 1; k >= 0; k--) {
      var e = c.h[k];
      if (e.f > c.frame - 150) continue;
      var sStraight = e.deep[0], sTurn = Math.max(e.deep[1], e.deep[2]);
      if (sTurn > sStraight + 6 && sTurn >= 30) {
        nMissed++;
        if (samples.length < 8) {
          samples.push('p' + c.pi + ' crash@' + c.frame + ' missed@' + e.f +
            ' deepS=' + e.deep.join(',') + ' ahead=' + e.ahead.join(',') +
            ' chose=' + e.chose);
        }
        break;
      }
    }
  });
}
console.log('self-trail crashes      : ' + nCrash);
console.log('missed deep-safe alt    : ' + nMissed +
  '  (' + (nCrash > 0 ? (100 * nMissed / nCrash).toFixed(1) : '0') + '% of self-trail crashes)');
samples.forEach(function (x) { console.log('  ' + x); });
