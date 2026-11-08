/* tools/why.js - self-trail 自滅の「なぜ回避しなかったか」を追跡する診断
 * 各決定フレームで AI の内部判断状態と、独自計算した deep 先読み値を記録し、
 * 自滅したプレイヤーの直前の判断履歴を時系列で出力する。
 */
'use strict';
var M = require('./model.js');
var C = M.C;

function cellOf(v) { return Math.floor(v + 0.5); }
function bikeBox(pos, dir) {
  var horiz = (dir === 1 || dir === 3);
  var hl = horiz ? C.BIKE_LEN / 2 : C.BIKE_WID / 2;
  var hw = horiz ? C.BIKE_WID / 2 : C.BIKE_LEN / 2;
  var cx = pos.x + C.DIRS[dir].x * (C.BIKE_LEN / 2);
  var cy = pos.y + C.DIRS[dir].y * (C.BIKE_LEN / 2);
  return { x1: cx - hl, x2: cx + hl, y1: cy - hw, y2: cy + hw };
}
function step(pos, dir) { var d = C.DIRS[dir]; return { x: pos.x + d.x, y: pos.y + d.y }; }
function turnStep(pos, fromDir, toDir) {
  var a = C.DIRS[fromDir], b = C.DIRS[toDir], h = C.BIKE_LEN / 2;
  return { x: pos.x + a.x * h - b.x * (h - 1), y: pos.y + a.y * h - b.y * (h - 1) };
}
function hitsStatic(pos, dir, self, state, fo) {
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
        var age = ((state.playFrame + (fo || 0)) - state.trailSeq[idx]) & 0xFFFF;
        if (age <= C.TAIL_WINDOW) continue;
      }
      return true;
    }
  }
  return false;
}
function safeStatic(fromPos, dir, self, state, limit) {
  var pos = fromPos;
  if (hitsStatic(pos, dir, self, state, 0)) return 0;
  for (var i = 1; i <= limit; i++) {
    pos = step(pos, dir);
    if (hitsStatic(pos, dir, self, state, i)) return i - 1;
  }
  return limit;
}
function aheadStatic(pos, dir, self, state, limit) {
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

function runGame(seed, n, out) {
  M.seedRandom(seed);
  var recs = {};     // id -> [帧 ...]
  var origDecide = Tron.ai.decide;
  Tron.ai.decide = function (self, state) {
    if (self.state !== 'ride') return origDecide(self, state);
    var cands = [self.dir, (self.dir + 3) % 4, (self.dir + 1) % 4];
    var cur = { x: self.x, y: self.y };
    var deep = [], ha = [];
    for (var i = 0; i < 3; i++) {
      var np = cands[i] === self.dir ? step(cur, cands[i]) : turnStep(cur, self.dir, cands[i]);
      deep.push(safeStatic(np, cands[i], self, state, C.AI_SAFE_LOOKAHEAD));
      ha.push(aheadStatic(np, cands[i], self, state, C.AI_FAR_LOOKAHEAD));
    }
    // 直進安全度（shallow）を自前計算（参考用）
    var sNow = safeStatic(cur, self.dir, self, state, C.AI_LOOKAHEAD);
    var chosen = origDecide(self, state);
    // origDecide は self.lastEval* を当フレーム分上書きして返す
    if (!recs[self.id]) recs[self.id] = [];
    recs[self.id].push({
      f: state.frame, cur: self.dir, chose: chosen,
      cd: self.lastEvalInCd, em: self.lastEvalEmergency,
      sh: sNow, deep: deep, ha: ha,
      evS: self.lastEvalSafes, evA: self.lastEvalAreas
    });
    if (recs[self.id].length > 240) recs[self.id].shift();
    return chosen;
  };
  var state = Tron.game.createGame(M.makeSettings(n));
  var frames = 0, crashes = [];
  while (!state.ended && frames < 6000) {
    var before = state.crashLog ? state.crashLog.length : 0;
    Tron.game.step(state); frames++;
    if (state.crashLog && state.crashLog.length > before) {
      for (var ci = before; ci < state.crashLog.length; ci++) {
        crashes.push({ cause: state.crashLog[ci].cause, frame: state.crashLog[ci].frame, pi: state.crashLog[ci].id });
      }
    }
  }
  // crash と recs は同じ runGame スコープにいるので、ここで trace を構築する
  crashes.forEach(function (c) {
    if (c.cause !== 'self-trail') return;
    var r = recs[c.pi] || [];
    var start = Math.max(0, r.length - 22);
    var leg0 = r[start] ? r[start].f : c.frame;
    var out2 = ['p' + c.pi + ' crash@' + c.frame + ' leg=' + (r[r.length - 1].f - leg0 || 999) +
      ' evS0..=' + (r.length ? 'cur=' + r[r.length - 1].evS : '?')];
    for (var k = start; k < r.length; k++) {
      var e = r[k];
      out2.push('  f' + e.f + ': chose=' + e.chose + ' cur=' + e.cur +
        ' cd=' + e.cd + ' em=' + e.em +
        ' sh=' + e.sh + ' deep=[' + e.deep.join(',') + ']' +
        ' ahead=[' + e.ha.join(',') + ']' +
        ' evS=[' + (e.evS ? e.evS.join(',') : '?') + ']');
    }
    out.push(out2.join('\n'));
  });
  return crashes;
}

var why = [];
for (var s = 1; s <= 30; s++) {
  runGame(s * 7919 + 13, 4, why);
}
console.log(why.join('\n\n'));
