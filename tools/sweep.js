/* tools/sweep.js - 螺旋防止ガードのしきい値を大きなサンプルでA/B評価する
 *
 * 実行: node tools/sweep.js [ゲーム数/人数] [シード] [しきい値1,しきい値2,...]
 *
 * AI_SPIRAL_RUN の値を書き換えて各条件でベンチを実行し、
 * クラッシュ種別ごとの件数（特に self-trail）を比較する。
 * 複数のシード基地で反復し、サンプルノイズの影響を小さくする。
 */
'use strict';
var M = require('./model.js');
var C = M.C;

var COUNTS = [2, 3, 4, 5, 6];
var GAMES = parseInt(process.argv[2] || '12', 10);
var SEED_BASE = parseInt(process.argv[3] || '20260101', 10);
var THRESHOLDS = (process.argv[4] || '999,1,2,3,4').split(',').map(Number);
// 追加のシード基地（ノイズ低減用）
var EXTRA_BASES = [777001, 424242, 9090901];

function makeSettings(n) {
  var players = [];
  for (var i = 0; i < n; i++) {
    players.push({ name: 'CPU' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
  }
  return { count: n, showPersonality: true, players: players };
}

function runGame(seed, n) {
  M.seedRandom(seed);
  var state = Tron.game.createGame(makeSettings(n));
  var frames = 0;
  var crashes = { 'self-trail': 0, 'other-trail': 0, 'wall': 0, 'other-bike': 0, 'explosion': 0 };
  var turns = 0;
  var prevDirs = state.players.map(function (p) { return p.dir; });
  while (!state.ended && frames < C.FPS * 600) {
    prevDirs = state.players.map(function (p) { return p.dir; });
    Tron.game.step(state);
    frames++;
    if (state.crashLog) {
      state.crashLog.forEach(function (cl) {
        var key = String(cl.cause).replace(/:\d+$/, '');
        if (crashes[key] === undefined) crashes[key] = 0;
        crashes[key]++;
      });
      state.crashLog.length = 0;   // 二重計上防止
    }
    state.players.forEach(function (p, i) {
      if (p.dir !== prevDirs[i]) turns++;
    });
  }
  return { crashes: crashes, turns: turns, frames: frames, winner: state.winner };
}

function evaluate(th) {
  C.AI_SPIRAL_RUN = th;
  var agg = { games: 0, turns: 0, frames: 0, wins: 0 };
  var crashAgg = {};
  var bases = [SEED_BASE].concat(EXTRA_BASES);
  bases.forEach(function (base) {
    COUNTS.forEach(function (n) {
      for (var g = 0; g < GAMES; g++) {
        var seed = (base + n * 100003 + g * 7919) >>> 0;
        var r = runGame(seed, n);
        agg.games++;
        agg.turns += r.turns;
        agg.frames += r.frames;
        if (r.winner) agg.wins++;
        Object.keys(r.crashes).forEach(function (k) {
          crashAgg[k] = (crashAgg[k] || 0) + r.crashes[k];
        });
      }
    });
  });
  var total = 0;
  Object.keys(crashAgg).forEach(function (k) { total += crashAgg[k]; });
  return {
    th: th, total: total, crashAgg: crashAgg, agg: agg,
    turnsPerGame: agg.turns / agg.games,
    framesPerGame: agg.frames / agg.games,
    winRate: agg.wins / agg.games
  };
}

console.log('games=' + (COUNTS.length * GAMES * (1 + EXTRA_BASES.length)) +
  ' seedBases=' + ([SEED_BASE].concat(EXTRA_BASES).join(',')));
console.log('thresh | total | self | other-tr | wall | other-bk | expl | turns/g | frames/g | win%');
var results = THRESHOLDS.map(function (t) {
  var r = evaluate(t);
  var c = r.crashAgg;
  console.log(
    String(r.th).padStart(6) + ' |' +
    String(r.total).padStart(6) + ' |' +
    String(c['self-trail'] || 0).padStart(5) + ' |' +
    String(c['other-trail'] || 0).padStart(9) + ' |' +
    String(c['wall'] || 0).padStart(5) + ' |' +
    String(c['other-bike'] || 0).padStart(8) + ' |' +
    String(c['explosion'] || 0).padStart(5) + ' |' +
    r.turnsPerGame.toFixed(1).padStart(8) + ' |' +
    r.framesPerGame.toFixed(0).padStart(9) + ' |' +
    (100 * r.winRate).toFixed(1).padStart(5));
  return r;
});

var best = results.slice().sort(function (a, b) {
  return (a.crashAgg['self-trail'] || 0) - (b.crashAgg['self-trail'] || 0);
})[0];
console.log('\nself-trail 最少: threshold=' + best.th +
  ' (' + (best.crashAgg['self-trail'] || 0) + ')');

