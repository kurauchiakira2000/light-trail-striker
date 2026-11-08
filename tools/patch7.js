/* ai.js: 詳細安全評価に AI_SAFE_LOOKAHEAD(48) を導入し、袋路（デッドエンド）を視認する
 *  - safeSteps() に limit 引数を追加（既定 AI_LOOKAHEAD）
 *  - 候補ごとに「深い先読みの安全度」を追加し、24で飽和する安全度を解消する
 *  - 段階1（安全性の優先比較）はこの「飽和解消後の安全度」で判定する
 */
'use strict';
var fs = require('fs');
var p = 'c:/develop/tron_3rd_next2/js/ai.js';
var src = fs.readFileSync(p, 'utf8');

function rep(oldB, newB, label) {
  if (src.indexOf(oldB) < 0) { console.error('MISMATCH: ' + label); process.exit(1); }
  src = src.replace(oldB, newB);
}

// ---- 1) safeSteps に limit 引数 ----
rep(
[
  '  // 進める安全なステップ数（0 = 直後衝突）。逆方向は呼び出し側で除外する。',
  '  // checkStart: true の場合、開始位置そのもの（旋回後のジャンプ位置等）の',
  '  //  当たり判定も行い、そこが既に塞がっていれば 0 を返す。',
  '  function safeSteps(fromPos, dir, self, state, checkStart) {',
  '    var pos = fromPos;',
  '    if (checkStart && hits(pos, dir, self, state, 0)) return 0;',
  '    for (var i = 1; i <= C.AI_LOOKAHEAD; i++) {',
  '      pos = step(pos, dir);',
  '      if (hits(pos, dir, self, state, i)) return i - 1;',
  '    }',
  '    return C.AI_LOOKAHEAD;',
  '  }'
].join('\n'),
[
  '  // 進める安全なステップ数（0 = 直後衝突）。逆方向は呼び出し側で除外する。',
  '  // checkStart: true の場合、開始位置そのもの（旋回後のジャンプ位置等）の',
  '  //  当たり判定も行い、そこが既に塞がっていれば 0 を返す。',
  '  // limit: 先読み上限。AI_LOOKAHEAD(24)では「24以上安全」が飽和して',
  '  //   自機軌跡の袋路（デッドエンド）を見抜けないため、',
  '  //   詳細評価では AI_SAFE_LOOKAHEAD(48) まで先読みする。',
  '  function safeSteps(fromPos, dir, self, state, checkStart, limit) {',
  '    var lim = limit || C.AI_LOOKAHEAD;',
  '    var pos = fromPos;',
  '    if (checkStart && hits(pos, dir, self, state, 0)) return 0;',
  '    for (var i = 1; i <= lim; i++) {',
  '      pos = step(pos, dir);',
  '      if (hits(pos, dir, self, state, i)) return i - 1;',
  '    }',
  '    return lim;',
  '  }'
].join('\n'),
'safeSteps'
);

fs.writeFileSync(p, src, 'utf8');
console.log('OK: patched safeSteps');
