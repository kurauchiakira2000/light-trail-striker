// tools/check-ice.js — src/ice.ts（段階7-3b）の契約テスト
// 使い方: node tools/check-ice.js
// src / js / index.html / 他の tools は変更しない。tools/check-ice.js のみ。
// process.exit は使わない。時計は使わない（fake タイマーのみ）。
'use strict';

const path = require('path');
const OUT_DIR = path.join(__dirname, '..', 'js');
globalThis.window = globalThis;
globalThis.LTS = {};
require(path.join(OUT_DIR, 'config.js'));
require(path.join(OUT_DIR, 'ice.js'));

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

var C = LTS.config;

// ---------------- fake fetch / timer (thenableベース・同期実行) ----------------
var pendingFetchQueue = [];  // FIFO キュー。複数のloadを区別するため。
var fakeFetchUrl = null;
var fetchCallCount = 0;

var timerIdCounter = 0;
var pendingTimers = {};

function makeFakeFetch() {
  pendingFetchQueue = [];
  fakeFetchUrl = null;
  fetchCallCount = 0;
  return function (url, init) {
    fetchCallCount++;
    fakeFetchUrl = url;
    var resolveVal;
    var resolved = false;
    var onFulfilled = null;
    var onRejected = null;

    var p = {
      then: function (cb, eb) {
        onFulfilled = cb;
        onRejected = eb;
        if (resolved) {
          cb(resolveVal);
        }
        return p;
      }
    };

    var entry = {
      p: p,
      resolve: function (data) {
        resolveVal = data;
        resolved = true;
        if (onFulfilled) {
          onFulfilled(data);
        }
      },
      reject: function (err) {
        resolved = true;
        if (onRejected) {
          onRejected(err);
        }
      },
      url: url,
      init: init
    };
    pendingFetchQueue.push(entry);
    return p;
  };
}

function makeFakeTimers() {
  timerIdCounter = 0;
  pendingTimers = {};
  return {
    setTimeout: function (fn, delay) {
      var id = ++timerIdCounter;
      pendingTimers[id] = { fn: fn };
      return id;
    },
    clearTimeout: function (id) {
      delete pendingTimers[id];
    },
    fire: function (id) {
      var t = pendingTimers[id];
      if (t) {
        delete pendingTimers[id];
        t.fn();
      }
    },
    fireAll: function () {
      var ids = Object.keys(pendingTimers);
      for (var i = 0; i < ids.length; i++) {
        this.fire(ids[i]);
      }
    },
    count: function () {
      return Object.keys(pendingTimers).length;
    }
  };
}

function makeResponse(ok, jsonData) {
  var jsonCb = null;
  var jsonResolved = false;

  var p = {
    then: function (cb) {
      jsonCb = cb;
      if (jsonResolved) {
        cb(jsonData);
      }
      return p;
    }
  };

  return {
    ok: ok,
    json: function () {
      if (jsonCb) {
        jsonCb(jsonData);
      }
      jsonResolved = true;
      return p;
    }
  };
}

function resolveFetch(data) {
  if (pendingFetchQueue.length === 0) return false;
  var entry = pendingFetchQueue.shift();
  entry.resolve(data);
  return true;
}

function rejectFetch() {
  if (pendingFetchQueue.length === 0) return false;
  var entry = pendingFetchQueue.shift();
  entry.reject(new Error('network error'));
  return true;
}

// ================ テスト実行 ================

