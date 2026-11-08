/* ai.js: patch4 の残骸を掃除（重複する "} else {" と旧フォールバック） */
'use strict';
var fs = require('fs');
var p = 'c:/develop/tron_3rd_next2/js/ai.js';
var lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);

// 416: "        } else {"  417: "        } else {"  → 416 を削除
if (lines[415].trim() !== '} else {' || lines[416].trim() !== '} else {') {
  console.error('MISMATCH dup: ' + JSON.stringify(lines[415]) + ' / ' + JSON.stringify(lines[416]));
  process.exit(1);
}
lines.splice(415, 1);
// 削除後 446: "            // 僅差では直進維持..." 447: "            STAT.margin++;" 448: "          }"
var i = lines.findIndex(function (l) { return l.indexOf('僅差では直進維持（無駄な旋回・ジグザグ防止）') >= 0 && l.indexOf('STAT.margin') < 0; });
console.log('leftover idx(0-based)=' + i + ' -> ' + JSON.stringify(lines[i]));
if (i < 0) { console.error('no leftover'); process.exit(1); }
// i, i+1, i+2 を削除（重複する margin ブロックと閉じ括弧）
console.log('deleting: ' + JSON.stringify(lines.slice(i, i + 3)));
lines.splice(i, 3);
fs.writeFileSync(p, lines.join('\n'), 'utf8');
console.log('OK');
