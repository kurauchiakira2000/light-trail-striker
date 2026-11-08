/* tools/twon.js - 2人 CPU対CPUの衝突を追跡する診断
 * 各ゲームの軌跡（direction sequence）とクラッシュ種別を記録し、
 * 「3回右折で相手の軌跡に衝突」というパターンを確認する。
 */
'use strict';
var M = require('./model.js');   // ゲーム本体をグローバルへロード（Tron.* が使える）
var C = M.C;
var Tron = global.Tron;

// モデルの makeSettings を直接使用

function traceGame(seed, out) {
  M.seedRandom(seed);
  var state = Tron.game.createGame(M.makeSettings(2));
  var seq = {};   // id -> dir sequence (compact)
  var frames = 0;
  while (!state.ended && frames < 8000) {
    state.players.forEach(function (p, i) {
      if (!seq[i]) seq[i] = [];
      if (seq[i].length === 0 || seq[i][seq[i].length - 1] !== p.dir) seq[i].push(p.dir);
    });
    Tron.game.step(state); frames++;
  }
  state.crashLog.forEach(function (c) {
    var d = seq[c.id];
    var turns = 0, rightTurns = 0;
    for (var i = 1; i < d.length; i++) {
      var delta = ((d[i] - d[i - 1] + 4) % 4);
      if (delta === 1) rightTurns++;
      if (delta === 1 || delta === 3) turns++;
    }
    out.push({
      p: c.id, cause: c.cause, frame: c.frame,
      seq: d.join(''), turns: turns, rightTurns: rightTurns,
      frames: frames
    });
  });
}

var out = [];
for (var s = 1000; s < 1020; s++) {
  traceGame(s * 99931 + 7, out);
}
out.forEach(function (r) {
  console.log('p' + r.p + ' ' + r.cause + '@' + r.frame +
    ' seq=' + r.seq + ' totalTurns=' + r.turns + ' right=' + r.rightTurns);
});
