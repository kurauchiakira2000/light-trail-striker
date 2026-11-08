/* tools/spiralmap.js - クラッシュ直前のAI周辺地図（ASCII）と候補評価をダンプ
 *
 * 表示:
 *   '.' 空き
 *   '1' 自機(p0)の軌跡
 *   '2' 相手(p1)の軌跡
 *   '@' 自機の現在位置（後端）
 *   '+' 自機の進行方向
 *   '#' 相手位置
 * 直進/左折/右折の候補方向を起点から10px先まで '>' 'L' 'R' で示す。
 */
'use strict';
var M = require('./model.js');
var C = M.C;
var Tron = global.Tron;

var SEED = parseInt(process.argv[2] || '100000000', 10);
var WANT = process.argv[3] || 'other-trail';

var lastEval = {};
var origDecide = Tron.ai.decide;
Tron.ai.decide = function (self, state) {
  var chosen = origDecide(self, state);
  if (self.state === 'ride') {
    lastEval[self.id] = {
      f: state.frame, dir: self.dir, chose: chosen,
      safes: (self.lastEvalSafes || []).slice(),
      deepS: (self.lastEvalDeepSafes || []).slice(),
      area: (self.lastEvalAreas || []).slice(),
      stage: self.lastEvalStage
    };
  }
  return chosen;
};

M.seedRandom(SEED);
var state = Tron.game.createGame(M.makeSettings(2));
var frames = 0, crash = null;
while (!state.ended && frames < 8000) {
  Tron.game.step(state); frames++;
  if (state.crashLog && state.crashLog.length) {
    crash = state.crashLog[state.crashLog.length - 1];
    if (String(crash.cause).indexOf(WANT) === 0) break;
  }
}
if (!crash) { console.log('該当クラッシュなし'); process.exit(0); }

var p0 = state.players[0], p1 = state.players[1];
var g = state.grid;
var W = 46, H = 46;
var x0 = Math.max(0, Math.round(p0.x) - W / 2);
var y0 = Math.max(0, Math.round(p0.y) - H / 2);
var map = [];
for (var y = 0; y < H; y++) {
  var row = [];
  for (var x = 0; x < W; x++) {
    var gx = x0 + x, gy = y0 + y;
    var o = (gx >= 0 && gx < C.ARENA && gy >= 0 && gy < C.ARENA) ? g[gy * C.ARENA + gx] : 0;
    row.push(o === 0 ? '.' : (o === 1 ? '1' : '2'));
  }
  map.push(row);
}
function put(x, y, ch) {
  var gx = Math.round(x) - x0, gy = Math.round(y) - y0;
  if (gx >= 0 && gx < W && gy >= 0 && gy < H) map[gy][gx] = ch;
}
put(p0.x, p0.y, '@');
put(p1.x, p1.y, '#');
// 候補方向の矢印（10px先まで）
var cands = [p0.dir, (p0.dir + 3) % 4, (p0.dir + 1) % 4];
var marks = ['>', 'L', 'R'];
for (var ci = 0; ci < 3; ci++) {
  var d = C.DIRS[cands[ci]];
  for (var s = 3; s <= 12; s += 3) {
    put(p0.x + d.x * s, p0.y + d.y * s, marks[ci]);
  }
}
console.log('seed=' + SEED + ' crash p' + crash.id + ' ' + crash.cause + '@f' + crash.frame);
var e = lastEval[crash.id];
console.log('lastEval: ' + JSON.stringify(e));
console.log('p0=(' + p0.x.toFixed(1) + ',' + p0.y.toFixed(1) + ') dir=' + p0.dir +
  '  p1=(' + p1.x.toFixed(1) + ',' + p1.y.toFixed(1) + ') dir=' + p1.dir);
console.log('window origin=(' + x0 + ',' + y0 + ')  @=p0 #=p1 >=straight L=left R=right');
map.forEach(function (r) { console.log(r.join('')); });
