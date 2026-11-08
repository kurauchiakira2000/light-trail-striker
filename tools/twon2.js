/* tools/twon2.js - 2人CPU対CPU: 自滅/衝突時の判断内容と実際の選択肢を突き合わせる
 *
 * 各決定フレームで:
 *   - AI が選んだ方向 (chose)
 *   - AI 内部の評価値 (lastEvalSafes / lastEvalAreas)
 *   - 実際の安全な代替進路の有無 (model.js の hitsAt で再計算)
 * を記録し、衝突したプレイヤーだけ追跡する。
 */
'use strict';
var M = require('./model.js');
var C = M.C;
var Tron = global.Tron;

var TARGET_CAUSE = process.argv[2] || 'other-trail';

function runGame(seed, traces) {
  M.seedRandom(seed);
  var recs = {};
  var origDecide = Tron.ai.decide;
  Tron.ai.decide = function (self, state) {
    if (self.state !== 'ride') return origDecide(self, state);
    var chosen = origDecide(self, state);
    if (!recs[self.id]) recs[self.id] = [];
    // 実際に「どちらの進路が何ステップ安全だったか」を再計算する
    var alts = [(self.dir + 3) % 4, (self.dir + 1) % 4];
    var realSafe = [];
    for (var i = 0; i < alts.length; i++) {
      var land = M.turnPos({ x: self.x, y: self.y }, self.dir, alts[i]);
      if (M.hitsAt(land, alts[i], self, state, 0)) { realSafe.push(-1); continue; }
      realSafe.push(M.safeStepsFrom(land, alts[i], self, state, C.AI_LOOKAHEAD));
    }
    recs[self.id].push({
      f: state.frame, cur: self.dir, chose: chosen,
      evS: (self.lastEvalSafes || []).slice(),
      deepS: (self.lastEvalDeepSafes || []).slice(),
      stage: self.lastEvalStage,
      evA: (self.lastEvalAreas || []).slice(),
      realAlt: realSafe,
      realStraight: M.safeStepsFrom({ x: self.x, y: self.y }, self.dir, self, state, C.AI_LOOKAHEAD)
    });
    if (recs[self.id].length > 300) recs[self.id].shift();
    return chosen;
  };
  var state = Tron.game.createGame(M.makeSettings(2));
  var frames = 0;
  while (!state.ended && frames < 8000) {
    Tron.game.step(state); frames++;
  }
  state.crashLog.forEach(function (c) {
    if (String(c.cause).indexOf(TARGET_CAUSE) !== 0) return;
    var r = recs[c.id] || [];
    var start = Math.max(0, r.length - 26);
    var lines = ['=== p' + c.id + ' ' + c.cause + '@' + c.frame + ' (game seed ' + seed + ') ==='];
    for (var k = start; k < r.length; k++) {
      var e = r[k];
      lines.push('  f' + e.f + ' cur=' + e.cur + ' chose=' + e.chose +
        ' evS=[' + e.evS.join(',') + ']' +
        ' deepS=[' + (e.deepS ? e.deepS.join(',') : '-') + ']' +
        ' evA=[' + e.evA.join(',') + ']' +
        ' realStraight=' + e.realStraight +
        ' realAlts=[' + e.realAlt.join(',') + ']');
    }
    traces.push(lines.join('\n'));
  });
}

var traces = [];
for (var s = 1000; s < 1012; s++) {
  runGame(s * 99931 + 7, traces);
}
console.log(traces.slice(0, 4).join('\n\n'));
