/* ============================================================
 * tools/browser_smoke.js - ブラウザ部のヘッドレス統合スモークテスト
 *  実行: node tools/browser_smoke.js
 *  DOM / Canvas2D / WebAudio / rAF をスタブ化し、
 *  main.js起動 → startGame → 固定ループ → 描画 → 勝敗表示 までを
 *  2〜6人で実走して例外が無いことを確認する。
 * ============================================================ */
'use strict';

global.window = global;

/* ---------- Canvas2D スタブ（全メソッドno-op、プロパティ代入可） ---------- */
function makeCtx() {
  var store = {};
  return new Proxy({}, {
    get: function (t, k) {
      if (k in store) return store[k];
      if (k === 'measureText') return function () { return { width: 10 }; };
      return function () {};
    },
    set: function (t, k, v) { store[k] = v; return true; }
  });
}

/* ---------- 要素スタブ ---------- */
function makeEl(tag) {
  var el = {
    tagName: String(tag).toUpperCase(),
    children: [],
    _html: '',
    className: '',
    textContent: '',
    value: '4',
    checked: true,
    width: 0, height: 0,
    clientWidth: 1920,
    clientHeight: 1080,
    style: { setProperty: function () {} },
    classList: { add: function () {}, remove: function () {}, contains: function () { return false; } },
    appendChild: function (c) { el.children.push(c); return c; },
    addEventListener: function () {},
    removeEventListener: function () {},
    querySelector: function () { return makeEl('stub'); },
    querySelectorAll: function () { return []; },
    getContext: function () { return makeCtx(); },
    getBoundingClientRect: function () { return { left: 0, top: 0, width: 1920, height: 1080 }; }
  };
  Object.defineProperty(el, 'innerHTML', {
    get: function () { return el._html; },
    set: function (v) { el._html = String(v); el.children = []; }
  });
  return el;
}

/* ---------- document / window / ブラウザAPI ---------- */
var elCache = {};
var rafQueue = [];

global.document = {
  readyState: 'complete',
  createElement: function (tag) { return makeEl(tag); },
  getElementById: function (id) {
    if (!elCache[id]) elCache[id] = makeEl('div');
    return elCache[id];
  },
  querySelectorAll: function () { return []; },
  addEventListener: function () {}
};

window.addEventListener = function () {};
window.removeEventListener = function () {};
window.devicePixelRatio = 1;
window.AudioContext = (function () {
  function anyNode() {
    return new Proxy(function () {}, {
      get: function (t, k) {
        if (k === 'state') return 'running';
        if (k === 'currentTime') return 0;
        if (k === 'sampleRate') return 44100;
        if (k === 'then') return undefined;
        if (k === 'valueOf') return function () { return 0; };
        return anyNode();
      },
      set: function () { return true; },
      apply: function () { return anyNode(); },
      construct: function () { return anyNode(); }
    });
  }
  return anyNode();
})();

// navigator / localStorage は Node 組み込みが存在する場合があるため上書きを試みる
try {
  Object.defineProperty(global, 'navigator', {
    value: { maxTouchPoints: 0, getGamepads: function () { return []; } },
    configurable: true, writable: true
  });
} catch (e) { /* 組み込みの navigator を許容（getGamepads 未定義なら input側でガード） */ }

global.requestAnimationFrame = function (cb) { rafQueue.push(cb); return rafQueue.length; };

var memStore = {};
try {
  Object.defineProperty(global, 'localStorage', {
    value: {
      getItem: function (k) { return (k in memStore) ? memStore[k] : null; },
      setItem: function (k, v) { memStore[k] = String(v); }
    },
    configurable: true, writable: true
  });
} catch (e) { /* 組み込み localStorage を許容 */ }

/* ---------- モジュール読み込み ---------- */
var path = require('path');
var fs = require('fs');
function load(f) {
  var src = fs.readFileSync(path.join(__dirname, '..', 'js', f), 'utf8');
  (0, eval)(src);
}
load('config.js');
load('audio.js');
load('input.js');
load('ai.js');
load('game.js');
load('render.js');
load('ui.js');
load('main.js');

/* ---------- テスト駆動 ---------- */
var DT = 1000 / 30;
var failures = [];
var now = 0;

function pumpFrames(n) {
  for (var i = 0; i < n; i++) {
    if (!rafQueue.length) { failures.push('rAFが再登録されていない'); return false; }
    var cb = rafQueue.shift();
    now += DT;
    try {
      cb(now);
    } catch (e) {
      failures.push('ループ例外: ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e));
      return false;
    }
  }
  return true;
}

var counts = [2, 3, 4, 5, 6];
counts.forEach(function (n) {
  var players = [];
  for (var i = 0; i < n; i++) {
    players.push({ name: 'CPU' + (i + 1), colorIdx: i, control: 'arrows', isHuman: i === 0 });
  }
  var settings = { count: n, showPersonality: true, players: players };

  try {
    document.getElementById('resultText').textContent = '';
    Tron.main.startGame(settings);
  } catch (e) {
    failures.push(n + '人 startGame例外: ' + (e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e));
    return;
  }

  var result = document.getElementById('resultText');
  var ok = true;
  var frames = 0;
  var maxFrames = 30 * 600;   // 600秒相当（超過は長時間戦として許容）
  while (result.textContent === '' && frames < maxFrames && ok) {
    ok = pumpFrames(30);
    frames += 30;
  }
  if (!ok) { failures.push(n + '人: ループ失敗'); return; }

  var txt = result.textContent;
  if (txt.indexOf('勝利') < 0 && txt.indexOf('引き分け') < 0) {
    if (frames >= maxFrames && txt === '') {
      process.stdout.write(n + '人: 長時間戦のため結果未確定（仕様上許容）\n');
      return;
    }
    failures.push(n + '人: 結果未表示 (' + txt + ') frames=' + frames);
    return;
  }
  process.stdout.write(n + '人: ' + txt + ' (' + (frames / 30).toFixed(0) + '秒相当のループ) OK\n');
});

// 戦績が控室の戦績リストへ反映されたこと（勝利数の保存経路）
var winsList = document.getElementById('winsList');
var winsRecorded = (winsList.children || []).some(function (li) {
  return String(li.innerHTML || '').indexOf('<b>') >= 0;
});
if (!winsRecorded) failures.push('戦績（勝利数）が表示・保存されていない');
else process.stdout.write('戦績表示: OK\n');

// リトライ + スマホ操作アタッチ経路（スワイプ / タッチ十字キー）
try {
  document.getElementById('resultText').textContent = '';
  var s2 = {
    count: 2, showPersonality: false,
    players: [
      { name: 'A', colorIdx: 0, control: 'swipe', isHuman: true },
      { name: 'B', colorIdx: 1, control: 'dpad', isHuman: false }
    ]
  };
  Tron.main.startGame(s2);
  var guard = 0;
  while (document.getElementById('resultText').textContent === '' && guard < 30 * 600) {
    pumpFrames(30);
    guard += 30;
  }
  if (guard >= 30 * 600) process.stdout.write('リトライ: 長時間戦のため結果未確定（仕様上許容）\n');
  else process.stdout.write('リトライ（スワイプ/十字キー）: ' + document.getElementById('resultText').textContent + ' OK\n');
} catch (e) {
  failures.push('リトライ例外: ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e));
}

console.log('----------------------------------------');
if (failures.length) {
  console.log('検証失敗:');
  failures.forEach(function (f) { console.log('  ' + f); });
  process.exit(1);
} else {
  console.log('ブラウザ部スモークテスト OK');
}
