/* probe.js - 衝突・袋路口の構造を可視化する調査ツール（ASCII出力のみ） */
'use strict';
var M = require('./model.js');
var C = M.C;

// ---- decide() をラップし、候補評価の統計を取る ----
var stat = {
  calls: 0,
  areaSaturated: 0,      // 3候補すべてが上限に達した回数
  areaDistinct: 0,       // 3候補の面積に差がある回数
  safeDistinct: 0,       // 安全ステップに差がある回数
  allTurnsZero: 0,       // 旋回候補が両方0（直進しか選べない）回数
  allBlocked: 0,         // 3候補とも0（回避不能）回数
  areaValues: {}         // 面積値のヒストグラム
};
var origDecide = Tron.ai.decide;
Tron.ai.decide = function (self, state) {
  var d = origDecide(self, state);
  var s = self.lastEvalSafes, a = self.lastEvalAreas;
  if (s && a) {
    stat.calls++;
    if (a[0] === C.AI_FLOOD_CAP && a[1] === C.AI_FLOOD_CAP && a[2] === C.AI_FLOOD_CAP) stat.areaSaturated++;
    if (a[0] !== a[1] || a[1] !== a[2]) stat.areaDistinct++;
    if (s[0] !== s[1] || s[1] !== s[2]) stat.safeDistinct++;
    if (s[1] === 0 && s[2] === 0) stat.allTurnsZero++;
    if (s[0] === 0 && s[1] === 0 && s[2] === 0) stat.allBlocked++;
    for (var i = 0; i < 3; i++) {
      var b = a[i] >= C.AI_FLOOD_CAP ? 'cap' : String(Math.floor(a[i] / 500) * 500);
      stat.areaValues[b] = (stat.areaValues[b] || 0) + 1;
    }
  }
  return d;
};

// ---- 危険 Sacrifice 時の局所マップを保存 ----
var dangerSnaps = {};
var origStep = Tron.game.step;
Tron.game.step = function (state) {
  // 各プレイヤーが危険（直進安全度 3 以下）に達した瞬間の局所情報を保存
  state.players.forEach(function (p) {
    if (p.state !== 'ride') return;
    if (p.lastEvalStraightSafe != null && p.lastEvalStraightSafe <= 3 &&
        p.lastEvalStraightSafe >= 0) {
      if (!dangerSnaps[p.id]) dangerSnaps[p.id] = [];
      if (dangerSnaps[p.id].length < 3) {
        dangerSnaps[p.id].push({
          f: state.frame,
          pos: { x: p.x, y: p.y }, dir: p.dir,
          safes: (p.lastEvalSafes || []).slice(),
          areas: (p.lastEvalAreas || []).slice(),
          ahead: (p.lastEvalSelfAhead || []).slice(),
          map: localMap(p, state, 14)
        });
      }
    }
  });
  return origStep(state);
};

// ---- 指定位置・方向のボックス内で最初に干るセルを列挙 ----
function blockers(pos, dir, self, state) {
  var b = M.boxOf(pos, dir);
  var cx1 = Math.floor(b.x1 + 0.5), cx2 = Math.floor(b.x2 + 0.5);
  var cy1 = Math.floor(b.y1 + 0.5), cy2 = Math.floor(b.y2 + 0.5);
  var out = [];
  for (var cy = cy1; cy <= cy2; cy++) {
    for (var cx = cx1; cx <= cx2; cx++) {
      var owner = state.grid[cy * C.ARENA + cx];
      if (owner === 0) continue;
      var age = ((state.playFrame - state.trailSeq[cy * C.ARENA + cx]) & 0xFFFF);
      var kind = owner === self.id + 1 ? 'self' : 'other';
      if (kind === 'self' && age <= C.TAIL_WINDOW) continue;   // ゲーム内では非衝突
      out.push(kind + '@' + cx + ',' + cy + '(age' + age + ')');
    }
  }
  return out;
}

// ---- 局所マップ（自分＝S、敵＝o、自機軌跡＝*、他機軌跡＝#、自由＝.） ----
function localMap(self, state, radius) {
  var lines = [];
  var cx0 = Math.floor(self.x + 0.5), cy0 = Math.floor(self.y + 0.5);
  for (var y = cy0 - radius; y <= cy0 + radius; y++) {
    if (y < 0 || y >= C.ARENA) continue;
    var row = '';
    for (var x = cx0 - radius; x <= cx0 + radius; x++) {
      if (x < 0 || x >= C.ARENA) { row += ' '; continue; }
      var o = state.grid[y * C.ARENA + x];
      if (x === cx0 && y === cy0) row += 'S';
      else if (o === 0) row += '.';
      else if (o === self.id + 1) row += '*';
      else row += '#';
    }
    lines.push(row);
  }
  return lines;
}

function runGame(seed, n) {
  M.seedRandom(seed);
  var state = Tron.game.createGame(M.makeSettings(n));
  var frames = 0;
  var crashes = [];
  while (!state.ended && frames < 6000) {
    var before = state.crashLog ? state.crashLog.length : 0;
    Tron.game.step(state);
    frames++;
    if (state.crashLog && state.crashLog.length > before) {
      for (var ci = before; ci < state.crashLog.length; ci++) {
        var cl = state.crashLog[ci];
        crashes.push({ cause: cl.cause, frame: cl.frame, pi: cl.id, hitAge: cl.hitAge });
      }
    }
  }
  return crashes;
}

// 計測実行
var SEEDS = [];
for (var s = 1; s <= 20; s++) SEEDS.push(s * 7919);

var allCrashes = [];
SEEDS.forEach(function (seed) {
  allCrashes = allCrashes.concat(runGame(seed, 4));
});

var byCause = {};
allCrashes.forEach(function (c) { byCause[c.cause] = (byCause[c.cause] || 0) + 1; });
console.log('games=' + SEEDS.length + ' crashes=' + allCrashes.length);
console.log('by cause: ' + JSON.stringify(byCause));
console.log('--- decide() 統計 ---');
console.log('calls=' + stat.calls +
  ' areaSaturated=' + stat.areaSaturated + '(' + (100 * stat.areaSaturated / stat.calls).toFixed(1) + '%)' +
  ' areaDistinct=' + stat.areaDistinct + '(' + (100 * stat.areaDistinct / stat.calls).toFixed(1) + '%)' +
  ' safeDistinct=' + stat.safeDistinct + '(' + (100 * stat.safeDistinct / stat.calls).toFixed(1) + '%)');
console.log('allTurnsZero=' + stat.allTurnsZero + '(' + (100 * stat.allTurnsZero / stat.calls).toFixed(1) + '%)' +
  ' allBlocked=' + stat.allBlocked + '(' + (100 * stat.allBlocked / stat.calls).toFixed(1) + '%)');
console.log('area histogram: ' + JSON.stringify(stat.areaValues));

// 危険時の局所マップを1例表示
var firstDanger = null;
for (var pid in dangerSnaps) {
  if (dangerSnaps[pid].length) { firstDanger = dangerSnaps[pid][0]; break; }
}
if (firstDanger) {
  console.log('--- 危険時の局所マップ例 (p f=' + firstDanger.f + ' dir=' + firstDanger.dir +
    ' safes=[' + firstDanger.safes.join(',') + '] ahead=[' + firstDanger.ahead.join(',') + ']) ---');
  firstDanger.map.forEach(function (r) { console.log('  ' + r); });
}

