// tools/check-usersui.js — src/usersui.ts (LTS.usersui) の契約テスト(段階7-B3b)
// js/config.js, js/netutil.js, js/users.js, js/usersui.js を読み込み、buildView を確認する(create は呼ばない)。
// 公開関数と規則を1つずつ確認する。process.exit は使わない。
'use strict';

const path = require('path');

globalThis.window = globalThis;
globalThis.LTS = {};
const OUT_DIR = path.join(__dirname, '..', 'js');
for (const f of ['config.js', 'netutil.js', 'users.js', 'usersui.js']) {
  require(path.join(OUT_DIR, f));
}

var violations = 0;
var checked = 0;

function check(cond, msg) {
  checked = checked + 1;
  if (!cond) {
    violations = violations + 1;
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
    violations = violations + 1;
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
    k = k + 1;
  }
  return o;
}

function baseState(overrides) {
  var state = {
    mode: 'online',
    names: ['Alice', 'Bob', 'ゲスト1', 'アリス'],
    joined: [{ name: 'ゲスト1', guest: true, games: 0, wins: 0 }],
    busy: false,
    maxJoined: 6
  };
  if (overrides) {
    var k;
    for (k in overrides) {
      if (Object.prototype.hasOwnProperty.call(overrides, k)) state[k] = overrides[k];
    }
  }
  return state;
}

function baseInput(overrides) {
  var input = {
    state: baseState(),
    filtered: ['Alice', 'Bob', 'ゲスト1', 'アリス'],
    selected: null,
    screen: 'main'
  };
  if (overrides) {
    var k;
    for (k in overrides) {
      if (Object.prototype.hasOwnProperty.call(overrides, k)) input[k] = overrides[k];
    }
  }
  return input;
}

function enabledOf(view) {
  var e = view.enabled;
  return { list: e.list, filter: e.filter, newUser: e.newUser, join: e.join,
    changePassword: e.changePassword, remove: e.remove, guest: e.guest,
    goLobby: e.goLobby, submit: e.submit };
}

// ============================================================
// UU-1 基本表示 (online / 非busy / 未選択)
// ============================================================
countGroup('UU-1 基本表示 (online / 非busy / 未選択)', function () {
  var input = baseInput();
  var view = LTS.usersui.buildView(input);
  check(view.rows.length === 4, 'UU-1 rows 長さ=4（実際=' + view.rows.length + '）');
  check(view.rows[0].name === 'Alice' && view.rows[0].joined === false && view.rows[0].selected === false, 'UU-1 Alice 行');
  check(view.rows[1].name === 'Bob' && view.rows[1].joined === false && view.rows[1].selected === false, 'UU-1 Bob 行');
  check(view.rows[2].name === 'ゲスト1' && view.rows[2].joined === true && view.rows[2].selected === false, 'UU-1 ゲスト1 行 joined=true');
  check(view.rows[3].name === 'アリス' && view.rows[3].joined === false && view.rows[3].selected === false, 'UU-1 アリス 行');
  check(JSON.stringify(view.joinedRows) === JSON.stringify([{ name: 'ゲスト1', guest: true }]), 'UU-1 joinedRows=参加順コピー');
  check(view.selected === null, 'UU-1 selected=null');
  check(view.screen === 'main', 'UU-1 screen=main');
  check(view.message === '', 'UU-1 message=空文字');
  var e = enabledOf(view);
  check(e.list === true && e.filter === true && e.newUser === true && e.join === false &&
        e.changePassword === false && e.remove === false && e.guest === true && e.goLobby === true && e.submit === true,
        'UU-1 enabled (online/非busy/未選択/空きあり)');
});

