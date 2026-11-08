/* tools/bench.js - AI挙動のA/B検証用ベンチマーク（決定的・ASCII出力）
 *
 * 実行: node tools/bench.js [ゲーム数/人数] [シード]
 *   既定: 各人数(2..6) 12ゲーム、シードは人数ごとに固定 → 再現可能
 *
 * 計測項目:
 *   - 総クラッシュ数と内訳（self-trail / other-trail / wall / other-bike / explosion）
 *   - 自機軌跡による自滅（self-trail）の発生率 ← 最優先の最適化対象
 *   - 旋回数（ジグザグの指標: 1ゲームあたり）
 *   - 脚長（旋回間隔）の分布 ← 仕様5.2-6「最低12サイクル直進」の適合確認
 *   - 総走行フレーム数（生存時間）
 *   - 【仕様5.2】回避可能な衝突（分類A: AI回避失敗）の件数 ← 0件が理想
 */
'use strict';

var M = require('./model.js');
var C = M.C;

// ---- 決定的シード: 人数ごとに異なる固定シードを使用 ----
var COUNTS = [2, 3, 4, 5, 6];
var GAMES = parseInt(process.argv[2] || '12', 10);
var SEED_BASE = parseInt(process.argv[3] || '20260101', 10);

function makeSettings(n) {
  var players = [];
  for (var i = 0; i < n; i++) {
    players.push({ name: 'CPU' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
  }
  return { count: n, showPersonality: true, players: players };
}

// 脚長（旋回間隔）を計測するための decide ラッパ
var legInfo = {};      // id -> {leg: 現在の脚長, lastDir: 前の進行方向}
var legHist = [0, 0, 0, 0];   // 1-4 / 5-8 / 9-12 / 13+ フレーム
var legSum = 0, legCnt = 0, legMin = 999;
var origDecide = Tron.ai.decide;
Tron.ai.decide = function (self, state) {
  var d = origDecide(self, state);
  var li = legInfo[self.id];
  if (!li) { li = legInfo[self.id] = { leg: 0, lastDir: self.dir }; }
  if (d !== li.lastDir) {
    // 旋回が発生 → 直前の脚長を確定
    if (li.leg > 0) {
      legSum += li.leg; legCnt++;
      if (li.leg < legMin) legMin = li.leg;
      var b = li.leg <= 4 ? 0 : (li.leg <= 8 ? 1 : (li.leg <= 12 ? 2 : 3));
      legHist[b]++;
    }
    li.leg = 0;
    li.lastDir = d;
  } else {
    li.leg++;
  }
  return d;
};


function runGame(seed, n) {
  M.seedRandom(seed);
  legInfo = {}; legHist = [0, 0, 0, 0]; legSum = 0; legCnt = 0; legMin = 999;
  var state = Tron.game.createGame(makeSettings(n));
  var turns = 0;
  var prevDirs = state.players.map(function (p) { return p.dir; });
  var frames = 0;
  var crashes = { 'self-trail': 0, 'other-trail': 0, 'wall': 0, 'other-bike': 0, 'explosion': 0 };
  var avoidFails = 0;   // 分類A（AI回避失敗）
  var avoidTotal = 0;   // 衝突の全体数

  while (!state.ended && frames < C.FPS * 600) {
    prevDirs = state.players.map(function (p) { return p.dir; });
    var before = state.crashLog ? state.crashLog.length : 0;
    Tron.game.step(state);
    frames++;
    if (state.crashLog && state.crashLog.length > before) {
      for (var ci = before; ci < state.crashLog.length; ci++) {
        var cl = state.crashLog[ci];
        var key = String(cl.cause).replace(/:\d+$/, '');
        if (crashes[key] === undefined) crashes[key] = 0;
        crashes[key]++;
        avoidTotal++;
        // 分類A判定: 直進続行なのに安全な代替進路があった（=真の回避失敗）
        var p = state.players[cl.id];
        if (p && p.lastDecisionDir >= 0 && p.lastDecisionDir === cl.dir) {
          if (p.lastEvalTurnSafe >= C.AI_LOOKAHEAD) avoidFails++;
        }
      }
    }
    state.players.forEach(function (p, i) {
      if (p.dir !== prevDirs[i]) turns++;
    });
  }
  return {
    crashes: crashes, turns: turns, frames: frames,
    avoidFails: avoidFails, avoidTotal: avoidTotal,
    legHist: legHist.slice(), legSum: legSum, legCnt: legCnt, legMin: legMin,
    winner: state.winner
  };
}

var agg = { games: 0, turns: 0, frames: 0, avoidFails: 0, avoidTotal: 0 };
var crashAgg = {};
var legHistAll = [0, 0, 0, 0];
var legSumAll = 0, legCntAll = 0, legMinAll = 999;
var wins = 0, draws = 0, timeouts = 0;

COUNTS.forEach(function (n) {
  for (var g = 0; g < GAMES; g++) {
    var seed = (SEED_BASE + n * 100003 + g * 7919) >>> 0;
    var r = runGame(seed, n);
    agg.games++;
    agg.turns += r.turns;
    agg.frames += r.frames;
    agg.avoidFails += r.avoidFails;
    agg.avoidTotal += r.avoidTotal;
    Object.keys(r.crashes).forEach(function (k) {
      crashAgg[k] = (crashAgg[k] || 0) + r.crashes[k];
    });
    for (var i = 0; i < 4; i++) legHistAll[i] += r.legHist[i];
    legSumAll += r.legSum; legCntAll += r.legCnt;
    if (r.legMin < legMinAll) legMinAll = r.legMin;
    if (r.winner) wins++; else if (r.frames >= C.FPS * 600) timeouts++; else draws++;
  }
});

function pct(a, b) { return b > 0 ? (100 * a / b).toFixed(1) : '0.0'; }
var totalCrash = 0;
Object.keys(crashAgg).forEach(function (k) { totalCrash += crashAgg[k]; });

console.log('========================================');
console.log('AI benchmark  games=' + agg.games +
  '  seedBase=' + SEED_BASE + '  gamesPerN=' + GAMES);
console.log('----------------------------------------');
console.log('TOTAL CRASHES      : ' + totalCrash +
  '  (' + (totalCrash / agg.games).toFixed(2) + ' per game)');
Object.keys(crashAgg).sort(function (a, b) { return crashAgg[b] - crashAgg[a]; })
  .forEach(function (k) {
    console.log('  ' + k.padEnd(14) + ': ' + crashAgg[k] +
      '  (' + pct(crashAgg[k], agg.games) + '% of games)');
  });
console.log('SELF-TRAIL RATE    : ' + (crashAgg['self-trail'] || 0) +
  '  (' + ((crashAgg['self-trail'] || 0) / agg.games).toFixed(3) + ' per game)  <= MINIMIZE');
console.log('----------------------------------------');
console.log('turns / game       : ' + (agg.turns / agg.games).toFixed(1) + '   <= lower = less zigzag');
console.log('avg leg (frames)   : ' + (legCntAll > 0 ? (legSumAll / legCntAll).toFixed(1) : '-') +
  '   (min ' + (legMinAll === 999 ? '-' : legMinAll) + ')');
console.log('leg histogram      : 1-4:' + legHistAll[0] + ' / 5-8:' + legHistAll[1] +
  ' / 9-12:' + legHistAll[2] + ' / 13+:' + legHistAll[3] +
  '   (spec 5.2-6: legs < 12 must be rare)');
console.log('short legs (<12)   : ' + (legHistAll[0] + legHistAll[1] + legHistAll[2]) +
  '  (' + pct(legHistAll[0] + legHistAll[1] + legHistAll[2], legCntAll) + '% of legs)');
console.log('avg game frames    : ' + (agg.frames / agg.games).toFixed(0) +
  '  (' + (agg.frames / agg.games / C.FPS).toFixed(1) + 's)');
console.log('wins/draws/timeout : ' + wins + ' / ' + draws + ' / ' + timeouts);
console.log('----------------------------------------');
console.log('SPEC 5.2 AVOIDABLE : ' + agg.avoidFails + ' of ' + agg.avoidTotal +
  ' crashes   (0 is ideal)');
console.log('AI stats           : turn=' + Tron.ai.stats.turn + ' emerg=' + Tron.ai.stats.emerg +
  ' hold=' + Tron.ai.stats.hold + ' margin=' + Tron.ai.stats.margin +
  ' seedBlocked=' + Tron.ai.stats.seedBlocked + ' spiralBlock=' + Tron.ai.stats.spiralBlock);
console.log('========================================');