countGroup('G1 成功応答', function () {
  var timers = makeFakeTimers();
  var fetchFn = makeFakeFetch();
  var doneCalls = [];
  LTS.ice.load(function (servers) {
    doneCalls.push(servers);
  }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  check(fetchCallCount === 1, 'G1-1 fetch が1回呼ばれる');
  check(fakeFetchUrl === C.GAS_URL + '?key=' + C.GAS_SHARED_KEY + '&action=ice', 'G1-2 正しいURLを要求する');
  check(timers.count() === 1, 'G1-3 タイマーが1本セットされる');
  var resolved = resolveFetch(makeResponse(true, {
    ok: true,
    iceServers: [
      { urls: 'turn:turn.example.com', username: 'user', credential: 'pass' }
    ]
  }));
  check(resolved === true, 'G1-4 fetch のresolveが可能');
  check(doneCalls.length === 1, 'G1-5 done が1回呼ばれる');
  var s = doneCalls[0];
  check(s !== null, 'G1-6 done の引数はnullでない');
  check(s.length === 1, 'G1-7 TURNサーバーが1件採用される');
  check(s[0].urls[0] === 'turn:turn.example.com', 'G1-8 urlsが正しい');
  check(s[0].username === 'user', 'G1-9 usernameが正しい');
  check(s[0].credential === 'pass', 'G1-10 credentialが正しい');
  check(timers.count() === 0, 'G1-11 タイマーはクリアされる');
  var all = LTS.ice.servers();
  check(all.length === 2, 'G1-12 servers() はSTUN+TURNの2件');
  check(all[0].urls === C.STUN_URL, 'G1-13 1件目はSTUN');
  check(all[1].urls[0] === 'turn:turn.example.com', 'G1-14 2件目はTURN');
});

countGroup('G2 不正な応答', function () {
  var timers = makeFakeTimers();
  var fetchFn = makeFakeFetch();

  var doneCalls = [];
  LTS.ice.load(function (servers) { doneCalls.push(servers); }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  resolveFetch(makeResponse(true, { ok: false, iceServers: [] }));
  check(doneCalls.length === 1 && doneCalls[0] === null, 'G2-1 ok!==true ならdone(null)');

  doneCalls = [];
  LTS.ice.load(function (servers) { doneCalls.push(servers); }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  resolveFetch(makeResponse(true, { ok: true, iceServers: 'not-array' }));
  check(doneCalls.length === 1 && doneCalls[0] === null, 'G2-2 iceServersが配列でなければdone(null)');

  doneCalls = [];
  LTS.ice.load(function (servers) { doneCalls.push(servers); }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  resolveFetch(makeResponse(true, {
    ok: true,
    iceServers: [{ urls: 'stun:stun.example.com', username: 'u', credential: 'p' }]
  }));
  check(doneCalls.length === 1 && doneCalls[0] !== null && doneCalls[0].length === 0, 'G2-3 STUNのみのサーバーは採用されない(空配列)');

  doneCalls = [];
  LTS.ice.load(function (servers) { doneCalls.push(servers); }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  resolveFetch(makeResponse(true, {
    ok: true,
    iceServers: [{ urls: ['stun:x', 'turn:turn.example.com'], username: 'u', credential: 'p' }]
  }));
  check(doneCalls.length === 1 && doneCalls[0] !== null && doneCalls[0].length === 1, 'G2-4 urls配列にturnが含まれれば採用');

  doneCalls = [];
  LTS.ice.load(function (servers) { doneCalls.push(servers); }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  resolveFetch(makeResponse(true, {
    ok: true,
    iceServers: [{ urls: 'turn:x', username: '', credential: 'p' }]
  }));
  check(doneCalls.length === 1 && doneCalls[0] !== null && doneCalls[0].length === 0, 'G2-5 username空なら採用されない(空配列)');

  doneCalls = [];
  LTS.ice.load(function (servers) { doneCalls.push(servers); }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  resolveFetch(makeResponse(true, {
    ok: true,
    iceServers: [{ urls: 'turn:x', username: 'u', credential: '' }]
  }));
  check(doneCalls.length === 1 && doneCalls[0] !== null && doneCalls[0].length === 0, 'G2-6 credential空なら採用されない(空配列)');

  doneCalls = [];
  var many = [];
  for (var i = 0; i < 15; i++) {
    many.push({ urls: 'turn:turn' + i + '.com', username: 'u' + i, credential: 'p' + i });
  }
  LTS.ice.load(function (servers) { doneCalls.push(servers); }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  resolveFetch(makeResponse(true, { ok: true, iceServers: many }));
  check(doneCalls.length === 1 && doneCalls[0] !== null && doneCalls[0].length === 10, 'G2-7 最大10件まで採用');

  doneCalls = [];
  LTS.ice.load(function (servers) { doneCalls.push(servers); }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  resolveFetch(makeResponse(true, {
    ok: true,
    iceServers: [{ urls: 'turn:x', username: 'u', credential: 'p', extra: 'should-not-copy', foo: 123 }]
  }));
  check(doneCalls.length === 1 && doneCalls[0] !== null && doneCalls[0][0].extra === undefined && doneCalls[0][0].foo === undefined, 'G2-8 余分なプロパティはコピーしない');
});

countGroup('G3 HTTPエラー・ネットワークエラー', function () {
  var timers = makeFakeTimers();
  var fetchFn = makeFakeFetch();

  var doneCalls = [];
  LTS.ice.load(function (servers) { doneCalls.push(servers); }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  resolveFetch(makeResponse(false, null));
  check(doneCalls.length === 1 && doneCalls[0] === null, 'G3-1 res.ok===false ならdone(null)');

  doneCalls = [];
  LTS.ice.load(function (servers) { doneCalls.push(servers); }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  rejectFetch();
  check(doneCalls.length === 1 && doneCalls[0] === null, 'G3-2 fetchがrejectならdone(null)');

  doneCalls = [];
  var throwingFetch = function () { throw new Error('fetch threw'); };
  LTS.ice.load(function (servers) { doneCalls.push(servers); }, { fetch: throwingFetch, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  check(doneCalls.length === 1 && doneCalls[0] === null, 'G3-3 fetchが例外を投げればdone(null)');
});

countGroup('G4 タイムアウト', function () {
  var timers = makeFakeTimers();
  var fetchFn = makeFakeFetch();

  var doneCalls = [];
  LTS.ice.load(function (servers) { doneCalls.push(servers); }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  check(doneCalls.length === 0, 'G4-1 タイマー前はdone未呼出');
  timers.fireAll();
  check(doneCalls.length === 1 && doneCalls[0] === null, 'G4-2 タイマー発火でdone(null)');

  doneCalls = [];
  LTS.ice.load(function (servers) { doneCalls.push(servers); }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  timers.fireAll();
  check(doneCalls.length === 1 && doneCalls[0] === null, 'G4-3 タイムアウトでdone(null)');
  resolveFetch(makeResponse(true, { ok: true, iceServers: [{ urls: 'turn:x', username: 'u', credential: 'p' }] }));
  check(doneCalls.length === 1, 'G4-4 タイムアウト後の応答は無視');
  check(timers.count() === 0, 'G4-5 タイムアウト後はタイマーなし');
});

countGroup('G5 重ねたload', function () {
  var timers = makeFakeTimers();
  var fetchFn = makeFakeFetch();
  var doneCalls = [];
  LTS.ice.load(function (servers) { doneCalls.push(servers); }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  // ロード中は STUN のみ
  check(LTS.ice.servers().length === 1, 'G5-0 ロード中servers()はSTUNのみ');
  check(LTS.ice.servers()[0].urls === C.STUN_URL, 'G5-0b ロード中servers()[0]はSTUN_URL');
  LTS.ice.load(function (servers) { doneCalls.push(servers); }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  check(fetchCallCount === 2, 'G5-1 fetchが2回呼ばれる');

  // 2回目のload開始時点で1回目のdoneがnullで1回呼ばれる
  check(doneCalls.length === 1, 'G5-2 古い呼び出しのdoneがnullで1回呼ばれる (実際=' + doneCalls.length + '回)');
  check(doneCalls[0] === null, 'G5-3 古いdoneの引数はnull');

  // 1回目の古い応答→ 世代が古いため無視（done追加なし、state/servers変更なし）
  resolveFetch(makeResponse(true, { ok: true, iceServers: [{ urls: 'turn:old.com', username: 'u', credential: 'p' }] }));
  check(doneCalls.length === 1, 'G5-4 古い呼び出しの応答は無視 (done追加なし)');
  var allMid = LTS.ice.servers();
  check(allMid.length === 1, 'G5-5 古い応答後もservers()はSTUNのみ(取得中)');

  // 2回目の応答→ 適用
  resolveFetch(makeResponse(true, { ok: true, iceServers: [{ urls: 'turn:new.com', username: 'u', credential: 'p' }] }));
  check(doneCalls.length === 2, 'G5-6 新しい呼び出しのdoneは1回');
  check(doneCalls[1][0].urls[0] === 'turn:new.com', 'G5-7 新しいサーバーが採用される');
  var all = LTS.ice.servers();
  check(all.length === 2 && all[1].urls[0] === 'turn:new.com', 'G5-8 servers()は新しい方');

  // 古い応答を再度送っても無視（キューは空なので何もしない）
  resolveFetch(makeResponse(true, { ok: true, iceServers: [{ urls: 'turn:stale.com', username: 'u', credential: 'p' }] }));
  check(doneCalls.length === 2, 'G5-9 キュー空時は追加されない');
});

countGroup('G6 doneは1回だけ', function () {
  var timers = makeFakeTimers();
  var fetchFn = makeFakeFetch();

  var doneCalls = [];
  LTS.ice.load(function (servers) { doneCalls.push(servers); }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  resolveFetch(makeResponse(true, { ok: true, iceServers: [{ urls: 'turn:x', username: 'u', credential: 'p' }] }));
  resolveFetch(makeResponse(true, { ok: true, iceServers: [{ urls: 'turn:y', username: 'u', credential: 'p' }] }));
  check(doneCalls.length === 1, 'G6-1 成功でもdoneは1回');

  doneCalls = [];
  LTS.ice.load(function (servers) { doneCalls.push(servers); }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  rejectFetch();
  rejectFetch();
  check(doneCalls.length === 1, 'G6-2 失敗でもdoneは1回');
});

countGroup('G7 doneの例外は握りつぶす', function () {
  var timers = makeFakeTimers();
  var fetchFn = makeFakeFetch();

  var threw = false;
  LTS.ice.load(function (servers) {
    throw new Error('done threw');
  }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  try {
    resolveFetch(makeResponse(true, { ok: true, iceServers: [{ urls: 'turn:x', username: 'u', credential: 'p' }] }));
  } catch (e) {
    threw = true;
  }
  check(threw === false, 'G7-1 doneの例外はloadの外に漏れない');
});

countGroup('G8 servers()のコピー', function () {
  var timers = makeFakeTimers();
  var fetchFn = makeFakeFetch();

  var doneCalls = [];
  LTS.ice.load(function (servers) { doneCalls.push(servers); }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  resolveFetch(makeResponse(true, { ok: true, iceServers: [{ urls: 'turn:x', username: 'u', credential: 'p' }] }));

  var a = LTS.ice.servers();
  var b = LTS.ice.servers();
  check(a !== b, 'G8-1 servers()は毎回新しいコピー');
  check(a.length === 2, 'G8-2 STUN+TURN');
  a[1].username = 'changed';
  var c = LTS.ice.servers();
  check(c[1].username === 'u', 'G8-3 書き換え後も内部は不変');
});

countGroup('G9 失敗後はSTUNのみ', function () {
  var timers = makeFakeTimers();
  var fetchFn = makeFakeFetch();

  var doneCalls = [];
  LTS.ice.load(function (servers) { doneCalls.push(servers); }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  resolveFetch(makeResponse(true, { ok: true, iceServers: [{ urls: 'turn:x', username: 'u', credential: 'p' }] }));
  check(LTS.ice.servers().length === 2, 'G9-1 成功後はSTUN+TURN');

  doneCalls = [];
  LTS.ice.load(function (servers) { doneCalls.push(servers); }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  rejectFetch();
  check(doneCalls.length === 1 && doneCalls[0] === null, 'G9-2 失敗でdone(null)');
  var afterFail = LTS.ice.servers();
  check(afterFail.length === 1, 'G9-3 失敗後はSTUNのみ');
  check(afterFail[0].urls === C.STUN_URL, 'G9-4 STUNのURLはconfig.STUN_URL');
});

countGroup('G10 forceRelay', function () {
  check(LTS.ice.forceRelay('?relay=1') === true, 'G10-1 relay=1ならtrue');
  check(LTS.ice.forceRelay('?relay=0') === false, 'G10-2 relay=0ならfalse');
  check(LTS.ice.forceRelay('?foo=1&relay=1&bar=2') === true, 'G10-3 中間にrelay=1があればtrue');
  check(LTS.ice.forceRelay('?relay=2') === false, 'G10-4 relay=2ならfalse');
  check(LTS.ice.forceRelay('?') === false, 'G10-5 空クエリならfalse');
  check(LTS.ice.forceRelay('') === false, 'G10-6 空文字列ならfalse');
  check(LTS.ice.forceRelay(undefined) === false, 'G10-7 locationなし環境ではfalse');
});

countGroup('G11 再load中はSTUNのみ', function () {
  var timers = makeFakeTimers();
  var fetchFn = makeFakeFetch();

  var doneCalls = [];
  LTS.ice.load(function (servers) { doneCalls.push(servers); }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  resolveFetch(makeResponse(true, { ok: true, iceServers: [{ urls: 'turn:x', username: 'u', credential: 'p' }] }));
  check(doneCalls.length === 1, 'G11-1 1回目のdoneが1回');
  var afterFirst = LTS.ice.servers();
  check(afterFirst.length === 2, 'G11-2 1回成功後はSTUN+TURN (実際=' + afterFirst.length + '件)');

  // もう一度loadを呼ぶ → 応答が届く前はSTUNのみ
  doneCalls = [];
  LTS.ice.load(function (servers) { doneCalls.push(servers); }, { fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  check(fetchCallCount === 2, 'G11-3 fetchが2回呼ばれる');
  var duringReload = LTS.ice.servers();
  check(duringReload.length === 1, 'G11-4 再load中はSTUNのみ (実際=' + duringReload.length + '件)');
  check(duringReload[0].urls === C.STUN_URL, 'G11-5 STUN_URLである');

  // 2回目の応答→ 適用
  resolveFetch(makeResponse(true, { ok: true, iceServers: [{ urls: 'turn:y', username: 'u', credential: 'p' }] }));
  check(doneCalls.length === 1, 'G11-6 2回目のdoneが1回');
  var afterSecond = LTS.ice.servers();
  check(afterSecond.length === 2, 'G11-7 2回成功後はSTUN+TURN');
  check(afterSecond[1].urls[0] === 'turn:y', 'G11-8 新しいTURNが採用される');
});

console.log('検証項目数=' + checked + ' 違反=' + violations);