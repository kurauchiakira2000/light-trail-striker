// tools/check-roomui.js — roomui（src/roomui.ts）の契約テスト（段階6-9a）
// 使い方: node tools/check-roomui.js
// src/* / js/* / index.html / 他の tools は変更しない。tools/check-roomui.js のみ新規作成。
'use strict';

const path = require('path');
const netsim = require('./netsim');
netsim.loadLTS();  // js/ 以下を読込。roomui.js は netsim 内の固定リストに追加済み

var C = LTS.config;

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
  console.log(desc + ' 件数=' + n);
  return n;
}

function deepFreeze(o) {
  if (o === null || typeof o !== 'object') return o;
  Object.freeze(o);
  var keys = Object.keys(o);
  var k = 0;
  while (k < keys.length) {
    deepFreeze(o[keys[k]]);
    k++;
  }
  return o;
}

function baseSlots() {
  return [
    { name: 'ホスト', kind: 'host', control: 'arrows', colorIdx: 0, ready: true },
    { name: 'ゲストA', kind: 'guest', control: 'cpu', colorIdx: 1, ready: false },
    { name: 'ゲストB', kind: 'guest', control: 'arrows', colorIdx: 2, ready: true },
    { name: 'CPU-1', kind: 'cpu', control: 'cpu', colorIdx: 3, ready: false }
  ];
}

function baseInput(overrides) {
  var input = {
    role: 'host',
    roomCode: 'LTS-ABCD',
    confirmed: false,
    slots: baseSlots(),
    you: 0,
    pending: [],
    pingMs: [null, null, null, null],
    pendingJoin: false,
    kicked: false,
    swapped: false,
    busy: false,
    readyRemainingSec: null
  };
  if (overrides) {
    var k;
    for (k in overrides) {
      if (Object.prototype.hasOwnProperty.call(overrides, k)) input[k] = overrides[k];
    }
  }
  return input;
}

// ============================================================
// RU-1 行: 並び・label・name・colorHex
// ============================================================
countGroup('RU-1 行: 並び・label・name・colorHex', function () {
  var input = baseInput();
  var view = LTS.roomui.buildView(input);
  check(view.rows.length === 4, 'RU-1 行数=4（実際=' + view.rows.length + '）');
  var i = 0;
  while (i < 4) {
    check(view.rows[i].slotIndex === i, 'RU-1 slotIndex 行' + i + '（実際=' + view.rows[i].slotIndex + '）');
    check(view.rows[i].label === 'プレイヤー' + (i + 1), 'RU-1 label 行' + i + '（実際=' + view.rows[i].label + '）');
    i++;
  }
  check(view.rows[0].name === 'ホスト', 'RU-1 host 名');
  check(view.rows[1].name === 'ゲストA(CPU)', 'RU-1 guest control=cpu に (CPU) 付加');
  check(view.rows[2].name === 'ゲストB', 'RU-1 guest 通常コントロール名');
  check(view.rows[3].name === 'CPU-1', 'RU-1 kind=cpu 名に二重付加なし');

  var neon = C.NEON;
  // 4行の色は各スロットの colorIdx 対応
  i = 0;
  while (i < 4) {
    check(view.rows[i].colorHex === neon[input.slots[i].colorIdx], 'RU-1 行' + i + ' colorHex=' + neon[input.slots[i].colorIdx] + '（実際=' + view.rows[i].colorHex + '）');
    i++;
  }
  // NEON の全6色を別スロットで網羅
  var all = [];
  var t = 0;
  while (t < neon.length) {
    all.push({ name: 'c' + t, kind: 'guest', control: 'arrows', colorIdx: t, ready: false });
    t++;
  }
  var v2 = LTS.roomui.buildView(baseInput({ slots: all, you: -1 }));
  t = 0;
  while (t < neon.length) {
    check(v2.rows[t].colorHex === neon[t], 'RU-1 NEON 全色 colorIdx=' + t + ' → ' + neon[t] + '（実際=' + v2.rows[t].colorHex + '）');
    t++;
  }

  var bad = [
    { colorIdx: -1 },
    { colorIdx: 6 },
    { colorIdx: 1.5 },
    { colorIdx: '1' }
  ];
  var j = 0;
  while (j < bad.length) {
    var v = LTS.roomui.buildView(baseInput({
      slots: [{ name: 'x', kind: 'guest', control: 'arrows', colorIdx: bad[j].colorIdx, ready: false }]
    }));
    check(v.rows[0].colorHex === '#888888', 'RU-1 colorIdx 異常(' + JSON.stringify(bad[j].colorIdx) + ') → #888888（実際=' + v.rows[0].colorHex + '）');
    j++;
  }
});

