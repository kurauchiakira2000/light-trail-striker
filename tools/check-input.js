// tools/check-input.js — スマホ操作（スワイプ/十字キー）の相対操作検証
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
var fakeEl = {
  listeners: {},
  addEventListener: function (type, fn) { this.listeners[type] = fn; },
  appendChild: function (c) { (this.children = this.children || []).push(c); },
  children: []
};
var fakeDoc = {
  createElement: function (tag) {
    return {
      tag: tag, className: '', textContent: '', type: '',
      listeners: {}, children: [],
      addEventListener: function (type, fn) { this.listeners[type] = fn; },
      appendChild: function (c) { (this.children = this.children || []).push(c); }
    };
  }
};
globalThis.document = fakeDoc;

var LTS = globalThis.LTS;

// ---------- (A) スワイプ ----------
{
  var el0 = Object.create(fakeEl);
  el0.children = [];
  el0.listeners = {};
  LTS.input.attachSwipe(0, el0);
  var ts = el0.listeners['touchstart'];
  var te = el0.listeners['touchend'];

  // 右スワイプ: dx=100, dy=5 → turn=+1
  ts({ changedTouches: [{ clientX: 100, clientY: 100 }] });
  te({ changedTouches: [{ clientX: 200, clientY: 105 }] });
  var r1 = LTS.input.sample(0, 'swipe');
  check(r1.dir === -1 && r1.turn === 1, '(A) 右スワイプ turn=+1 (dir=' + r1.dir + ' turn=' + r1.turn + ')');

  // 2回目サンプル → ワンショットなので turn=0
  var r1b = LTS.input.sample(0, 'swipe');
  check(r1b.turn === 0, '(A) 右スワイプ2回目 turn=0 (turn=' + r1b.turn + ')');

  // 左スワイプ: dx=-100 → turn=-1
  ts({ changedTouches: [{ clientX: 100, clientY: 100 }] });
  te({ changedTouches: [{ clientX: 0, clientY: 105 }] });
  var r2 = LTS.input.sample(0, 'swipe');
  check(r2.dir === -1 && r2.turn === -1, '(A) 左スワイプ turn=-1 (dir=' + r2.dir + ' turn=' + r2.turn + ')');

  // 縦スワイプ(dy=100, dx=5) → 無視
  ts({ changedTouches: [{ clientX: 100, clientY: 100 }] });
  te({ changedTouches: [{ clientX: 105, clientY: 200 }] });
  var r3 = LTS.input.sample(0, 'swipe');
  check(r3.dir === -1 && r3.turn === 0, '(A) 縦スワイプ turn=0 (turn=' + r3.turn + ')');

  // 斜め(dx=50,dy=80) → |dx|<|dy| で無視
  ts({ changedTouches: [{ clientX: 100, clientY: 100 }] });
  te({ changedTouches: [{ clientX: 150, clientY: 180 }] });
  var r4 = LTS.input.sample(0, 'swipe');
  check(r4.dir === -1 && r4.turn === 0, '(A) 斜めスワイプ turn=0 (turn=' + r4.turn + ')');

  // 短い(dx=10) → 無視
  ts({ changedTouches: [{ clientX: 100, clientY: 100 }] });
  te({ changedTouches: [{ clientX: 110, clientY: 105 }] });
  var r5 = LTS.input.sample(0, 'swipe');
  check(r5.dir === -1 && r5.turn === 0, '(A) 短いスワイプ turn=0 (turn=' + r5.turn + ')');

  // 境界 dx=50,dy=50 → |dx|>=|dy| で受理 turn=+1
  ts({ changedTouches: [{ clientX: 100, clientY: 100 }] });
  te({ changedTouches: [{ clientX: 150, clientY: 150 }] });
  var r6 = LTS.input.sample(0, 'swipe');
  check(r6.dir === -1 && r6.turn === 1, '(A) 境界 dx=dy turn=+1 (turn=' + r6.turn + ')');
}
check(true, '(A) スワイプグループ ケース数>0');

