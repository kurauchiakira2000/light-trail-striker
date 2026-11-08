/* ai.js: deepSafes を静的スキャン（safeStepsStatic）に切り替える */
'use strict';
var fs = require('fs');
var p = 'c:/develop/tron_3rd_next2/js/ai.js';
var src = fs.readFileSync(p, 'utf8');

var oldB = [
  '      // 深い先読み（AI_SAFE_LOOKAHEAD）: 24で飽和する shallow 値の空白を埋め、',
  '      // 「前方が袋路で塞がっている」ケースを視認できるようにする。',
  '      deepSafes.push(safeSteps(np, cd0, self, state, true, C.AI_SAFE_LOOKAHEAD));'
].join('\n');

var newB = [
  '      // 深い先読み（AI_SAFE_LOOKAHEAD）: 24で飽和する shallow 値の空白を埋め、',
  '      // 「前方が袋路で塞がっている」ケースを視認できるようにする。',
  '      //   静的障害物（外壁・軌跡）のみを見る: 他機・爆発の遠方外挿は誤判定になるため。',
  '      deepSafes.push(safeStepsStatic(np, cd0, self, state, true, C.AI_SAFE_LOOKAHEAD));'
].join('\n');

if (src.indexOf(oldB) < 0) { console.error('MISMATCH: deepSafes push'); process.exit(1); }
src = src.replace(oldB, newB);

fs.writeFileSync(p, src, 'utf8');
console.log('OK: deepSafes -> static');
