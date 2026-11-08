/* tools/analyze.js - _dataset.json を解析し、どの指標が生存を予測できるか評価する
 *
 * 各レコード（決定フレーム）には3候補とそれぞれの生存結果がある。
 *   - 選ばれた候補（choseIdx）は基本ゲームでクラッシュに至るので survival=false
 *   - 代替候補には ground truth の生存結果がある
 * 指標ごとに「生存候補を『Death』候補より上位áiスコアリングできるか」を測る。
 */
'use strict';
var fs = require('fs');
var D = JSON.parse(fs.readFileSync(__dirname + '/_dataset.json', 'utf8'));

console.log('レコード数: ' + D.length);

// 各レコードの3候補の生存結果をまとめる
var rows = [];
D.forEach(function (r) {
  var outcomes = {};
  r.outcomes.forEach(function (o) { outcomes[o.idx] = o.survived; });
  // choseIdx の生存結果は「基本ゲームでクラッシュした」= false
  outcomes[r.choseIdx] = false;
  var surv = [];
  for (var i = 0; i < 3; i++) if (outcomes[i] === true) surv.push(i);
  rows.push({ r: r, outcomes: outcomes, surv: surv });
});

var withSurv = rows.filter(function (x) { return x.surv.length > 0; });
console.log('生存代替があるレコード: ' + withSurv.length + ' / ' + rows.length);

// ---- 指標の分離力: 生存候補 vs 死亡候補 ----
function sep(name, val, dirHi) {
  var better = 0, worse = 0, tie = 0, n = 0;
  withSurv.forEach(function (x) {
    var sv = x.surv.map(function (i) { return val(x.r, i); });
    var dv = [];
    for (var i = 0; i < 3; i++) if (x.outcomes[i] === false) dv.push(val(x.r, i));
    if (!dv.length) return;
    var maxS = Math.max.apply(null, sv), minS = Math.min.apply(null, sv);
    var maxD = Math.max.apply(null, dv), minD = Math.min.apply(null, dv);
    n++;
    if (dirHi) {
      if (minS > maxD) better++;
      else if (maxS < minD) worse++;
      else tie++;
    } else {
      if (maxS < minD) better++;
      else if (minS > maxD) worse++;
      else tie++;
    }
  });
  console.log('  ' + name.padEnd(26) + ' 生存候補が分離: ' + better +
    ' / 逆転: ' + worse + ' / 重複: ' + tie + '  (n=' + n + ')');
}

console.log('--- 指標の分離力（大きい/小さいどちらが生存に対応するか） ---');
sep('deepS 大きい方', function (r, i) { return r.deepS[i]; }, true);
sep('deepS 小さい方', function (r, i) { return r.deepS[i]; }, false);
sep('safes 大きい方', function (r, i) { return r.safes[i]; }, true);
sep('safes 小さい方', function (r, i) { return r.safes[i]; }, false);
sep('areas 大きい方', function (r, i) { return r.areas[i]; }, true);
sep('areas 小さい方', function (r, i) { return r.areas[i]; }, false);
sep('regions 大きい方', function (r, i) { return r.regions ? r.regions[i] : 0; }, true);
sep('regions 小さい方', function (r, i) { return r.regions ? r.regions[i] : 0; }, false);
sep('selfAhead 大きい方', function (r, i) { return r.selfAhead[i]; }, true);
sep('selfAhead 小さい方', function (r, i) { return r.selfAhead[i]; }, false);

// ---- 「直進 vs 旋回」の生存率 ----
console.log('--- 直進 vs 旋回の生存率 ---');
var st = { straight: 0, turn: 0 }, stAlive = { straight: 0, turn: 0 };
rows.forEach(function (x) {
  for (var i = 0; i < 3; i++) {
    var isTurn = (i !== 0);
    st[isTurn ? 'turn' : 'straight']++;
    if (x.outcomes[i] === true) stAlive[isTurn ? 'turn' : 'straight']++;
  }
});
console.log('  直進: ' + stAlive.straight + '/' + st.straight +
  '  旋回: ' + stAlive.turn + '/' + st.turn);

// ---- 螺旋かどうかで分離 ----
console.log('--- 螺旋/非螺旋別の生存率 ---');
['spiral', 'nonspiral'].forEach(function (kind) {
  var sub = rows.filter(function (x) {
    return (kind === 'spiral') ? x.r.spiral : !x.r.spiral;
  });
  var t = 0, a = 0;
  sub.forEach(function (x) {
    for (var i = 0; i < 3; i++) { t++; if (x.outcomes[i] === true) a++; }
  });
  console.log('  ' + kind.padEnd(10) + ' 生存 ' + a + '/' + t +
    ' (レコード' + sub.length + ')');
});

// ---- 詳細ダンプ ----
console.log('--- 生存代替の指標内訳 ---');
withSurv.slice(0, 16).forEach(function (x) {
  var r = x.r;
  var parts = [];
  for (var i = 0; i < 3; i++) {
    parts.push('idx' + i + (x.outcomes[i] ? '(生存)' : '(死)') +
      ' D=' + r.deepS[i] + ' S=' + r.safes[i] + ' A=' + r.areas[i] +
      ' R=' + (r.regions ? r.regions[i] : '?'));
  }
  console.log('  seed' + r.seed + ' ' + r.cause + ' sp=' + r.signs +
    ' f' + r.frame + ' ' + r.stage + ' chose=idx' + r.choseIdx + ' | ' + parts.join(' | '));
});

