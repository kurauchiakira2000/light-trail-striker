// tools/check-netutil.js — netutil の単体検証（段階5-1c）
// 使い方: node tools/check-netutil.js
// src/* / js/* / index.html は変更しない。tools/ のみ。
'use strict';

const path = require('path');
const fs = require('fs');
const OUT_DIR = path.join(__dirname, '..', 'js');

// ブラウザ環境の最小限の代用（ソースは `window.LTS = window.LTS || {}` で始まるため）
globalThis.window = globalThis;
globalThis.LTS = {};
require(path.join(OUT_DIR, 'config.js'));
require(path.join(OUT_DIR, 'rng.js'));
require(path.join(OUT_DIR, 'netutil.js'));

const { mulberry32 } = require('./netsim');

var violations = 0;
var checked = 0;

function check(cond, msg) {
  checked++;
  if (!cond) {
    violations++;
    if (violations <= 20) {
      console.log('✘ ' + msg);
    }
  }
}

function countGroup(desc, fn) {
  var before = checked;
  fn();
  var n = checked - before;
  if (n === 0) {
    console.log('✘ [ガード] ' + desc + ': 件数が0です');
    violations++;
  }
  return n;
}
// ============================================================
// (A) ルームコード生成
// ============================================================
var nA = countGroup('(A) ルームコード生成', function () {
  var N = LTS.netutil;
  var C = LTS.config;
  var EXCLUDED = '1IO05SZ28B';

  // mulberry32(1) を rand に使い 3000 個生成
  (function () {
    var rand = mulberry32(1);
    var seen = {};
    var allValid = true;
    var allStart = true;
    var allLen8 = true;
    var allNoExcluded = true;
    var i = 0;
    while (i < 3000) {
      var code = N.generateRoomCode(rand);
      if (!N.isValidRoomCode(code)) allValid = false;
      if (code.slice(0, 4) !== 'LTS-') allStart = false;
      if (code.length !== 8) allLen8 = false;
      var j = 4;
      while (j < 8) {
        if (EXCLUDED.indexOf(code.charAt(j)) >= 0) allNoExcluded = false;
        seen[code.charAt(j)] = true;
        j++;
      }
      i++;
    }
    check(allValid, '(A) mulberry32 3000件 すべて isValidRoomCode===true');
    check(allStart, '(A) すべて先頭 LTS-');
    check(allLen8, '(A) すべて長さ8');
    check(allNoExcluded, '(A) 4文字部分に [1IO05SZ28B] が含まれない');
  })();

  // カバレッジガード: 26文字すべてに登場
  (function () {
    var rand = mulberry32(2);
    var seen = {};
    var i = 0;
    while (i < 5000) {
      var code = N.generateRoomCode(rand);
      var j = 4;
      while (j < 8) {
        seen[code.charAt(j)] = true;
        j++;
      }
      i++;
    }
    var chars = C.ROOM_CODE_CHARS;
    var allCovered = true;
    var k = 0;
    while (k < chars.length) {
      if (!seen[chars.charAt(k)]) allCovered = false;
      k++;
    }
    check(allCovered, '(A) ROOM_CODE_CHARS の26文字すべてが登場');
  })();

  // 固定 rand の期待値
  (function () {
    check(N.generateRoomCode(function () { return 0; }) === 'LTS-AAAA', '(A) rand=()=>0 → LTS-AAAA');
    check(N.generateRoomCode(function () { return 0.9999999; }) === 'LTS-9999', '(A) rand=()=>0.9999999 → LTS-9999');
    check(N.generateRoomCode(function () { return NaN; }) === 'LTS-AAAA', '(A) rand=()=>NaN → LTS-AAAA');
    check(N.generateRoomCode(function () { return -1; }) === 'LTS-AAAA', '(A) rand=()=>-1 → LTS-AAAA');
    check(N.generateRoomCode(function () { return 5; }) === 'LTS-9999', '(A) rand=()=>5 → LTS-9999');
  })();

  // rand 省略で 300 個生成し、すべて有効
  (function () {
    var allValid = true;
    var i = 0;
    while (i < 300) {
      if (!N.isValidRoomCode(N.generateRoomCode())) allValid = false;
      i++;
    }
    check(allValid, '(A) rand 省略 300件 すべて有効');
  })();

  // rng 不消費
  (function () {
    var called = 0;
    LTS.rng.setSource(function () { called++; return 0.5; });
    N.generateRoomCode();
    check(called === 0, '(A) generateRoomCode は LTS.rng を消費しない (called=' + called + ')');
    LTS.rng.setSource(mulberry32(1));
  })();

  // ROOM_CODE_LEN の定数化の確認（try/finally で必ず4に戻す）
  (function () {
    var orig = C.ROOM_CODE_LEN;
    try {
      C.ROOM_CODE_LEN = 5;
      var code = N.generateRoomCode(function () { return 0; });
      check(code.length === C.ROOM_CODE_PREFIX.length + 5, '(A) ROOM_CODE_LEN=5 時 generateRoomCode 長さ=' + code.length);
      check(N.isValidRoomCode(code), '(A) ROOM_CODE_LEN=5 時 9文字版を受理');
      check(!N.isValidRoomCode('LTS-AAAA'), '(A) ROOM_CODE_LEN=5 時 4文字版を拒否');
    } finally {
      C.ROOM_CODE_LEN = orig;
    }
    check(C.ROOM_CODE_LEN === 4, '(A) ROOM_CODE_LEN は必ず4に戻る');
  })();
});
console.log('(A) 件数=' + nA);
// ============================================================
// (B) isValidRoomCode / normalizeRoomCode
// ============================================================
var nB = countGroup('(B) isValidRoomCode / normalizeRoomCode', function () {
  var N = LTS.netutil;

  // 有効
  check(N.isValidRoomCode('LTS-ACDE'), '(B) LTS-ACDE 有効');
  check(N.isValidRoomCode('LTS-3467'), '(B) LTS-3467 有効');

  // 無効
  check(!N.isValidRoomCode('lts-acde'), '(B) 小文字 無効');
  check(!N.isValidRoomCode(' LTS-ACDE'), '(B) 先頭空白 無効');
  check(!N.isValidRoomCode('LTS-ACD'), '(B) 7文字 無効');
  check(!N.isValidRoomCode('LTS-ACDEF'), '(B) 9文字 無効');

  // 除外10文字×4位置を全網羅
  var excluded = '1IO05SZ28B';
  var allRejected = true;
  var ei = 0;
  while (ei < excluded.length) {
    var ch = excluded.charAt(ei);
    var pi = 0;
    while (pi < 4) {
      var code = 'LTS-AAAA';
      code = code.slice(0, 4 + pi) + ch + code.slice(4 + pi + 1);
      if (N.isValidRoomCode(code)) allRejected = false;
      pi++;
    }
    ei++;
  }
  check(allRejected, '(B) 除外文字10種×4位置 すべて無効');

  // 非文字列
  check(!N.isValidRoomCode(null), '(B) null 無効');
  check(!N.isValidRoomCode(undefined), '(B) undefined 無効');
  check(!N.isValidRoomCode(123), '(B) 123 無効');
  check(!N.isValidRoomCode({}), '(B) {} 無効');
  check(!N.isValidRoomCode(['LTS-ACDE']), '(B) 配列 無効');

  // normalize
  check(N.normalizeRoomCode('acde') === 'LTS-ACDE', '(B) normalize acde → LTS-ACDE');
  check(N.normalizeRoomCode(' lts-acde ') === 'LTS-ACDE', '(B) normalize lts-acde with spaces → LTS-ACDE');
  check(N.normalizeRoomCode('ＡＣＤＥ') === 'LTS-ACDE', '(B) normalize 全角ＡＣＤＥ → LTS-ACDE');
  check(N.normalizeRoomCode('ＬＴＳ－ＡＣＤＥ') === 'LTS-ACDE', '(B) normalize 全角ＬＴＳ－ＡＣＤＥ → LTS-ACDE');
  check(N.normalizeRoomCode('ACD1') === null, '(B) normalize ACD1 → null (除外文字)');
  check(N.normalizeRoomCode('LTSACDE') === null, '(B) normalize LTSACDE → null (プレフィックスなし)');
  check(N.normalizeRoomCode('a'.repeat(33)) === null, '(B) normalize 33文字 → null');
  check(N.normalizeRoomCode(null) === null, '(B) normalize 非文字列 → null');
  check(N.normalizeRoomCode(undefined) === null, '(B) normalize undefined → null');
  check(N.normalizeRoomCode('LTS-ACDE') === 'LTS-ACDE', '(B) normalize LTS-ACDE → そのまま');
});
console.log('(B) 件数=' + nB);

