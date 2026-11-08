/* tools/analyze2.js - 具体的な「判定ルール」を ground truth で評価する
 *
 * データセット（_dataset.json）の各レコードは:
 *   - ある決定フレームの3候補と、それぞれの「強制.Intervention後の生存結果」
 *   - hist: そのフレーム時点のPast旋回符号列（+1=右, -1=左）
 * 生存結果（ground truth）に対して、候補评选ルールが正解を引くかを測る。
 */
'use strict';
var fs = require('fs');
var D = JSON.parse(fs.readFileSync(__dirname + '/_dataset.json', 'utf8'));

// hist の末尾の連続同方向旋回数
function runLen(hist) {
  if (!hist.length) return 0;
  var last = hist[hist.length - 1], n = 0;
  for (var i = hist.length - 1; i >= 0; i--) {
    if (hist[i] !== last) break;
    n++;
  }
  return n;
}

console.log('レコード数: ' + D.length);

// ---- 前提: 選ばれた候補は常に「直前と同方向の旋回」か？ ----
var choseTurn = 0, choseSameDir = 0, choseStraight = 0;
var runDist = {};
D.forEach(function (r) {
  var rl = runLen(r.hist);
  runDist[rl] = (runDist[rl] || 0) + 1;
  if (r.choseIdx === 0) { choseStraight++; return; }
  choseTurn++;
  var sign = r.outcomes[r.choseIdx].sign;
  if (r.hist.length && sign !== 0 && sign === r.hist[r.hist.length - 1]) choseSameDir++;
});
console.log('--- 選択の内訳 ---');
console.log('  直進選択: ' + choseStraight + ' / 旋回選択: ' + choseTurn +
  ' / そのうち直前と同方向: ' + choseSameDir);
console.log('  直前の連続同方向旋回数(runLen)の分布: ' +
  Object.keys(runDist).sort().map(function (k) { return k + '回:' + runDist[k]; }).join(' '));

// ---- ルール評価: 生存する候補を1つ選ぶルール ----
function evalRule(name, pickFn) {
  var ok = 0, bad = 0, tie = 0, n = 0;
  D.forEach(function (r) {
    var surv = r.outcomes.filter(function (o) { return o.survived; });
    if (!surv.length) return;
    n++;
    var pick = pickFn(r);
    if (pick === null) { tie++; return; }
    if (r.outcomes[pick].survived) ok++;
    else bad++;
  });
  console.log('  ' + name.padEnd(46) + ' 正解: ' + ok + ' / 誤り: ' + bad +
    ' / 判定不能: ' + tie + '   (n=' + n + ')');
}

console.log('--- ルール評価（生存する候補を1つ選ぶ） ---');
// 基準: 現在のAIの挙動（choseIdx）
evalRule('現状AIの選択 (choseIdx)', function (r) { return r.choseIdx; });
// 素朴な指標ベース
evalRule('deepS 最大', function (r) {
  var b = 0;
  for (var i = 1; i < 3; i++) if (r.deepS[i] > r.deepS[b]) b = i;
  return b;
});
evalRule('deepS 最小', function (r) {
  var b = 0;
  for (var i = 1; i < 3; i++) if (r.deepS[i] < r.deepS[b]) b = i;
  return b;
});
evalRule('areas 最大', function (r) {
  var b = 0;
  for (var i = 1; i < 3; i++) if (r.areas[i] > r.areas[b]) b = i;
  return b;
});
evalRule('areas 最小', function (r) {
  var b = 0;
  for (var i = 1; i < 3; i++) if (r.areas[i] < r.areas[b]) b = i;
  return b;
});
// 直進優先
evalRule('常に直進', function (r) { return 0; });
// 螺旋対策: 直前の連続同方向旋回が2回以上なら同方向旋回を禁止
evalRule('螺旋対策(runLen>=2 で同方向旋回禁止)', function (r) {
  var rl = runLen(r.hist);
  if (rl < 2) return null;
  var last = r.hist[r.hist.length - 1];
  // 同方向の旋回候補（=直進でもなく、逆でもない）を除外
  var forbid = -1;
  for (var i = 1; i < 3; i++) {
    if (r.outcomes[i].sign === last) { forbid = i; break; }
  }
  if (forbid < 0) return null;
  // 禁止候補以外で最良（deepS最大）を選ぶ
  var best = -1;
  for (var j = 0; j < 3; j++) {
    if (j === forbid) continue;
    if (best < 0) { best = j; continue; }
    if (r.deepS[j] > r.deepS[best]) best = j;
  }
  return best;
});
evalRule('螺旋対策(runLen>=1 で同方向旋回禁止)', function (r) {
  var rl = runLen(r.hist);
  if (rl < 1) return null;
  var last = r.hist[r.hist.length - 1];
  var forbid = -1;
  for (var i = 1; i < 3; i++) {
    if (r.outcomes[i].sign === last) { forbid = i; break; }
  }
  if (forbid < 0) return null;
  var best = -1;
  for (var j = 0; j < 3; j++) {
    if (j === forbid) continue;
    if (best < 0) { best = j; continue; }
    if (r.deepS[j] > r.deepS[best]) best = j;
  }
  return best;
});
// 螺旋対策 + 安全考慮（即死候補は避ける）
evalRule('螺旋対策(runLen>=2) + 即死回避', function (r) {
  var rl = runLen(r.hist);
  if (rl < 2) return null;
  var last = r.hist[r.hist.length - 1];
  var forbid = -1;
  for (var i = 1; i < 3; i++) {
    if (r.outcomes[i].sign === last) { forbid = i; break; }
  }
  if (forbid < 0) return null;
  var best = -1;
  for (var j = 0; j < 3; j++) {
    if (j === forbid) continue;
    if (r.safes[j] <= 0) continue;      // 即死は避ける
    if (best < 0) { best = j; continue; }
    if (r.deepS[j] > r.deepS[best]) best = j;
  }
  return best < 0 ? 0 : best;
});