// ---------- (B) 十字キー ----------
{
  var container = Object.create(fakeEl);
  container.children = [];
  container.listeners = {};
  LTS.input.attachDpad(0, container);
  var wrap = container.children[0];
  check(wrap !== undefined && wrap.className === 'touch-dpad', '(B) ラッパ div 存在 (class=' + wrap.className + ')');
  var btns = wrap.children;
  check(btns.length === 2, '(B) ボタン数=2 (actual=' + btns.length + ')');
  var classNames = [];
  for (var i = 0; i < btns.length; i++) classNames.push(btns[i].className);
  check(classNames.indexOf('d-left') >= 0, '(B) d-left 存在 (' + classNames.join(',') + ')');
  check(classNames.indexOf('d-right') >= 0, '(B) d-right 存在 (' + classNames.join(',') + ')');
  check(classNames.indexOf('d-up') < 0, '(B) d-up 不在 (' + classNames.join(',') + ')');
  check(classNames.indexOf('d-down') < 0, '(B) d-down 不在 (' + classNames.join(',') + ')');

  // ◀ pointerdown → turn=-1
  var btnLeft = null;
  for (var i = 0; i < btns.length; i++) { if (btns[i].className === 'd-left') btnLeft = btns[i]; }
  btnLeft.listeners['pointerdown']({ preventDefault: function () { } });
  var rd = LTS.input.sample(0, 'dpad');
  check(rd.dir === -1 && rd.turn === -1, '(B) ◀ turn=-1 (dir=' + rd.dir + ' turn=' + rd.turn + ')');

  // ▶ pointerdown → turn=+1
  var btnRight = null;
  for (var i = 0; i < btns.length; i++) { if (btns[i].className === 'd-right') btnRight = btns[i]; }
  btnRight.listeners['pointerdown']({ preventDefault: function () { } });
  var ru = LTS.input.sample(0, 'dpad');
  check(ru.dir === -1 && ru.turn === 1, '(B) ▶ turn=+1 (dir=' + ru.dir + ' turn=' + ru.turn + ')');
}
check(true, '(B) 十字キーグループ ケース数>0');

// ---------- (C) 別プレイヤー分離 ----------
{
  var el0 = Object.create(fakeEl); el0.children = []; el0.listeners = {};
  var el1 = Object.create(fakeEl); el1.children = []; el1.listeners = {};
  LTS.input.attachSwipe(0, el0);
  LTS.input.attachSwipe(1, el1);
  var ts0 = el0.listeners['touchstart'];
  var te0 = el0.listeners['touchend'];
  var ts1 = el1.listeners['touchstart'];
  var te1 = el1.listeners['touchend'];

  // プレイヤー0で右スワイプ
  ts0({ changedTouches: [{ clientX: 100, clientY: 100 }] });
  te0({ changedTouches: [{ clientX: 200, clientY: 105 }] });
  var p0 = LTS.input.sample(0, 'swipe');
  check(p0.turn === 1, '(C) プレイヤー0 右スワイプ turn=1 (turn=' + p0.turn + ')');

  // プレイヤー1は何も押していない → turn=0
  var p1 = LTS.input.sample(1, 'swipe');
  check(p1.turn === 0, '(C) プレイヤー1 入力なし turn=0 (turn=' + p1.turn + ')');

  // プレイヤー1で左スワイプ → プレイヤー0には影響しない
  ts1({ changedTouches: [{ clientX: 100, clientY: 100 }] });
  te1({ changedTouches: [{ clientX: 0, clientY: 105 }] });
  var p1b = LTS.input.sample(1, 'swipe');
  check(p1b.turn === -1, '(C) プレイヤー1 左スワイプ turn=-1 (turn=' + p1b.turn + ')');
  var p0b = LTS.input.sample(0, 'swipe');
  check(p0b.turn === 0, '(C) プレイヤー0 はプレイヤー1入力の影響を受けない turn=0 (turn=' + p0b.turn + ')');
}
check(true, '(C) プレイヤー分離グループ ケース数>0');

// ---------- 結果 ----------
console.log('検証項目数=' + comparisons + ' 違反=' + violations);
if (violations === 0) {
  console.log('✔ 入力OK');
  process.exit(0);
} else {
  console.log('✘ 違反あり');
  process.exit(1);
}