// ============================================================
// (C) isCompatibleVersion
// ============================================================
var nC = countGroup('(C) isCompatibleVersion', function () {
  var N = LTS.netutil;
  var cases = [
    ['1.0.0', '1.0.5', true],
    ['1.0.0', '1.1.0', false],
    ['1.0.0', '2.0.0', false],
    ['9999.0.0', '9999.0.7', true],
    ['10000.0.0', '0.0.0', false],
    ['01.0.0', '1.0.0', false],
    ['1.0', '1.0.0', false],
    ['1.0.0.0', '1.0.0', false],
    ['a.b.c', '1.0.0', false],
    ['', '1.0.0', false],
    [null, '1.0.0', false],
    [undefined, '1.0.0', false],
    [1.0, '1.0.0', false],
    ['1.0.0', null, false],
    ['1.0.0', undefined, false],
    ['1.0.0', 1.0, false]
  ];
  var ci = 0;
  while (ci < cases.length) {
    var a = cases[ci][0];
    var b = cases[ci][1];
    var expected = cases[ci][2];
    var r1 = N.isCompatibleVersion(a, b);
    var r2 = N.isCompatibleVersion(b, a);
    check(r1 === expected, '(C) isCompatibleVersion(' + JSON.stringify(a) + ',' + JSON.stringify(b) + ')=' + r1);
    check(r1 === r2, '(C) 対称性 (' + JSON.stringify(a) + ',' + JSON.stringify(b) + ')');
    ci++;
  }
});
console.log('(C) 件数=' + nC);