// ============================================================
// UU-2 mode の3種と message / enabled
// ============================================================
countGroup('UU-2 mode の3種と message / enabled', function () {
  // offline
  var v = LTS.usersui.buildView(baseInput({ state: baseState({ mode: 'offline' }) }));
  check(v.message === 'Google Apps Scriptに接続できないため、ゲストのみでプレイできます。', 'UU-2a offline message');
  var e = enabledOf(v);
  check(e.list === false && e.filter === false && e.newUser === false && e.join === false &&
        e.changePassword === false && e.remove === false && e.submit === false,
        'UU-2a offline enabled 通信・操作系=false');
  check(e.guest === true && e.goLobby === true, 'UU-2a offline guest/goLobby=true (joined 1人、mode/busy 無関係)');

  // loading
  v = LTS.usersui.buildView(baseInput({ state: baseState({ mode: 'loading' }) }));
  check(v.message === 'ユーザー一覧を読み込んでいます…', 'UU-2b loading message');
  e = enabledOf(v);
  check(e.list === false && e.filter === false && e.newUser === false && e.join === false &&
        e.changePassword === false && e.remove === false && e.submit === false,
        'UU-2b loading enabled すべて=false');
  check(e.guest === true && e.goLobby === true, 'UU-2b loading guest/goLobby=true');

  // online + busy
  v = LTS.usersui.buildView(baseInput({ state: baseState({ busy: true }) }));
  check(v.message === '通信中です…', 'UU-2c busy message');
  e = enabledOf(v);
  check(e.list === true && e.filter === true, 'UU-2c busy list/filter=true');
  check(e.newUser === false && e.join === false && e.changePassword === false && e.remove === false && e.submit === false,
        'UU-2c busy 操作系=false');
  check(e.guest === true && e.goLobby === true, 'UU-2c busy guest/goLobby=true');

  // online 非busy
  v = LTS.usersui.buildView(baseInput());
  check(v.message === '', 'UU-2d online 非busy message=空');
});

// ============================================================
// UU-3 message の優先順 (offline > loading > busy)
// ============================================================
countGroup('UU-3 message の優先順 (offline > loading > busy)', function () {
  var v = LTS.usersui.buildView(baseInput({ state: baseState({ mode: 'offline', busy: true }) }));
  check(v.message === 'Google Apps Scriptに接続できないため、ゲストのみでプレイできます。', 'UU-3a offline+busy → offline が優先');

  v = LTS.usersui.buildView(baseInput({ state: baseState({ mode: 'loading', busy: true }) }));
  check(v.message === 'ユーザー一覧を読み込んでいます…', 'UU-3b loading+busy → loading が優先');
});

// ============================================================
// UU-4 selected の解決 (state.names にない場合は null)
// ============================================================
countGroup('UU-4 selected の解決 (state.names にない場合は null)', function () {
  var v = LTS.usersui.buildView(baseInput({ selected: 'Alice' }));
  check(v.selected === 'Alice', 'UU-4a names にある名前はそのまま');
  check(v.rows[0].selected === true, 'UU-4a Alice 行 selected=true');
  check(v.rows[1].selected === false && v.rows[2].selected === false && v.rows[3].selected === false, 'UU-4a 他行 selected=false');

  v = LTS.usersui.buildView(baseInput({ selected: 'Nobody' }));
  check(v.selected === null, 'UU-4b names にない名前 → null');

  v = LTS.usersui.buildView(baseInput({ selected: null, screen: 'password' }));
  check(v.screen === 'main', 'UU-4c password 画面 + selected null → main');

  v = LTS.usersui.buildView(baseInput({ selected: 'Alice', screen: 'password' }));
  check(v.screen === 'password', 'UU-4d password 画面 + selected あり → password');
});

// ============================================================
// UU-5 joined 判定は nameKey (大文字小文字・全角半角)
// ============================================================
countGroup('UU-5 joined 判定は nameKey (大文字小文字・全角半角)', function () {
  // 大文字小文字の違い
  var v = LTS.usersui.buildView(baseInput({
    state: baseState({ names: ['Alice'], joined: [{ name: 'alice', guest: false, games: 0, wins: 0 }] }),
    filtered: ['Alice']
  }));
  check(v.rows.length === 1 && v.rows[0].joined === true, 'UU-5a Alice vs alice → joined=true');

  // 全角半角の違い (NFKC 正規化)
  v = LTS.usersui.buildView(baseInput({
    state: baseState({ names: ['Alice'], joined: [{ name: 'Ａｌｉｃｅ', guest: false, games: 0, wins: 0 }] }),
    filtered: ['Alice']
  }));
  check(v.rows[0].joined === true, 'UU-5b Alice vs Ａｌｉｃｅ → joined=true');

  // 非参加
  v = LTS.usersui.buildView(baseInput({
    state: baseState({ names: ['Bob'], joined: [] }),
    filtered: ['Bob']
  }));
  check(v.rows[0].joined === false, 'UU-5c 未参加 → joined=false');
});

