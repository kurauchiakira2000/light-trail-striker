/* tools/seedtest.js - floodSeed が「壁の向こう側」のシードを返していないか検証
 *
 * 前提: floodSeed は候補位置の前方へ走査し「最初の空きセル」を返す。
 *   もし途中で軌跡セルの壁を越えて、さらに奥の空きセルを返다면、
 *   floodArea は「到達不可能な領域の広さ」を測ることになり、
 *   広域面積（段階2）が無関係な方向を「広い」と誤判定する。
 *   → CPUが同じ方向に旋回し続けて螺旋状-Jewish包に嵌まる原因。
 */
'use strict';
var M = require('./model.js');
var C = M.C;
var Tron = global.Tron;

// ai.js と同じ floodSeed ロジックを再現（(grid 走査のみ)）
function seedScan(nxt, dir, state) {
  var d = C.DIRS[dir];
  for (var k = 0; k <= C.AI_FAR_LOOKAHEAD; k++) {
    var px = nxt.x + d.x * (C.BIKE_LEN + k);
    var py = nxt.y + d.y * (C.BIKE_LEN + k);
    var cx = Math.floor(px + 0.5), cy = Math.floor(py + 0.5);
    if (cx < 0 || cx >= C.ARENA || cy < 0 || cy >= C.ARENA) return { k: k, seed: null, out: true };
    if (state.grid[cy * C.ARENA + cx] === 0) return { k: k, seed: { x: px, y: py }, out: false };
  }
  return { k: -1, seed: null, out: false };
}

// 前方から壁（七）を сделать: 候補位置の前方 3 セルに他プレイヤーの軌跡を置く
function test() {
  M.seedRandom(4242);
  var state = Tron.game.createGame(M.makeSettings(2));
  var p = state.players[0];
  // 進行方向=右(1) とし、前方 3 セル（30px）に他人の軌跡の壁を置く
  var dir = 1;
  var wallCells = [];
  for (var i = 1; i <= 4; i++) {
    var cx = Math.floor((p.x + i * 10) + 0.5), cy = Math.floor(p.y + 0.5);
    wallCells.push([cx, cy]);
  }
  // 他プレイヤーの軌跡としてマーク
  wallCells.forEach(function (c) {
    state.grid[c[1] * C.ARENA + c[0]] = 2;   // owner = id1+1
    state.trailSeq[c[1] * C.ARENA + c[0]] = state.playFrame;
  });
  var np = { x: p.x + 1, y: p.y };   // 直進候補位置（1px先）
  var r = seedScan(np, dir, state);
  console.log('前方に軌跡の壁: ' + wallCells.length + ' セル');
  console.log('floodSeed 走査結果: k=' + r.k + ' seed=' +
    (r.seed ? ('(' + r.seed.x + ',' + r.seed.y + ')') : 'null'));
  if (r.seed) {
    var sx = Math.floor(r.seed.x + 0.5);
    console.log('  → 壁の向こう側? wall at x=' + wallCells[0][0] + ', seed at x=' + sx +
      (sx > wallCells[0][0] ? '  ★壁を飛び越えている（バグ）' : '  (壁の手前)'));
  }
}
test();
