/* tools/rules.js - 生存予測ルール探索（学習/検証分割で過学習を防ぐ）
 *
 * データセット（_dataset.json）の各レコード:
 *   - 3候補の指標（safes / deepS / areas / selfAhead / regions）
 *   - 各候補を強制したときの生存結果（ground truth）
 *   - hist: そのフレーム時点のPast旋回符号列
 * 述語の組み合わせを列挙し、検証分割で精度を測る。
 */
'use strict';
var fs = require('fs');
var D = JSON.parse(fs.readFileSync(__dirname + '/_dataset.json', 'utf8'));

// ---- 特徴量 ----
function runLen(hist) {
  if (!hist.length) return 0;
  var last = hist[hist.length - 1], n = 0;
  for (var i = hist.length - 1; i >= 0; i--) {
    if (hist[i] !== last) break;
    n++;
  }
  return n;
}
function signOf(r, i) { return r.outcomes[i].sign; }   // 0=直進 -1=左 +1=右
function contIdx(r) {   // 直前と同方向の旋回候補
  if (!r.hist.length) return -1;
  var last = r.hist[r.hist.length - 1];
  for (var i = 1; i < 3; i++) if (signOf(r, i) === last) return i;
  return -1;
}
function oppIdx(r) {    // 直前と逆方向の旋回候補
  if (!r.hist.length) return -1;
  var last = r.hist[r.hist.length - 1];
  for (var i = 1; i < 3; i++) if (signOf(r, i) === -last) return i;
  return -1;
}

var METRICS = {
  deepS: function (r, i) { return r.deepS[i]; },
  safes: function (r, i) { return r.safes[i]; },
  areas: function (r, i) { return r.areas[i]; },
  selfAhead: function (r, i) { return r.selfAhead[i]; },
  regions: function (r, i) { return r.regions ? r.regions[i] : 0; }
};

function pickWith(r, allow, score) {
  var best = -1;
  for (var i = 0; i < 3; i++) {
    if (!allow(r, i)) continue;
    if (best < 0) { best = i; continue; }
    if (score(r, i) > score(r, best)) best = i;
  }
  return best;
}
var ALL = function () { return true; };
function notIdx(idx) { return function (r, i) { return i !== idx; }; }
function minMetric(m) { return function (r, i) { return -METRICS[m](r, i); }; }
function maxMetric(m) { return function (r, i) { return METRICS[m](r, i); }; }

function evaluate(name, pickFn, recs) {
  var ok = 0, n = 0, skipped = 0;
  recs.forEach(function (r) {
    var surv = r.outcomes.filter(function (o) { return o.survived; });
    if (!surv.length) return;
    n++;
    var p = pickFn(r);
    if (p < 0) { skipped++; return; }
    if (r.outcomes[p].survived) ok++;
  });
  return { name: name, ok: ok, n: n, skipped: skipped };
}

// 学習/検証分割（シード単位）
var seeds = {};
D.forEach(function (r) { seeds[r.seed] = 1; });
var seedList = Object.keys(seeds).map(Number).sort(function (a, b) { return a - b; });
var isTrain = {};
seedList.forEach(function (s, i) { isTrain[s] = (i % 2 === 0); });
var TRAIN = D.filter(function (r) { return isTrain[r.seed]; });
var TEST = D.filter(function (r) { return !isTrain[r.seed]; });
console.log('レコード: 全体 ' + D.length + ' / 学習 ' + TRAIN.length +
  ' / 検証 ' + TEST.length);

var RULES = [];
function add(name, fn) { RULES.push({ name: name, fn: fn }); }


add('基準: 直進', function (r) { return 0; });
add('基準: 直近の決定 (=現状AI)', function (r) { return r.choseIdx; });
add('基準: deepS最大', function (r) { return pickWith(r, ALL, maxMetric('deepS')); });
add('基準: deepS最小', function (r) { return pickWith(r, ALL, minMetric('deepS')); });
add('基準: areas最大', function (r) { return pickWith(r, ALL, maxMetric('areas')); });
add('基準: areas最小', function (r) { return pickWith(r, ALL, minMetric('areas')); });