// ============================================================
// (D) toRelInput
// ============================================================
var nD = countGroup('(D) toRelInput', function () {
  var N = LTS.netutil;

  // curDir 0〜3 × cmd.dir 0〜3 の全16通り
  var all16Ok = true;
  var cd = 0;
  while (cd < 4) {
    var d = 0;
    while (d < 4) {
      var raw = (d - cd + 4) % 4;
      var expected = (raw === 1) ? 1 : (raw === 3) ? -1 : 0;
      var actual = N.toRelInput({ dir: d, turn: 0 }, cd);
      if (actual !== expected) all16Ok = false;
      d++;
    }
    cd++;
  }
  check(all16Ok, '(D) curDir×dir 全16通り 期待値と一致');

  // 往復確認
  var allRoundtripOk = true;
  cd = 0;
  while (cd < 4) {
    var ri = 0;
    var rels = [-1, 1];
    while (ri < 2) {
      var rel = rels[ri];
      var target = (cd + (rel < 0 ? 3 : 1)) % 4;
      var actual = N.toRelInput({ dir: target, turn: 0 }, cd);
      if (actual !== rel) allRoundtripOk = false;
      ri++;
    }
    cd++;
  }
  check(allRoundtripOk, '(D) 往復確認 curDir×rel 全8通り');

  // turn 経路
  check(N.toRelInput({ dir: -1, turn: -1 }, 0) === -1, '(D) turn -1 → -1');
  check(N.toRelInput({ dir: -1, turn: 1 }, 0) === 1, '(D) turn 1 → 1');
  check(N.toRelInput({ dir: -1, turn: 0 }, 0) === 0, '(D) turn 0 → 0');
  check(N.toRelInput({ dir: -1, turn: NaN }, 0) === 0, '(D) turn NaN → 0');

  // dir 優先
  check(N.toRelInput({ dir: 1, turn: -1 }, 1) === 0, '(D) dir優先 curDir=1 dir=1 →0');
  check(N.toRelInput({ dir: 1, turn: -1 }, 0) === 1, '(D) dir優先 curDir=0 dir=1 →1');

  // 不正
  check(N.toRelInput({ dir: 4, turn: 0 }, 0) === 0, '(D) dir=4 → 0');
  check(N.toRelInput({ dir: 1.5, turn: 0 }, 0) === 0, '(D) dir=1.5 → 0');
  check(N.toRelInput({ dir: Infinity, turn: 0 }, 0) === 0, '(D) dir=Infinity → 0');
  check(N.toRelInput({ dir: 1, turn: 0 }, -1) === 1, '(D) curDir=-1 扱いで dir=1 → 1');
  check(N.toRelInput({ dir: 1, turn: 0 }, 4) === 1, '(D) curDir=4 扱いで dir=1 → 1');
  check(N.toRelInput({ dir: 1, turn: 0 }, 1.5) === 1, '(D) curDir=1.5 扱いで dir=1 → 1');
  check(N.toRelInput({ dir: 1, turn: 0 }, NaN) === 1, '(D) curDir=NaN 扱いで dir=1 → 1');
});
console.log('(D) 件数=' + nD);

// ============================================================
// (E) createRttAverager
// ============================================================
var nE = countGroup('(E) createRttAverager', function () {
  var N = LTS.netutil;

  // 空
  var a = N.createRttAverager();
  check(a.average() === null, '(E) 空 average()===null');
  check(a.count() === 0, '(E) 空 count()===0');

  // add(10),add(20) → average 15
  var a2 = N.createRttAverager();
  a2.add(10);
  a2.add(20);
  check(a2.average() === 15, '(E) add(10),add(20) → average 15');
  check(a2.count() === 2, '(E) count 2');

  // add(1),add(2) → 1.5（丸めない）
  var a3 = N.createRttAverager();
  a3.add(1);
  a3.add(2);
  check(a3.average() === 1.5, '(E) add(1),add(2) → average 1.5');

  // 1〜12 を順に add → count 10, average 7.5
  var a4 = N.createRttAverager();
  var k = 1;
  while (k <= 12) {
    a4.add(k);
    k++;
  }
  check(a4.count() === 10, '(E) 1〜12 add count()===10');
  check(a4.average() === 7.5, '(E) 3〜12 average 7.5');

  // 不正値は add が false を返し、count/average が変わらない
  var a5 = N.createRttAverager();
  a5.add(100);
  var beforeCount = a5.count();
  var beforeAvg = a5.average();
  var badVals = [NaN, -1, Infinity, '5', null, undefined];
  var bi = 0;
  var allBadOk = true;
  while (bi < badVals.length) {
    if (a5.add(badVals[bi]) !== false) allBadOk = false;
    bi++;
  }
  check(allBadOk, '(E) 不正値 add はすべて false');
  check(a5.count() === beforeCount, '(E) 不正値後 count 不変');
  check(a5.average() === beforeAvg, '(E) 不正値後 average 不変');

  // reset 後
  a5.reset();
  check(a5.count() === 0, '(E) reset 後 count 0');
  check(a5.average() === null, '(E) reset 後 average null');

  // windowSize=3 で 1〜5 → average 4
  var a6 = N.createRttAverager(3);
  k = 1;
  while (k <= 5) {
    a6.add(k);
    k++;
  }
  check(a6.count() === 3, '(E) windowSize=3 count 3');
  check(a6.average() === 4, '(E) windowSize=3 average 4');

  // windowSize=0,1.5,-1,NaN,'3' は既定 10
  var a7 = N.createRttAverager(0);
  k = 1;
  while (k <= 11) {
    a7.add(k);
    k++;
  }
  check(a7.count() === 10, '(E) windowSize=0 既定10 count 10');

  var a8 = N.createRttAverager(1.5);
  check(a8.count() === 0, '(E) windowSize=1.5 既定10 空 count 0');

  var a9 = N.createRttAverager(-1);
  check(a9.count() === 0, '(E) windowSize=-1 既定10 空 count 0');

  var a10 = N.createRttAverager(NaN);
  check(a10.count() === 0, '(E) windowSize=NaN 既定10 空 count 0');

  var a11 = N.createRttAverager('3');
  check(a11.count() === 0, '(E) windowSize=文字列 既定10 空 count 0');

  // 2つの averager が互いに独立
  var b1 = N.createRttAverager();
  var b2 = N.createRttAverager();
  b1.add(10);
  check(b1.count() === 1 && b2.count() === 0, '(E) 2つの averager 独立');
});
console.log('(E) 件数=' + nE);

