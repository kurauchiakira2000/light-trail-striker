/* ai.js の評価ブロックを行番号ベースで置換（CRLF対応） */
'use strict';
var fs = require('fs');
var p = 'c:/develop/tron_3rd_next2/js/ai.js';
var t = fs.readFileSync(p, 'utf8');
var lines = t.split(/\r?\n/);

// 置換対象: 1-indexed 352..399 の旧スコアループ
var start = 352, end = 399;
var repl = [
  '    // (3) 第二段階: 広域面積（生存空間）を候補ごとに算出（5.2-4）',
  '    var areas = [0, 0, 0];',
  '    for (var ia = 0; ia < 3; ia++) {',
  '      areas[ia] = floodArea(nxts[ia], state);',
  '    }'
];
var before = lines.slice(start - 1, end);
if (before[0].indexOf('(5.2-4) 広域走行') < 0 || before[before.length - 1].trim() !== '}') {
  console.error('MISMATCH start=' + JSON.stringify(before[0]) +
    ' end=' + JSON.stringify(before[before.length - 1]));
  process.exit(1);
}
lines.splice(start - 1, end - start + 1, repl.join('\n'));
fs.writeFileSync(p, lines.join('\n'), 'utf8');
console.log('OK: replaced ' + (end - start + 1) + ' lines with ' + repl.length);
