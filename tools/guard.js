/* tools/guard.js - 螺旋防止ガードの閾値設計のためのデータ分析
 *
 * クラッシュ決定フレームで:
 *   - 同方向旋回候補(cont) と 逆方向旋回候補(opp) の safes / deepS / areas 分布
 *   - 各候補を強制したときの生存率
 *   - 「安全度 Abbas条件」を満たすときだけガードを解除すべきか
 */
'use strict';
var fs = require('fs');
var D = JSON.parse(fs.readFileSync(__dirname + '/_dataset.json', 'utf8'));

function runLen(hist) {
  if (!hist.length) return 0;
  var last = hist[hist.length - 1], n = 0;
  for (var i = hist.length - 1; i >= 0; i--) if (hist[i] !== last) break; else n++;
  return n;
}
function sgn(r, i) { return r.outcomes[i].sign; }
function contIdx(r) {
  if (!r.hist.length) return -1;
  var last = r.hist[r.hist.length - 1];
  for (var i = 1; i < 3; i++) if (sgn(r, i) === last) return i;
  return -1;
}
function oppIdx(r) {
  if (!r.hist.length) return -1;
  var last = r.hist[r.hist.length - 1];
  for (var i = 1; i < 3; i++) if (sgn(r, i) === -last) return i;
  return -1;
}

console.log('=== runLen 分布 ===');
var rd = {};
D.forEach(function (r) { var v = runLen(r.hist); rd[v] = (rd[v] || 0) + 1; });
console.log(Object.keys(rd).sort().map(function (k) { return k + ':' + rd[k]; }).join('  '));

console.log('\n=== 同方向禁止が妥当なレコード（runLen>=2, cont 生存不可, opp 生存可）===');
var rows = [];
D.forEach(function (r) {
  var c = contIdx(r), o = oppIdx(r);
  if (runLen(r.hist) < 2 || c < 0 || o < 0) return;
  rows.push({
    seed: r.seed, f: r.frame,
    contSafes: r.safes[c], oppSafes: r.safes[o], strSafes: r.safes[0],
    contDeep: r.deepS[c], oppDeep: r.deepS[o], strDeep: r.deepS[0],
    contArea: r.areas[c], oppArea: r.areas[o], strArea: r.areas[0],
    contSurv: r.outcomes[c].survived, oppSurv: r.outcomes[o].survived,
    strSurv: r.outcomes[0].survived
  });
});
console.log('該当レコード: ' + rows.length);
var sum = function (k) { return rows.reduce(function (a, r) { return a + r[k]; }, 0); };
console.log('平均 safes: cont=' + (sum('contSafes') / rows.length).toFixed(1) +
  ' opp=' + (sum('oppSafes') / rows.length).toFixed(1) +
  ' str=' + (sum('strSafes') / rows.length).toFixed(1));
console.log('平均 deepS : cont=' + (sum('contDeep') / rows.length).toFixed(1) +
  ' opp=' + (sum('oppDeep') / rows.length).toFixed(1) +
  ' str=' + (sum('strDeep') / rows.length).toFixed(1));
console.log('平均 areas : cont=' + (sum('contArea') / rows.length).toFixed(1) +
  ' opp=' + (sum('oppArea') / rows.length).toFixed(1) +
  ' str=' + (sum('strArea') / rows.length).toFixed(1));
console.log('生存率: cont=' + (rows.filter(function (r) { return r.contSurv; }).length) + '/' + rows.length +
  ' opp=' + (rows.filter(function (r) { return r.oppSurv; }).length) + '/' + rows.length +
  ' str=' + (rows.filter(function (r) { return r.strSurv; }).length) + '/' + rows.length);

console.log('\n=== oppSafes を下回る候補の生存率（ガード解除条件の検討）===');
[0, 1, 2, 3, 5, 8, 12, 20, 30].forEach(function (th) {
  var sub = rows.filter(function (r) { return r.oppSafes <= th; });
  if (!sub.length) return;
  var os = sub.filter(function (r) { return r.oppSurv; }).length;
  var cs = sub.filter(function (r) { return r.contSurv; }).length;
  console.log('  oppSafes<=' + th + ': n=' + sub.length +
    ' opp生存=' + os + ' cont生存=' + cs);
});

console.log('\n=== 深さ比較: opp の deepS が cont に近い場合 ===');
[0, 8, 16, 24, 40].forEach(function (d) {
  var sub = rows.filter(function (r) { return r.contDeep - r.oppDeep <= d; });
  if (!sub.length) return;
  var os = sub.filter(function (r) { return r.oppSurv; }).length;
  var cs = sub.filter(function (r) { return r.contSurv; }).length;
  console.log('  contDeep-oppDeep<=' + d + ': n=' + sub.length +
    ' opp生存=' + os + ' cont生存=' + cs);
});

