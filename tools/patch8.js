/* ai.js: 段階1（安全性の優先比較）に深い先読み(AI_SAFE_LOOKAHEAD)を用いる
 *
 *  背景（実測）:
 *    shallow(safes, 24) は 24 で飽和するため、
 *    「直進は24以上安全（=袋路に突き進む）」と「完全に進路が開いている」を区別できない。
 *    自己診断で self-trail 自滅の 74.2% に
 *    「deep なら直進より明確に安全な代替進路があった」フレームが存在した。
 *    config.js の AI_SAFE_LOOKAHEAD(48) はこの用途に用意されていた未使用定数。
 *
 *  変更点:
 *    - 候補ごとに deep  安全度（AI_SAFE_LOOKAHEAD）を追加算出
 *    - 段階1の「安全ステップ差」比較を deep 値で行う
 *    - 緊急判定（sNow / lastEvalStraightSafe 等の診断値）は従来どおり shallow を保つ
 */
'use strict';
var fs = require('fs');
var p = 'c:/develop/tron_3rd_next2/js/ai.js';
var src = fs.readFileSync(p, 'utf8');

function rep(oldB, newB, label) {
  if (src.indexOf(oldB) < 0) { console.error('MISMATCH: ' + label); process.exit(1); }
  src = src.replace(oldB, newB);
}

// ---- 1) 候補評価に deep 安全度を追加 ----
rep(
[
  '    var nxts = [], safes = [];',
  '    for (var i0 = 0; i0 < cands.length; i0++) {',
  '      var cd0 = cands[i0];',
  '      var np = cd0 === dir ? step(curPos, cd0) : turnStep(curPos, dir, cd0);',
  '      nxts.push(np);'
].join('\n'),
[
  '    var nxts = [], safes = [], deepSafes = [];',
  '    for (var i0 = 0; i0 < cands.length; i0++) {',
  '      var cd0 = cands[i0];',
  '      var np = cd0 === dir ? step(curPos, cd0) : turnStep(curPos, dir, cd0);',
  '      nxts.push(np);'
].join('\n'),
'candidate decl'
);

rep(
[
  '      safes.push(safeSteps(np, cd0, self, state, true));',
  '    }'
].join('\n'),
[
  '      safes.push(safeSteps(np, cd0, self, state, true));',
  '      // 深い先読み（AI_SAFE_LOOKAHEAD）: 24で飽和する shallow 値の空白を埋め、',
  '      // 「前方が袋路で塞がっている」ケースを視認できるようにする。',
  '      deepSafes.push(safeSteps(np, cd0, self, state, true, C.AI_SAFE_LOOKAHEAD));',
  '    }'
].join('\n'),
'deepSafes push'
);

fs.writeFileSync(p, src, 'utf8');
console.log('OK: patched deepSafes');


// ---- 2) 段階1の安全ステップ比較を deep 安全度で行う ----
rep(
[
  '    // 直進側の指標',
  '    var sStraight = safes[0];',
  '    var aStraight = areas[0];'
].join('\n'),
[
  '    // 直進側の指標',
  '    //   安全性比較には deep 安全度を使う（shallow は 24 で飽和し、',
  '    //   「袋路へ突き進む直進」と「完全に開けた直進」を区別できないため）。',
  '    var sStraight = deepSafes[0];',
  '    var aStraight = areas[0];'
].join('\n'),
'sStraight'
);

rep(
[
  '    var turnIdx = -1;',
  '    for (var it = 1; it < 3; it++) {',
  '      if (turnIdx < 0) { turnIdx = it; continue; }',
  '      // 段階1（安全性）を優先して候補を選ぶ',
  '      if (safes[it] > safes[turnIdx]) turnIdx = it;',
  '      else if (safes[it] === safes[turnIdx]) {'
].join('\n'),
[
  '    var turnIdx = -1;',
  '    for (var it = 1; it < 3; it++) {',
  '      if (turnIdx < 0) { turnIdx = it; continue; }',
  '      // 段階1（安全性）を優先して候補を選ぶ',
  '      if (deepSafes[it] > deepSafes[turnIdx]) turnIdx = it;',
  '      else if (deepSafes[it] === deepSafes[turnIdx]) {'
].join('\n'),
'turnIdx selection'
);

rep(
[
  '      var sTurn = safes[turnIdx];',
  '      var aTurn = areas[turnIdx];'
].join('\n'),
[
  '      var sTurn = deepSafes[turnIdx];',
  '      var aTurn = areas[turnIdx];'
].join('\n'),
'sTurn'
);

fs.writeFileSync(p, src, 'utf8');
console.log('OK: patched stage-1 comparison');
