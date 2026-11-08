/* tools/spiral.js - 2人CPU対CPUで「同方向旋回の連鎖」を追跡する診断
 *
 * 各大陸で:
 *   - 旋回伊藤（フレーム・方向・決定段階・安全度・面積）
 *   - 直進中に何'investigation'が起きたか
 * を dump する。
 * 特に「同方向への連続旋回」（螺旋）が起的る条件を特定する。
 */
'use strict';
var M = require('./model.js');
var C = M.C;
var Tron = global.Tron;

var DIRS_NAME = ['↑', '→', '↓', '←'];

function runGame(seed, out) {
  M.seedRandom(seed);
  var recs = {};
  var origDecide = Tron.ai.decide;
  Tron.ai.decide = function (self, state) {
    if (self.state !== 'ride') return origDecide(self, state);
    var chosen = origDecide(self, state);
    if (!recs[self.id]) recs[self.id] = [];
    var last = recs[self.id][recs[self.id].length - 1];
    if (!last || last.chose !== chosen) {
      recs[self.id].push({
        f: state.frame, cur: self.dir, chose: chosen,
        stage: self.lastEvalStage,
        evS: (self.lastEvalSafes || []).slice(),
        deepS: (self.lastEvalDeepSafes || []).slice(),
        evA: (self.lastEvalAreas || []).slice(),
        tgt: self.aiTarget ? self.aiTarget.id : -1
      });
    }
    return chosen;
  };
  var state = Tron.game.createGame(M.makeSettings(2));
  var frames = 0;
  while (!state.ended && frames < 8000) { Tron.game.step(state); frames++; }
  state.crashLog.forEach(function (c) {
    var r = recs[c.id] || [];
    var lines = ['=== p' + c.id + ' ' + c.cause + '@' + c.frame + ' seed=' + seed + ' ==='];
    r.forEach(function (e) {
      var turn = e.chose !== e.cur;
      lines.push('  f' + e.f + ' ' + DIRS_NAME[e.cur] + '->' + DIRS_NAME[e.chose] +
        (turn ? ' TURN' : '     ') +
        ' st=' + e.stage +
        ' evS=[' + e.evS.join(',') + ']' +
        ' deepS=[' + e.deepS.join(',') + ']' +
        ' A=[' + e.evA.join(',') + ']' +
        ' tgt=' + e.tgt);
    });
    out.push(lines.join('\n'));
  });
}

var out = [];
for (var s = 0; s < 6; s++) runGame(100730455 + s * 99931, out);
console.log(out.join('\n\n'));