// ============================================================
// (F) pingBars
// ============================================================
var nF = countGroup('(F) pingBars', function () {
  var N = LTS.netutil;
  var C = LTS.config;
  var T = C.PING_BAR_THRESHOLDS_MS;

  check(N.pingBars(0) === 4, '(F) 0→4');
  check(N.pingBars(50) === 4, '(F) 50→4');
  check(N.pingBars(50.4) === 4, '(F) 50.4→4');
  check(N.pingBars(50.5) === 3, '(F) 50.5→3 (round 51)');
  check(N.pingBars(51) === 3, '(F) 51→3');
  check(N.pingBars(100) === 3, '(F) 100→3');
  check(N.pingBars(100.5) === 2, '(F) 100.5→2 (round 101)');
  check(N.pingBars(101) === 2, '(F) 101→2');
  check(N.pingBars(200) === 2, '(F) 200→2');
  check(N.pingBars(201) === 1, '(F) 201→1');
  check(N.pingBars(100000) === 1, '(F) 100000→1');

  check(N.pingBars(null) === 0, '(F) null→0');
  check(N.pingBars(undefined) === 0, '(F) undefined→0');
  check(N.pingBars(NaN) === 0, '(F) NaN→0');
  check(N.pingBars(-1) === 0, '(F) -1→0');
  check(N.pingBars('5') === 0, '(F) 文字列→0');
  check(N.pingBars(Infinity) === 0, '(F) Infinity→0');

  check(N.pingBars(10, 1000) === 0, '(F) silentMs=1000 avg=10 →0');
  check(N.pingBars(10, 999) === 4, '(F) silentMs=999 avg=10 →4');
  check(N.pingBars(10, undefined) === 4, '(F) silentMs=undefined 無視 →4');

  // thresholds [10,20,30]
  check(N.pingBars(10, undefined, [10, 20, 30]) === 4, '(F) thresholds 10→4');
  check(N.pingBars(11, undefined, [10, 20, 30]) === 3, '(F) thresholds 11→3');
  check(N.pingBars(20, undefined, [10, 20, 30]) === 3, '(F) thresholds 20→3');
  check(N.pingBars(21, undefined, [10, 20, 30]) === 2, '(F) thresholds 21→2');
  check(N.pingBars(30, undefined, [10, 20, 30]) === 2, '(F) thresholds 30→2');
  check(N.pingBars(31, undefined, [10, 20, 30]) === 1, '(F) thresholds 31→1');
});
console.log('(F) 件数=' + nF);

