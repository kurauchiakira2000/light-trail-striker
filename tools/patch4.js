/* ai.js: 段階3を個性対応に拡張 */
'use strict';
var fs = require('fs');
var p = 'c:/develop/tron_3rd_next2/js/ai.js';
var lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);

var start = 417, end = 424;   // "段階2も同格" 行 .. "if (target && closeDiff >= turnMargin) {"
if (lines[start - 1].indexOf('段階2も同格') < 0) {
  console.error('MISMATCH: ' + lines[start - 1]);
  process.exit(1);
}
console.log('replacing through: ' + JSON.stringify(lines[end - 1]));

var repl = [
  '        } else {',
  '          // 段階2も同格 → 段階3: ターゲット接近（5.2-3 個性別の評価軸）',
  '          //   執拗型＝ターゲット本体への接近 / 逃避型＝ターゲットからの距離',
  '          //   標準型・きまぐれ型＝先回り（Boxing）',
  '          var evalTurn = 0, evalStraight = 0;',
  '          if (target) {',
  '            if (behav === \'執拗型\') {',
  '              evalTurn = -dTgt[turnIdx] * 3.0;',
  '              evalStraight = -dTgt[0] * 3.0;',
  '            } else if (behav === \'逃避型\') {',
  '              evalTurn = dTgt[turnIdx] * 2.0;',
  '              evalStraight = dTgt[0] * 2.0;',
  '            } else {',
  '              evalTurn = closings[turnIdx] * 1.2;',
  '              evalStraight = closings[0] * 1.2;',
  '            }',
  '          } else if (behav === \'標準型\') {',
  '            // ターゲット不在時は中央寄せを優先（広域確保とのバランス）',
  '            evalTurn = (distCenter(curPos) - distCenter(nxts[turnIdx])) * 1.5;',
  '            evalStraight = (distCenter(curPos) - distCenter(nxts[0])) * 1.5;',
  '          }',
  '          var turnMargin = target ? C.AI_CHASE_MARGIN : C.AI_TURN_MARGIN;',
  '          // 評価差がマージン以上なら旋回（僅差では直進維持）',
  '          if (evalTurn - evalStraight >= turnMargin) {',
  '            bestDir = cands[turnIdx];',
  '            chosenTurn = true;',
  '          } else {',
  '            // 僅差では直進維持（無駄な旋回・ジグザグ防止）',
  '            STAT.margin++;',
  '          }'
];
lines.splice(start - 1, end - start + 1, repl.join('\n'));
fs.writeFileSync(p, lines.join('\n'), 'utf8');
console.log('OK');