// ============================================================
// RU-2 (CPU) 付加
// ============================================================
countGroup('RU-2 (CPU) 付加', function () {
  var v = LTS.roomui.buildView(baseInput({ slots: [{ name: 'A', kind: 'guest', control: 'cpu', colorIdx: 0, ready: false }], you: 0 }));
  check(v.rows[0].name === 'A(CPU)', 'RU-2a control=cpu & kind=guest → (CPU) 付加（実際=' + v.rows[0].name + '）');

  v = LTS.roomui.buildView(baseInput({ slots: [{ name: 'CPU-1', kind: 'cpu', control: 'cpu', colorIdx: 3, ready: false }], you: 0 }));
  check(v.rows[0].name === 'CPU-1', 'RU-2b kind=cpu → （CPU）不付加（実際=' + v.rows[0].name + '）');

  v = LTS.roomui.buildView(baseInput({ slots: [{ name: 'B', kind: 'guest', control: 'arrows', colorIdx: 1, ready: false }], you: 0 }));
  check(v.rows[0].name === 'B', 'RU-2c control=arrows → （CPU）不付加（実際=' + v.rows[0].name + '）');

  v = LTS.roomui.buildView(baseInput({ slots: [{ name: 'ホスト', kind: 'host', control: 'cpu', colorIdx: 0, ready: true }], you: 0 }));
  check(v.rows[0].name === 'ホスト(CPU)', 'RU-2d host 行 control=cpu → (CPU) 付加（実際=' + v.rows[0].name + '）');
});

// ============================================================
// RU-3 isSelf: you に一致する行のみ。you=-1 は全行 false。
// ============================================================
countGroup('RU-3 isSelf', function () {
  var input = baseInput({ you: 2 });
  var view = LTS.roomui.buildView(input);
  var i = 0;
  while (i < 4) {
    check(view.rows[i].isSelf === (i === 2), 'RU-3 you=2 行' + i + ' isSelf=' + view.rows[i].isSelf);
    i++;
  }

  input = baseInput({ you: -1 });
  view = LTS.roomui.buildView(input);
  i = 0;
  while (i < 4) {
    check(view.rows[i].isSelf === false, 'RU-3 you=-1 行' + i + ' isSelf=false');
    i++;
  }

  input = baseInput({ you: 0, role: 'guest' });
  view = LTS.roomui.buildView(input);
  check(view.rows[0].isSelf === true, 'RU-3 ゲスト画面 you=0 自身は isSelf=true');
});

// ============================================================
// RU-4 ready: slot.ready の反映
// ============================================================
countGroup('RU-4 ready', function () {
  var input = baseInput();
  var view = LTS.roomui.buildView(input);
  check(view.rows[0].ready === true, 'RU-4 ready=true 行');
  check(view.rows[1].ready === false, 'RU-4 ready=false 行');
  check(view.rows[2].ready === true, 'RU-4 ready=true 行2');

  var v = LTS.roomui.buildView(baseInput({ slots: [{ name: 'x', kind: 'guest', control: 'arrows', colorIdx: 0, ready: true }] }));
  check(v.rows[0].ready === true, 'RU-4 slot.ready=true → ready=true');
  v = LTS.roomui.buildView(baseInput({ slots: [{ name: 'x', kind: 'guest', control: 'arrows', colorIdx: 0, ready: false }] }));
  check(v.rows[0].ready === false, 'RU-4 slot.ready=false → ready=false');
});

