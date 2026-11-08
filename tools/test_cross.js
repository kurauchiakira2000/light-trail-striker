/* ============================================================
 * tools/test_cross.js - 垂直交差の回帰テスト
 *  他人の軌跡を「垂直方向」に横切るときに、正しく衝突判定されるか
 *  （軌跡をすり抜けないか）を実ゲームロジックで確認する。
 *  実行: node tools/test_cross.js
 * ============================================================ */
'use strict';
global.window = global;
var path = require('path');
var fs = require('fs');
function load(f) { (0, eval)(fs.readFileSync(path.join(__dirname, '..', 'js', f), 'utf8')); }
load('config.js'); load('ai.js'); load('game.js');
var C = Tron.config;

// AI判断を無効化して「直進のみ」で再現させる（操作は game.js が本来担当）
var forcedDir = null;
Tron.ai.decide = function (self) { return forcedDir != null ? forcedDir[self.id] : self.dir; };

function setup(aPos, aDir, bPos, bDir) {
  var st = Tron.game.createGame({
    count: 2, showPersonality: false, players: [
      { name: 'A', colorIdx: 0, control: 'arrows', isHuman: false },
      { name: 'B', colorIdx: 1, control: 'arrows', isHuman: false }
    ]
  });
  st.phase = 'playing'; st.countFrame = 120; st.playFrame = 0;
  st.grid.fill(0); st.trailSeq.fill(0);
  var A = st.players[0], B = st.players[1];
  [A, B].forEach(function (p, i) {
    var cfg = i === 0 ? aPos : bPos;
    var dir = i === 0 ? aDir : bDir;
    p.x = cfg.x; p.y = cfg.y; p.dir = dir; p.state = 'ride';
    p.path = [{ x: cfg.x - C.DIRS[dir].x * (C.BIKE_LEN / 2), y: cfg.y - C.DIRS[dir].y * (C.BIKE_LEN / 2) }];
    p.nextTurnFrame = 1e9; p.lastDecisionFrame = -999;
  });
  forcedDir = [aDir, bDir];
  return st;
}

// Aが右進で水平軌跡を铺设し、Bが下進で垂直に横切る状況を再現
function testVerticalCross(crossX, label) {
  var st = setup({ x: 20, y: 100 }, 1, { x: crossX, y: 40 }, 2);
  var A = st.players[0], B = st.players[1];
  var frames = 0;
  while (frames < 60) { Tron.game.step(st); frames++; if (B.state !== 'ride') break; }
  var aTrailY = A.y;
  var crash = null;
  while (frames < 400 && B.state === 'ride') { Tron.game.step(st); frames++; }
  if (B.state !== 'ride') {
    var log = (st.crashLog || []).filter(function (l) { return l.id === 1; });
    crash = log.length ? log[log.length - 1] : { cause: 'unknown' };
  }
  var ok = !!crash;   // 衝突判定が発生していること（すり抜けでないこと）
  console.log('[' + label + '] Bの垂直横断 x=' + crossX + ' A軌跡y=' + aTrailY +
    ' → ' + (ok ? 'OK 衝突判定（' + crash.cause + '）' : '★NG すり抜け（衝突なし）'));
  return ok;
}

console.log('=== 垂直交差（他人の軌跡を垂直方向に横切る）回帰テスト ===');
var results = [];
var causes = [];
var r1 = testVerticalCross(60, '軌跡中ほど');   // A本体と重ならない位置 → 軌跡衝突になること
results.push(r1);
results.push(testVerticalCross(75, '軌跡終端付近'));  // A本体の直上 → バイク衝突になること
results.push(testVerticalCross(30, '軌跡始端付近'));
// 追加検証: 軌跡中ほどの交差では「他人の軌跡」原因であること
(function () {
  var st = setup({ x: 20, y: 100 }, 1, { x: 60, y: 40 }, 2);
  var B = st.players[1], frames = 0;
  while (frames < 60) { Tron.game.step(st); frames++; if (B.state !== 'ride') break; }
  while (frames < 400 && B.state === 'ride') { Tron.game.step(st); frames++; }
  var log = (st.crashLog || []).filter(function (l) { return l.id === 1; });
  var c = log.length ? log[log.length - 1].cause : 'none';
  var ok = c === 'other-trail';
  console.log('[' + '軌跡衝突' + '] 垂直横断 x=60 → ' + (ok ? 'OK 原因=' + c : '★NG 原因=' + c) +
    '（他人の軌跡として判定されること）');
  results.push(ok);
})();
var passed = results.filter(Boolean).length;
console.log('----------------------------------------');
console.log('結果: ' + passed + '/' + results.length + ' 成功');
if (passed !== results.length) process.exit(1);
console.log('全テストOK');
