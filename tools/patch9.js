/* ai.js: deep 安全度を「静的障害物のみ」で算出する
 *
 *  問題: patch8 で deep 安全度には hits() を使ったため、
 *    他機バイクの直線外挿（48フレーム先まで）と爆発半径の拡大が
 *    偽の「衝突」を作り、deep 値が誤って小さく判定されていた。
 *
 *  対策: 深い先読みは「外壁・軌跡グリッド（自機軌跡含む）」のみを見る
 *    静的スキャンで行う。他機・爆発は毎フレーム変動するため、
 *    遠方の外挿は誤判定の温床であり、短距離(shallow)の判定に任せる。
 */
'use strict';
var fs = require('fs');
var p = 'c:/develop/tron_3rd_next2/js/ai.js';
var src = fs.readFileSync(p, 'utf8');

function rep(oldB, newB, label) {
  if (src.indexOf(oldB) < 0) { console.error('MISMATCH: ' + label); process.exit(1); }
  src = src.replace(oldB, newB);
}

// ---- 1) 静的スキャン用ヘルパ追加（safeSteps の直後） ----
rep(
[
  '  /* フラッドフィル: 選択可能な生存空間（Free Space）の広さを評価'
].join('\n'),
[
  '  // 静的障害物（外壁・軌跡グリッド）のみを見る当たり判定。',
  '  //   他機バイク・爆発は含めない（遠方では挙動が予測できず外挿が誤判定になるため）。',
  '  function hitsStatic(pos, dir, self, state, frameOffset) {',
  '    var b = bikeBox(pos, dir);',
  '    if (b.x1 <= 0 || b.x2 >= ARENA || b.y1 <= 0 || b.y2 >= ARENA) return true;',
  '    var cx1 = cellOf(b.x1), cx2 = cellOf(b.x2);',
  '    var cy1 = cellOf(b.y1), cy2 = cellOf(b.y2);',
  '    for (var cy = cy1; cy <= cy2; cy++) {',
  '      if (cy < 0 || cy >= ARENA) return true;',
  '      for (var cx = cx1; cx <= cx2; cx++) {',
  '        if (cx < 0 || cx >= ARENA) return true;',
  '        var idx = cellIdx(cx, cy);',
  '        var owner = state.grid[idx];',
  '        if (owner === 0) continue;',
  '        if (self && owner === self.id + 1) {',
  '          // 自機軌跡: テールウィンドウ内はゲーム上も非衝突なので除外する',
  '          var age = ((state.playFrame + (frameOffset || 0)) - state.trailSeq[idx]) & 0xFFFF;',
  '          if (age <= C.TAIL_WINDOW) continue;',
  '        }',
  '        return true;',
  '      }',
  '    }',
  '    return false;',
  '  }',
  '',
  '  // 静的障害物だけを見る「深い先読み」安全ステップ数。',
  '  //   袋路（デッドエンド）を視認するために AI_SAFE_LOOKAHEAD まで先読みする。',
  '  function safeStepsStatic(fromPos, dir, self, state, checkStart, limit) {',
  '    var lim = limit || C.AI_SAFE_LOOKAHEAD;',
  '    var pos = fromPos;',
  '    if (checkStart && hitsStatic(pos, dir, self, state, 0)) return 0;',
  '    for (var i = 1; i <= lim; i++) {',
  '      pos = step(pos, dir);',
  '      if (hitsStatic(pos, dir, self, state, i)) return i - 1;',
  '    }',
  '    return lim;',
  '  }',
  '',
  '  /* フラッドフィル: 選択可能な生存空間（Free Space）の広さを評価'
].join('\n'),
'insert hitsStatic'
);

fs.writeFileSync(p, src, 'utf8');
console.log('OK: added hitsStatic/safeStepsStatic');
