/* ai.js: 深い先読み (safeStepsStatic / hitsStatic) でテールウィンドウ内の
 * 自機軌跡も「将来の衝突点」として扱う。
 *
 *  背景: これまでの hitsStatic は自機軌跡のテールウィンドウ内のセルを除外していた。
 *     shallow の hits() における除外は「現実の衝突判定」として正当だが、
 *     深い先読みは「将来の自機軌跡＝デッドエンドの検出」のために用いられており、
 *     現在若い軌跡まで含めて袋路の長さを正確に推定する必要がある。
 *
 *  変更: hitsStatic の自機軌跡分岐で TAIL_WINDOW 除外をしない。
 *     （深い先読みのみの関数のため、現実の衝突判定には影響しない） */
'use strict';
var fs = require('fs');
var p = 'c:/develop/tron_3rd_next2/js/ai.js';
var src = fs.readFileSync(p, 'utf8');

var oldB = [
  '        if (self && owner === self.id + 1) {',
  '          // 自機軌跡: テールウィンドウ内はゲーム上も非衝突なので除外する',
  '          var age = ((state.playFrame + (frameOffset || 0)) - state.trailSeq[idx]) & 0xFFFF;',
  '          if (age <= C.TAIL_WINDOW) continue;',
  '        }',
  '        return true;'
].join('\n');

var newB = [
  '        if (self && owner === self.id + 1) {',
  '          // 深い先読み（デッドエンド予測）用: テールウィンドウ内も「将来の衝突点」として扱う',
  '          //   （現実の衝突判定は shallow の hits() で行うため、ここは安全距離の推定のみを対象にする）',
  '          return true;',
  '        }',
  '        return true;'
].join('\n');

if (src.indexOf(oldB) < 0) { console.error('MISMATCH: hitsStatic tail-window block'); process.exit(1); }
src = src.replace(oldB, newB);

fs.writeFileSync(p, src, 'utf8');
console.log('OK: deep scan now counts young self-trail');