// ============================================================
// (G) checkName
// ============================================================
var nG = countGroup('(G) checkName', function () {
  var N = LTS.netutil;
  var observed = {};
  function nm(v) { var r = N.checkName(v); observed[r.reason] = (observed[r.reason] || 0) + 1; return r; }

  // ok
  var okCases = ['a', 'abcdefghijkl', 'あいうえおか', 'ｱｲｳ', '日本語ユーザ', '😀', '=cmd', '<b>'];
  var oi = 0;
  while (oi < okCases.length) {
    var r = nm(okCases[oi]);
    check(r.ok && r.reason === '', '(G) ok: ' + JSON.stringify(okCases[oi]) + ' weight=' + r.weight);
    oi++;
  }

  // weight violations
  var r1 = nm('あいうえおかa');
  check(!r1.ok && r1.reason === 'weight' && r1.weight === 13, '(G) あいうえおかa → weight 13');
  var r2 = nm('a'.repeat(13));
  check(!r2.ok && r2.reason === 'weight', '(G) 13個a → weight');

  // not_string / empty
  check(!nm(null).ok && nm(null).reason === 'not_string', '(G) null → not_string');
  check(!nm(undefined).ok && nm(undefined).reason === 'not_string', '(G) undefined → not_string');
  check(!nm(123).ok && nm(123).reason === 'not_string', '(G) 123 → not_string');
  check(!nm({}).ok && nm({}).reason === 'not_string', '(G) {} → not_string');
  check(!nm('').ok && nm('').reason === 'empty', '(G) 空文字 → empty');

  // too_long
  var r3 = nm('a'.repeat(65));
  check(!r3.ok && r3.reason === 'too_long', '(G) 65文字 → too_long');
  var r4 = nm('a'.repeat(64));
  check(!r4.ok && r4.reason === 'weight', '(G) 64文字 → weight (too_long ではない)');

  // space
  var spaceCases = ['a b', 'a\u3000b', 'a\tb', '\u00a0', '\u0085', '\u2028'];
  var si = 0;
  while (si < spaceCases.length) {
    var sr = nm(spaceCases[si]);
    check(!sr.ok && sr.reason === 'space', '(G) space: ' + JSON.stringify(spaceCases[si]));
    si++;
  }

  // control
  var controlCases = ['\u0000', '\u007f', '\u0080', '\u009f', '\u0001'];
  var ci = 0;
  while (ci < controlCases.length) {
    var cr = nm(controlCases[ci]);
    check(!cr.ok && cr.reason === 'control', '(G) control: ' + JSON.stringify(controlCases[ci]));
    ci++;
  }

  // invisible (existing + new)
  var invisCases = ['\u200b', '\u202e', '\ufeff', '\u00ad', '\u2060', '\u2066',
    '\u034f', '\u115f', '\u1160', '\u3164', '\uffa0',
    String.fromCodePoint(0xE0001), String.fromCodePoint(0xE007F)];
  var ii = 0;
  while (ii < invisCases.length) {
    var ir = nm(invisCases[ii]);
    check(!ir.ok && ir.reason === 'invisible', '(G) invisible: ' + JSON.stringify(invisCases[ii]));
    ii++;
  }

  // private_use
  var privCases = ['\ue000', '\uf8ff', String.fromCodePoint(0xF0000), String.fromCodePoint(0x10FFFF)];
  var pi = 0;
  while (pi < privCases.length) {
    var pr = nm(privCases[pi]);
    check(!pr.ok && pr.reason === 'private_use', '(G) private_use: ' + JSON.stringify(privCases[pi]));
    pi++;
  }

  // lone_surrogate
  var loneCases = ['\ud800', '\udc00', '\ud800a', 'a\ud800'];
  var li = 0;
  while (li < loneCases.length) {
    var lr = nm(loneCases[li]);
    check(!lr.ok && lr.reason === 'lone_surrogate', '(G) lone_surrogate: ' + JSON.stringify(loneCases[li]));
    li++;
  }

  // 最初の違反が優先
  check(!nm('a \u0001').ok && nm('a \u0001').reason === 'space', '(G) a+space → space 優先');
  check(!nm('\u0001 ').ok && nm('\u0001 ').reason === 'control', '(G) control+space → control 優先');

  // 違反時は weight===0（weight 違反を除く）
  var wCases = ['a b', '\u0000', '\u200b', '\ue000', '\ud800'];
  var wi = 0;
  while (wi < wCases.length) {
    var wr = nm(wCases[wi]);
    if (!wr.ok && wr.reason !== 'weight') {
      check(wr.weight === 0, '(G) 違反 weight 0: ' + JSON.stringify(wCases[wi]) + ' reason=' + wr.reason);
    }
    wi++;
  }

  // 理由ガード（実測）
  var expectedReasons = ['not_string','empty','too_long','space','control','invisible','private_use','lone_surrogate','weight'];
  var ei = 0;
  while (ei < expectedReasons.length) {
    var reason = expectedReasons[ei];
    check((observed[reason] || 0) >= 1, '(G) reason ' + reason + ' が実際に検出された(件数=' + (observed[reason]||0) + ')');
    ei++;
  }
  check((observed[''] || 0) >= 1, '(G) reason ok(空文字) が実際に検出された(件数=' + (observed['']||0) + ')');
});
console.log('(G) 件数=' + nG);

// ============================================================
// (H) nameKey
// ============================================================
var nH = countGroup('(H) nameKey', function () {
  var N = LTS.netutil;
  check(N.nameKey('ＡＢＣ') === 'abc', '(H) ＡＢＣ → abc');
  check(N.nameKey('Ａbc') === 'abc', '(H) Ａbc → abc');
  check(N.nameKey('ｱ') === 'ア', '(H) ｱ → ア');
  check(N.nameKey('ゲスト１') === 'ゲスト1', '(H) ゲスト１ → ゲスト1');
  check(N.nameKey('ABC') === N.nameKey('abc'), '(H) ABC === abc');
});
console.log('(H) 件数=' + nH);

// ============================================================
// (I) ソース走査（js/netutil.js）
// ============================================================
var nI = countGroup('(I) ソース走査（js/netutil.js）', function () {
  var src = fs.readFileSync(path.join(OUT_DIR, 'netutil.js'), 'utf8');
  check(src.length > 1000, '(I) netutil.js 長さ>1000');
  check(src.indexOf('Date.now') < 0, '(I) Date.now なし');
  check(src.indexOf('LTS.rng') < 0, '(I) LTS.rng なし');
  check(src.indexOf('(?<') < 0, '(I) 後読み正規表現なし');
});
console.log('(I) 件数=' + nI);

