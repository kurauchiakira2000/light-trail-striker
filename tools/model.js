/* ============================================================
 * tools/model.js - 検証ハーネス共通の判定モデル
 *  ゲーム本体（js/*.js）を読み込み、ゲームと同一ルールで
 *  「その位置・向きが衝突するか」「代替進路がどれだけ安全か」を判定する。
 *  simulate.js / avoid_fail_report.js 共通利用。
 * ============================================================ */
'use strict';

// ブラウザ環境のスタブ
global.window = global;

var path = require('path');
var fs = require('fs');

function load(f) {
  var src = fs.readFileSync(path.join(__dirname, '..', 'js', f), 'utf8');
  (0, eval)(src);   // グローバル（window=global）へ評価
}

load('config.js');
load('ai.js');
load('game.js');

var C = Tron.config;

function makeSettings(n) {
  var players = [];
  for (var i = 0; i < n; i++) {
    players.push({ name: 'CPU' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
  }
  return { count: n, showPersonality: true, players: players };
}

// 位置(後端基準)＋方向からバイクの論理バウンディングボックス
function boxOf(pos, dir) {
  var horiz = (dir === 1 || dir === 3);
  var hl = horiz ? C.BIKE_LEN / 2 : C.BIKE_WID / 2;
  var hw = horiz ? C.BIKE_WID / 2 : C.BIKE_LEN / 2;
  var cx = pos.x + C.DIRS[dir].x * (C.BIKE_LEN / 2);
  var cy = pos.y + C.DIRS[dir].y * (C.BIKE_LEN / 2);
  return { x1: cx - hl, x2: cx + hl, y1: cy - hw, y2: cy + hw };
}

// 指定位置・方向が衝突するか（外壁 / 軌跡グリッド / 他バイク本体 / 爆発範囲）
function hitsAt(pos, dir, self, state, frameOffset) {
  var fo = frameOffset || 0;   // 先読みオフセット（爆発半径の拡大等に反映）
  var b = boxOf(pos, dir);
  if (b.x1 <= 0 || b.x2 >= C.ARENA || b.y1 <= 0 || b.y2 >= C.ARENA) return true;
  var cx1 = Tron.game.cellOf(b.x1), cx2 = Tron.game.cellOf(b.x2);
  var cy1 = Tron.game.cellOf(b.y1), cy2 = Tron.game.cellOf(b.y2);
  for (var cy = cy1; cy <= cy2; cy++) {
    if (cy < 0 || cy >= C.ARENA) return true;
    for (var cx = cx1; cx <= cx2; cx++) {
      if (cx < 0 || cx >= C.ARENA) return true;
      var idx = cy * C.ARENA + cx;
      var owner = state.grid[idx];
      if (owner === 0) continue;
      if (owner === self.id + 1) {
        // 自機軌跡: テールウィンドウ内のみ除外（ゲームと同一ルール）
        var age = ((state.playFrame + (frameOffset || 0)) - state.trailSeq[idx]) & 0xFFFF;
        if (age <= C.TAIL_WINDOW) continue;
      }
      return true;
    }
  }
  // 他プレイヤーのバイク本体との重複（ゲーム checkCollisions (3) と同一ルール）
  for (var pi = 0; pi < state.players.length; pi++) {
    var op = state.players[pi];
    if (op === self) continue;
    if (op.state !== 'ride' && op.state !== 'spin') continue;
    var ob = boxOf({ x: op.x, y: op.y }, op.dir);
    if (b.x1 < ob.x2 && b.x2 > ob.x1 && b.y1 < ob.y2 && b.y2 > ob.y1) return true;
  }
  // 爆発範囲の回避（5.2: 爆発範囲を可能な限り回避）
  for (var ei = 0; ei < state.players.length; ei++) {
    var eo = state.players[ei];
    if (eo === self) continue;
    if (eo.state !== 'explode') continue;
    var er = eo.expl.r + fo;   // 先読み分（fo）px だけ半径拡大する
    if (er > C.BOOM_MAX) er = C.BOOM_MAX;
    var dx = b.x1 + (b.x2 - b.x1) / 2 - eo.expl.x;   // 候補位置のボックス中心 − 爆発中心
    var dy = b.y1 + (b.y2 - b.y1) / 2 - eo.expl.y;
    if (Math.sqrt(dx * dx + dy * dy) < er) return true;
  }
  return false;
}

// 進める安全なステップ数（0 = 直後衝突）
function safeStepsFrom(pos, dir, self, state, limit) {
  var p = pos;
  for (var i = 1; i <= limit; i++) {
    p = { x: p.x + C.DIRS[dir].x, y: p.y + C.DIRS[dir].y };
    if (hitsAt(p, dir, self, state, i)) return i - 1;
  }
  return limit;
}

// 旋回フレームの後端位置（ゲーム turnJump と同一式: 新基準 = 古い基準(1gridスナップ済み) + 新進行方向×1px）
function turnPos(pos, fromDir, toDir) {
  var sx = Math.round(pos.x / 3) * 3;
  var sy = Math.round(pos.y / 3) * 3;
  var b = C.DIRS[toDir];
  var result = { x: sx + b.x * 1, y: sy + b.y * 1 };
  // スナップ後の結果が元のposと同じセルなら、スナップを適用せず元のposから1px移動
  if (Tron.game.cellOf(result.x) === Tron.game.cellOf(pos.x) && Tron.game.cellOf(result.y) === Tron.game.cellOf(pos.y)) {
    result = { x: pos.x + b.x * 1, y: pos.y + b.y * 1 };
  }
  return result;
}

/* 【仕様5.2 検証】直進以外の進路（左折/右折）がどれだけ安全だったかを再計算する。
 *  安全ステップが AI_LOOKAHEAD 以上なら「十分安全な代替進路があった」＝回避可能な衝突。 */
function bestAlternativeInfo(pos, dir, self, state) {
  var best = 0, bestDir = -1;
  var alts = [(dir + 3) % 4, (dir + 1) % 4];
  for (var i = 0; i < alts.length; i++) {
    var nd = alts[i];
    var land = turnPos(pos, dir, nd);
    if (hitsAt(land, nd, self, state, 0)) continue;   // その場で衝突する候補は不可
    var s = safeStepsFrom(land, nd, self, state, C.AI_LOOKAHEAD);
    if (s > best) { best = s; bestDir = nd; }
  }
  return { steps: best, dir: bestDir };
}

function bestAlternativeSafeSteps(pos, dir, self, state) {
  return bestAlternativeInfo(pos, dir, self, state).steps;
}

// 決定論的な乱数（再現用）: mulberry32
function seedRandom(seed) {
  var s = seed >>> 0;
  Math.random = function () {
    s = (s + 0x6D2B79F5) >>> 0;
    var t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return function () { return s >>> 0; };
}

module.exports = {
  C: C,
  load: load,
  makeSettings: makeSettings,
  boxOf: boxOf,
  hitsAt: hitsAt,
  safeStepsFrom: safeStepsFrom,
  turnPos: turnPos,
  bestAlternativeSafeSteps: bestAlternativeSafeSteps,
  bestAlternativeInfo: bestAlternativeInfo,
  seedRandom: seedRandom
};
