/* ai.js: 段階3に個性（5.2-3）を反映 */
'use strict';
var fs = require('fs');
var p = 'c:/develop/tron_3rd_next2/js/ai.js';
var lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);

function findIdx(pred) {
  for (var i = 0; i < lines.length; i++) if (pred(lines[i], i)) return i;
  return -1;
}

// 1) closings 算出ブロックに、個性別の接近度 evaluators を追加
var iClose = findIdx(function (l) { return l.indexOf('closings[ic] = dNow - dist(nxts[ic], lead);') >= 0; });
if (iClose < 0) { console.error('no closings'); process.exit(1); }

// closings[ic] の直後に、ターゲット本体への距離も算出
var ins = [
  '        // 個性の評価軸（5.2-3）:',
  '        //   執拗型＝ターゲット本体への接近 / 逃避型＝ターゲットからの距離 / 標準型＝先回り',
  '        var dTgtNow = dist(curPos, target);',
  '        var dTgt = [0, 0, 0];',
  '        for (var itg = 0; itg < 3; itg++) {',
  '          dTgt[itg] = dist(nxts[itg], target);',
  '        }'
];
lines.splice(iClose + 1, 0, ins.join('\n'));

fs.writeFileSync(p, lines.join('\n'), 'utf8');
console.log('OK inserted at line ' + (iClose + 2));