// ============================================================
// RU-5 ping: host 行は null / '—'。guest 行は describePing と一致。pingMs 短くても例外なし。
// ============================================================
countGroup('RU-5 ping', function () {
  var input = baseInput({ role: 'host', pingMs: [null, 30, 80, 150] });
  var view = LTS.roomui.buildView(input);
  check(view.rows[0].pingBars === null, 'RU-5a host 行 pingBars=null');
  check(view.rows[0].pingText === '—', 'RU-5a host 行 pingText=—');

  // ゲストのみのスロット 5 行（slots[0] は host 種別のため別途構築）
  var guestSlots = [];
  var g = 0;
  while (g < 5) {
    guestSlots.push({ name: 'G' + g, kind: 'guest', control: 'arrows', colorIdx: g, ready: false });
    g++;
  }
  input = baseInput({ role: 'guest', slots: guestSlots, pingMs: [null, 30, 80, 150, 300] });
  view = LTS.roomui.buildView(input);
  var desc;
  desc = LTS.netutil.describePing(null);
  check(view.rows[0].pingBars === desc.bars && view.rows[0].pingText === desc.label, 'RU-5b ping=null describePing 一致（bars=' + desc.bars + ' label=' + desc.label + '）');
  desc = LTS.netutil.describePing(30);
  check(view.rows[1].pingBars === desc.bars && view.rows[1].pingText === desc.label, 'RU-5b ping=30 describePing 一致');
  desc = LTS.netutil.describePing(80);
  check(view.rows[2].pingBars === desc.bars && view.rows[2].pingText === desc.label, 'RU-5b ping=80 describePing 一致');
  desc = LTS.netutil.describePing(150);
  check(view.rows[3].pingBars === desc.bars && view.rows[3].pingText === desc.label, 'RU-5b ping=150 describePing 一致');
  desc = LTS.netutil.describePing(300);
  check(view.rows[4].pingBars === desc.bars && view.rows[4].pingText === desc.label, 'RU-5b ping=300 describePing 一致');

  var ex = null;
  try {
    LTS.roomui.buildView(baseInput({ role: 'guest', slots: guestSlots, pingMs: [null] }));
  } catch (e) { ex = e; }
  check(ex === null, 'RU-5c pingMs 短い配列でも例外なし（実際=' + (ex ? String(ex) : 'なし') + '）');
  view = LTS.roomui.buildView(baseInput({ role: 'guest', slots: guestSlots, pingMs: [null] }));
  check(view.rows[1].pingBars === 0, 'RU-5c pingMs 不足行 pingBars=0（実際=' + view.rows[1].pingBars + '）');
});

// ============================================================
// RU-6 キックボタン: ホスト画面でゲスト行のみ true
// ============================================================
countGroup('RU-6 キックボタン', function () {
  var input = baseInput({ role: 'host', busy: false });
  var view = LTS.roomui.buildView(input);
  check(view.rows[0].showKick === false, 'RU-6a ホスト行 showKick=false');
  check(view.rows[1].showKick === true, 'RU-6a ゲスト行 showKick=true');
  check(view.rows[2].showKick === true, 'RU-6a ゲスト行2 showKick=true');
  check(view.rows[3].showKick === false, 'RU-6a cpu 行 showKick=false');

  input = baseInput({ role: 'host', busy: true });
  view = LTS.roomui.buildView(input);
  var i = 0;
  while (i < 4) {
    check(view.rows[i].showKick === false, 'RU-6b busy=true 行' + i + ' showKick=false');
    i++;
  }

  input = baseInput({ role: 'guest', busy: false });
  view = LTS.roomui.buildView(input);
  i = 0;
  while (i < 4) {
    check(view.rows[i].showKick === false, 'RU-6c ゲスト画面 行' + i + ' showKick=false');
    i++;
  }
});

// ============================================================
// RU-7 pendingTexts: ホストのみ。順序保持。
// ============================================================
countGroup('RU-7 pendingTexts', function () {
  var input = baseInput({ role: 'host', pending: [{ name: 'アリス' }, { name: 'ボブ' }] });
  var view = LTS.roomui.buildView(input);
  check(view.pendingTexts.length === 2, 'RU-7a ホスト pendingTexts 長さ=2');
  check(view.pendingTexts[0] === 'アリスが、ルーム参加を希望しています。', 'RU-7a 1 件目');
  check(view.pendingTexts[1] === 'ボブが、ルーム参加を希望しています。', 'RU-7a 2 件目 順序保持');

  input = baseInput({ role: 'guest', pending: [{ name: 'アリス' }] });
  view = LTS.roomui.buildView(input);
  check(Array.isArray(view.pendingTexts) && view.pendingTexts.length === 0, 'RU-7b ゲスト pendingTexts=[]');
});