console.log('\n=== 面積比較: opp の areas が cont に近い場合 ===');
[0, 50, 150, 300, 600].forEach(function (d) {
  var sub = rows.filter(function (r) { return r.contArea - r.oppArea <= d; });
  if (!sub.length) return;
  var os = sub.filter(function (r) { return r.oppSurv; }).length;
  var cs = sub.filter(function (r) { return r.contSurv; }).length;
  console.log('  contArea-oppArea<=' + d + ': n=' + sub.length +
    ' opp生存=' + os + ' cont生存=' + cs);
});

console.log('\n=== 直進が viable な場合 ===');
var sub = rows.filter(function (r) { return r.strSafes > 0; });
console.log('  n=' + sub.length +
  ' str生存=' + sub.filter(function (r) { return r.strSurv; }).length +
  ' opp生存=' + sub.filter(function (r) { return r.oppSurv; }).length +
  ' cont生存=' + sub.filter(function (r) { return r.contSurv; }).length);

// ---- runLen ごとの cont / opp / str 生存率（しきい値決定用） ----
console.log('\n=== runLen ごとの生存率（cont=同方向, opp=逆方向, str=直進） ===');
var byLen = {};
D.forEach(function (r) {
  var c = contIdx(r), o = oppIdx(r);
  if (c < 0 || o < 0) return;
  var rl = runLen(r.hist);
  var g = byLen[rl] || (byLen[rl] = { n: 0, cS: 0, oS: 0, sS: 0, cViable: 0, oViable: 0 });
  g.n++;
  if (r.outcomes[c].survived) g.cS++;
  if (r.outcomes[o].survived) g.oS++;
  if (r.outcomes[0].survived) g.sS++;
  if (r.safes[c] > 0) g.cViable++;
  if (r.safes[o] > 0) g.oViable++;
});
Object.keys(byLen).sort(function (a, b) { return a - b; }).forEach(function (k) {
  var g = byLen[k];
  console.log('  runLen=' + String(k).padStart(2) + ': n=' + String(g.n).padStart(3) +
    '  cont生存=' + String(g.cS).padStart(3) + ' (' + (100 * g.cS / g.n).toFixed(1) + '%)' +
    '  opp生存=' + String(g.oS).padStart(3) + ' (' + (100 * g.oS / g.n).toFixed(1) + '%)' +
    '  str生存=' + String(g.sS).padStart(3) + ' (' + (100 * g.sS / g.n).toFixed(1) + '%)');
});

// ---- 「cont が即死でないのに存活しない」ケース ----
console.log('\n=== runLen>=1 かつ cont が即死でないのに生存しないケース ===');
var bad = D.filter(function (r) {
  var c = contIdx(r), o = oppIdx(r);
  if (c < 0 || o < 0) return false;
  return runLen(r.hist) >= 1 && r.safes[c] > 0 && !r.outcomes[c].survived;
});
console.log('  該当: ' + bad.length + ' / cont生存=' + bad.filter(function (r) { return r.outcomes[contIdx(r)].survived; }).length);
var byLen2 = {};
bad.forEach(function (r) { var rl = runLen(r.hist); byLen2[rl] = (byLen2[rl] || 0) + 1; });
console.log('  runLen内訳: ' + Object.keys(byLen2).sort().map(function (k) { return k + ':' + byLen2[k]; }).join(' '));

// ---- 逆方向が viable なとき、opposite に切り替えると生存する確率 ----
console.log('\n=== runLen>=1: opp viable なら opp を選ぶべきか ===');
[1, 2, 3].forEach(function (th) {
  var sub2 = D.filter(function (r) {
    var o = oppIdx(r);
    return runLen(r.hist) >= th && o >= 0 && r.safes[o] > 0;
  });
  if (!sub2.length) return;
  var os = sub2.filter(function (r) { return r.outcomes[oppIdx(r)].survived; }).length;
  var cs = sub2.filter(function (r) { return r.outcomes[contIdx(r)] && r.outcomes[contIdx(r)].survived; }).length;
  var ss = sub2.filter(function (r) { return r.outcomes[0].survived; }).length;
  console.log('  runLen>=' + th + ' かつ opp viable: n=' + sub2.length +
    ' opp生存=' + os + ' cont生存=' + cs + ' str生存=' + ss);
});