// ============================================================
// (J) buildHostStatusText（段階5-12d-3：ui.ts から netutil.ts へ移譲）
// ============================================================
var nJ = countGroup('(J) buildHostStatusText', function () {
  var N = LTS.netutil;

  // 期待文言は ui.ts と同一のリテラル。関数の出力から期待値を作らない。
  var OPENING = '部屋を開設しています…';
  var OPEN_ZERO = 'ゲストの参加を待っています';
  var OPEN_ONE = 'ゲスト 1 人が参加中。オンライン対戦を開始できます';
  var OPEN_TWO = 'ゲスト 2 人が参加中。オンライン対戦を開始できます';
  var STARTING = 'まもなく試合を開始します…';
  var PLAYING = '試合中です';
  var FAILED = '部屋を開設できませんでした';
  var CLOSED = '閉じました';
  var SIGNALING_SUFFIX = '（通信サーバーに再接続中。新しい参加者は、再接続まで入れません）';

  function st(status, guests, signalingLost, error, roomId) {
    return { status: status, guests: guests, error: error, roomId: roomId, signalingLost: signalingLost };
  }

  // 全 status × signalingLost の完全一致（12通り）
  check(N.buildHostStatusText(st('opening', [], false, null, null)) === OPENING, '(J) opening/false');
  check(N.buildHostStatusText(st('opening', [], true, null, null)) === OPENING, '(J) opening/true は追加文言なし');
  check(N.buildHostStatusText(st('open', [], false, null, null)) === OPEN_ZERO, '(J) open 0人/false');
  check(N.buildHostStatusText(st('open', [], true, null, null)) === OPEN_ZERO + SIGNALING_SUFFIX, '(J) open 0人/true');
  check(N.buildHostStatusText(st('open', [{ peerId: 1, name: 'ゲストA' }], false, null, null)) === OPEN_ONE, '(J) open 1人/false');
  check(N.buildHostStatusText(st('open', [{ peerId: 1, name: 'ゲストA' }], true, null, null)) === OPEN_ONE + SIGNALING_SUFFIX, '(J) open 1人/true');
  check(N.buildHostStatusText(st('open', [{ peerId: 1, name: 'ゲストA' }, { peerId: 2, name: 'ゲストB' }], false, null, null)) === OPEN_TWO, '(J) open 2人/false');
  check(N.buildHostStatusText(st('open', [{ peerId: 1, name: 'ゲストA' }, { peerId: 2, name: 'ゲストB' }], true, null, null)) === OPEN_TWO + SIGNALING_SUFFIX, '(J) open 2人/true');
  check(N.buildHostStatusText(st('starting', [], false, null, null)) === STARTING, '(J) starting/false');
  check(N.buildHostStatusText(st('starting', [], true, null, null)) === STARTING + SIGNALING_SUFFIX, '(J) starting/true');
  check(N.buildHostStatusText(st('playing', [], false, null, null)) === PLAYING, '(J) playing/false');
  check(N.buildHostStatusText(st('playing', [], true, null, null)) === PLAYING, '(J) playing/true は追加文言なし');
  check(N.buildHostStatusText(st('failed', [], false, null, null)) === FAILED, '(J) failed/false');
  check(N.buildHostStatusText(st('failed', [], true, null, null)) === FAILED, '(J) failed/true は追加文言なし');
  check(N.buildHostStatusText(st('closed', [], false, null, null)) === CLOSED, '(J) closed/false');
  check(N.buildHostStatusText(st('closed', [], true, null, null)) === CLOSED, '(J) closed/true は追加文言なし');

  // 追加文言が付くときの末尾が、定数と一致（open / starting の true のみ）
  check(N.buildHostStatusText(st('open', [], true, null, null)).slice(-SIGNALING_SUFFIX.length) === SIGNALING_SUFFIX, '(J) open/true 末尾＝追加文言定数');
  check(N.buildHostStatusText(st('starting', [], true, null, null)).slice(-SIGNALING_SUFFIX.length) === SIGNALING_SUFFIX, '(J) starting/true 末尾＝追加文言定数');

  // error / roomId の値は結果に影響しない
  check(N.buildHostStatusText(st('open', [], false, 'some error', 'LTS-XXXX')) === OPEN_ZERO, '(J) open/false error/roomId 非依存');
});
console.log('(J) 件数=' + nJ);

// ============================================================
// (K) describePing（段階5-12e-2）
// ============================================================
var nK = countGroup('(K) describePing', function () {
  var N = LTS.netutil;
  var before = checked;

  // 1 ケース 1 check。戻り値の bars と label をまとめて比較する。
  function expect(ms, bars, label, msg) {
    var d = N.describePing(ms);
    check(d.bars === bars && d.label === label, msg);
  }

  // null / 非数 / NaN / Infinity / 負 → {bars: 0, label: '測定待ち'}
  expect(null, 0, '測定待ち', '(K) null → {0,"測定待ち"}');
  expect(undefined, 0, '測定待ち', '(K) undefined → {0,"測定待ち"}');
  expect('40', 0, '測定待ち', '(K) 文字列"40" → {0,"測定待ち"}');
  expect(NaN, 0, '測定待ち', '(K) NaN → {0,"測定待ち"}');
  expect(Infinity, 0, '測定待ち', '(K) Infinity → {0,"測定待ち"}');
  expect(-1, 0, '測定待ち', '(K) -1 → {0,"測定待ち"}');

  // 有限の 0 以上の数（pingBars の閾値 [50,100,200]、ラベルは丸め後整数 + ' ms'）
  expect(0, 4, '0 ms', '(K) 0 → {4,"0 ms"}');
  expect(50, 4, '50 ms', '(K) 50 → {4,"50 ms"}');
  expect(51, 3, '51 ms', '(K) 51 → {3,"51 ms"}');
  expect(100, 3, '100 ms', '(K) 100 → {3,"100 ms"}');
  expect(101, 2, '101 ms', '(K) 101 → {2,"101 ms"}');
  expect(200, 2, '200 ms', '(K) 200 → {2,"200 ms"}');
  expect(201, 1, '201 ms', '(K) 201 → {1,"201 ms"}');
  expect(5000, 1, '5000 ms', '(K) 5000 → {1,"5000 ms"}');

  // 小数は Math.round を適用（50.5 は 51 に丸めて 3 本・'51 ms'）
  expect(50.4, 4, '50 ms', '(K) 50.4 → {4,"50 ms"}');
  expect(50.5, 3, '51 ms', '(K) 50.5 → {3,"51 ms"}');
  expect(0.4, 4, '0 ms', '(K) 0.4 → {4,"0 ms"}');

  // 戻り値は毎回新しいオブジェクト。2回目の呼び出し後も1回目の戻り値は変わらず、
  // 呼び出し側の書き換えも次の戻り値に影響しない。
  var r1 = N.describePing(10);
  var r2 = N.describePing(300);
  check(r1 !== r2, '(K) 1回目と2回目の戻り値は別オブジェクト');
  check(r1.bars === 4 && r1.label === '10 ms', '(K) 2回目の呼び出し後もr1は{4,"10 ms"}のまま');
  check(r2.bars === 1 && r2.label === '300 ms', '(K) r2は{1,"300 ms"}');
  r1.bars = 99;
  var r3 = N.describePing(10);
  check(r3.bars === 4 && r3.label === '10 ms' && r3 !== r1, '(K) 呼び出し側の書き換えが次の戻り値に影響しない');

  // 空振り防止：グループ内の check 件数が期待どおり（上記 21 件 + このガードで 22 件）
  check(checked - before === 21, '(K) チェック件数が期待どおり(21)');
});
console.log('(K) 件数=' + nK);