// ============================================================
// RU-8 notice: 各単独、優先順 kicked > pendingJoin > swapped、なしは null
// ============================================================
countGroup('RU-8 notice', function () {
  var v = LTS.roomui.buildView(baseInput({ kicked: true }));
  check(v.notice === 'ホストにより退出させられました', 'RU-8a kicked');
  v = LTS.roomui.buildView(baseInput({ pendingJoin: true }));
  check(v.notice === 'ルームへの参加を要求しています...', 'RU-8b pendingJoin');
  v = LTS.roomui.buildView(baseInput({ swapped: true }));
  check(v.notice === 'あなたのカラーが変更されました', 'RU-8c swapped');

  v = LTS.roomui.buildView(baseInput({ kicked: true, pendingJoin: true, swapped: true }));
  check(v.notice === 'ホストにより退出させられました', 'RU-8d 全フラグ時 kicked 優先');
  v = LTS.roomui.buildView(baseInput({ pendingJoin: true, swapped: true }));
  check(v.notice === 'ルームへの参加を要求しています...', 'RU-8e pendingJoin > swapped');

  v = LTS.roomui.buildView(baseInput());
  check(v.notice === null, 'RU-8f なし notice=null');
});

// ============================================================
// RU-9 buttons ホスト: 未確定/確定中、ゲスト0人、busy の組み合わせ
// ============================================================
countGroup('RU-9 buttons ホスト', function () {
  var v = LTS.roomui.buildView(baseInput({ role: 'host', confirmed: false, busy: false }));
  check(v.buttons.confirm === true && v.buttons.unconfirm === false && v.buttons.start === false && v.buttons.leave === true && v.buttons.cancelRequest === false, 'RU-9a 未確定 表示フラグ');
  check(v.buttons.confirmEnabled === true && v.buttons.startEnabled === false && v.buttons.controlEnabled === true, 'RU-9a 未確定 enabled フラグ');

  v = LTS.roomui.buildView(baseInput({ role: 'host', confirmed: true, busy: false }));
  check(v.buttons.confirm === false && v.buttons.unconfirm === true && v.buttons.start === true && v.buttons.leave === true && v.buttons.cancelRequest === false, 'RU-9b 確定中 表示フラグ');
  check(v.buttons.confirmEnabled === true && v.buttons.startEnabled === true && v.buttons.controlEnabled === true, 'RU-9b 確定中 enabled フラグ');

  v = LTS.roomui.buildView(baseInput({ role: 'host', confirmed: true, busy: true }));
  check(v.buttons.startEnabled === false && v.buttons.confirmEnabled === false && v.buttons.controlEnabled === false, 'RU-9c busy=true enabled=false');

  v = LTS.roomui.buildView(baseInput({ role: 'host', confirmed: false, slots: [{ name: 'ホスト', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }] }));
  check(v.buttons.confirmEnabled === false, 'RU-9d ゲスト0人 未確定 confirmEnabled=false');
  check(v.buttons.controlEnabled === true, 'RU-9d ゲスト0人 未確定 busy=false なので controlEnabled=true');
  v = LTS.roomui.buildView(baseInput({ role: 'host', confirmed: true, slots: [{ name: 'ホスト', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }] }));
  check(v.buttons.confirmEnabled === false && v.buttons.startEnabled === true, 'RU-9d ゲスト0人 確定中 confirmEnabled=false startEnabled=true');
});

// ============================================================
// RU-10 buttons ゲスト: 通常、pendingJoin、kicked、busy
// ============================================================
countGroup('RU-10 buttons ゲスト', function () {
  var v = LTS.roomui.buildView(baseInput({ role: 'guest', pendingJoin: false, kicked: false, busy: false }));
  check(v.buttons.confirm === false && v.buttons.unconfirm === false && v.buttons.start === false, 'RU-10a ゲスト 表示フラグ（confirm/unconfirm/start=false）');
  check(v.buttons.leave === true && v.buttons.cancelRequest === false, 'RU-10a 通常 leave=true cancelRequest=false');
  check(v.buttons.controlEnabled === true && v.buttons.confirmEnabled === false && v.buttons.startEnabled === false, 'RU-10a 通常 enabled フラグ');

  v = LTS.roomui.buildView(baseInput({ role: 'guest', pendingJoin: true, kicked: false, busy: false }));
  check(v.buttons.leave === false && v.buttons.cancelRequest === true, 'RU-10b pendingJoin leave=false cancelRequest=true');
  check(v.buttons.controlEnabled === false, 'RU-10b pendingJoin controlEnabled=false');

  v = LTS.roomui.buildView(baseInput({ role: 'guest', pendingJoin: false, kicked: true, busy: false }));
  check(v.buttons.leave === true && v.buttons.cancelRequest === false, 'RU-10c kicked leave=true cancelRequest=false');
  check(v.buttons.controlEnabled === false, 'RU-10c kicked controlEnabled=false');

  v = LTS.roomui.buildView(baseInput({ role: 'guest', pendingJoin: false, kicked: false, busy: true }));
  check(v.buttons.controlEnabled === false, 'RU-10d busy controlEnabled=false');
  check(v.buttons.leave === true, 'RU-10d busy leave=true（不変）');
});

