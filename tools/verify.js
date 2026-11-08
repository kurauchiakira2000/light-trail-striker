/* tools/verify.js - AIの「将来衝突予測」と実際の衝突結果の照合（差分テスト）
 *
 * 仮説: 「当たり判定の予測が間違っている」。
 *   各決定フレームで、AI の shallow 予測（safeSteps[i]）を保存する。
 *   実際に衝突したプレイヤーについて:
 *     生存フレーム数 = クラッシュフレーム − 最終決定フレーム
 *     予測安全ステップ = その決定時点の safes[選んだ方向]
 *   生存フレーム数 < 予測安全ステップ  ⇒ 予測が甘かった（楽観的誤り）
 *   生存フレーム数 > 予測安全ステップ  ⇒ 予測が厳しかった（保守的誤り）
 *   あわせて「その時点で安全な代替方向があったか」を集計する。
 */
'use strict';
var M = require('./model.js');
var C = M.C;
var Tron = global.Tron;

var lastDec = {};   // id -> {f, dir, chose, safes, deepS, area}

var origDecide = Tron.ai.decide;
Tron.ai.decide = function (self, state) {
  if (self.state !== 'ride') return origDecide(self, state);
  var chosen = origDecide(self, state);
  lastDec[self.id] = {
    f: state.frame, dir: self.dir, chose: chosen,
    safes: (self.lastEvalSafes || []).slice(),
    deepS: (self.lastEvalDeepSafes || []).slice(),
    area: (self.lastEvalAreas || []).slice()
  };
  return chosen;
};

// cands = [dir, (dir+3)%4, (dir+1)%4] の順 → 選んだ方向のインデックスを探す
function idxOf(dir, chose) {
  var cands = [dir, (dir + 3) % 4, (dir + 1) % 4];
  for (var i = 0; i < 3; i++) if (cands[i] === chose) return i;
  return -1;
}

var stats = {
  total: 0, optimistic: 0, pessimistic: 0, exact: 0,
  hadSafeAlt: 0, hadSafeAltAndCrashed: 0,
  byCause: {}, examples: []
};

function runGame(seed, n) {
  M.seedRandom(seed);
  lastDec = {};
  var state = Tron.game.createGame(M.makeSettings(n));
  var frames = 0, seen = 0;
  while (!state.ended && frames < C.FPS * 600) {
    Tron.game.step(state); frames++;
    if (state.crashLog && state.crashLog.length > seen) {
      for (var ci = seen; ci < state.crashLog.length; ci++) {
        var cl = state.crashLog[ci];
        seen = ci + 1;
        var cause = String(cl.cause).replace(/:\d+$/, '');
        stats.total++;
        stats.byCause[cause] = (stats.byCause[cause] || 0) + 1;
        var d = lastDec[cl.id];
        if (!d) continue;
        var survived = cl.frame - d.f;
        var ci2 = idxOf(d.dir, d.chose);
        var pred = ci2 >= 0 ? d.safes[ci2] : -1;
        // 選んだ方向が「その場 hospit」。クラッシュ方向と一致するか
        var wentStraight = (d.chose === d.dir);
        if (wentStraight) {
          if (survived < pred) stats.optimistic++;
          else if (survived > pred) stats.pessimistic++;
          else stats.exact++;
          // 代替方向（回左/回右）が安全だったか
          var altSafe = Math.max(d.safes[1], d.safes[2]);
          if (altSafe >= C.AI_LOOKAHEAD) {
            stats.hadSafeAlt++;
            if (survived < pred) stats.hadSafeAltAndCrashed++;
          }
          if (survived < pred && stats.examples.length < 12) {
            stats.examples.push('p' + cl.id + ' ' + cause + '@' + cl.frame +
              ' decided@f' + d.f + ' dir=' + d.dir +
              ' predSafe=' + pred + ' survived=' + survived +
              ' safes=[' + d.safes.join(',') + ']' +
              ' deepS=[' + d.deepS.join(',') + ']' +
              ' altSafe=' + altSafe);
          }
        }
      }
    }
  }
}

for (var n2 = 2; n2 <= 6; n2++) {
  for (var g = 0; g < 12; g++) {
    runGame((20260101 + n2 * 100003 + g * 7919) >>> 0, n2);
  }
}
console.log('総クラッシュ          : ' + stats.total);
console.log('  直進継続でクラッシュ : 予測より早く死亡（楽観的誤り）: ' + stats.optimistic);
console.log('                       予測より長く生存（保守的）      : ' + stats.pessimistic);
console.log('                       一致                            : ' + stats.exact);
console.log('  安全な代替方向あり   : ' + stats.hadSafeAlt +
  '（うち楽観的誤り: ' + stats.hadSafeAltAndCrashed + '）');
console.log('内訳: ' + JSON.stringify(stats.byCause));
console.log('--- 楽観的誤りの例 ---');
stats.examples.forEach(function (e) { console.log('  ' + e); });