// ============================================================
// UU-6 定員と enabled
// ============================================================
countGroup('UU-6 定員と enabled', function () {
  // maxJoined=2, joined 2人 → 空きなし
  var v = LTS.usersui.buildView(baseInput({
    state: baseState({ maxJoined: 2, joined: [
      { name: 'ゲスト1', guest: true, games: 0, wins: 0 },
      { name: 'ゲスト2', guest: true, games: 0, wins: 0 }
    ] }),
    filtered: ['Alice', 'ゲスト1', 'ゲスト2'],
    selected: 'Alice'
  }));
  var e = enabledOf(v);
  check(e.join === false, 'UU-6a 定員満 → join=false');
  check(e.remove === true, 'UU-6a 定員満でも未参加選択 → remove=true');
  check(e.changePassword === true, 'UU-6a 定員満でも未参加選択 → changePassword=true');
  check(e.guest === false, 'UU-6a 定員満 → guest=false');
  check(v.rows[1].joined === true && v.rows[2].joined === true, 'UU-6a ゲスト行 joined=true');

  // 参加中の名前を選択 → join/remove=false, changePassword=true
  v = LTS.usersui.buildView(baseInput({
    state: baseState({ maxJoined: 6 }),
    filtered: ['ゲスト1', 'Alice'],
    selected: 'ゲスト1'
  }));
  e = enabledOf(v);
  check(e.join === false && e.remove === false && e.changePassword === true,
        'UU-6b 参加中選択 → join=false remove=false changePassword=true');

  // 選択なし
  v = LTS.usersui.buildView(baseInput());
  e = enabledOf(v);
  check(e.join === false && e.changePassword === false && e.remove === false,
        'UU-6c 選択なし → join/changePassword/remove=false');
});

// ============================================================
// UU-7 enabled 全フラグ true ケース
// ============================================================
countGroup('UU-7 enabled 全フラグ true ケース', function () {
  var v = LTS.usersui.buildView(baseInput({ selected: 'Alice' }));
  var e = enabledOf(v);
  check(e.list === true && e.filter === true && e.newUser === true && e.join === true &&
        e.changePassword === true && e.remove === true && e.guest === true && e.goLobby === true && e.submit === true,
        'UU-7 すべて true (online/非busy/未参加選択/空きあり/参加者1人)');
});

// ============================================================
// UU-8 入力不変 (deep freeze / 新しいオブジェクト)
// ============================================================
countGroup('UU-8 入力不変 (deep freeze / 新しいオブジェクト)', function () {
  var input = baseInput();
  deepFreeze(input);
  var ex = null;
  var view1 = null;
  try { view1 = LTS.usersui.buildView(input); } catch (err) { ex = err; }
  check(ex === null, 'UU-8a deep freeze 入力でも例外なし');
  var before = JSON.stringify(input);
  var view2 = LTS.usersui.buildView(input);
  var after = JSON.stringify(input);
  check(before === after, 'UU-8b 入力書き換えなし');
  check(view1.rows !== view2.rows && view1.joinedRows !== view2.joinedRows && view1.enabled !== view2.enabled,
        'UU-8c 戻り値は毎回新しいオブジェクト');
  check(JSON.stringify(view1) === JSON.stringify(view2), 'UU-8d 同内容');
});

// ============================================================
// UU-9 モジュール公開 (create は呼ばない)
// ============================================================
countGroup('UU-9 モジュール公開 (create は呼ばない)', function () {
  check(typeof LTS.usersui === 'object' && LTS.usersui !== null, 'UU-9a LTS.usersui オブジェクト');
  check(typeof LTS.usersui.buildView === 'function', 'UU-9b buildView 関数');
  check(typeof LTS.usersui.create === 'function', 'UU-9c create 関数');
});

// ============================================================
// サマリー
// ============================================================
console.log('検証項目数=' + checked + ' 違反=' + violations);
if (violations > 0) {
  process.exitCode = 1;
}