// ---- 追加ルール: 螺旋の定義を refinements ----
// 候補idxの旋回符号: 0=直進, 1=左折(-1), 2=右折(+1)
function idxSign(r, i) { return r.outcomes[i].sign; }

// 「直前と同方向の旋回が連続している」＝その方向の idx を特定
function contIdx(r) {
  if (!r.hist.length) return -1;
  var last = r.hist[r.hist.length - 1];
  for (var i = 1; i < 3; i++) {
    if (idxSign(r, i) === last) return i;
  }
  return -1;
}
function oppIdx(r) {
  if (!r.hist.length) return -1;
  var last = r.hist[r.hist.length - 1];
  for (var i = 1; i < 3; i++) {
    if (idxSign(r, i) === -last) return i;
  }
  return -1;
}

// ルールS1: runLen>=2 のとき、同方向旋回を禁止し残りをdeepS最大で選ぶ
evalRule('S1: runLen>=2 同方向禁止 → deepS最大', function (r) {
  if (runLen(r.hist) < 2) return null;
  var f = contIdx(r);
  if (f < 0) return null;
  var best = -1;
  for (var j = 0; j < 3; j++) {
    if (j === f) continue;
    if (best < 0) { best = j; continue; }
    if (r.deepS[j] > r.deepS[best]) best = j;
  }
  return best;
});

// ルールS2: runLen>=2 のとき、直進(生存可能)を最優先
evalRule('S2: runLen>=2 直進(生存可)最優先', function (r) {
  if (runLen(r.hist) < 2) return null;
  if (r.safes[0] > 0) return 0;
  return null;   // 直進不可は判定対象外
});

// ルールS3: runLen>=2 かつ直進不可なら逆方向旋回
evalRule('S3: runLen>=2 + 直進不可 → 逆方向旋回', function (r) {
  if (runLen(r.hist) < 2) return null;
  if (r.safes[0] > 0) return null;   // S2が担当
  var o = oppIdx(r);
  if (o < 0) return null;
  if (r.safes[o] <= 0) return null;
  return o;
});

// ルールS4: runLen>=2 で「同方向旋回・直進」を禁止し逆方向旋回強制
evalRule('S4: runLen>=2 同方向/直進禁止 → 逆方向旋回', function (r) {
  if (runLen(r.hist) < 2) return null;
  var o = oppIdx(r);
  if (o < 0) return null;
  if (r.safes[o] <= 0) return null;
  return o;
});

// ルールS5: runLen>=3 で同方向禁止
evalRule('S5: runLen>=3 同方向禁止 → deepS最大', function (r) {
  if (runLen(r.hist) < 3) return null;
  var f = contIdx(r);
  if (f < 0) return null;
  var best = -1;
  for (var j = 0; j < 3; j++) {
    if (j === f) continue;
    if (best < 0) { best = j; continue; }
    if (r.deepS[j] > r.deepS[best]) best = j;
  }
  return best;
});

// ルールS6: runLen>=2 かつ「同方向旋回が deepS 飽和(48)」なら同方向を禁止
evalRule('S6: runLen>=2 + 同方向deepS飽和 → 禁止', function (r) {
  if (runLen(r.hist) < 2) return null;
  var f = contIdx(r);
  if (f < 0) return null;
  if (r.deepS[f] < 48) return null;
  var best = -1;
  for (var j = 0; j < 3; j++) {
    if (j === f) continue;
    if (best < 0) { best = j; continue; }
    if (r.deepS[j] > r.deepS[best]) best = j;
  }
  return best;
});

// ---- 追加: 「重複しない直進+逆旋回」の2択に絞ったときの精度 ----
console.log('--- 生存候補の分布（2択に絞れる場合） ---');
var n2 = 0, okS4 = 0;
D.forEach(function (r) {
  var surv = r.outcomes.filter(function (o) { return o.survived; });
  if (!surv.length) return;
  if (runLen(r.hist) < 2) return;
  var o = oppIdx(r);
  if (o < 0 || r.safes[o] <= 0) return;
  n2++;
  if (r.outcomes[o].survived) okS4++;
});
console.log('  runLen>=2 かつ 逆方向旋回が viable なレコード: ' + n2 +
  ' / そのうち逆方向で生存: ' + okS4);