// ============================================================
// (L) matchPingBars（段階5-12e-3a）
// ============================================================
var nL = countGroup('(L) matchPingBars', function () {
  var N = LTS.netutil;
  var before = checked;

  // number でない / NaN / Infinity → null（各1）
  check(N.matchPingBars(undefined) === null, '(L) undefined → null');
  check(N.matchPingBars(null) === null, '(L) null → null');
  check(N.matchPingBars('40') === null, '(L) 文字列"40" → null');
  check(N.matchPingBars(NaN) === null, '(L) NaN → null');
  check(N.matchPingBars(Infinity) === null, '(L) Infinity → null');
  check(N.matchPingBars(-Infinity) === null, '(L) -Infinity → null');

  // -2 以外の負の数 → null（各1）
  check(N.matchPingBars(-1) === null, '(L) -1 → null');
  check(N.matchPingBars(-3) === null, '(L) -3 → null');
  check(N.matchPingBars(-0.5) === null, '(L) -0.5 → null');

  // -2 → 0（応答なし。空のバーだけ描く）
  check(N.matchPingBars(-2) === 0, '(L) -2 → 0');

  // 有限の 0 以上 → pingBars(Math.round(ping))（0ms は 4）
  check(N.matchPingBars(0) === 4, '(L) 0 → 4');
  check(N.matchPingBars(50) === 4, '(L) 50 → 4');
  check(N.matchPingBars(51) === 3, '(L) 51 → 3');
  check(N.matchPingBars(100) === 3, '(L) 100 → 3');
  check(N.matchPingBars(101) === 2, '(L) 101 → 2');
  check(N.matchPingBars(200) === 2, '(L) 200 → 2');
  check(N.matchPingBars(201) === 1, '(L) 201 → 1');
  check(N.matchPingBars(5000) === 1, '(L) 5000 → 1');

  // 小数は Math.round を適用
  check(N.matchPingBars(50.4) === 4, '(L) 50.4 → 4');
  check(N.matchPingBars(50.5) === 3, '(L) 50.5 → 3 (round 51)');
  check(N.matchPingBars(0.4) === 4, '(L) 0.4 → 4');
  check(N.matchPingBars(-1.5) === null, '(L) -1.5 → null');

  // null と 0 を区別（-1 は null であり 0 ではない、-2 は 0 であり null ではない）
  check(N.matchPingBars(-1) === null, '(L) -1 は null（0 ではない）');
  check(N.matchPingBars(-2) === 0, '(L) -2 は 0（null ではない）');

  // 空振り防止：グループ内の check 件数が期待どおり（24件。null/0 区別チェック 2 件を含む）
  check(checked - before === 24, '(L) チェック件数が期待どおり(24)');
});
console.log('(L) 件数=' + nL);