// ============================================================
// RU-11 非破壊: 入力 deep freeze でも例外なし。結果書き換えでも入力不変。
// ============================================================
countGroup('RU-11 非破壊', function () {
  var input = baseInput();
  deepFreeze(input);
  var ex = null;
  var view = null;
  try { view = LTS.roomui.buildView(input); } catch (e) { ex = e; }
  check(ex === null, 'RU-11a deep freeze 入力でも例外なし（実際=' + (ex ? String(ex) : 'なし') + '）');

  var before = JSON.stringify(input);
  view.rows[0].name = '改ざん';
  view.pendingTexts.push('改ざん');
  view.notice = '改ざん';
  view.buttons.confirm = false;
  var after = JSON.stringify(input);
  check(before === after, 'RU-11b 結果書き換え後も入力不変');
  check(input.slots[0].name === 'ホスト', 'RU-11b slots 名不変');
});

// ============================================================
// RU-12 異常入力: slots 空、pending 空、you 範囲外でも例外なし
// ============================================================
countGroup('RU-12 異常入力', function () {
  var ex = null;
  var view = null;
  try {
    view = LTS.roomui.buildView(baseInput({ slots: [], pending: [], you: 999, pingMs: [] }));
  } catch (e) { ex = e; }
  check(ex === null, 'RU-12a 異常入力 例外なし（実際=' + (ex ? String(ex) : 'なし') + '）');
  check(view.rows.length === 0, 'RU-12a slots 空 rows=[]');
  check(view.pendingTexts.length === 0, 'RU-12a pending 空 pendingTexts=[]');
  var i = 0;
  while (i < view.rows.length) {
    check(view.rows[i].isSelf === false, 'RU-12a you=999 isSelf=false');
    i++;
  }
});

// ============================================================
// RU-13 モジュール読込: document 未定義の node でも LTS.roomui が読み込まれ、create が関数（呼ばない）
// ============================================================
countGroup('RU-13 モジュール読込', function () {
  check(typeof LTS.roomui === 'object' && LTS.roomui !== null, 'RU-13 LTS.roomui オブジェクト');
  check(typeof LTS.roomui.buildView === 'function', 'RU-13 buildView 関数');
  check(typeof LTS.roomui.create === 'function', 'RU-13 create 関数');
  var ex = null;
  try {
    LTS.roomui.buildView(baseInput({ role: 'host', slots: [{ name: 'x', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }], you: 0 }));
  } catch (e) { ex = e; }
  check(ex === null, 'RU-13b node で buildView 例外なし（実際=' + (ex ? String(ex) : 'なし') + '）');
});

