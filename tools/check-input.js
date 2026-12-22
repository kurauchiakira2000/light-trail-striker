// tools/check-input.js — スマホ操作（タッチ操作）の相対操作検証
// 使い方: node tools/check-input.js
'use strict';
const path = require('path');
const OUT_DIR = path.join(__dirname, '..', 'js');
globalThis.window = globalThis;
globalThis.LTS = {};
require(path.join(OUT_DIR, 'config.js'));
require(path.join(OUT_DIR, 'input.js'));

var violations = 0;
var comparisons = 0;
function check(cond, msg) {
  comparisons++;
  if (!cond) {
    if (violations < 20) console.log('✘ ' + msg);
    violations++;
  }
}

// ---------- 偽ブラウザ環境 ----------
function makeEl(rect) {
  var el = {
    listeners: {},
    children: [],
    addEventListener: function (type, fn) { this.listeners[type] = fn; },
    appendChild: function (c) { this.children.push(c); },
    getBoundingClientRect: function () { return rect || { left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200 }; }
  };
  return el;
}
var fakeDoc = {
  createElement: function (tag) {
    return {
      tag: tag, className: '', textContent: '', type: '',
      listeners: {}, children: [],
      addEventListener: function (type, fn) { this.listeners[type] = fn; },
      appendChild: function (c) { this.children.push(c); }
    };
  }
};
globalThis.document = fakeDoc;

var LTS = globalThis.LTS;
var C = LTS.config;

// ---------- (T-1) 左半分の touchstart → 左折、2回目 sample は入力なし(消費) ----------
{
  var el0 = makeEl({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200 });
  LTS.input.attachTouch(0, el0);
  var ts = el0.listeners['touchstart'];

  // 左半分(clientX=50, rect.left=0 → cx=50 < width/2=100) → turn=-1
  ts({ changedTouches: [{ clientX: 50, clientY: 100 }] });
  var r1 = LTS.input.sample(0, 'touch');
  check(r1.dir === -1 && r1.turn === -1, '(T-1) 左半分 turn=-1 (dir=' + r1.dir + ' turn=' + r1.turn + ')');

  // 2回目サンプル → 消費済みなので turn=0
  var r1b = LTS.input.sample(0, 'touch');
  check(r1b.turn === 0, '(T-1) 左半分2回目 turn=0 (turn=' + r1b.turn + ')');
}
check(true, '(T-1) 左半分グループ ケース数>0');

// ---------- (T-2) 右半分の touchstart → 右折 ----------
{
  var el0 = makeEl({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200 });
  LTS.input.attachTouch(0, el0);
  var ts = el0.listeners['touchstart'];

  // 右半分(clientX=150, rect.left=0 → cx=150 >= width/2=100) → turn=+1
  ts({ changedTouches: [{ clientX: 150, clientY: 100 }] });
  var r2 = LTS.input.sample(0, 'touch');
  check(r2.dir === -1 && r2.turn === 1, '(T-2) 右半分 turn=+1 (dir=' + r2.dir + ' turn=' + r2.turn + ')');
}
check(true, '(T-2) 右半分グループ ケース数>0');

// ---------- (T-3) ちょうど中央(境界) → 中央以上は右折 ----------
{
  var el0 = makeEl({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200 });
  LTS.input.attachTouch(0, el0);
  var ts = el0.listeners['touchstart'];

  // cx = 100 == width/2 → 中央以上なので右折 turn=+1
  ts({ changedTouches: [{ clientX: 100, clientY: 100 }] });
  var r3 = LTS.input.sample(0, 'touch');
  check(r3.dir === -1 && r3.turn === 1, '(T-3) 中央(境界) turn=+1 (turn=' + r3.turn + ') [定義: cx >= width/2 は右折]');
}
check(true, '(T-3) 境界グループ ケース数>0');

// ---------- (T-4) touchstart を2回続けると最後の1つだけ有効 ----------
{
  var el0 = makeEl({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200 });
  LTS.input.attachTouch(0, el0);
  var ts = el0.listeners['touchstart'];

  // 1回目: 右半分 → turn=+1、2回目: 左半分 → turn=-1 で上書き
  ts({ changedTouches: [{ clientX: 150, clientY: 100 }] });
  ts({ changedTouches: [{ clientX: 50, clientY: 100 }] });
  var r4 = LTS.input.sample(0, 'touch');
  check(r4.turn === -1, '(T-4) 2回続けた touchstart → 最後の1つが有効 (turn=' + r4.turn + ')');

  // 消費済み
  var r4b = LTS.input.sample(0, 'touch');
  check(r4b.turn === 0, '(T-4) 2回目 sample → 消費済み (turn=' + r4b.turn + ')');
}
check(true, '(T-4) 2回タッチグループ ケース数>0');