// ============================================================
// (M) matchPingBarsFor（段階5-12e-3b）
// ============================================================
var nM = countGroup('(M) matchPingBarsFor', function () {
  var N = LTS.netutil;
  var before = checked;

  function base() { return { kind: 'guest', ended: false, linkState: 'ok', pings: [-1, 32, 32], playerId: 1 }; }

  // 通常 → 4
  var c0 = base(); check(N.matchPingBarsFor(c0.kind, c0.ended, c0.linkState, c0.pings, c0.playerId) === 4, '(M) guest/ok/リンクok pings[1]=32 → 4');
  // 同じ入力で playerId=0(-1) → null、playerId=2(32) → 4
  var c1 = base(); c1.playerId = 0; check(N.matchPingBarsFor(c1.kind, c1.ended, c1.linkState, c1.pings, c1.playerId) === null, '(M) playerId=0(pings[0]=-1) → null');
  var c2 = base(); c2.playerId = 2; check(N.matchPingBarsFor(c2.kind, c2.ended, c2.linkState, c2.pings, c2.playerId) === 4, '(M) playerId=2(pings[2]=32) → 4');
  // pings=[-1,-2,32] で playerId=1 → 0
  var c3 = base(); c3.pings = [-1, -2, 32]; check(N.matchPingBarsFor(c3.kind, c3.ended, c3.linkState, c3.pings, c3.playerId) === 0, '(M) pings[1]=-2 → 0');
  // pings=[-1,120,32] で playerId=1 → 2
  var c4 = base(); c4.pings = [-1, 120, 32]; check(N.matchPingBarsFor(c4.kind, c4.ended, c4.linkState, c4.pings, c4.playerId) === 2, '(M) pings[1]=120 → 2');
  // pings=[-1,300,32] で playerId=1 → 1
  var c5 = base(); c5.pings = [-1, 300, 32]; check(N.matchPingBarsFor(c5.kind, c5.ended, c5.linkState, c5.pings, c5.playerId) === 1, '(M) pings[1]=300 → 1');
  // kind 種別 → null
  check(N.matchPingBarsFor('host', false, 'ok', [-1, 32, 32], 1) === null, '(M) kind=host → null');
  check(N.matchPingBarsFor('local', false, 'ok', [-1, 32, 32], 1) === null, '(M) kind=local → null');
  check(N.matchPingBarsFor('', false, 'ok', [-1, 32, 32], 1) === null, '(M) kind="" → null');
  check(N.matchPingBarsFor(undefined, false, 'ok', [-1, 32, 32], 1) === null, '(M) kind=undefined → null');
  // ended=true → null
  var c6 = base(); c6.ended = true; check(N.matchPingBarsFor(c6.kind, c6.ended, c6.linkState, c6.pings, c6.playerId) === null, '(M) ended=true → null');
  // linkState 種別 → null（各1）
  var c7 = base(); c7.linkState = 'lost'; check(N.matchPingBarsFor(c7.kind, c7.ended, c7.linkState, c7.pings, c7.playerId) === null, '(M) linkState=lost → null');
  var c8 = base(); c8.linkState = 'kicked'; check(N.matchPingBarsFor(c8.kind, c8.ended, c8.linkState, c8.pings, c8.playerId) === null, '(M) linkState=kicked → null');
  var c9 = base(); c9.linkState = 'hostDead'; check(N.matchPingBarsFor(c9.kind, c9.ended, c9.linkState, c9.pings, c9.playerId) === null, '(M) linkState=hostDead → null');
  var c10 = base(); c10.linkState = 'bogus'; check(N.matchPingBarsFor(c10.kind, c10.ended, c10.linkState, c10.pings, c10.playerId) === null, '(M) linkState=bogus → null');
  // pings が [] → null（範囲外）
  var c11 = base(); c11.pings = []; check(N.matchPingBarsFor(c11.kind, c11.ended, c11.linkState, c11.pings, c11.playerId) === null, '(M) pings=[] → null');
  // pings が配列でない → null（各1）
  check(N.matchPingBarsFor('guest', false, 'ok', null, 1) === null, '(M) pings=null → null');
  check(N.matchPingBarsFor('guest', false, 'ok', undefined, 1) === null, '(M) pings=undefined → null');
  check(N.matchPingBarsFor('guest', false, 'ok', 'x', 1) === null, '(M) pings="x" → null');
  check(N.matchPingBarsFor('guest', false, 'ok', {}, 1) === null, '(M) pings={} → null');
  check(N.matchPingBarsFor('guest', false, 'ok', { length: 3 }, 1) === null, '(M) pings={length:3} → null');
  // playerId 種別 → null
  var c12 = base(); c12.playerId = -1; check(N.matchPingBarsFor(c12.kind, c12.ended, c12.linkState, c12.pings, c12.playerId) === null, '(M) playerId=-1 → null');
  var c13 = base(); c13.playerId = 1.5; check(N.matchPingBarsFor(c13.kind, c13.ended, c13.linkState, c13.pings, c13.playerId) === null, '(M) playerId=1.5 → null');
  var c14 = base(); c14.playerId = NaN; check(N.matchPingBarsFor(c14.kind, c14.ended, c14.linkState, c14.pings, c14.playerId) === null, '(M) playerId=NaN → null');
  var c15 = base(); c15.playerId = '1'; check(N.matchPingBarsFor(c15.kind, c15.ended, c15.linkState, c15.pings, c15.playerId) === null, '(M) playerId="1" → null');
  var c16 = base(); c16.playerId = 3; check(N.matchPingBarsFor(c16.kind, c16.ended, c16.linkState, c16.pings, c16.playerId) === null, '(M) playerId=3(範囲外) → null');
  var c17 = base(); c17.playerId = undefined; check(N.matchPingBarsFor(c17.kind, c17.ended, c17.linkState, c17.pings, c17.playerId) === null, '(M) playerId=undefined → null');

  // 空振り防止：グループ内の check 件数が期待どおり（27件 + 本ガードで 28 件）
  check(checked - before === 27, '(M) チェック件数が期待どおり(27)');
});
console.log('(M) 件数=' + nM);

// ============================================================
// サマリー
// ============================================================
console.log('検証項目数=' + checked + ' 違反=' + violations);
if (violations === 0) {
  console.log('✔ ネットユーティリティOK');
} else {
  console.log('✘ 違反あり');
  process.exit(1);
}