// ============================================================
// RU-14 経路表示(routeText)
// ============================================================
countGroup('RU-14 経路表示', function () {
  // direct → '直接'
  var v = LTS.roomui.buildView(baseInput({
    slots: [{ name: 'G', kind: 'guest', control: 'arrows', colorIdx: 1, ready: false, route: 'direct' }],
    you: 0
  }));
  check(v.rows[0].routeText === '直接', 'RU-14a guest route=direct → 直接（実際=' + JSON.stringify(v.rows[0].routeText) + '）');

  // relay → '中継'
  v = LTS.roomui.buildView(baseInput({
    slots: [{ name: 'G', kind: 'guest', control: 'arrows', colorIdx: 1, ready: false, route: 'relay' }],
    you: 0
  }));
  check(v.rows[0].routeText === '中継', 'RU-14b guest route=relay → 中継（実際=' + JSON.stringify(v.rows[0].routeText) + '）');

  // 未指定 → '—'
  v = LTS.roomui.buildView(baseInput({
    slots: [{ name: 'G', kind: 'guest', control: 'arrows', colorIdx: 1, ready: false }],
    you: 0
  }));
  check(v.rows[0].routeText === '—', 'RU-14c guest route 未指定 → —（実際=' + JSON.stringify(v.rows[0].routeText) + '）');

  // 不正値 → '—'
  v = LTS.roomui.buildView(baseInput({
    slots: [{ name: 'G', kind: 'guest', control: 'arrows', colorIdx: 1, ready: false, route: 'bogus' }],
    you: 0
  }));
  check(v.rows[0].routeText === '—', 'RU-14d guest route 不正値 → —（実際=' + JSON.stringify(v.rows[0].routeText) + '）');

  // host 行 → ''
  v = LTS.roomui.buildView(baseInput({
    slots: [{ name: 'ホスト', kind: 'host', control: 'arrows', colorIdx: 0, ready: true, route: 'direct' }],
    you: 0
  }));
  check(v.rows[0].routeText === '', 'RU-14e host 行 → 空（実際=' + JSON.stringify(v.rows[0].routeText) + '）');

  // cpu 行 → ''
  v = LTS.roomui.buildView(baseInput({
    slots: [{ name: 'CPU', kind: 'cpu', control: 'cpu', colorIdx: 3, ready: false, route: 'relay' }],
    you: 0
  }));
  check(v.rows[0].routeText === '', 'RU-14f cpu 行 → 空（実際=' + JSON.stringify(v.rows[0].routeText) + '）');

  // host/guest 両 role で guest 行の結果が同じ
  var slots = [{ name: 'G', kind: 'guest', control: 'arrows', colorIdx: 1, ready: false, route: 'relay' }];
  var vh = LTS.roomui.buildView(baseInput({ role: 'host', slots: slots, you: 0 }));
  var vg = LTS.roomui.buildView(baseInput({ role: 'guest', slots: slots, you: 0 }));
  check(vh.rows[0].routeText === vg.rows[0].routeText && vh.rows[0].routeText === '中継',
    'RU-14g host/guest 両 role 同一結果（host=' + JSON.stringify(vh.rows[0].routeText) + ' guest=' + JSON.stringify(vg.rows[0].routeText) + '）');

  // 入力非破壊（deep freeze でも例外なし、入力の route も不変）
  var inputSlots = [{ name: 'G', kind: 'guest', control: 'arrows', colorIdx: 1, ready: false, route: 'direct' }];
  var input = baseInput({ slots: inputSlots, you: 0 });
  deepFreeze(input);
  var ex = null;
  try { LTS.roomui.buildView(input); } catch (e) { ex = e; }
  check(ex === null, 'RU-14h deep freeze 入力でも例外なし（実際=' + (ex ? String(ex) : 'なし') + '）');
  check(input.slots[0].route === 'direct', 'RU-14h 入力 route 不変');
});

