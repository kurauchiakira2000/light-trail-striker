// tools/check-users.js — src/users.ts (LTS.users) の契約テスト(段階7-B3a)
// js/config.js, js/netutil.js, js/users.js を読み込み、偽の api を使う。
// 公開 API と規則を1つずつ確認する。process.exit は使わない。
'use strict';

var path = require('path');
var netsim = require('./netsim');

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
  return n;
}

// js/ (config → ... → netutil まで) を読み込み、その後 users.js を読む
netsim.loadLTS();
require(path.join(__dirname, '..', 'js', 'users.js'));

var C = LTS.config;
var users = LTS.users;
var netutil = LTS.netutil;

check(typeof users === 'object' && users !== null, 'LTS.users が公開されている');
check(typeof users.detectMaxJoined === 'function', 'detectMaxJoined は関数');
check(typeof users.errorText === 'function', 'errorText は関数');
check(typeof users.create === 'function', 'create は関数');
check(typeof users.resolveControls === 'function', 'resolveControls は関数');

// ---------------- detectMaxJoined ----------------
countGroup('detectMaxJoined', function () {
  check(users.detectMaxJoined({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', finePointer: true }) === C.ROOM_MAX_PLAYERS, 'Windows PC fine=true → ROOM_MAX_PLAYERS');
  check(users.detectMaxJoined({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', finePointer: false }) === 1, 'タッチ対応 PC fine=false → 1');
  check(users.detectMaxJoined({ userAgent: 'Mozilla/5.0 (Linux; Android 10; Mobile)', finePointer: true }) === 1, 'Android → 1');
  check(users.detectMaxJoined({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 14_0 like Mac OS X)', finePointer: true }) === 1, 'iPhone → 1');
  check(users.detectMaxJoined({ userAgent: 'Mozilla/5.0 (iPad; CPU OS 14_0 like Mac OS X)', finePointer: true }) === 1, 'iPad → 1');
  check(users.detectMaxJoined({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', finePointer: false }) === 1, 'finePointer=false の PC → 1');
  // env 省略時
  var savedNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  var savedMMDesc = globalThis.window && Object.getOwnPropertyDescriptor(globalThis.window, 'matchMedia');
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, configurable: true, writable: true });
  Object.defineProperty(globalThis.window, 'matchMedia', { value: function () { return { matches: true }; }, configurable: true, writable: true });
  check(users.detectMaxJoined() === C.ROOM_MAX_PLAYERS, '省略時 Windows PC fine → ROOM_MAX_PLAYERS');
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Mozilla/5.0 (Linux; Android 10; Mobile)' }, configurable: true, writable: true });
  check(users.detectMaxJoined() === 1, '省略時 Android → 1');
  // 取得できない場合 (navigator/matchMedia なし)
  Object.defineProperty(globalThis, 'navigator', { value: undefined, configurable: true, writable: true });
  delete globalThis.navigator;
  delete globalThis.window.matchMedia;
  check(users.detectMaxJoined() === 1, '取得不能 → 1');
  // 復元
  if (savedNavDesc) Object.defineProperty(globalThis, 'navigator', savedNavDesc);
  if (savedMMDesc) Object.defineProperty(globalThis.window, 'matchMedia', savedMMDesc);
});

// ---------------- errorText ----------------
countGroup('errorText 全コード', function () {
  ['busy', 'not_ready', 'offline', 'destroyed', 'full', 'already_joined', 'joined', 'not_joined',
    'bad_name', 'bad_password', 'mismatch', 'name_taken', 'not_found', 'auth_failed',
    'unavailable', 'cancelled', 'server'].forEach(function (code) {
    var t = users.errorText(code);
    check(typeof t === 'string' && t.length > 0, 'errorText(' + code + ') は空でない文字列');
  });
  check(typeof users.errorText('unknown_code') === 'string' && users.errorText('unknown_code').length > 0, '未知のコードも文字列');
  check(users.errorText('joined') === '参加中のため削除できません。先に参加を取り消してください。', 'joined のメッセージ');
  check(users.errorText('bad_password') === 'パスワードは半角英数記号の4〜64文字にしてください。', 'bad_password のメッセージ');
});

// ---------------- 偽 api ----------------
// 呼び出しごとに sync(即時 done) / pending(後で resolve) を選べる。setTimeout は使わない。
// done は呼び出しごとに最大1回。cancel() は未完了ならその場で done({ok:false, reason:'cancelled'}) を呼び、
// 呼び出し回数を記録する。
function makeFakeApi() {
  var calls = [];
  var sync = true;
  var pending = null; // { done, handle }
  var cancelCount = 0;
  var api = {
    calls: calls,
    queue: [],
    setSync: function (v) { sync = !!v; },
    call: function (action, params, done, opts) {
      calls.push({ action: action, params: JSON.parse(JSON.stringify(params)) });
      var handle = {
        cancelled: false,
        cancel: function () {
          if (pending && pending.handle === handle && !handle.cancelled) {
            handle.cancelled = true;
            cancelCount = cancelCount + 1;
            pending = null;
            try { done({ ok: false, reason: 'cancelled' }); } catch (e) {}
          }
        }
      };
      var result = api.queue.length ? api.queue.shift() : { ok: true, data: {} };
      if (sync) {
        done(result);
      } else {
        pending = { done: done, handle: handle };
      }
      return handle;
    },
    // テストが保留中の通信の応答を返す
    resolve: function (result) {
      if (pending) {
        var p = pending;
        pending = null;
        try { p.done(result || { ok: true, data: {} }); } catch (e) {}
      }
    },
    cancelCount: function () { return cancelCount; },
    isPending: function () { return pending !== null; }
  };
  return api;
}

function countingDone() {
  var n = 0;
  var fn = function (r) { n = n + 1; };
  fn.count = function () { return n; };
  return fn;
}

function newStore(maxJoined) {
  var api = makeFakeApi();
  var store = users.create({ maxJoined: maxJoined === undefined ? 6 : maxJoined, api: api });
  return { store: store, api: api };
}

// ---------------- create / state 初期 ----------------
countGroup('create / state 初期', function () {
  var x = newStore();
  var s = x.store.state();
  check(s.mode === 'loading', '初期 mode は loading');
  check(JSON.stringify(s.names) === '[]', '初期 names は空配列');
  check(JSON.stringify(s.joined) === '[]', '初期 joined は空配列');
  check(s.busy === false, '初期 busy は false');
  check(s.maxJoined === 6, 'maxJoined は引数の値');
  // state() の戻り値を書き換えても内部が変わらない
  s.names.push('should-not-affect-internal');
  s.joined.push({ name: 'x', guest: false, games: 1, wins: 2 });
  var s2 = x.store.state();
  check(JSON.stringify(s2.names) === '[]', 'state() names の書き換えが内部に影響しない');
  check(s2.joined.length === 0, 'state() joined の書き換えが内部に影響しない');
  check(s2.busy === false, 'state() 後も busy は false');
});

// ---------------- filterNames ----------------
countGroup('filterNames', function () {
  var x = newStore();
  x.api.queue.push({ ok: true, data: { users: ['Alice', 'Bob', 'ゲスト1', 'アリス'] } });
  var done = countingDone();
  x.store.loadList(done);
  check(done.count() === 1, 'loadList done 1回');
  check(x.api.calls.length === 1 && x.api.calls[0].action === 'list' && JSON.stringify(x.api.calls[0].params) === '{}', 'loadList は action=list params={}');
  var s = x.store.state();
  check(s.mode === 'online', 'loadList 成功 → mode online');
  check(JSON.stringify(s.names) === JSON.stringify(['Alice', 'Bob', 'ゲスト1', 'アリス']), 'names セット');
  check(JSON.stringify(x.store.filterNames('a')) === JSON.stringify(['Alice']), '部分一致 (a)');
  check(JSON.stringify(x.store.filterNames('ア')) === JSON.stringify(['アリス']), '部分一致 (ア)');
  check(JSON.stringify(x.store.filterNames('ALICE')) === JSON.stringify(['Alice']), 'nameKey 同士の部分一致 (大文字小文字/NFKC)');
  check(JSON.stringify(x.store.filterNames('')) === JSON.stringify(['Alice', 'Bob', 'ゲスト1', 'アリス']), '空文字は全件');
  check(JSON.stringify(x.store.filterNames('zzz')) === JSON.stringify([]), '不一致は空配列');
});

// ---------------- loadList: 成功・失敗・モード遷移 ----------------
countGroup('loadList', function () {
  // 初回成功 → online, names セット
  var x = newStore();
  x.api.queue.push({ ok: true, data: { users: ['Alice', 'Bob'] } });
  var d0 = countingDone();
  x.store.loadList(d0);
  check(d0.count() === 1, 'loadList 成功 done 1回');
  check(x.api.calls.length === 1 && x.api.calls[0].action === 'list' && JSON.stringify(x.api.calls[0].params) === '{}', 'loadList action=list params={}');
  var s = x.store.state();
  check(s.mode === 'online', 'loadList 成功 → online');
  check(JSON.stringify(s.names) === JSON.stringify(['Alice', 'Bob']), 'names セット');

  // 初回失敗 (unavailable) → offline
  var x2 = newStore();
  x2.api.queue.push({ ok: false, reason: 'unavailable' });
  var d1 = countingDone();
  x2.store.loadList(d1);
  check(d1.count() === 1);
  var s2 = x2.store.state();
  check(s2.mode === 'offline', '初回 loadList 失敗 → offline');
  check(JSON.stringify(s2.names) === '[]');

  // 応答の形不正 (users が配列でない) → 初回 offline
  var x3 = newStore();
  x3.api.queue.push({ ok: true, data: { not_users: [] } });
  var d2 = countingDone();
  x3.store.loadList(d2);
  check(d2.count() === 1);
  check(x3.store.state().mode === 'offline', '応答形不正 → offline');

  // オンライン後の失敗 → mode/names 不変
  var x4 = newStore();
  x4.api.queue.push({ ok: true, data: { users: ['Alice'] } });
  var d3 = countingDone();
  x4.store.loadList(d3);
  check(d3.count() === 1);
  x4.api.queue.push({ ok: false, reason: 'unavailable' });
  var d4 = countingDone();
  x4.store.loadList(d4);
  check(d4.count() === 1);
  var s4 = x4.store.state();
  check(s4.mode === 'online', 'オンライン後の失敗 → mode 不変');
  check(JSON.stringify(s4.names) === JSON.stringify(['Alice']), 'オンライン後の失敗 → names 不変');

  // users に不正名(checkName 不可)が含まれる → 捨てる
  var x5 = newStore();
  x5.api.queue.push({ ok: true, data: { users: ['Alice', '', '  ', 'Bob'] } });
  var d5 = countingDone();
  x5.store.loadList(d5);
  check(d5.count() === 1);
  check(JSON.stringify(x5.store.state().names) === JSON.stringify(['Alice', 'Bob']), 'checkName 不可の要素は捨てられる');
});

// ---------------- loadList: busy / loading / offline 即時エラー ----------------
countGroup('loadList 即時エラー', function () {
  // loading 中は loadList 自体は実行可能（初回）
  var x = newStore();
  x.api.queue.push({ ok: true, data: { users: [] } });
  var d = countingDone();
  x.store.loadList(d);
  check(d.count() === 1, 'loading 中 loadList → 実行');
  check(x.store.state().mode === 'online');

  // offline 後 → loadList は offline エラー
  var x2 = newStore();
  x2.api.queue.push({ ok: false, reason: 'unavailable' });
  var d2 = countingDone();
  x2.store.loadList(d2);
  check(d2.count() === 1);
  check(x2.store.state().mode === 'offline');
  var d3 = countingDone();
  x2.store.loadList(d3);
  check(d3.count() === 1, 'offline 中 loadList → done offline');
  check(x2.api.calls.length === 1, 'offline 中は 2 回目の api call なし');
});

// ---------------- login: 成功・already_joined・full ----------------
countGroup('login', function () {
  // 準備: online にする
  var x = newStore();
  x.api.queue.push({ ok: true, data: { users: ['Alice'] } });
  var d0 = countingDone();
  x.store.loadList(d0);
  check(d0.count() === 1);
  check(x.store.state().mode === 'online');

  // パスワード不正 (0文字) → auth_failed, api 未呼び出し
  var d1 = countingDone();
  x.store.login('Alice', '', d1);
  check(d1.count() === 1);
  check(x.store.state().joined.length === 0);
  check(!x.api.calls.some(function (c) { return c.action === 'login'; }), 'login パスワード不正 → api 未呼び出し');

  // パスワード 65文字 → auth_failed
  var d2 = countingDone();
  x.store.login('Alice', 'a'.repeat(65), d2);
  check(d2.count() === 1);
  check(!x.api.calls.some(function (c) { return c.action === 'login'; }));

  // 正しく参加
  x.api.queue.push({ ok: true, data: { name: 'Alice', games: 3, wins: 1 } });
  var d3 = countingDone();
  x.store.login('Alice', 'pw', d3);
  check(d3.count() === 1);
  check(JSON.stringify(x.store.state().joined) === JSON.stringify([{ name: 'Alice', guest: false, games: 3, wins: 1 }]), 'login 成功 → joined 末尾追加');
  check(x.api.calls.length === 2 && x.api.calls[1].action === 'login' && x.api.calls[1].params.name === 'Alice' && x.api.calls[1].params.password === 'pw', 'login params');

  // 同じ nameKey 再参加 → already_joined, api 未追加呼び出し
  var d4 = countingDone();
  x.store.login('Alice', 'pw', d4);
  check(d4.count() === 1);
  check(x.api.calls.length === 2, 'already_joined → api 未追加呼び出し');
  check(x.store.state().joined.length === 1);

  // full: maxJoined=2, Alice + ゲスト1 で定員に達したら Bob は full
  var x2 = newStore(2);
  x2.api.queue.push({ ok: true, data: { users: [] } });
  var d0b = countingDone();
  x2.store.loadList(d0b);
  check(x2.store.addGuest().ok === true, 'ゲスト1 追加');
  check(x2.store.state().joined.length === 1);
  x2.api.queue.push({ ok: true, data: { name: 'Alice', games: 0, wins: 0 } });
  var da = countingDone();
  x2.store.login('Alice', 'pw', da);
  check(da.count() === 1);
  check(x2.store.state().joined.length === 2, 'Alice 参加で定員到達');
  x2.api.queue.push({ ok: true, data: { name: 'Bob', games: 0, wins: 0 } });
  var db = countingDone();
  x2.store.login('Bob', 'pw', db);
  check(db.count() === 1);
  check(x2.store.state().joined.length === 2, 'full 時は参加させない');
  check(x2.store.addGuest().code === 'full', 'フル時 addGuest → full');

  // 応答後の full 再チェック: addGuest で定員埋めてから login 成功 → 参加させない (full)
  var x3 = newStore(2);
  x3.api.queue.push({ ok: true, data: { users: [] } });
  var d0x = countingDone();
  x3.store.loadList(d0x);
  check(x3.store.addGuest().ok === true, 'ゲスト1');
  check(x3.store.addGuest().ok === true, 'ゲスト2');
  check(x3.store.state().joined.length === 2, '定員到達');
  x3.api.queue.push({ ok: true, data: { name: 'Bob', games: 0, wins: 0 } });
  var dl = countingDone();
  x3.store.login('Bob', 'pw', dl);
  check(dl.count() === 1);
  check(x3.store.state().joined.length === 2, '応答後の full 再チェック → 参加させない');

  // 応答不正 → server (参加させない)
  var x4 = newStore();
  x4.api.queue.push({ ok: true, data: { users: [] } });
  var d0y = countingDone();
  x4.store.loadList(d0y);
  x4.api.queue.push({ ok: true, data: { name: '\u0000Bad', games: 0, wins: 0 } });
  var d6 = countingDone();
  x4.store.login('x', 'pw', d6);
  check(d6.count() === 1);
  check(x4.store.state().joined.length === 0, 'name 不正 → server で参加させない');

  var x4b = newStore();
  x4b.api.queue.push({ ok: true, data: { users: [] } });
  var d0z = countingDone();
  x4b.store.loadList(d0z);
  x4b.api.queue.push({ ok: true, data: { name: 'Bob', games: -1, wins: 0 } });
  var d7 = countingDone();
  x4b.store.login('Bob', 'pw', d7);
  check(d7.count() === 1);
  check(x4b.store.state().joined.length === 0, 'games 負 → server');

  var x4c = newStore();
  x4c.api.queue.push({ ok: true, data: { users: [] } });
  var d0w = countingDone();
  x4c.store.loadList(d0w);
  x4c.api.queue.push({ ok: true, data: { name: 'Carol', games: 0, wins: 1.5 } });
  var d8 = countingDone();
  x4c.store.login('Carol', 'pw', d8);
  check(d8.count() === 1);
  check(x4c.store.state().joined.length === 0, 'wins 小数 → server');

  // エラーコード変換
  var x5 = newStore();
  x5.api.queue.push({ ok: true, data: { users: ['Z'] } });
  var d0e = countingDone();
  x5.store.loadList(d0e);
  x5.api.queue.push({ ok: false, error: 'auth_failed' });
  var da = countingDone();
  x5.store.login('Alice', 'wrong', da);
  check(da.count() === 1, 'auth_failed');
  x5.api.queue.push({ ok: false, error: 'bad_name' });
  var db = countingDone();
  x5.store.login('Z', 'pw', db);
  check(db.count() === 1, 'bad_name');
  x5.api.queue.push({ ok: false, error: 'hoge' });
  var dc = countingDone();
  x5.store.login('Z', 'pw', dc);
  check(dc.count() === 1, '未知のエラー → server');

  // loading 中 → not_ready
  var x6 = newStore();
  var d9 = countingDone();
  x6.store.login('x', 'pw', d9);
  check(d9.count() === 1, 'loading 中 login → not_ready');
  check(x6.api.calls.length === 0);

  // offline → offline
  var x7 = newStore();
  x7.api.queue.push({ ok: false, reason: 'unavailable' });
  var d10 = countingDone();
  x7.store.loadList(d10);
  check(d10.count() === 1);
  var d11 = countingDone();
  x7.store.login('x', 'pw', d11);
  check(d11.count() === 1, 'offline 中 login → offline');
  check(x7.api.calls.length === 1, 'offline 中は api 未追加呼び出し');
});

// ---------------- register ----------------
countGroup('register', function () {
  var x = newStore();
  x.api.queue.push({ ok: true, data: { users: [] } });
  var d0 = countingDone();
  x.store.loadList(d0);
  check(d0.count() === 1);
  check(x.store.state().mode === 'online');

  // bad_name: 空
  var d1 = countingDone();
  x.store.register('', 'pw', 'pw', d1);
  check(d1.count() === 1);
  check(!x.api.calls.some(function (c) { return c.action === 'register'; }), 'bad_name → api 未呼び出し');
  check(JSON.stringify(x.store.state().names) === '[]');

  // 予約名 'ゲスト1'(正しいパスワードでも bad_name で api 未呼び出し)
  var d2 = countingDone();
  x.store.register('ゲスト1', 'pass1234', 'pass1234', d2);
  check(d2.count() === 1);
  check(!x.api.calls.some(function (c) { return c.action === 'register'; }), '予約名ゲスト1 → bad_name api 未呼び出し');

  // 予約名 'cpu-1'
  var d3 = countingDone();
  x.store.register('cpu-1', 'pass1234', 'pass1234', d3);
  check(d3.count() === 1);
  check(!x.api.calls.some(function (c) { return c.action === 'register'; }), '予約名cpu-1 → bad_name api 未呼び出し');

  // bad_password: 3文字
  var d4 = countingDone();
  x.store.register('Alice', 'ab', 'ab', d4);
  check(d4.count() === 1);
  check(!x.api.calls.some(function (c) { return c.action === 'register'; }));

  // mismatch
  var d5 = countingDone();
  x.store.register('Alice', 'pw', 'pw2', d5);
  check(d5.count() === 1);
  check(!x.api.calls.some(function (c) { return c.action === 'register'; }));

  // 成功 → names 追加、joined 未追加
  x.api.queue.push({ ok: true, data: { name: 'Alice' } });
  var d6 = countingDone();
  x.store.register('Alice', 'pass1234', 'pass1234', d6);
  check(d6.count() === 1);
  check(x.api.calls.length === 2 && x.api.calls[1].action === 'register', 'register action=register');
  check(typeof x.api.calls[1].params.requestId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(x.api.calls[1].params.requestId), 'requestId 形式');
  check(x.api.calls[1].params.name === 'Alice' && x.api.calls[1].params.password === 'pass1234', 'register params');
  check(JSON.stringify(x.store.state().names) === JSON.stringify(['Alice']), 'register → names 追加');
  check(x.store.state().joined.length === 0, 'register → joined には追加しない (参加させない)');

  // unavailable → 予約保持。同じ nameKey で次の register → 同じ requestId を再利用
  var x2 = newStore();
  x2.api.queue.push({ ok: true, data: { users: [] } });
  var d0b = countingDone();
  x2.store.loadList(d0b);
  var firstId = null;
  x2.api.queue.push({ ok: false, reason: 'unavailable' });
  var d7 = countingDone();
  x2.store.register('Bob', 'pass1234', 'pass1234', d7);
  check(d7.count() === 1);
  firstId = x2.api.calls[1].params.requestId;
  x2.api.queue.push({ ok: true, data: { name: 'Bob' } });
  var d8 = countingDone();
  x2.store.register('Bob', 'pass1234', 'pass1234', d8);
  check(d8.count() === 1);
  check(x2.api.calls[2].params.requestId === firstId, 'unavailable 後同じ nameKey → requestId 再利用');

  // name_taken → 予約捨て (次回は新規 requestId)
  var x3 = newStore();
  x3.api.queue.push({ ok: true, data: { users: [] } });
  var d0c = countingDone();
  x3.store.loadList(d0c);
  x3.api.queue.push({ ok: false, error: 'name_taken' });
  var d9 = countingDone();
  x3.store.register('Carol', 'pass1234', 'pass1234', d9);
  check(d9.count() === 1);
  x3.api.queue.push({ ok: true, data: { name: 'Carol' } });
  var d10 = countingDone();
  x3.store.register('Carol', 'pass1234', 'pass1234', d10);
  check(d10.count() === 1);
  check(x3.api.calls[2].params.requestId !== x3.api.calls[1].params.requestId, 'name_taken 後 → requestId は新規生成');

  // loading → not_ready
  var x4 = newStore();
  var d11 = countingDone();
  x4.store.register('x', 'pw', 'pw', d11);
  check(d11.count() === 1, 'loading 中 register → not_ready');

  // offline → offline
  var x5 = newStore();
  x5.api.queue.push({ ok: false, reason: 'unavailable' });
  var d12 = countingDone();
  x5.store.loadList(d12);
  var d13 = countingDone();
  x5.store.register('x', 'pw', 'pw', d13);
  check(d13.count() === 1, 'offline 中 register → offline');
});

// ---------------- changePassword ----------------
countGroup('changePassword', function () {
  var x = newStore();
  x.api.queue.push({ ok: true, data: { users: [] } });
  var d0 = countingDone();
  x.store.loadList(d0);
  check(d0.count() === 1);
  check(x.store.state().mode === 'online');

  // 現在パスワード不正 (0文字) → auth_failed
  var d1 = countingDone();
  x.store.changePassword('Alice', '', 'newpass1234', 'newpass1234', d1);
  check(d1.count() === 1);
  check(!x.api.calls.some(function (c) { return c.action === 'changePassword'; }), 'changePassword 現在パスワード不正 → api 未呼び出し');

  // newPassword 不正 → bad_password
  var d2 = countingDone();
  x.store.changePassword('Alice', 'pw', 'ab', 'ab', d2);
  check(d2.count() === 1);
  check(!x.api.calls.some(function (c) { return c.action === 'changePassword'; }));

  // mismatch
  var d3 = countingDone();
  x.store.changePassword('Alice', 'pw', 'newpass1234', 'newpass99', d3);
  check(d3.count() === 1);
  check(!x.api.calls.some(function (c) { return c.action === 'changePassword'; }));

  // 成功
  x.api.queue.push({ ok: true, data: {} });
  var d4 = countingDone();
  x.store.changePassword('Alice', 'pw', 'newpass1234', 'newpass1234', d4);
  check(d4.count() === 1);
  check(x.api.calls.length === 2 && x.api.calls[1].action === 'changePassword', 'changePassword action');
  check(x.api.calls[1].params.name === 'Alice' && x.api.calls[1].params.password === 'pw' && x.api.calls[1].params.newPassword === 'newpass1234', 'changePassword params');

  // not_found → names から除く
  var x2 = newStore();
  x2.api.queue.push({ ok: true, data: { users: ['Carol'] } });
  var d0b = countingDone();
  x2.store.loadList(d0b);
  x2.api.queue.push({ ok: false, error: 'not_found' });
  var d5 = countingDone();
  x2.store.changePassword('Carol', 'pw', 'newpass1234', 'newpass1234', d5);
  check(d5.count() === 1);
  check(JSON.stringify(x2.store.state().names) === '[]', 'changePassword not_found → names から除く');

  // loading → not_ready
  var x3 = newStore();
  var d6 = countingDone();
  x3.store.changePassword('x', 'pw', 'np', 'np', d6);
  check(d6.count() === 1, 'loading 中 changePassword → not_ready');
});

// ---------------- remove ----------------
countGroup('remove', function () {
  var x = newStore();
  x.api.queue.push({ ok: true, data: { users: ['Alice'] } });
  var d0 = countingDone();
  x.store.loadList(d0);
  check(d0.count() === 1);
  x.api.queue.push({ ok: true, data: { name: 'Alice', games: 0, wins: 0 } });
  x.store.login('Alice', 'pw', countingDone());
  check(x.store.state().joined.length === 1);

  // パスワード不正 → auth_failed
  var d1 = countingDone();
  x.store.remove('Alice', '', d1);
  check(d1.count() === 1);
  check(!x.api.calls.some(function (c) { return c.action === 'delete'; }), 'remove パスワード不正 → api 未追加呼び出し');

  // 参加中 → joined
  var d2 = countingDone();
  x.store.remove('Alice', 'pw', d2);
  check(d2.count() === 1);
  check(!x.api.calls.some(function (c) { return c.action === 'delete'; }), '参加中 remove → api 未追加呼び出し');

  // 登録されていない名前 → not_found サーバ → names から除く（存在しない名前は変化なし）
  x.api.queue.push({ ok: false, error: 'not_found' });
  var d3 = countingDone();
  x.store.remove('Nobody', 'pw', d3);
  check(d3.count() === 1);
  check(JSON.stringify(x.store.state().names) === JSON.stringify(['Alice']), 'remove not_found 存在しない名前 → names 変化なし');
  // names に登録されていて not_found → 除く
  var xr = newStore();
  xr.api.queue.push({ ok: true, data: { users: ['Eve'] } });
  var dr0 = countingDone();
  xr.store.loadList(dr0);
  xr.api.queue.push({ ok: false, error: 'not_found' });
  var dr1 = countingDone();
  xr.store.remove('Eve', 'pw', dr1);
  check(dr1.count() === 1);
  check(JSON.stringify(xr.store.state().names) === '[]', 'remove not_found → names から除く');

  // 正しく削除 (登録済み・非参加)
  var x2 = newStore();
  x2.api.queue.push({ ok: true, data: { users: ['Alice', 'Bob'] } });
  var d0b = countingDone();
  x2.store.loadList(d0b);
  x2.api.queue.push({ ok: true, data: {} });
  var d4 = countingDone();
  x2.store.remove('Bob', 'pw', d4);
  check(d4.count() === 1);
  check(x2.api.calls.length === 2 && x2.api.calls[1].action === 'delete', 'remove action=delete');
  check(x2.api.calls[1].params.name === 'Bob' && x2.api.calls[1].params.password === 'pw', 'remove params');
  check(JSON.stringify(x2.store.state().names) === JSON.stringify(['Alice']), 'remove → names から除く');

  // loading → not_ready
  var x3 = newStore();
  var d5 = countingDone();
  x3.store.remove('x', 'pw', d5);
  check(d5.count() === 1, 'loading 中 remove → not_ready');
});

// ---------------- addGuest / leave ----------------
countGroup('addGuest / leave', function () {
  var x = newStore(3);
  x.api.queue.push({ ok: true, data: { users: [] } });
  var d0 = countingDone();
  x.store.loadList(d0);
  check(d0.count() === 1);

  check(x.store.addGuest().ok === true);
  check(x.store.state().joined.length === 1);
  check(x.store.state().joined[0].name === 'ゲスト1', '1人目ゲスト');
  check(x.store.state().joined[0].guest === true, 'ゲストフラグ');
  check(x.store.state().joined[0].games === 0 && x.store.state().joined[0].wins === 0, 'ゲスト games/wins は 0');

  check(x.store.addGuest().ok === true);
  check(x.store.state().joined[1].name === 'ゲスト2', '2人目ゲスト');

  // ゲスト1 を leave して再 addGuest → ゲスト1 (使われていない最小の番号)
  check(x.store.leave('ゲスト1').ok === true, 'leave ゲスト1');
  check(x.store.addGuest().ok === true);
  check(x.store.state().joined.length === 2);
  var names2 = x.store.state().joined.map(function (e) { return e.name; });
  check(JSON.stringify(names2) === JSON.stringify(['ゲスト2', 'ゲスト1']), 'leave 後 addGuest → ゲスト1');

  // leave 不在 → not_joined（存在しない名前）
  check(x.store.leave('存在しない').code === 'not_joined', '存在しない leave → not_joined');

  // maxJoined=1 で addGuest 後 2 回目 → full
  var x2 = newStore(1);
  x2.api.queue.push({ ok: true, data: { users: [] } });
  var d0b = countingDone();
  x2.store.loadList(d0b);
  check(x2.store.addGuest().ok === true);
  check(x2.store.addGuest().code === 'full', 'maxJoined=1 で 2 人目 addGuest → full');

  // destroyed
  x.store.destroy();
  check(x.store.addGuest().code === 'destroyed', 'destroyed addGuest');
  check(x.store.leave('ゲスト2').code === 'destroyed', 'destroyed leave');
});

// ---------------- cancel / destroy ----------------
countGroup('cancel / destroy', function () {
  // cancel: 通信中 (pending) → handle.cancel 呼ばれ → done cancelled, busy=false, mode loading のまま
  var x = newStore();
  x.api.setSync(false);
  x.api.queue.push({ ok: true, data: { users: [] } });
  var loadDone = countingDone();
  x.store.loadList(loadDone);
  check(x.store.state().busy === true, '非同期 loadList 実行中 busy=true');
  check(x.api.isPending(), '保留中');
  x.store.cancel();
  check(loadDone.count() === 1, 'cancel → done cancelled');
  check(x.store.state().busy === false, 'cancel → busy=false');
  check(x.store.state().mode === 'loading', 'cancel → mode は loading のまま');
  check(x.api.cancelCount() === 1, 'handle.cancel 1回呼ばれた');

  // destroy: 保留中に destroy → handle.cancel 呼ばれ、done は呼ばれず、以後 destroyed
  var x2 = newStore();
  x2.api.setSync(false);
  x2.api.queue.push({ ok: true, data: { users: [] } });
  x2.store.loadList(countingDone());
  check(x2.store.state().busy === true);
  check(x2.api.isPending(), '保留中');
  x2.store.destroy();
  check(x2.api.cancelCount() === 1, 'destroy → handle.cancel 1回呼ばれた');
  var d2 = countingDone();
  x2.store.loadList(d2);
  check(d2.count() === 0, 'destroy 後 loadList → done 未呼び出し');
  check(x2.store.addGuest().code === 'destroyed', 'destroyed addGuest');
  check(x2.store.leave('x').code === 'destroyed', 'destroyed leave');
  var d3 = countingDone();
  x2.store.login('x', 'pw', d3);
  check(d3.count() === 0, 'destroy 後 login → done 未呼び出し');
  var d4 = countingDone();
  x2.store.register('x', 'pass1234', 'pass1234', d4);
  check(d4.count() === 0, 'destroy 後 register → done 未呼び出し');
  var d5 = countingDone();
  x2.store.changePassword('x', 'pw', 'np', 'np', d5);
  check(d5.count() === 0, 'destroy 後 changePassword → done 未呼び出し');
  var d6 = countingDone();
  x2.store.remove('x', 'pw', d6);
  check(d6.count() === 0, 'destroy 後 remove → done 未呼び出し');
});

// ---------------- loadList cancel / モード不変 ----------------
countGroup('loadList cancel', function () {
  var x = newStore();
  x.api.setSync(false);
  x.api.queue.push({ ok: true, data: { users: [] } });
  var d0 = countingDone();
  x.store.loadList(d0);
  check(x.store.state().busy === true, 'loadList 保留中 busy=true');
  x.store.cancel();
  check(d0.count() === 1, 'cancel → done cancelled');
  check(x.store.state().busy === false, 'cancel → busy=false');
  check(x.store.state().mode === 'loading', 'cancel → mode loading のまま');
  // その後 loadList 成功 → online
  x.api.queue.push({ ok: true, data: { users: ['Alice'] } });
  var d1 = countingDone();
  x.store.loadList(d1); // pending (sync=false)
  check(x.store.state().busy === true, '2件目 loadList 保留中 busy=true');
  x.api.resolve({ ok: true, data: { users: ['Alice'] } });
  check(d1.count() === 1, '2件目 loadList done 1回');
  check(x.store.state().mode === 'online', 'loadList 成功 → online');
  check(JSON.stringify(x.store.state().names) === JSON.stringify(['Alice']));
});

// ---------------- register cancel / requestId 再利用 ----------------
countGroup('register cancel', function () {
  var x = newStore();
  x.api.queue.push({ ok: true, data: { users: [] } });
  var d0 = countingDone();
  x.store.loadList(d0);
  x.api.setSync(false);
  x.api.queue.push({ ok: true, data: { name: 'Bob' } });
  var d1 = countingDone();
  x.store.register('Bob', 'pass1234', 'pass1234', d1);
  check(x.store.state().busy === true, 'register 保留中 busy=true');
  var firstId = x.api.calls[x.api.calls.length - 1].params.requestId;
  x.store.cancel();
  check(d1.count() === 1, 'cancel → done cancelled');
  check(x.store.state().busy === false, 'cancel → busy=false');
  check(x.store.state().mode === 'online', 'cancel → mode online のまま');
  // 次の register 同じ nameKey → 同じ requestId を再利用
  x.api.queue.push({ ok: true, data: { name: 'Bob' } });
  var d2 = countingDone();
  x.store.register('Bob', 'pass1234', 'pass1234', d2); // pending (sync=false)
  check(x.store.state().busy === true, '2件目 register 保留中 busy=true');
  x.api.resolve({ ok: true, data: { name: 'Bob' } });
  check(d2.count() === 1, '2件目 register done 1回');
  check(x.api.calls[x.api.calls.length - 1].params.requestId === firstId, 'キャンセル後同じ requestId 再利用');
  check(JSON.stringify(x.store.state().names) === JSON.stringify(['Bob']));
});

// ---------------- 1件目同期完了・done 内で2件目保留 → cancel ----------------
countGroup('1件目同期→2件目保留→cancel', function () {
  var x = newStore();
  x.api.setSync(true);
  x.api.queue.push({ ok: true, data: { users: [] } });
  var loadDoneCalled = false;
  // 2件目を done の中で開始するため、先に done オブジェクトを作っておく
  var listDone2 = countingDone();
  var loadDone = function () {
    loadDoneCalled = true;
    // done の中で2件目(保留)を始める
    x.api.setSync(false);
    x.api.queue.push({ ok: true, data: { users: ['Alice'] } });
    x.store.loadList(listDone2);
  };
  x.store.loadList(loadDone);
  check(loadDoneCalled, 'loadList 同期完了');
  check(x.store.state().busy === true, '2件目 保留中 busy=true');  // done の中で2件目開始
  check(x.api.isPending(), '2件目 保留中');
  x.store.cancel();
  check(listDone2.count() === 1, 'cancel → 2件目 done cancelled');
  check(x.store.state().busy === false, 'cancel → busy=false');
  check(x.api.cancelCount() === 1, '2件目の handle.cancel が呼ばれた');
});

// ---------------- busy 同時実行 / sync done でも busy 残らない ----------------
countGroup('busy / sync-done', function () {
  // sync done でも busy は残らない
  var x = newStore();
  x.api.setSync(true);
  x.api.queue.push({ ok: true, data: { users: [] } });
  var d = countingDone();
  x.store.loadList(d);
  check(d.count() === 1);
  check(x.store.state().busy === false, 'sync done 後 busy=false');

  // 非同期中にもう一方の通信操作 → busy (api 未呼び出し)
  var x2 = newStore();
  x2.api.setSync(false);
  x2.api.queue.push({ ok: true, data: { users: [] } });
  x2.store.loadList(countingDone());
  check(x2.store.state().busy === true);
  check(x2.api.isPending(), '1件目保留中');
  var dBusy = countingDone();
  x2.store.loadList(dBusy);
  check(dBusy.count() === 1, 'busy 中 loadList → done busy');
  check(x2.api.calls.length === 1, 'busy 中は 2 回目の api call なし');
  // 1件目を完了させると busy は戻る
  x2.api.resolve({ ok: true, data: { users: [] } });
  check(x2.store.state().busy === false, '1件目完了後 busy=false');
});

// ---------------- 応答不正後 busy=false / 次の操作 ----------------
countGroup('応答不正後 busy=false', function () {
  // loadList 応答不正 → busy=false、次の loadList が通る
  var x = newStore();
  x.api.queue.push({ ok: true, data: { users: ['Alice'] } });
  var d0 = countingDone();
  x.store.loadList(d0);
  check(d0.count() === 1, 'loadList 成功 done 1回');
  check(x.store.state().mode === 'online', 'loadList 成功 → online');
  // 応答の形が不正 → busy=false
  x.api.queue.push({ ok: true, data: { not_users: [] } });
  var d1 = countingDone();
  x.store.loadList(d1);
  check(d1.count() === 1, 'list 応答不正 done 1回');
  check(x.store.state().busy === false, 'list 応答不正後 busy=false');
  // 次の操作が通る
  x.api.queue.push({ ok: true, data: { users: ['Bob'] } });
  var d2 = countingDone();
  x.store.loadList(d2);
  check(d2.count() === 1, '次 loadList done 1回');
  check(x.store.state().mode === 'online', '次 loadList → online');
  check(JSON.stringify(x.store.state().names) === JSON.stringify(['Bob']));

  // login 応答不正 → busy=false、次の login が通る
  var x2 = newStore();
  x2.api.queue.push({ ok: true, data: { users: [] } });
  var d0b = countingDone();
  x2.store.loadList(d0b);
  x2.api.queue.push({ ok: true, data: { name: '\u0000Bad', games: 0, wins: 0 } });
  var d1b = countingDone();
  x2.store.login('x', 'pw', d1b);
  check(d1b.count() === 1, 'login 応答不正 done 1回');
  check(x2.store.state().busy === false, 'login 応答不正後 busy=false');
  // 次の login が通る
  x2.api.queue.push({ ok: true, data: { name: 'Alice', games: 0, wins: 0 } });
  var d2b = countingDone();
  x2.store.login('Alice', 'pw', d2b);
  check(d2b.count() === 1, '次 login done 1回');
  check(x2.store.state().joined.length === 1, '次 login → 参加');
});

// ---------------- 各 error code ----------------
countGroup('各 error code', function () {
  var cases = [
    { result: { ok: false, error: 'not_found' }, code: 'not_found' },
    { result: { ok: false, error: 'name_taken' }, code: 'name_taken' },
    { result: { ok: false, error: 'auth_failed' }, code: 'auth_failed' },
    { result: { ok: false, error: 'bad_name' }, code: 'bad_name' },
    { result: { ok: false, error: 'bad_password' }, code: 'bad_password' },
    { result: { ok: false, error: 'hoge' }, code: 'server' },
    { result: { ok: false, reason: 'unavailable' }, code: 'unavailable' }
  ];
  cases.forEach(function (tc) {
    var x = newStore();
    x.api.queue.push({ ok: true, data: { users: [] } });
    var d0 = countingDone();
    x.store.loadList(d0);
    x.api.queue.push(tc.result);
    var d1 = countingDone();
    x.store.login('Alice', 'pw', d1);
    check(d1.count() === 1, 'login ' + JSON.stringify(tc.result) + ' → code=' + tc.code);
    check(x.store.state().busy === false, 'login ' + JSON.stringify(tc.result) + ' → busy=false');
  });
});

// ---------------- login 保留 → 応答で full / already_joined ----------------
countGroup('login 保留→full/already_joined', function () {
  // full: 保留 → addGuest で上限 → 応答 → full, 未参加, busy=false
  var x = newStore(2);
  x.api.queue.push({ ok: true, data: { users: [] } });
  var d0 = countingDone();
  x.store.loadList(d0);
  check(x.store.addGuest().ok === true, 'ゲスト1');
  x.api.setSync(false);
  x.api.queue.push({ ok: true, data: { name: 'Bob', games: 0, wins: 0 } });
  var dl = countingDone();
  x.store.login('Bob', 'pw', dl);
  check(x.store.state().busy === true, 'login 保留中 busy=true');
  check(dl.count() === 0, '応答前 done 未呼び出し');
  check(x.store.addGuest().ok === true, 'addGuest ゲスト2 で定員到達');
  check(x.store.state().joined.length === 2, '定員到達');
  x.api.resolve({ ok: true, data: { name: 'Bob', games: 0, wins: 0 } });
  check(dl.count() === 1, 'login 応答 done 1回');
  check(x.store.state().busy === false, '応答後 busy=false');
  check(x.store.state().joined.length === 2, 'full 時参加させない');
  var joinedNames = x.store.state().joined.map(function (e) { return e.name; });
  check(joinedNames.indexOf('Bob') < 0, 'Bob 未参加');

  // already_joined: 応答の name が参加中のゲスト名
  var x2 = newStore(2);
  x2.api.queue.push({ ok: true, data: { users: [] } });
  var d0b = countingDone();
  x2.store.loadList(d0b);
  check(x2.store.addGuest().ok === true, 'ゲスト1');
  check(x2.store.state().joined[0].name === 'ゲスト1');
  x2.api.setSync(false);
  // リクエスト名は未参加の 'Bob' で保留し、応答の name を参加中のゲスト名にする
  x2.api.queue.push({ ok: true, data: { name: 'ゲスト1', games: 0, wins: 0 } });
  var dl2 = countingDone();
  x2.store.login('Bob', 'pw', dl2);
  check(x2.store.state().busy === true, 'login 保留中 busy=true');
  check(dl2.count() === 0, '応答前 done 未呼び出し');
  x2.api.resolve({ ok: true, data: { name: 'ゲスト1', games: 0, wins: 0 } });
  check(dl2.count() === 1, 'login 応答 done 1回');
  check(x2.store.state().busy === false, '応答後 busy=false');
  check(x2.store.state().joined.length === 1, 'already_joined で参加させない');
  check(x2.store.state().joined[0].name === 'ゲスト1', '既存ゲスト維持');
});

// ---------------- done の結果(ok / code)の確認 ----------------
countGroup('done の結果', function () {
  function expect(label, want, run) {
    var got = [];
    run(function (r) { got.push(r.ok ? 'ok' : r.code); });
    check(got.join(',') === want, label + ' → ' + want + ' (実際=' + got.join(',') + ')');
  }
  function online(max, names) {
    var x = newStore(max);
    x.api.queue.push({ ok: true, data: { users: names || [] } });
    x.store.loadList(function () {});
    return x;
  }
  function rejected(error) { return { ok: false, reason: 'rejected', error: error }; }

  // 送信前の確認(api は最初の list だけ)
  var x = online(6);
  var s = x.store;
  expect('予約名ゲスト', 'bad_name', function (d) { s.register('ゲスト1', 'pass1234', 'pass1234', d); });
  expect('予約名CPU', 'bad_name', function (d) { s.register('CPU-1', 'pass1234', 'pass1234', d); });
  expect('空白入りの名前', 'bad_name', function (d) { s.register('a b', 'pass1234', 'pass1234', d); });
  expect('短いパスワード', 'bad_password', function (d) { s.register('Alice', 'abc', 'abc', d); });
  expect('確認の不一致', 'mismatch', function (d) { s.register('Alice', 'pass1234', 'pass9999', d); });
  expect('login 空', 'auth_failed', function (d) { s.login('Alice', '', d); });
  expect('変更 現在が空', 'auth_failed', function (d) { s.changePassword('Alice', '', 'newpass', 'newpass', d); });
  expect('変更 新が短い', 'bad_password', function (d) { s.changePassword('Alice', 'pw', 'abc', 'abc', d); });
  expect('変更 不一致', 'mismatch', function (d) { s.changePassword('Alice', 'pw', 'newpass1', 'newpass2', d); });
  expect('削除 空', 'auth_failed', function (d) { s.remove('Alice', '', d); });
  check(x.api.calls.length === 1, '送信前の確認では api を呼ばない');

  // 参加状態による拒否
  x = online(2);
  x.api.queue.push({ ok: true, data: { name: 'Alice', games: 0, wins: 0 } });
  expect('login 成功', 'ok', function (d) { x.store.login('Alice', 'pw', d); });
  expect('二重参加', 'already_joined', function (d) { x.store.login('alice', 'pw', d); });
  expect('参加中の削除', 'joined', function (d) { x.store.remove('Alice', 'pw', d); });
  x.store.addGuest();
  expect('満員', 'full', function (d) { x.store.login('Bob', 'pw', d); });

  // loading / offline
  var y = newStore();
  expect('loading login', 'not_ready', function (d) { y.store.login('a', 'pw', d); });
  expect('loading register', 'not_ready', function (d) { y.store.register('a', 'pass1234', 'pass1234', d); });
  expect('loading 変更', 'not_ready', function (d) { y.store.changePassword('a', 'pw', 'newpass', 'newpass', d); });
  expect('loading 削除', 'not_ready', function (d) { y.store.remove('a', 'pw', d); });
  y.api.queue.push({ ok: false, reason: 'unavailable' });
  expect('初回の一覧失敗', 'unavailable', function (d) { y.store.loadList(d); });
  expect('offline 一覧', 'offline', function (d) { y.store.loadList(d); });
  expect('offline login', 'offline', function (d) { y.store.login('a', 'pw', d); });

  // サーバの応答
  [
    [rejected('not_found'), 'not_found'],
    [rejected('name_taken'), 'name_taken'],
    [rejected('auth_failed'), 'auth_failed'],
    [rejected('bad_name'), 'bad_name'],
    [rejected('bad_password'), 'bad_password'],
    [rejected('bad_key'), 'server'],
    [{ ok: false, reason: 'unavailable' }, 'unavailable'],
    [{ ok: true, data: { name: 'Alice', games: -1, wins: 0 } }, 'server']
  ].forEach(function (c) {
    var z = online(6);
    z.api.queue.push(c[0]);
    expect('login 応答 ' + c[1], c[1], function (d) { z.store.login('Alice', 'pw', d); });
    check(z.store.state().busy === false, 'login 応答 ' + c[1] + ' の後 busy=false');
  });
  x = online(6, ['Eve']);
  x.api.queue.push({ ok: true, data: {} }, { ok: true, data: {} }, { ok: true, data: {} }, { ok: true, data: {} });
  expect('登録成功', 'ok', function (d) { x.store.register('Alice', 'pass1234', 'pass1234', d); });
  expect('変更成功', 'ok', function (d) { x.store.changePassword('Alice', 'pw', 'newpass', 'newpass', d); });
  expect('削除成功', 'ok', function (d) { x.store.remove('Eve', 'pw', d); });
  expect('一覧の形が不正', 'server', function (d) { x.store.loadList(d); });

  // 通信中・取り消し・応答後の再確認
  x = online(2);
  x.api.setSync(false);
  expect('取り消し', 'cancelled', function (d) { x.store.login('Alice', 'pw', d); x.store.cancel(); });
  expect('応答後の満員', 'full', function (d) {
    x.store.login('Bob', 'pw', d);
    expect('通信中の別操作', 'busy', function (d2) { x.store.register('Carol', 'pass1234', 'pass1234', d2); });
    x.store.addGuest();
    x.store.addGuest();
    x.api.resolve({ ok: true, data: { name: 'Bob', games: 0, wins: 0 } });
  });
  x = online(2);
  x.store.addGuest();
  x.api.setSync(false);
  expect('応答後の二重参加', 'already_joined', function (d) {
    x.store.login('Bob', 'pw', d);
    x.api.resolve({ ok: true, data: { name: 'ゲスト1', games: 0, wins: 0 } });
  });
});
// ---------------- minCount / assignSlots (段階7-B5) ----------------
countGroup('minCount / assignSlots', function () {
  // minCount: 2 と joinedCount の大きい方。ROOM_MAX_PLAYERS を超えない。
  check(users.minCount(0) === 2, 'minCount(0)=2');
  check(users.minCount(1) === 2, 'minCount(1)=2');
  check(users.minCount(2) === 2, 'minCount(2)=2');
  check(users.minCount(6) === 6, 'minCount(6)=6');
  check(users.minCount(7) === C.ROOM_MAX_PLAYERS, 'minCount(7)=ROOM_MAX_PLAYERS');
  check(users.minCount(100) === C.ROOM_MAX_PLAYERS, 'minCount(100)=ROOM_MAX_PLAYERS');

  // assignSlots: 参加0、1、2、6人。count が下限未満と上限超。入力を書き換えない。
  var base = ['Alice', 'Bob'];
  var baseCopy = base.slice();

  // 参加0人: count=0 → minCount(0)=2 → CPU-1, CPU-2
  var a = users.assignSlots([], 0);
  check(a.length === 2, 'assignSlots([], 0) 長さ=2');
  check(a[0].name === 'CPU-1' && a[0].joined === false, 'assignSlots([], 0)[0] CPU-1 未参加');
  check(a[1].name === 'CPU-2' && a[1].joined === false, 'assignSlots([], 0)[1] CPU-2 未参加');

  // 参加1人: count=1 → minCount(1)=2 → Alice, CPU-1
  var b = users.assignSlots(['Alice'], 1);
  check(b.length === 2, 'assignSlots([Alice], 1) 長さ=2');
  check(b[0].name === 'Alice' && b[0].joined === true, 'assignSlots([Alice], 1)[0] Alice 参加');
  check(b[1].name === 'CPU-1' && b[1].joined === false, 'assignSlots([Alice], 1)[1] CPU-1 未参加');

  // 参加2人: count=2 → Alice, Bob
  var c = users.assignSlots(['Alice', 'Bob'], 2);
  check(c.length === 2 && c[0].name === 'Alice' && c[0].joined === true && c[1].name === 'Bob' && c[1].joined === true, 'assignSlots(2人, 2) 全員参加');

  // 参加6人: count=6 → 全員 joined で順序通り
  var six = ['A', 'B', 'C', 'D', 'E', 'F'];
  var d = users.assignSlots(six, 6);
  check(d.length === 6, 'assignSlots(6人, 6) 長さ=6');
  var allJoined = true;
  var k = 0;
  while (k < 6) {
    if (!d[k].joined || d[k].name !== six[k]) allJoined = false;
    k = k + 1;
  }
  check(allJoined, 'assignSlots(6人, 6) 全員 joined で順序通り');

  // count が下限未満（参加3人で count=1 → minCount=3 に丸め上げ）
  var e = users.assignSlots(['A', 'B', 'C'], 1);
  check(e.length === 3, 'assignSlots(3人, 1) 長さ=3');
  check(e[0].name === 'A' && e[1].name === 'B' && e[2].name === 'C' && e[2].joined === true, 'assignSlots(3人, 1) 全員 joined');

  // count が上限超（count=10 → ROOM_MAX_PLAYERS=6 に丸め下げ）
  var f = users.assignSlots(['A', 'B'], 10);
  check(f.length === 6, 'assignSlots(2人, 10) 長さ=6');
  check(f[0].name === 'A' && f[1].name === 'B' && f[2].name === 'CPU-1' && f[2].joined === false, 'assignSlots(2人, 10) 内容');

  // 入力を書き換えない
  check(JSON.stringify(base) === JSON.stringify(['Alice', 'Bob']), 'assignSlots 入力書き換えなし');
  check(JSON.stringify(six) === JSON.stringify(['A', 'B', 'C', 'D', 'E', 'F']), 'assignSlots 入力書き換えなし(6人)');
});

// ---------------- resolveControls (段階7-B5) ----------------
countGroup('resolveControls', function () {
  var rc = users.resolveControls;
  var ids = [];
  var ci = 0;
  while (ci < C.CONTROLS.length) { ids.push(C.CONTROLS[ci].id); ci = ci + 1; } // arrows, wasd, numpad, ijkl, gamepad, mouse, touch

  function allIds(arr) {
    var k = 0;
    while (k < arr.length) { check(arr[k] === 'cpu' || ids.indexOf(arr[k]) >= 0, 'CONTROLS の id または cpu (' + arr[k] + ')'); k = k + 1; }
  }
  function uniqCount(arr) {
    var u = {};
    var k = 0;
    while (k < arr.length) { u[arr[k]] = true; k = k + 1; }
    return Object.keys(u).length;
  }

  // 全員 null → 同じ長さ、入力書き換えなし、6人全員違う値(cpu なし)
  {
    var preferred = [null, null, null, null, null, null];
    var before = JSON.stringify(preferred);
    var out = rc(preferred, false);
    check(out.length === 6, '全員 null → 長さ=6');
    check(JSON.stringify(preferred) === before, '全員 null → 入力書き換えなし');
    check(out.indexOf('cpu') < 0, '全員 null → cpu なし');
    allIds(out);
    check(uniqCount(out) === 6, '全員 null → 6人全員違う値');
  }

  // 6人で全員違う値(既に違う記憶を持つ → そのまま採用)
  {
    var out = rc(['arrows', 'wasd', 'numpad', 'ijkl', 'gamepad', 'mouse'], false);
    check(JSON.stringify(out) === JSON.stringify(['arrows', 'wasd', 'numpad', 'ijkl', 'gamepad', 'mouse']), '違う記憶 → そのまま採用');
  }

  // 記憶の重複
  {
    var out = rc(['arrows', 'arrows', null, null, null, null], false);
    check(out[0] === 'arrows', '重複 → 1人目そのまま');
    check(out[1] !== 'arrows', '重複 → 2人目は arrows 以外');
    allIds(out);
    check(uniqCount(out) === 6, '重複 → 6人全員違う値');
  }

  // 新しい人(前)と記憶のある人(後ろ): 前は後ろの記憶を奪わない
  {
    var out = rc([null, 'arrows', null, null, null, null], false);
    check(out[0] !== 'arrows', '前(新しい人)は後ろの記憶(arrows)を奪わない');
    check(out[1] === 'arrows', '後ろの記憶はそのまま');
  }

  // 'cpu' が複数
  {
    var out = rc(['cpu', 'cpu', null, null, null, null], false);
    check(out[0] === 'cpu' && out[1] === 'cpu', 'cpu は複数可');
    check(out[2] !== 'cpu', '3人目は cpu 以外');
    allIds(out);
    var nonCpu = [];
    var k = 0;
    while (k < out.length) { if (out[k] !== 'cpu') nonCpu.push(out[k]); k = k + 1; }
    check(uniqCount(nonCpu) === nonCpu.length, 'cpu 複数 → cpu 以外は全員違う値');
  }

  // 不明な id
  {
    var out = rc(['hoge', 'fuga', null, null, null, null], false);
    check(out[0] !== 'hoge' && ids.indexOf(out[0]) >= 0, '不明な id は 2巡目で割り当て(1人目)');
    check(out[1] !== 'fuga' && ids.indexOf(out[1]) >= 0, '不明な id は 2巡目で割り当て(2人目)');
    check(uniqCount(out) === 6, '不明な id → 6人全員違う値');
  }

  // isTouch の1人目: touch 未使用なら touch
  {
    var out = rc([null, null, null, null, null, null], true);
    check(out[0] === 'touch', 'isTouch 1人目 → touch');
    allIds(out);
    check(uniqCount(out) === 6, 'isTouch 1人目 touch → 6人全員違う値');
  }

  // touch が後ろの人の記憶にある場合: 1人目は touch を奪わない
  {
    var out = rc([null, 'touch', null, null, null, null], true);
    check(out[0] !== 'touch', 'touch は後ろの記憶 → 1人目は奪わない');
    check(out[1] === 'touch', '後ろの touch はそのまま');
    allIds(out);
    check(uniqCount(out) === 6, 'touch 後ろ記憶 → 6人全員違う値');
  }

  // 長さ0
  check(JSON.stringify(rc([], false)) === '[]', '長さ0 → 空配列');
});

// ---------------- guestJoinName (段階7-B7) ----------------
countGroup('guestJoinName', function () {
  check(typeof users.guestJoinName === 'function', 'guestJoinName は関数');
  check(users.guestJoinName([]) === null, '0人 → null');
  check(users.guestJoinName(['Alice']) === 'Alice', '1人 → その名前');
  check(users.guestJoinName(['Alice', 'Bob']) === null, '2人 → null');
  check(users.guestJoinName(['Alice', 'Bob', 'Carol']) === null, '3人 → null');
  // 入力を書き換えない
  var input = ['Alice', 'Bob'];
  users.guestJoinName(input);
  check(JSON.stringify(input) === JSON.stringify(['Alice', 'Bob']), 'guestJoinName 入力書き換えなし');
});

// ---------------- localRecordInput / resultParams (段階7-B6a) ----------------
countGroup('localRecordInput / resultParams', function () {
  check(typeof users.localRecordInput === 'function', 'localRecordInput は関数');
  check(typeof users.resultParams === 'function', 'resultParams は関数');

  // GameState 相当の最小オブジェクトを作る（players/winner/ended/aborted のみ）。
  function mkState(players, winnerId, ended, aborted) {
    var ps = [];
    var i = 0;
    while (i < players.length) {
      var src = players[i];
      ps.push({ id: src.id, name: src.name, isHuman: src.isHuman === true, kicked: src.kicked === true });
      i = i + 1;
    }
    var winner = null;
    if (winnerId !== null && winnerId !== undefined) {
      var w = 0;
      while (w < ps.length) {
        if (ps[w].id === winnerId) { winner = ps[w]; break; }
        w = w + 1;
      }
    }
    return { players: ps, winner: winner, ended: ended === true, aborted: aborted === true };
  }

  // addResult の条件(gas/users.gs の handleAddResult_)を満たすか確認する。
  // 1〜6件、win が真偽値で最大1件、名前の重複なし(nameKey 比較)。
  function checkAddResultParams(params, label) {
    check(params !== null && typeof params === 'object', label + ' params 非 null');
    if (params === null || typeof params !== 'object') return;
    check(typeof params.matchId === 'string' && params.matchId.length >= 1 && params.matchId.length <= 64, label + ' matchId 形式');
    check(Array.isArray(params.players) && params.players.length >= 1 && params.players.length <= 6,
      label + ' players 1〜6件 (実際=' + (Array.isArray(params.players) ? params.players.length : 'not-array') + ')');
    var wins = 0;
    var keys = [];
    var dup = false;
    var p = 0;
    while (p < params.players.length) {
      var e = params.players[p];
      check(typeof e.name === 'string', label + ' players[' + p + '].name 文字列');
      check(typeof e.win === 'boolean', label + ' players[' + p + '].win 真偽値');
      if (e.win === true) wins = wins + 1;
      var nk = netutil.nameKey(e.name);
      if (keys.indexOf(nk) >= 0) dup = true;
      keys.push(nk);
      p = p + 1;
    }
    check(wins <= 1, label + ' win は最大1件 (実際=' + wins + ')');
    check(dup === false, label + ' 名前の重複なし');
  }

  // 1. 通常の勝敗: 2人(人間)。winner=id 1
  var st1 = mkState([
    { id: 0, name: 'Alice', isHuman: true },
    { id: 1, name: 'Bob', isHuman: true }
  ], 1, true, false);
  var in1 = users.localRecordInput('m1', st1);
  check(in1 !== null, '通常: localRecordInput 非 null');
  if (in1 !== null) {
    check(in1.matchId === 'm1', '通常: matchId 一致');
    check(in1.aborted === false, '通常: aborted=false');
    check(in1.winnerId === 1, '通常: winnerId=1');
    check(in1.players.length === 2, '通常: players 2件');
    check(in1.players[0].id === 0 && in1.players[0].name === 'Alice' && in1.players[0].isHuman === true &&
      in1.players[0].isGuestAccount === false && in1.players[0].kicked === false, '通常: players[0] の項目');
    check(in1.players[1].id === 1 && in1.players[1].name === 'Bob' && in1.players[1].isHuman === true &&
      in1.players[1].isGuestAccount === false && in1.players[1].kicked === false, '通常: players[1] の項目');
  }
  var rec1 = netutil.buildMatchRecord(in1);
  check(rec1 !== null && rec1.recordable === true, '通常: recordable=true');
  var pr1 = users.resultParams(rec1);
  check(pr1 !== null, '通常: resultParams 非 null');
  if (pr1 !== null) {
    check(pr1.matchId === 'm1', '通常: params.matchId 一致');
    check(JSON.stringify(pr1.players) === JSON.stringify([{ name: 'Alice', win: false }, { name: 'Bob', win: true }]),
      '通常: players(win は勝者だけ true) (実際=' + JSON.stringify(pr1.players) + ')');
  }
  checkAddResultParams(pr1, '通常');

  // 2. CPU の勝ち: 勝者(CPU)は counted=false で含まれない
  var st2 = mkState([
    { id: 0, name: 'Alice', isHuman: true },
    { id: 1, name: 'CPU-2', isHuman: false }
  ], 1, true, false);
  var rec2 = netutil.buildMatchRecord(users.localRecordInput('m2', st2));
  var pr2 = users.resultParams(rec2);
  check(pr2 !== null, 'CPU勝ち: resultParams 非 null');
  if (pr2 !== null) {
    check(JSON.stringify(pr2.players) === JSON.stringify([{ name: 'Alice', win: false }]),
      'CPU勝ち: CPU は含まれず人間だけ win=false (実際=' + JSON.stringify(pr2.players) + ')');
  }
  checkAddResultParams(pr2, 'CPU勝ち');

  // 3. 引き分け: winner=null → 両者 win=false
  var st3 = mkState([
    { id: 0, name: 'Alice', isHuman: true },
    { id: 1, name: 'Bob', isHuman: true }
  ], null, true, false);
  var rec3 = netutil.buildMatchRecord(users.localRecordInput('m3', st3));
  var pr3 = users.resultParams(rec3);
  check(pr3 !== null, '引き分け: resultParams 非 null');
  if (pr3 !== null) {
    check(JSON.stringify(pr3.players) === JSON.stringify([{ name: 'Alice', win: false }, { name: 'Bob', win: false }]),
      '引き分け: 両者 win=false (実際=' + JSON.stringify(pr3.players) + ')');
  }
  checkAddResultParams(pr3, '引き分け');

  // 4. 中断: aborted=true → recordable=false → resultParams は null
  var st4 = mkState([
    { id: 0, name: 'Alice', isHuman: true },
    { id: 1, name: 'Bob', isHuman: true }
  ], null, true, true);
  var in4 = users.localRecordInput('m4', st4);
  check(in4 !== null && in4.aborted === true, '中断: localRecordInput.aborted=true');
  var rec4 = netutil.buildMatchRecord(in4);
  check(rec4 !== null && rec4.recordable === false, '中断: recordable=false');
  check(users.resultParams(rec4) === null, '中断: resultParams は null');

  // 5. 自動操縦(isHuman=false): 含まれない
  var st5 = mkState([
    { id: 0, name: 'Alice', isHuman: true },
    { id: 1, name: 'Bob', isHuman: true },
    { id: 2, name: 'g0(CPU)', isHuman: false }
  ], 0, true, false);
  var rec5 = netutil.buildMatchRecord(users.localRecordInput('m5', st5));
  var pr5 = users.resultParams(rec5);
  check(pr5 !== null, '自動操縦: resultParams 非 null');
  if (pr5 !== null) {
    check(JSON.stringify(pr5.players) === JSON.stringify([{ name: 'Alice', win: true }, { name: 'Bob', win: false }]),
      '自動操縦: isHuman=false は含まれない (実際=' + JSON.stringify(pr5.players) + ')');
  }
  checkAddResultParams(pr5, '自動操縦');

  // 6. ゲスト名: /^ゲスト[0-9]+$/ は counted=false で含まれない
  var st6 = mkState([
    { id: 0, name: 'Alice', isHuman: true },
    { id: 1, name: 'ゲスト1', isHuman: true }
  ], 0, true, false);
  var in6 = users.localRecordInput('m6', st6);
  check(in6 !== null && in6.players[1].isGuestAccount === true, 'ゲスト名: isGuestAccount=true');
  var rec6 = netutil.buildMatchRecord(in6);
  var pr6 = users.resultParams(rec6);
  check(pr6 !== null, 'ゲスト名: resultParams 非 null');
  if (pr6 !== null) {
    check(JSON.stringify(pr6.players) === JSON.stringify([{ name: 'Alice', win: true }]),
      'ゲスト名: ゲストは含まれない (実際=' + JSON.stringify(pr6.players) + ')');
  }
  checkAddResultParams(pr6, 'ゲスト名');

  // 7. キックされた人: kicked=true は counted=false で含まれない
  var st7 = mkState([
    { id: 0, name: 'Alice', isHuman: true },
    { id: 1, name: 'Bob', isHuman: true, kicked: true }
  ], 0, true, false);
  var in7 = users.localRecordInput('m7', st7);
  check(in7 !== null && in7.players[1].kicked === true, 'キック: kicked=true');
  var rec7 = netutil.buildMatchRecord(in7);
  var pr7 = users.resultParams(rec7);
  check(pr7 !== null, 'キック: resultParams 非 null');
  if (pr7 !== null) {
    check(JSON.stringify(pr7.players) === JSON.stringify([{ name: 'Alice', win: true }]),
      'キック: キックされた人は含まれない (実際=' + JSON.stringify(pr7.players) + ')');
  }
  checkAddResultParams(pr7, 'キック');

  // 8. 登録ユーザーが0人: counted が0人 → recordable=false → resultParams は null
  var st8 = mkState([
    { id: 0, name: 'CPU-1', isHuman: false },
    { id: 1, name: 'ゲスト1', isHuman: true },
    { id: 2, name: 'Carol', isHuman: true, kicked: true }
  ], 0, true, false);
  var rec8 = netutil.buildMatchRecord(users.localRecordInput('m8', st8));
  check(rec8 !== null && rec8.recordable === false, '登録ユーザー0人: recordable=false');
  check(users.resultParams(rec8) === null, '登録ユーザー0人: resultParams は null');

  // 9. ended でない: localRecordInput は null
  var st9 = mkState([{ id: 0, name: 'Alice', isHuman: true }], 0, false, false);
  check(users.localRecordInput('m9', st9) === null, 'ended でない: localRecordInput は null');

  // 10. resultParams: record null / recordable false / matchId 空 / 対象0人 → null
  check(users.resultParams(null) === null, 'resultParams(null) は null');
  check(users.resultParams({ matchId: 'm10', aborted: false, winnerId: null, entries: [{ id: 0, name: 'Alice', counted: true, won: false }], recordable: false }) === null,
    'resultParams recordable=false は null');
  check(users.resultParams({ matchId: '', aborted: false, winnerId: null, entries: [{ id: 0, name: 'Alice', counted: true, won: false }], recordable: true }) === null,
    'resultParams matchId 空は null');
  check(users.resultParams({ matchId: 'm10', aborted: false, winnerId: null, entries: [{ id: 0, name: 'Alice', counted: false, won: false }], recordable: true }) === null,
    'resultParams 対象0人は null');

  // 11. 入力が変わらない（state は localRecordInput で書き換わらない / record は resultParams で書き換わらない）
  var stIn = mkState([
    { id: 0, name: 'Alice', isHuman: true },
    { id: 1, name: 'Bob', isHuman: true, kicked: false }
  ], 1, true, false);
  var stCopy = JSON.stringify(stIn);
  var inIn = users.localRecordInput('m11', stIn);
  check(JSON.stringify(stIn) === stCopy, 'localRecordInput は入力の state を書き換えない');
  var recIn = netutil.buildMatchRecord(inIn);
  var recCopy = JSON.stringify(recIn);
  users.resultParams(recIn);
  check(JSON.stringify(recIn) === recCopy, 'resultParams は入力の record を書き換えない');
});

// ---------------- statsNames / statsText（段階7-B6b） ----------------
countGroup('statsNames / statsText', function () {
  check(typeof users.statsNames === 'function', 'statsNames は関数');
  check(typeof users.statsText === 'function', 'statsText は関数');

  // statsNames: ゲストN・CPU-N を除き、残りを参加順で最大6件
  var jn = ['Alice', 'ゲスト1', 'Bob', 'CPU-1', 'cpu-2', 'Carol'];
  var jnCopy = JSON.stringify(jn);
  var sn = users.statsNames(jn);
  check(JSON.stringify(sn) === JSON.stringify(['Alice', 'Bob', 'Carol']),
    'statsNames はゲスト・CPU を除く (実際=' + JSON.stringify(sn) + ')');
  check(JSON.stringify(jn) === jnCopy, 'statsNames は入力の joinedNames を書き換えない');
  check(JSON.stringify(users.statsNames([])) === '[]', 'statsNames 空配列は空配列');
  check(JSON.stringify(users.statsNames(['ゲスト1', 'ゲスト2', 'CPU-1'])) === '[]', 'statsNames ゲストと CPU だけなら空配列');
  // 全角数字のゲスト・大文字の CPU も nameKey で判定して除く
  check(JSON.stringify(users.statsNames(['ゲスト１', 'CPU-1', 'cpu-1', 'Dave'])) === JSON.stringify(['Dave']),
    'statsNames は全角数字のゲスト・大文字 CPU も除く');
  // 最大6件
  var many = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
  var manyCopy = JSON.stringify(many);
  var sn6 = users.statsNames(many);
  check(JSON.stringify(sn6) === JSON.stringify(['A', 'B', 'C', 'D', 'E', 'F']),
    'statsNames は最大6件 (実際=' + JSON.stringify(sn6) + ')');
  check(JSON.stringify(many) === manyCopy, 'statsNames は最大6件でも入力を書き換えない');
  // ゲストを挟んでも6件まで詰める
  var snMix = users.statsNames(['A', 'ゲスト1', 'B', 'C', 'D', 'E', 'F', 'G']);
  check(JSON.stringify(snMix) === JSON.stringify(['A', 'B', 'C', 'D', 'E', 'F']),
    'statsNames はゲストを除いて6件まで (実際=' + JSON.stringify(snMix) + ')');

  // statsText: joined=false や「ゲストN」は空文字
  var st1 = [{ name: 'Alice', games: 3, wins: 1 }];
  check(users.statsText('Alice', false, st1) === '', 'statsText joined=false は空文字');
  check(users.statsText('ゲスト1', true, st1) === '', 'statsText ゲストN は空文字');
  check(users.statsText('ゲスト１２', true, st1) === '', 'statsText 全角数字のゲストN は空文字');
  check(users.statsText('CPU-1', false, st1) === '', 'statsText CPU 行(joined=false) は空文字');

  // 一致 → 「{games}戦{wins}勝」（大文字小文字・全角半角の違いを無視）
  check(users.statsText('Alice', true, st1) === '3戦1勝',
    'statsText 一致 → 3戦1勝 (実際=' + users.statsText('Alice', true, st1) + ')');
  check(users.statsText('alice', true, st1) === '3戦1勝', 'statsText 小文字の名前でも一致');
  check(users.statsText('ALICE', true, st1) === '3戦1勝', 'statsText 大文字の名前でも一致');
  check(users.statsText('Ａlice', true, st1) === '3戦1勝', 'statsText 全角の名前でも一致');
  var stFull = [{ name: 'ＡＬＩＣＥ', games: 2, wins: 2 }];
  check(users.statsText('alice', true, stFull) === '2戦2勝', 'statsText 全角の stats 名でも一致');

  // 未取得 → 「—」
  check(users.statsText('Bob', true, st1) === '—', 'statsText 未取得 → —');
  check(users.statsText('Alice', true, []) === '—', 'statsText 空の stats → —');

  // games / wins が 0 以上の整数でない要素は無視する
  check(users.statsText('Alice', true, [{ name: 'Alice', games: -1, wins: 0 }]) === '—', 'statsText games 負は無視 → —');
  check(users.statsText('Alice', true, [{ name: 'Alice', games: 1.5, wins: 0 }]) === '—', 'statsText games 小数は無視 → —');
  check(users.statsText('Alice', true, [{ name: 'Alice', games: 0, wins: '1' }]) === '—', 'statsText wins 文字列は無視 → —');
  check(users.statsText('Alice', true, [{ name: 'Alice', games: 0, wins: NaN }]) === '—', 'statsText wins NaN は無視 → —');
  check(users.statsText('Alice', true, [{ name: 'Alice', games: -1, wins: 0 }, { name: 'Alice', games: 4, wins: 2 }]) === '4戦2勝',
    'statsText 不正な要素を飛ばして次の要素を使う');

  // 入力の stats は書き換えない
  var stIn2 = [{ name: 'Alice', games: 3, wins: 1 }, { name: 'Bob', games: 0, wins: 0 }];
  var stIn2Copy = JSON.stringify(stIn2);
  users.statsText('Alice', true, stIn2);
  users.statsText('Carol', true, stIn2);
  check(JSON.stringify(stIn2) === stIn2Copy, 'statsText は入力の stats を書き換えない');
});

// ---------------- hostSlots / hostDisplay（段階7-B8b） ----------------
countGroup('hostSlots / hostDisplay', function () {
  check(typeof users.hostSlots === 'function', 'hostSlots は関数');
  check(typeof users.hostDisplay === 'function', 'hostDisplay は関数');

  var ids = [];
  var ci = 0;
  while (ci < C.CONTROLS.length) { ids.push(C.CONTROLS[ci].id); ci = ci + 1; }
  function allIds(arr) {
    var k = 0;
    while (k < arr.length) {
      check(arr[k] === 'cpu' || ids.indexOf(arr[k]) >= 0, 'hostSlots の control は CONTROLS の id または cpu (' + arr[k] + ')');
      k = k + 1;
    }
  }
  function colorOk(arr) {
    var k = 0;
    while (k < arr.length) {
      check(typeof arr[k].colorIdx === 'number' && Number.isInteger(arr[k].colorIdx) &&
        arr[k].colorIdx >= 0 && arr[k].colorIdx < C.ROOM_COLOR_COUNT,
        'hostSlots colorIdx が 0〜' + (C.ROOM_COLOR_COUNT - 1) + ' の整数 (' + arr[k].colorIdx + ')');
      k = k + 1;
    }
  }
  function colorUniq(arr) {
    var u = {};
    var k = 0;
    while (k < arr.length) { u[arr[k].colorIdx] = true; k = k + 1; }
    return Object.keys(u).length;
  }

  var p6 = [
    { name: 'A', control: 'arrows', colorIdx: 0 },
    { name: 'B', control: 'wasd', colorIdx: 1 },
    { name: 'C', control: 'numpad', colorIdx: 2 },
    { name: 'D', control: 'ijkl', colorIdx: 3 },
    { name: 'E', control: 'gamepad', colorIdx: 4 },
    { name: 'F', control: 'mouse', colorIdx: 5 }
  ];
  var p6Copy = JSON.stringify(p6);

  // L=1: 先頭1件のみ。control は記憶のまま、colorIdx はそのまま。
  var s1 = users.hostSlots(p6, 1, false);
  check(s1.length === 1, 'L=1 長さ=1（実際=' + s1.length + '）');
  check(s1[0].name === 'A', 'L=1 name=A（実際=' + s1[0].name + '）');
  check(s1[0].control === 'arrows', 'L=1 control=arrows（実際=' + s1[0].control + '）');
  check(s1[0].colorIdx === 0, 'L=1 colorIdx=0（実際=' + s1[0].colorIdx + '）');

  // L=2: 先頭2件。それぞれの記憶を保持。
  var s2 = users.hostSlots(p6, 2, false);
  check(s2.length === 2, 'L=2 長さ=2（実際=' + s2.length + '）');
  check(s2[0].name === 'A' && s2[1].name === 'B', 'L=2 name は先頭2件（実際=' + s2[0].name + ',' + s2[1].name + '）');
  check(s2[0].control === 'arrows' && s2[1].control === 'wasd', 'L=2 control は記憶のまま（実際=' + s2[0].control + ',' + s2[1].control + '）');
  check(s2[0].colorIdx === 0 && s2[1].colorIdx === 1, 'L=2 colorIdx は 0,1（実際=' + s2[0].colorIdx + ',' + s2[1].colorIdx + '）');
  colorOk(s2);
  check(colorUniq(s2) === 2, 'L=2 色が重複しない（実際=' + colorUniq(s2) + '）');

  // L=5: 先頭5件。
  var s5 = users.hostSlots(p6, 5, false);
  check(s5.length === 5, 'L=5 長さ=5（実際=' + s5.length + '）');
  check(s5[0].name === 'A' && s5[4].name === 'E', 'L=5 name は先頭5件（実際=' + s5[0].name + '〜' + s5[4].name + '）');
  check(s5[4].control === 'gamepad', 'L=5 5行目 control=gamepad（実際=' + s5[4].control + '）');
  colorOk(s5);
  check(colorUniq(s5) === 5, 'L=5 色が重複しない（実際=' + colorUniq(s5) + '）');
  check(JSON.stringify([s5[0].colorIdx, s5[1].colorIdx, s5[2].colorIdx, s5[3].colorIdx, s5[4].colorIdx]) === JSON.stringify([0, 1, 2, 3, 4]),
    'L=5 colorIdx は記憶どおり 0〜4（実際=' + JSON.stringify([s5[0].colorIdx, s5[1].colorIdx, s5[2].colorIdx, s5[3].colorIdx, s5[4].colorIdx]) + '）');

  // joinedCount が 0 → L=1、6 → L=5（ROOM_MAX_PLAYERS - 1 で止まる）
  var s0 = users.hostSlots(p6, 0, false);
  check(s0.length === 1, 'joinedCount=0 → 長さ=1（実際=' + s0.length + '）');
  check(s0[0].name === 'A', 'joinedCount=0 → 先頭行は A（実際=' + s0[0].name + '）');
  var s6 = users.hostSlots(p6, 6, false);
  check(JSON.stringify(s6) === JSON.stringify(s5), 'joinedCount=6 → L=ROOM_MAX_PLAYERS-1=5（L=5 と同じ結果）');
  var s99 = users.hostSlots(p6, 99, false);
  check(s99.length === C.ROOM_MAX_PLAYERS - 1, 'joinedCount=99 → 長さ=ROOM_MAX_PLAYERS-1（実際=' + s99.length + '）');

  // players が L より少ない → players.length に抑える
  var sShort = users.hostSlots(p6.slice(0, 2), 5, false);
  check(sShort.length === 2, 'players が2件で joinedCount=5 → 長さ=2（実際=' + sShort.length + '）');
  check(sShort[0].name === 'A' && sShort[1].name === 'B', 'players が2件 → 先頭2件だけ');

  // 操作の重複: resolveControls で解消される
  var dupCtrl = users.hostSlots([
    { name: 'A', control: 'arrows', colorIdx: 0 },
    { name: 'B', control: 'arrows', colorIdx: 1 }
  ], 2, false);
  check(dupCtrl[0].control === 'arrows', '操作の重複 1行目は arrows のまま（実際=' + dupCtrl[0].control + '）');
  check(dupCtrl[1].control !== 'arrows', '操作の重複 2行目は arrows 以外（実際=' + dupCtrl[1].control + '）');
  allIds([dupCtrl[0].control, dupCtrl[1].control]);

  // control が null: resolveControls で割り当てられる
  var nullCtrl = users.hostSlots([
    { name: 'A', control: null, colorIdx: 0 },
    { name: 'B', control: null, colorIdx: 1 }
  ], 2, false);
  check(nullCtrl[0].control === 'arrows', 'control=null 1行目は arrows（実際=' + nullCtrl[0].control + '）');
  check(nullCtrl[1].control === 'wasd', 'control=null 2行目は wasd（実際=' + nullCtrl[1].control + '）');
  var nullTouch = users.hostSlots([{ name: 'A', control: null, colorIdx: 0 }], 1, true);
  check(nullTouch[0].control === 'touch', 'control=null かつ isTouch → touch（実際=' + nullTouch[0].control + '）');

  // control が cpu: 何人でもそのまま
  var cpuCtrl = users.hostSlots([
    { name: 'A', control: 'cpu', colorIdx: 0 },
    { name: 'B', control: 'cpu', colorIdx: 1 }
  ], 2, false);
  check(cpuCtrl[0].control === 'cpu' && cpuCtrl[1].control === 'cpu', 'control=cpu は複数行でも cpu のまま');

  // 色の重複: 後ろの行が未使用の最小の色になる
  var dupColor = users.hostSlots([
    { name: 'A', control: 'arrows', colorIdx: 1 },
    { name: 'B', control: 'wasd', colorIdx: 1 }
  ], 2, false);
  check(dupColor[0].colorIdx === 1, '色の重複 1行目は 1 のまま（実際=' + dupColor[0].colorIdx + '）');
  check(dupColor[1].colorIdx === 0, '色の重複 2行目は未使用の最小 0（実際=' + dupColor[1].colorIdx + '）');
  colorOk(dupColor);
  check(colorUniq(dupColor) === 2, '色の重複 → 2行の色が異なる');

  // 色の重複で後ろの行が指定している色を奪わない: [1, 1, 0] → [1, 2, 0]
  var keepColor = users.hostSlots([
    { name: 'A', control: 'arrows', colorIdx: 1 },
    { name: 'B', control: 'wasd', colorIdx: 1 },
    { name: 'C', control: 'numpad', colorIdx: 0 }
  ], 3, false);
  check(JSON.stringify([keepColor[0].colorIdx, keepColor[1].colorIdx, keepColor[2].colorIdx]) === JSON.stringify([1, 2, 0]),
    '色の重複 [1,1,0] → [1,2,0]（後ろの行の色を奪わない、実際=' + JSON.stringify([keepColor[0].colorIdx, keepColor[1].colorIdx, keepColor[2].colorIdx]) + '）');
  colorOk(keepColor);
  check(colorUniq(keepColor) === 3, '色の重複 [1,1,0] → 3行の色が異なる');

  // 色の範囲外・非整数・文字列: 未使用の最小の色に置き換わる
  var badColor = users.hostSlots([
    { name: 'A', control: 'arrows', colorIdx: -1 },
    { name: 'B', control: 'wasd', colorIdx: C.ROOM_COLOR_COUNT },
    { name: 'C', control: 'numpad', colorIdx: 1.5 },
    { name: 'D', control: 'ijkl', colorIdx: '1' }
  ], 4, false);
  check(JSON.stringify([badColor[0].colorIdx, badColor[1].colorIdx, badColor[2].colorIdx, badColor[3].colorIdx]) === JSON.stringify([0, 1, 2, 3]),
    '色の範囲外・非整数・文字列 → 0,1,2,3（実際=' + JSON.stringify([badColor[0].colorIdx, badColor[1].colorIdx, badColor[2].colorIdx, badColor[3].colorIdx]) + '）');
  colorOk(badColor);
  check(colorUniq(badColor) === 4, '色の範囲外 → 4行の色が異なる');

  // 入力を書き換えない
  users.hostSlots(p6, 5, false);
  users.hostSlots(p6, 2, true);
  users.hostSlots(p6, 0, false);
  check(JSON.stringify(p6) === p6Copy, 'hostSlots は入力の players を書き換えない');

  // hostDisplay: 全員人間
  var d1 = users.hostDisplay(['arrows', 'wasd']);
  check(JSON.stringify(d1.playerIds) === JSON.stringify([0, 1]), 'hostDisplay 全員人間 playerIds=[0,1]（実際=' + JSON.stringify(d1.playerIds) + '）');
  check(JSON.stringify(d1.humanControls) === JSON.stringify({ 0: 'arrows', 1: 'wasd' }),
    'hostDisplay 全員人間 humanControls（実際=' + JSON.stringify(d1.humanControls) + '）');

  // hostDisplay: 一部 cpu
  var d2 = users.hostDisplay(['arrows', 'cpu', 'numpad']);
  check(JSON.stringify(d2.playerIds) === JSON.stringify([0, 2]), 'hostDisplay 一部 cpu playerIds=[0,2]（実際=' + JSON.stringify(d2.playerIds) + '）');
  check(JSON.stringify(d2.humanControls) === JSON.stringify({ 0: 'arrows', 2: 'numpad' }),
    'hostDisplay 一部 cpu humanControls（実際=' + JSON.stringify(d2.humanControls) + '）');

  // hostDisplay: 先頭が cpu
  var d3 = users.hostDisplay(['cpu', 'wasd']);
  check(JSON.stringify(d3.playerIds) === JSON.stringify([1]), 'hostDisplay 先頭が cpu playerIds=[1]（実際=' + JSON.stringify(d3.playerIds) + '）');
  check(JSON.stringify(d3.humanControls) === JSON.stringify({ 1: 'wasd' }),
    'hostDisplay 先頭が cpu humanControls（実際=' + JSON.stringify(d3.humanControls) + '）');
  check(d3.humanControls[0] === undefined, 'hostDisplay 先頭が cpu は humanControls に 0 が無い');

  // hostDisplay: 全員 cpu（観戦表示）
  var d4 = users.hostDisplay(['cpu', 'cpu']);
  check(JSON.stringify(d4.playerIds) === JSON.stringify([0]), 'hostDisplay 全員 cpu playerIds=[0]（実際=' + JSON.stringify(d4.playerIds) + '）');
  check(JSON.stringify(d4.humanControls) === JSON.stringify({}), 'hostDisplay 全員 cpu humanControls={}（実際=' + JSON.stringify(d4.humanControls) + '）');
  var dEmpty = users.hostDisplay([]);
  check(JSON.stringify(dEmpty.playerIds) === JSON.stringify([0]) && JSON.stringify(dEmpty.humanControls) === JSON.stringify({}),
    'hostDisplay 空配列は観戦表示（実際=' + JSON.stringify(dEmpty.playerIds) + ' ' + JSON.stringify(dEmpty.humanControls) + '）');

  // hostDisplay は入力を書き換えない
  var hcIn = ['arrows', 'cpu'];
  var hcInCopy = JSON.stringify(hcIn);
  users.hostDisplay(hcIn);
  check(JSON.stringify(hcIn) === hcInCopy, 'hostDisplay は入力の controls を書き換えない');
});

// ---------------- まとめ ----------------
console.log('検証項目数=' + checked + ' 違反=' + violations);
if (violations > 0) {
  process.exitCode = 1;
}

