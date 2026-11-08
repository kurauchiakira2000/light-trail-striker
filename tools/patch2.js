/* ai.js の旋回判定ブロックを段階評価（辞書式）へ置換 */
'use strict';
var fs = require('fs');
var p = 'c:/develop/tron_3rd_next2/js/ai.js';
var lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);

var start = 358, end = 407;
if (lines[start - 1].indexOf('旋回判定（安全第一') < 0) {
  console.error('MISMATCH start: ' + lines[start - 1]);
  process.exit(1);
}
console.log('end line: ' + JSON.stringify(lines[end - 1]));

var repl = [
  '    // (4) 旋回判定: 段階評価・辞書式優先順位（5.2-5 / 5.2-6）',
  '    //   段階1 衝突回避（安全に進める距離）: 直進より明確に安全な場合のみ',
  '    //   段階2 広域面積（生存空間）: 同格安全内で AI_AREA_DIFF 以上広い場合のみ',
  '    //   段階3 ターゲット接近: 同格安全・同格面積で明確な接近優位がある場合のみ',
  '    //   どの段階でも有意差が付かない場合は直進を維持（無駄な旋回・ジグザグ防止）',
  '    //   乱数は完全同点時のタイブレークのみに使用（5.2-6）',
  '    var bestDir = dir;',
  '    var chosenTurn = false;',
  '',
  '    // 直進側の指標',
  '    var sStraight = safes[0];',
  '    var aStraight = areas[0];',
  '    // 旋回候補のうちevaluate可能な最良候補を、段階ごとに評価する',
  '    var turnIdx = -1;',
  '    for (var it = 1; it < 3; it++) {',
  '      // 自機軌跡で袋路口になる候補は評価対象外（自作の袋路口回避）',
  '      if (selfBlocked(it)) continue;',
  '      if (turnIdx < 0) { turnIdx = it; continue; }',
  '      // 段階1（安全性）を優先して候補を選ぶ',
  '      if (safes[it] > safes[turnIdx]) turnIdx = it;',
  '      else if (safes[it] === safes[turnIdx] && areas[it] > areas[turnIdx]) turnIdx = it;',
  '    }',
  '',
  '    if (turnIdx >= 0) {',
  '      var sTurn = safes[turnIdx];',
  '      var aTurn = areas[turnIdx];',
  '      // 段階1: 衝突回避（安全に進める距離）',
  '      //   直進との安全ステップ差が AI_SAFETY_TOL 以内なら「同格」として段階2へ進む',
  '      //   差が AI_SAFETY_TOL を超えるなら、安全な側を最優先で採用（5.1・5.2-5）',
  '      var safeDiff = sTurn - sStraight;',
  '      if (emergency) {',
  '        // 緊急時は「直進より AI_EMERG_IMPROVE 以上安全」の場合のみ旋回',
  '        if (safeDiff >= C.AI_EMERG_IMPROVE) {',
  '          bestDir = cands[turnIdx];',
  '          chosenTurn = true;',
  '        } else {',
  '          STAT.margin++;',
  '        }',
  '      } else if (safeDiff > C.AI_SAFETY_TOL) {',
  '        // 段階1で有意差: 安全側へ切り替える',
  '        bestDir = cands[turnIdx];',
  '        chosenTurn = true;',
  '      } else if (safeDiff >= -C.AI_SAFETY_TOL) {',
  '        // 段階1同格 → 段階2: 広域面積',
  '        var areaDiff = aTurn - aStraight;',
  '        if (areaDiff >= C.AI_AREA_DIFF) {',
  '          bestDir = cands[turnIdx];',
  '          chosenTurn = true;',
  '        } else if (areaDiff <= -C.AI_AREA_DIFF) {',
  '          // 直進のほうが明らかに広い → 旋回しない',
  '          STAT.margin++;',
  '        } else {',
  '          // 段階2も同格 → 段階3: ターゲット接近',
  '          var turnMargin = target ? C.AI_CHASE_MARGIN : C.AI_TURN_MARGIN;',
  '          // 接近度差（ワールド単位）がマージン以上なら旋回',
  '          var closeDiff = closings[turnIdx] - closings[0];',
  '          if (target && closeDiff >= turnMargin) {',
  '            bestDir = cands[turnIdx];',
  '            chosenTurn = true;',
  '          } else {',
  '            // 僅差では直進維持（無駄な旋回・ジグザグ防止）',
  '            STAT.margin++;',
  '          }',
  '        }',
  '      } else {',
  '        // 直進の方が明らかに安全 → 旋回しない',
  '        STAT.margin++;',
  '      }',
  '    }',
  '',
  '    // 旋回確定時の記録',
  '    if (chosenTurn && bestDir !== dir) {',
  '      self.lastTurnType = emergency ? \'emerg\' : \'normal\';',
  '      if (emergency) STAT.emerg++; else STAT.turn++;',
  '    }'
];
lines.splice(start - 1, end - start + 1, repl.join('\n'));
fs.writeFileSync(p, lines.join('\n'), 'utf8');
console.log('OK: replaced ' + (end - start + 1) + ' lines with ' + repl.length);