// ============================================================
// RU-15 戦績表示(statsText)
// ============================================================
countGroup('RU-15 戦績表示(statsText)', function () {
  // 指定あり: statsTexts の同じ添字の文字列が行に入る（slots と同じ並び）
  var slots = [
    { name: 'ホスト', kind: 'host', control: 'arrows', colorIdx: 0, ready: true },
    { name: 'ゲストA', kind: 'guest', control: 'arrows', colorIdx: 1, ready: false },
    { name: 'ゲストB', kind: 'guest', control: 'arrows', colorIdx: 2, ready: true },
    { name: 'CPU-1', kind: 'cpu', control: 'cpu', colorIdx: 3, ready: false }
  ];
  var v = LTS.roomui.buildView(baseInput({ slots: slots, statsTexts: ['3戦2勝', '', '—', '9戦0勝'] }));
  check(v.rows[0].statsText === '3戦2勝', 'RU-15a 行0 statsText=3戦2勝（実際=' + JSON.stringify(v.rows[0].statsText) + '）');
  check(v.rows[1].statsText === '', 'RU-15a 行1 statsText=空（実際=' + JSON.stringify(v.rows[1].statsText) + '）');
  check(v.rows[2].statsText === '—', 'RU-15a 行2 statsText=—（実際=' + JSON.stringify(v.rows[2].statsText) + '）');
  check(v.rows[3].statsText === '9戦0勝', 'RU-15a 行3 statsText=9戦0勝（実際=' + JSON.stringify(v.rows[3].statsText) + '）');

  // 未指定: すべて ''
  var vNo = LTS.roomui.buildView(baseInput({ slots: slots }));
  var i = 0;
  while (i < 4) {
    check(vNo.rows[i].statsText === '', 'RU-15b statsTexts 未指定 行' + i + ' は空（実際=' + JSON.stringify(vNo.rows[i].statsText) + '）');
    i++;
  }

  // 配列が短い: 範囲外の添字は ''
  var vShort = LTS.roomui.buildView(baseInput({ slots: slots, statsTexts: ['1戦1勝'] }));
  check(vShort.rows[0].statsText === '1戦1勝', 'RU-15c 短い配列 行0 は指定どおり（実際=' + JSON.stringify(vShort.rows[0].statsText) + '）');
  check(vShort.rows[1].statsText === '', 'RU-15c 短い配列 行1 は空（実際=' + JSON.stringify(vShort.rows[1].statsText) + '）');
  check(vShort.rows[2].statsText === '', 'RU-15c 短い配列 行2 は空（実際=' + JSON.stringify(vShort.rows[2].statsText) + '）');
  check(vShort.rows[3].statsText === '', 'RU-15c 短い配列 行3 は空（実際=' + JSON.stringify(vShort.rows[3].statsText) + '）');

  // 文字列でない要素: ''
  var vBad = LTS.roomui.buildView(baseInput({ slots: slots, statsTexts: [null, 12, { a: 1 }, undefined] }));
  i = 0;
  while (i < 4) {
    check(vBad.rows[i].statsText === '', 'RU-15d 文字列でない要素 行' + i + ' は空（実際=' + JSON.stringify(vBad.rows[i].statsText) + '）');
    i++;
  }

  // 入力が変わらない（deep freeze でも例外なし、statsTexts も不変）
  var input = baseInput({ slots: slots, statsTexts: ['3戦2勝', '', '—', '9戦0勝'] });
  deepFreeze(input);
  var ex = null;
  try { LTS.roomui.buildView(input); } catch (e) { ex = e; }
  check(ex === null, 'RU-15e deep freeze 入力でも例外なし（実際=' + (ex ? String(ex) : 'なし') + '）');
  check(input.statsTexts.length === 4 && input.statsTexts[0] === '3戦2勝' && input.statsTexts[3] === '9戦0勝',
    'RU-15e 入力 statsTexts 不変（実際=' + JSON.stringify(input.statsTexts) + '）');
});

