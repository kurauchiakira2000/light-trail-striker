/* tools/crash_report.js - 衝突原因の集計プローブ
 * 実行: node tools/crash_report.js [ゲーム数] [人数]
 * game.js の state.crashLog（スピン開始時の原因記録）を直接集計する。
 * ============================================================ */
'use strict';

// 共通判定モデル（tools/model.js）: ゲーム本体の読み込み
var M = require('./model.js');
var C = M.C;

function makeSettings(n) {
  var players = [];
  for (var i = 0; i < n; i++) {
    players.push({ name: 'CPU' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
  }
  return { count: n, showPersonality: true, players: players };
}

var GAMES = parseInt(process.argv[2] || '3', 10);
var N = parseInt(process.argv[3] || '6', 10);
var tally = {};
var durations = [];
var firstCrashFrame = [];

for (var g = 0; g < GAMES; g++) {
  var state = Tron.game.createGame(makeSettings(N));

  while (!state.ended && state.frame < C.FPS * 120) {
    Tron.game.step(state);
  }

  var logs = state.crashLog || [];
  logs.forEach(function (l) {
    var key = String(l.cause).replace(/:\d+$/, '');
    tally[key] = (tally[key] || 0) + 1;
  });
  if (logs.length) firstCrashFrame.push(logs[0].frame);
  durations.push(state.frame / C.FPS);
  console.log('--- G' + g + ' end: winner=' + (state.winner ? state.winner.name : 'draw') +
    ' frames=' + state.frame + ' (' + (state.frame / C.FPS).toFixed(1) + 's) crashes=' + logs.length + ' ---');
}

console.log('\n=== 衝突原因の集計 ===');
Object.keys(tally).forEach(function (k) { console.log('  ' + k + ': ' + tally[k]); });
var sum = durations.reduce(function (a, b) { return a + b; }, 0);
console.log('平均ゲーム時間: ' + (sum / durations.length).toFixed(1) + '秒');
if (firstCrashFrame.length) {
  var fsum = firstCrashFrame.reduce(function (a, b) { return a + b; }, 0);
  console.log('平均初回クラッシュフレーム: ' + (fsum / firstCrashFrame.length).toFixed(0));
}