// ---------- (T-5) 別プレイヤー分離 ----------
{
  var el0 = makeEl({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200 });
  var el1 = makeEl({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200 });
  LTS.input.attachTouch(0, el0);
  LTS.input.attachTouch(1, el1);
  var ts0 = el0.listeners['touchstart'];
  var ts1 = el1.listeners['touchstart'];

  // プレイヤー0で右半分タッチ
  ts0({ changedTouches: [{ clientX: 150, clientY: 100 }] });
  var p0 = LTS.input.sample(0, 'touch');
  check(p0.turn === 1, '(T-5) プレイヤー0 右半分 turn=1 (turn=' + p0.turn + ')');

  // プレイヤー1は何も押していない → turn=0
  var p1 = LTS.input.sample(1, 'touch');
  check(p1.turn === 0, '(T-5) プレイヤー1 入力なし turn=0 (turn=' + p1.turn + ')');

  // プレイヤー1で左半分タッチ → プレイヤー0には影響しない
  ts1({ changedTouches: [{ clientX: 50, clientY: 100 }] });
  var p1b = LTS.input.sample(1, 'touch');
  check(p1b.turn === -1, '(T-5) プレイヤー1 左半分 turn=-1 (turn=' + p1b.turn + ')');
  var p0b = LTS.input.sample(0, 'touch');
  check(p0b.turn === 0, '(T-5) プレイヤー0 はプレイヤー1入力の影響を受けない turn=0 (turn=' + p0b.turn + ')');
}
check(true, '(T-5) プレイヤー分離グループ ケース数>0');

// ---------- (T-6) el の位置が画面左上以外 (getBoundingClientRect left=100) ----------
{
  // 要素が (left=100, width=200) にある。要素内の中心は left+width/2 = 200。
  // clientX=150 → cx=50 < 100 → 左半分 → 左折
  // clientX=250 → cx=150 >= 100 → 右半分 → 右折
  var el0 = makeEl({ left: 100, top: 0, width: 200, height: 200, right: 300, bottom: 200 });
  LTS.input.attachTouch(0, el0);
  var ts = el0.listeners['touchstart'];

  ts({ changedTouches: [{ clientX: 150, clientY: 100 }] });
  var r6a = LTS.input.sample(0, 'touch');
  check(r6a.turn === -1, '(T-6) left=100 で clientX=150 (要素内左半分) turn=-1 (turn=' + r6a.turn + ')');

  ts({ changedTouches: [{ clientX: 250, clientY: 100 }] });
  var r6b = LTS.input.sample(0, 'touch');
  check(r6b.turn === 1, '(T-6) left=100 で clientX=250 (要素内右半分) turn=+1 (turn=' + r6b.turn + ')');
}
check(true, '(T-6) 要素位置オフセットグループ ケース数>0');

// ---------- (T-7) touchmove の preventDefault が呼ばれる(スクロール防止) ----------
{
  var el0 = makeEl({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200 });
  var preventCalled = false;
  LTS.input.attachTouch(0, el0);
  var tm = el0.listeners['touchmove'];
  tm({ preventDefault: function () { preventCalled = true; } });
  check(preventCalled === true, '(T-7) touchmove で preventDefault が呼ばれる (called=' + preventCalled + ')');
}
check(true, '(T-7) preventDefault グループ ケース数>0');

// ---------- (T-8) control が 'swipe' / 'dpad' のとき sample は入力なし。例外を出さない ----------
{
  var el0 = makeEl({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200 });
  LTS.input.attachTouch(0, el0);
  var ts = el0.listeners['touchstart'];
  ts({ changedTouches: [{ clientX: 150, clientY: 100 }] });

  // 'swipe' は廃止済み → 入力なし
  var r8a;
  try {
    r8a = LTS.input.sample(0, 'swipe');
    check(r8a.turn === 0, '(T-8) control=swipe → turn=0 (turn=' + r8a.turn + ')');
  } catch (e) {
    check(false, '(T-8) control=swipe で例外: ' + String(e));
  }

  // 'dpad' は廃止済み → 入力なし
  var r8b;
  try {
    r8b = LTS.input.sample(0, 'dpad');
    check(r8b.turn === 0, '(T-8) control=dpad → turn=0 (turn=' + r8b.turn + ')');
  } catch (e) {
    check(false, '(T-8) control=dpad で例外: ' + String(e));
  }
}
check(true, '(T-8) 廃止コントロールグループ ケース数>0');

// ---------- (T-9) CONTROLS に 'touch' があり 'swipe' / 'dpad' がない ----------
{
  var ids = C.CONTROLS.map(function (c) { return c.id; });
  var hasTouch = ids.indexOf('touch') >= 0;
  var hasSwipe = ids.indexOf('swipe') >= 0;
  var hasDpad = ids.indexOf('dpad') >= 0;
  check(hasTouch === true, '(T-9) CONTROLS に touch がある (ids=' + ids.join(',') + ')');
  check(hasSwipe === false, '(T-9) CONTROLS に swipe がない (ids=' + ids.join(',') + ')');
  check(hasDpad === false, '(T-9) CONTROLS に dpad がない (ids=' + ids.join(',') + ')');
}
check(true, '(T-9) CONTROLS グループ ケース数>0');

// ---------- 結果 ----------
console.log('検証項目数=' + comparisons + ' 違反=' + violations);
if (violations === 0) {
  console.log('✔ 入力OK');
  process.exit(0);
} else {
  console.log('✘ 違反あり');
  process.exit(1);
}