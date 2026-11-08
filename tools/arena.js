/* tools/arena.js - 2人CPU対CPUのクラッシュ 순간のアリーナ地図をダンプする
 *
 *   .  = 空きセル
 *   1  = 自機（p0）の軌跡
 *   2  = 相手（p1）の軌跡
 *   A  = 自機の現在位置（後端）
 *   B  = 相手の現在位置（後端）
 *   X  = 相手的一次方向の直進先（衝突想定位置）
 */
'use strict';
var M = require('./model.js');
var C = M.C;
var Tron = global.Tron;

function dump(seed, target) {
  M.seedRandom(seed);
  var state = Tron.game.createGame(M.makeSettings(2));
  var frames = 0;
  var crash = null;
  var orig = Tron.ai.decide;
  while (!state.ended && frames < 8000) {
    Tron.game.step(state); frames++;
    if (state.crashLog && state.crashLog.length) {
      crash = state.crashLog[state.crashLog.length - 1];
      if (!target || crash.cause.indexOf(target) === 0) break;
    }
  }
  if (!crash) { console.log('seed ' + seed + ': crashなし'); return; }
  console.log('=== seed=' + seed + ' crash: p' + crash.id + ' ' + crash.cause +
    ' @f' + crash.frame + ' ===');
  var g = state.grid;
  for (var y = 0; y < C.ARENA; y += 2) {
    var row = '';
    for (var x = 0; x < C.ARENA; x += 2) {
      var o = g[y * C.ARENA + x];
      row += (o === 0 ? '.' : (o === 1 ? '1' : '2'));
    }
    console.log(row);
  }
  var p0 = state.players[0], p1 = state.players[1];
  console.log('p0 pos=(' + p0.x + ',' + p0.y + ') dir=' + p0.dir +
    '  p1 pos=(' + p1.x + ',' + p1.y + ') dir=' + p1.dir);
  console.log('（地図は 2px 間隔。X=軸位置は自機 p0）');
}

dump(parseInt(process.argv[2] || '100730455', 10), process.argv[3] || 'other-trail');
