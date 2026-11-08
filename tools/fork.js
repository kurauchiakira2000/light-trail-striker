/* tools/fork.js - 「その旋回以外なら生存できたか」を forked simulation でground truth 化する
 *
 * 2人CPUゲームを再現し、���ッシュしたプレイヤーの決定フレームに
 * 「別の候補を強制選択」して再実行する。ゲームは決定論的なため、
 * 同じシード・同じ乱数系列で分岐実験できる。
 *
 * 出力:
 *   - クラッシュした決定フレームと、そのフレームの候補評価
 *   - 各代替候補を強制した場合の生存結果（クラッシュ種別・生存フレーム）
 */
'use strict';
var M = require('./model.js');
var C = M.C;
var Tron = global.Tron;

var origDecide = Tron.ai.decide;

function runGame(seed, opts) {
  // opts: {forceFrame, forceId, forceDir}  指定したフレームで指定方向を強制
  var forceFrame = opts && opts.forceFrame;
  var forceId = opts && opts.forceId;
  var forceDir = opts && opts.forceDir;
  var decisions = [];   // クラッシュプレイヤー分の決定ログ

  Tron.ai.decide = function (self, state) {
    if (forceFrame !== undefined && state.frame === forceFrame &&
        self.id === forceId && self.state === 'ride') {
      // 強制: 逆走(180度反転)以外の指定方向を返す
      if (forceDir !== (self.dir + 2) % 4) {
        decisions.push({
          f: state.frame, id: self.id, forced: true, dir: self.dir, chose: forceDir,
          safes: (self.lastEvalSafes || []).slice(),
          deepS: (self.lastEvalDeepSafes || []).slice(),
          areas: (self.lastEvalAreas || []).slice(),
          stage: self.lastEvalStage
        });
        self.lastDecisionDir = forceDir;
        self.lastDecisionFrame = state.frame;
        self.nextTurnFrame = state.frame + C.AI_TURN_COOLDOWN;
        return forceDir;
      }
    }
    var chosen = origDecide(self, state);
    if (self.state === 'ride') {
      decisions.push({
        f: state.frame, id: self.id, forced: false, dir: self.dir, chose: chosen,
        safes: (self.lastEvalSafes || []).slice(),
        deepS: (self.lastEvalDeepSafes || []).slice(),
        areas: (self.lastEvalAreas || []).slice(),
        stage: self.lastEvalStage
      });
    }
    return chosen;
  };

  M.seedRandom(seed);
  var state = Tron.game.createGame(M.makeSettings(2));
  var frames = 0;
  while (!state.ended && frames < 8000) { Tron.game.step(state); frames++; }
  Tron.ai.decide = origDecide;
  var crashes = (state.crashLog || []).map(function (c) {
    return { id: c.id, cause: String(c.cause).replace(/:\d+$/, ''), frame: c.frame };
  });
  return { crashes: crashes, decisions: decisions, frames: frames, state: state };
}

function crashedId(res) { return res.crashes.length ? res.crashes[0].id : -1; }

// 旋回方向の符号: +1=右旋回, -1=左旋回
function rotSign(from, to) {
  var d = (to - from + 4) % 4;
  if (d === 1) return 'R';
  if (d === 3) return 'L';
  return 'X';
}

var SEEDS = [];
for (var s = 0; s < 40; s++) SEEDS.push(100000000 + s * 7919);

var agg = {
  games: 0, crashes: 0, spiral: 0,
  forks: 0, altSurvived: 0, altTrail: 0, altCrash: 0,
  chosenSurvived: 0
};
var samples = [];

SEEDS.forEach(function (seed) {
  var base = runGame(seed);
  if (!base.crashes.length) return;
  agg.games++;
  var cl = base.crashes[0];
  agg.crashes++;
  var pid = cl.id;
  // 当該プレイヤーの決定ログ（クラッシュ前）に限定
  var decs = base.decisions.filter(function (d) { return d.id === pid; });
  // 直近3回の旋回が同方向か
  var turnLog = decs.filter(function (d) { return d.forced || (d.chose !== d.dir); });
  var last3 = turnLog.slice(-3);
  var signs = last3.map(function (d) { return rotSign(d.dir, d.chose); });
  var spiral = signs.length === 3 && signs[0] === signs[1] && signs[1] === signs[2];
  if (spiral) agg.spiral++;

  // クラッシュ直前200フレーム以内の決定を分岐対象にする
  var cand = decs.filter(function (d) { return cl.frame - d.f <= 200 && d.f < cl.frame; });
  cand = cand.slice(-6);
  if (!cand.length) return;

  // ★重要: 螺旋の先頭（3連続同方向旋回の1回目-turn）を分岐対象に追加する。
  //   末尾の旋回では既に袋路口確定で代替avored changes don't help.
  if (spiral && turnLog.length >= 3) {
    var firstOfRun = turnLog[turnLog.length - 3];
    if (cand.indexOf(firstOfRun) < 0) cand.unshift(firstOfRun);
  }

  cand.forEach(function (d) {
    var cands = [d.dir, (d.dir + 3) % 4, (d.dir + 1) % 4];
    var chosenIdx = cands.indexOf(d.chose);
    // 代替候補: 選んだもの以外（直進以外を優先）
    var alts = [];
    for (var i = 0; i < 3; i++) if (i !== chosenIdx) alts.push(i);
    alts.forEach(function (ai) {
      var res = runGame(seed, { forceFrame: d.f, forceId: pid, forceDir: cands[ai] });
      agg.forks++;
      var stillCrashed = res.crashes.some(function (c) { return c.id === pid; });
      if (!stillCrashed) {
        agg.altSurvived++;
        if (spiral) {
          var s2 = samples.length < 12
            ? ('seed' + seed + ' ' + cl.cause + '@' + cl.frame + ' spiral=' + signs.join('') +
               ' fork@f' + d.f + ' ' + d.stage + ' D[' + d.deepS.join(',') + ']' +
               ' A[' + d.areas.join(',') + ']' +
               ' chose=' + cands[chosenIdx] + ' alt=' + cands[ai] + ' => SURVIVED')
            : null;
          if (s2) samples.push(s2);
        }
      } else {
        agg.altCrash++;
      }
    });
  });
});

console.log('2P 40ゲーム: クラッシュ' + agg.crashes + ' / うち螺旋(LLL/RRR)' + agg.spiral);
console.log('  分岐数: ' + agg.forks);
console.log('  代替候補で生存できた分岐: ' + agg.altSurvived +
            ' (素の選択でも存活した可能性を含む) / 依然クラッシュ: ' + agg.altCrash);
console.log('--- 螺旋で代替が生存した例 ---');
samples.forEach(function (x) { console.log('  ' + x); });
