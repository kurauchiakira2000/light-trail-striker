/* tools/pattern.js - 「同方向旋回の連鎖 → 軌跡衝突」を定量化
 *
 * 各ゲームで各プレイヤーの進行方向列（旋回のみ）を記録し、
 * クラッシュ時の直前N回の旋回が「同方向連続」だったかを数える。
 * さらに「クラッシュ直前の旋回列」を出力して原因をDecomposeする。
 */
'use strict';
var M = require('./model.js');
var C = M.C;
var Tron = global.Tron;

var turns = {};   // id -> [{f, from, to, stage}]

var origDecide = Tron.ai.decide;
Tron.ai.decide = function (self, state) {
  var prev = self._lastChose;
  var chosen = origDecide(self, state);
  self._lastChose = chosen;
  if (prev === undefined) prev = self.dir;
  if (chosen !== prev) {
    if (!turns[self.id]) turns[self.id] = [];
    turns[self.id].push({
      f: state.frame, from: prev, to: chosen, stage: self.lastEvalStage,
      safes: (self.lastEvalSafes || []).slice(),
      deepS: (self.lastEvalDeepSafes || []).slice()
    });
  }
  return chosen;
};

// 進行方向の連続性: from→to が同じ向きか
// dir 0=上 1=右 2=下 3=左。右旋回 = +1, 左旋回 = -1 (mod 4)
function turnSign(from, to) {
  var d = (to - from + 4) % 4;
  if (d === 1) return 'R';
  if (d === 3) return 'L';
  return 'X';
}

var agg = { crashes: 0, otherTrail: 0, sameRun3: 0, sameRun3Trail: 0, anyTrail: 0 };
var runHist = {};
var samples = [];

function runGame(seed) {
  M.seedRandom(seed);
  turns = {};
  var state = Tron.game.createGame(M.makeSettings(2));
  var frames = 0;
  while (!state.ended && frames < 8000) { Tron.game.step(state); frames++; }
  (state.crashLog || []).forEach(function (cl) {
    agg.crashes++;
    var cause = String(cl.cause).replace(/:\d+$/, '');
    var t = turns[cl.id] || [];
    // 直近3回の旋回が同方向か
    var last3 = t.slice(-3);
    var signs = last3.map(function (x) { return turnSign(x.from, x.to); });
    var same = signs.length === 3 && signs[0] !== 'X' && signs[0] === signs[1] && signs[1] === signs[2];
    if (cause === 'other-trail' || cause === 'self-trail') agg.anyTrail++;
    if (cause === 'other-trail') agg.otherTrail++;
    if (same) {
      agg.sameRun3++;
      if (cause === 'other-trail' || cause === 'self-trail') agg.sameRun3Trail++;
    }
    runHist[signs.join('')] = (runHist[signs.join('')] || 0) + 1;
    if (same && samples.length < 6) {
      samples.push('p' + cl.id + ' ' + cause + '@' + cl.frame + ' signs=' + signs.join('') +
        ' | ' + t.slice(-4).map(function (x) {
          return 'f' + x.f + ' ' + x.from + '->' + x.to + '(' + x.stage +
            ' S[' + x.safes.join(',') + '] D[' + x.deepS.join(',') + '])';
        }).join(' | '));
    }
  });
}

for (var s = 0; s < 40; s++) runGame(100000000 + s * 7919);
console.log('2人CPUゲーム 40本のクラッシュ総数: ' + agg.crashes);
console.log('  うち軌跡衝突(other/self-trail)  : ' + agg.anyTrail);
console.log('  直前3回が同方向連続の旋回       : ' + agg.sameRun3 +
  '（うち軌跡衝突 ' + agg.sameRun3Trail + '）');
console.log('  直前3回の方向パターン分布      : ' + JSON.stringify(runHist));
console.log('--- 同方向連続の例 ---');
samples.forEach(function (s) { console.log('  ' + s); });