// ============================================================
// RU-16 対象プレイヤー(ownOptions)（段階7-B8b）
// ============================================================
countGroup('RU-16 対象プレイヤー(ownOptions)', function () {
  // ホスト1行（baseSlots は host 1行）→ 空配列
  var v1 = LTS.roomui.buildView(baseInput());
  check(Array.isArray(v1.ownOptions) && v1.ownOptions.length === 0,
    'RU-16a ホスト1行 ownOptions=[]（実際=' + JSON.stringify(v1.ownOptions) + '）');

  // ホスト2行
  var twoHosts = [
    { name: 'ホストA', kind: 'host', control: 'arrows', colorIdx: 0, ready: true },
    { name: 'ホストB', kind: 'host', control: 'wasd', colorIdx: 1, ready: true },
    { name: 'ゲストA', kind: 'guest', control: 'arrows', colorIdx: 2, ready: false },
    { name: 'CPU-1', kind: 'cpu', control: 'cpu', colorIdx: 3, ready: false }
  ];
  var v2 = LTS.roomui.buildView(baseInput({ slots: twoHosts, pingMs: [null, null, 30, null] }));
  check(v2.ownOptions.length === 2, 'RU-16b ホスト2行 ownOptions 長さ=2（実際=' + v2.ownOptions.length + '）');
  check(v2.ownOptions[0].slotIndex === 0 && v2.ownOptions[1].slotIndex === 1,
    'RU-16b slotIndex は 0,1（実際=' + v2.ownOptions[0].slotIndex + ',' + v2.ownOptions[1].slotIndex + '）');
  check(v2.ownOptions[0].label === 'プレイヤー1 ホストA',
    'RU-16b 1件目 label=プレイヤー1 ホストA（実際=' + v2.ownOptions[0].label + '）');
  check(v2.ownOptions[1].label === 'プレイヤー2 ホストB',
    'RU-16b 2件目 label=プレイヤー2 ホストB（実際=' + v2.ownOptions[1].label + '）');

  // ホスト5行（ゲスト・cpu 行は含めない）
  var fiveHosts = [
    { name: 'H1', kind: 'host', control: 'arrows', colorIdx: 0, ready: true },
    { name: 'H2', kind: 'host', control: 'wasd', colorIdx: 1, ready: true },
    { name: 'H3', kind: 'host', control: 'numpad', colorIdx: 2, ready: true },
    { name: 'H4', kind: 'host', control: 'ijkl', colorIdx: 3, ready: true },
    { name: 'H5', kind: 'host', control: 'gamepad', colorIdx: 4, ready: true },
    { name: 'ゲストA', kind: 'guest', control: 'arrows', colorIdx: 5, ready: false }
  ];
  var v5 = LTS.roomui.buildView(baseInput({ slots: fiveHosts, pingMs: [null, null, null, null, null, 40] }));
  check(v5.ownOptions.length === 5, 'RU-16c ホスト5行 ownOptions 長さ=5（実際=' + v5.ownOptions.length + '）');
  var i = 0;
  while (i < 5) {
    check(v5.ownOptions[i].slotIndex === i, 'RU-16c slotIndex 行' + i + '（実際=' + v5.ownOptions[i].slotIndex + '）');
    check(v5.ownOptions[i].label === 'プレイヤー' + (i + 1) + ' H' + (i + 1),
      'RU-16c label 行' + i + '（実際=' + v5.ownOptions[i].label + '）');
    i++;
  }

  // ゲスト画面では、ホスト行が2つ以上でも空配列
  var vg = LTS.roomui.buildView(baseInput({ role: 'guest', slots: twoHosts, you: 2, pingMs: [null, null, null, null] }));
  check(vg.ownOptions.length === 0, 'RU-16d ゲスト ownOptions=[]（実際=' + JSON.stringify(vg.ownOptions) + '）');

  // 名前の (CPU) 表示: control が cpu のホスト行も名前は nameOf の結果（(CPU) 付き）になる
  var cpuHost = [
    { name: 'ホストA', kind: 'host', control: 'arrows', colorIdx: 0, ready: true },
    { name: 'ホストB', kind: 'host', control: 'cpu', colorIdx: 1, ready: true }
  ];
  var vc = LTS.roomui.buildView(baseInput({ slots: cpuHost, pingMs: [null, null] }));
  check(vc.ownOptions.length === 2, 'RU-16e cpu ホスト行あり ownOptions 長さ=2（実際=' + vc.ownOptions.length + '）');
  check(vc.ownOptions[0].label === 'プレイヤー1 ホストA',
    'RU-16e 通常ホスト行の label（実際=' + vc.ownOptions[0].label + '）');
  check(vc.ownOptions[1].label === 'プレイヤー2 ホストB(CPU)',
    'RU-16e control=cpu のホスト行は (CPU) 付き（実際=' + vc.ownOptions[1].label + '）');

  // 入力不変（deep freeze でも例外なし、slots も書き換わらない）
  var invSlots = [
    { name: 'ホストA', kind: 'host', control: 'arrows', colorIdx: 0, ready: true },
    { name: 'ホストB', kind: 'host', control: 'wasd', colorIdx: 1, ready: true }
  ];
  var invInput = baseInput({ slots: invSlots, pingMs: [null, null] });
  var invBefore = JSON.stringify(invInput);
  deepFreeze(invInput);
  var ex = null;
  try { LTS.roomui.buildView(invInput); } catch (e) { ex = e; }
  check(ex === null, 'RU-16f deep freeze 入力でも例外なし（実際=' + (ex ? String(ex) : 'なし') + '）');
  check(JSON.stringify(invInput) === invBefore, 'RU-16f 入力は書き換わらない');
});

// ============================================================
// サマリー
// ============================================================
console.log('検証項目数=' + checked + ' 違反=' + violations);
if (violations === 0) {
  console.log('✔ roomui OK');
} else {
  console.log('✘ 違反あり');
  process.exit(1);
}