[1, 2, 3].forEach(function (th) {
  add('S: runLen>=' + th + ' 同方向禁止 → deepS最大', function (r) {
    if (runLen(r.hist) < th) return pickWith(r, ALL, maxMetric('deepS'));
    var c = contIdx(r);
    if (c < 0) return pickWith(r, ALL, maxMetric('deepS'));
    return pickWith(r, notIdx(c), maxMetric('deepS'));
  });
  add('S: runLen>=' + th + ' 同方向禁止 → deepS最小', function (r) {
    if (runLen(r.hist) < th) return pickWith(r, ALL, minMetric('deepS'));
    var c = contIdx(r);
    if (c < 0) return pickWith(r, ALL, minMetric('deepS'));
    return pickWith(r, notIdx(c), minMetric('deepS'));
  });
  add('S: runLen>=' + th + ' 同方向禁止 → areas最大', function (r) {
    if (runLen(r.hist) < th) return pickWith(r, ALL, maxMetric('areas'));
    var c = contIdx(r);
    if (c < 0) return pickWith(r, ALL, maxMetric('areas'));
    return pickWith(r, notIdx(c), maxMetric('areas'));
  });
  add('S: runLen>=' + th + ' 同方向禁止 → areas最小', function (r) {
    if (runLen(r.hist) < th) return pickWith(r, ALL, minMetric('areas'));
    var c = contIdx(r);
    if (c < 0) return pickWith(r, ALL, minMetric('areas'));
    return pickWith(r, notIdx(c), minMetric('areas'));
  });
  add('S: runLen>=' + th + ' 逆方向旋回強制', function (r) {
    if (runLen(r.hist) < th) return pickWith(r, ALL, maxMetric('deepS'));
    var o = oppIdx(r);
    if (o < 0) return pickWith(r, ALL, maxMetric('deepS'));
    if (r.safes[o] <= 0) return pickWith(r, ALL, maxMetric('deepS'));
    return o;
  });
  add('S: runLen>=' + th + ' 直進優先(生存可)', function (r) {
    if (runLen(r.hist) < th) return pickWith(r, ALL, maxMetric('deepS'));
    if (r.safes[0] > 0) return 0;
    return pickWith(r, ALL, maxMetric('deepS'));
  });
  add('S: runLen>=' + th + ' 同方向禁止 + 即死回避', function (r) {
    if (runLen(r.hist) < th) return pickWith(r, ALL, maxMetric('deepS'));
    var c = contIdx(r);
    var allow = ALL;
    if (c >= 0) {
      allow = function (rr, i) { return i !== c && rr.safes[i] > 0; };
    }
    var p = pickWith(r, allow, maxMetric('deepS'));
    return p < 0 ? 0 : p;
  });
  add('S: runLen>=' + th + ' + 同方向deepS飽和 → 同方向禁止', function (r) {
    if (runLen(r.hist) < th) return pickWith(r, ALL, maxMetric('deepS'));
    var c = contIdx(r);
    if (c < 0 || r.deepS[c] < 48) return pickWith(r, ALL, maxMetric('deepS'));
    return pickWith(r, notIdx(c), maxMetric('deepS'));
  });
});

add('S: runLen>=2 + 直進deepS<同方向deepS → 同方向禁止', function (r) {
  if (runLen(r.hist) < 2) return pickWith(r, ALL, maxMetric('deepS'));
  var c = contIdx(r);
  if (c < 0) return pickWith(r, ALL, maxMetric('deepS'));
  if (r.deepS[0] >= r.deepS[c]) return pickWith(r, ALL, maxMetric('deepS'));
  return pickWith(r, notIdx(c), maxMetric('deepS'));
});

var trainRes = RULES.map(function (rl) { return evaluate(rl.name, rl.fn, TRAIN); });
trainRes.sort(function (a, b) { return (b.ok / b.n) - (a.ok / a.n); });
console.log('--- 学習分割での精度順（上位12件） ---');
trainRes.slice(0, 12).forEach(function (r) {
  console.log('  ' + r.name.padEnd(48) + ' ' + r.ok + '/' + r.n +
    ' (' + (100 * r.ok / r.n).toFixed(1) + '%)');
});

console.log('--- 検証分割での精度（学習上位12件） ---');
trainRes.slice(0, 12).forEach(function (tr) {
  var rl = RULES.filter(function (x) { return x.name === tr.name; })[0];
  var r = evaluate(rl.name, rl.fn, TEST);
  console.log('  ' + r.name.padEnd(48) + ' ' + r.ok + '/' + r.n +
    ' (' + (100 * r.ok / r.n).toFixed(1) + '%)');
});

var allTest = RULES.map(function (rl) { return evaluate(rl.name, rl.fn, TEST); });
allTest.sort(function (a, b) { return (b.ok / b.n) - (a.ok / a.n); });
console.log('--- 検証分割で最良のルール（上位10件） ---');
allTest.slice(0, 10).forEach(function (r) {
  console.log('  ' + r.name.padEnd(48) + ' ' + r.ok + '/' + r.n +
    ' (' + (100 * r.ok / r.n).toFixed(1) + '%)');
});
