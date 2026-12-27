// tools/check-api.js — src/api.ts（段階7-B2）の契約テスト
// 使い方: node tools/check-api.js
// src / js / index.html / 他の tools は変更しない。tools/check-api.js のみ。
// process.exit は使わない。時計は 250000 から始め、fake タイマーのみを使用する。
'use strict';

const path = require('path');
const OUT_DIR = path.join(__dirname, '..', 'js');
globalThis.window = globalThis;
globalThis.LTS = {};
require(path.join(OUT_DIR, 'config.js'));
require(path.join(OUT_DIR, 'api.js'));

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

// ---------------- fake fetch ----------------
var fetchEntries = [];
var fetchCallCount = 0;

function makeFakeFetch() {
  fetchEntries = [];
  fetchCallCount = 0;
  return function (url, init) {
    fetchCallCount++;
    var entry = {
      url: url,
      init: init,
      body: init && init.body,
      headers: init && init.headers,
      method: init && init.method,
      settled: false,
      ok: false,
      value: null,
      onFulfilled: null,
      onRejected: null,
      promise: null
    };
    var p = {
      then: function (cb, eb) {
        entry.onFulfilled = cb;
        entry.onRejected = eb;
        if (entry.settled) {
          if (entry.ok) cb(entry.value); else eb(entry.value);
        }
        return p;
      }
    };
    entry.promise = p;
    fetchEntries.push(entry);
    return p;
  };
}

function resolveFetchByIndex(index, data) {
  if (index < 0 || index >= fetchEntries.length) return false;
  return resolveFetchByIndexWithRaw(index, makeFakeResponse(data));
}

function makeFakeResponse(data) {
  var jsonCb = null;
  var jsonResolved = false;
  var p = {
    then: function (cb) {
      jsonCb = cb;
      if (jsonResolved) {
        cb(data);
      }
      return p;
    }
  };
  return {
    ok: true,
    status: 200,
    json: function () {
      if (jsonCb) {
        jsonCb(data);
      }
      jsonResolved = true;
      return p;
    }
  };
}

function resolveFetchOldest(data) {
  for (var i = 0; i < fetchEntries.length; i++) {
    if (!fetchEntries[i].settled) {
      return resolveFetchByIndexWithRaw(i, makeFakeResponse(data));
    }
  }
  return false;
}

function resolveFetchByIndexWithRaw(index, res) {
  if (index < 0 || index >= fetchEntries.length) return false;
  var entry = fetchEntries[index];
  if (entry.settled) return false;
  entry.settled = true;
  entry.ok = true;
  entry.value = res;
  if (entry.onFulfilled) entry.onFulfilled(res);
  return true;
}

function rejectFetchOldest() {
  for (var i = 0; i < fetchEntries.length; i++) {
    if (!fetchEntries[i].settled) {
      var entry = fetchEntries[i];
      entry.settled = true;
      entry.ok = false;
      if (entry.onRejected) entry.onRejected(new Error('network error'));
      return true;
    }
  }
  return false;
}

function getFetchBodies() {
  var out = [];
  for (var i = 0; i < fetchEntries.length; i++) {
    out.push(fetchEntries[i].body);
  }
  return out;
}

function getFetchUrls() {
  var out = [];
  for (var i = 0; i < fetchEntries.length; i++) {
    out.push(fetchEntries[i].url);
  }
  return out;
}

function getFetchMethods() {
  var out = [];
  for (var i = 0; i < fetchEntries.length; i++) {
    out.push(fetchEntries[i].method);
  }
  return out;
}

function getFetchHeaders() {
  var out = [];
  for (var i = 0; i < fetchEntries.length; i++) {
    out.push(fetchEntries[i].headers);
  }
  return out;
}

// ---------------- fake timer (時刻ベース) ----------------
function makeFakeTimers() {
  var timerIdCounter = 0;
  var pendingTimers = []; // { id, fn, fireAt }
  var now = 250000;

  return {
    now: function () { return now; },
    setTime: function (t) { now = t; },
    advance: function (ms) {
      now += ms;
      return this.fireDue();
    },
    setTimeout: function (fn, delay) {
      var id = ++timerIdCounter;
      pendingTimers.push({ id: id, fn: fn, fireAt: now + delay });
      return id;
    },
    clearTimeout: function (id) {
      var newList = [];
      for (var i = 0; i < pendingTimers.length; i++) {
        if (pendingTimers[i].id !== id) newList.push(pendingTimers[i]);
      }
      pendingTimers = newList;
    },
    fireDue: function () {
      var fired = [];
      var remaining = [];
      for (var i = 0; i < pendingTimers.length; i++) {
        if (pendingTimers[i].fireAt <= now) {
          fired.push(pendingTimers[i]);
        } else {
          remaining.push(pendingTimers[i]);
        }
      }
      pendingTimers = remaining;
      for (var i = 0; i < fired.length; i++) {
        fired[i].fn();
      }
      return fired.length;
    },
    count: function () { return pendingTimers.length; },
    nextFireTime: function () {
      var min = null;
      for (var i = 0; i < pendingTimers.length; i++) {
        if (min === null || pendingTimers[i].fireAt < min) {
          min = pendingTimers[i].fireAt;
        }
      }
      return min;
    },
    runUntilIdle: function (maxSteps) {
      var steps = 0;
      while (steps < maxSteps) {
        var n = this.nextFireTime();
        if (n === null) break;
        this.setTime(n);
        this.fireDue();
        steps++;
      }
      return steps;
    }
  };
}

// ================ テスト実行 ================

countGroup('T1 送信先・method・ヘッダー・本文', function () {
  var timers = makeFakeTimers();
  var fetchFn = makeFakeFetch();
  var doneCalls = [];
  var handle = LTS.api.call('login', { name: 'alice', password: 'secret' }, function (r) { doneCalls.push(r); }, {
    fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
  });
  check(fetchCallCount === 1, 'T1-1 fetch が1回呼ばれる');
  var urls = getFetchUrls();
  check(urls.length === 1 && urls[0] === C.GAS_URL, 'T1-2 送信先は GAS_URL (実際=' + JSON.stringify(urls) + ')');
  var methods = getFetchMethods();
  check(methods.length === 1 && methods[0] === 'POST', 'T1-3 method は POST');
  var headers = getFetchHeaders();
  check(headers.length === 1 && headers[0]['Content-Type'] === 'text/plain;charset=utf-8', 'T1-4 Content-Type は text/plain;charset=utf-8');
  var bodies = getFetchBodies();
  check(bodies.length === 1, 'T1-5 本文が1件作成される');
  var parsed = JSON.parse(bodies[0]);
  check(parsed.key === C.GAS_SHARED_KEY, 'T1-6 key は共有キー');
  check(parsed.action === 'login', 'T1-7 action は login');
  check(parsed.name === 'alice', 'T1-8 params の name が含まれる');
  check(parsed.password === 'secret', 'T1-9 params の password が含まれる');
  check(typeof handle.cancel === 'function', 'T1-10 cancel が返される');

  // params に key / action があっても上書きされない
  doneCalls = [];
  fetchEntries = [];
  fetchCallCount = 0;
  var h2 = LTS.api.call('login', { key: 'evil-key', action: 'evil-action', name: 'bob' }, function (r) { doneCalls.push(r); }, {
    fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
  });
  check(fetchCallCount === 1, 'T1-11 fetch が1回呼ばれる(上書きテスト)');
  var b2 = JSON.parse(getFetchBodies()[0]);
  check(b2.key === C.GAS_SHARED_KEY, 'T1-12 key は上書きされない (実際=' + b2.key + ')');
  check(b2.action === 'login', 'T1-13 action は上書きされない (実際=' + b2.action + ')');
  check(b2.name === 'bob', 'T1-14 name は保持される');
});

countGroup('T2 成功とrejected(再試行なし)', function () {
  var timers = makeFakeTimers();
  var fetchFn = makeFakeFetch();

  // 成功
  var doneCalls = [];
  LTS.api.call('login', { name: 'alice', password: 'pass' }, function (r) { doneCalls.push(r); }, {
    fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
  });
  resolveFetchOldest({ ok: true, name: 'alice', games: 0, wins: 0 });
  check(doneCalls.length === 1, 'T2-1 done が1回呼ばれる(成功)');
  check(doneCalls[0].ok === true, 'T2-2 ok === true');
  check(doneCalls[0].data.name === 'alice', 'T2-3 data は応答全体');
  check(timers.count() === 0, 'T2-4 タイマーは残らない');

  // rejected: auth_failed
  doneCalls = [];
  fetchEntries = [];
  fetchCallCount = 0;
  LTS.api.call('login', { name: 'alice', password: 'wrong' }, function (r) { doneCalls.push(r); }, {
    fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
  });
  resolveFetchOldest({ ok: false, error: 'auth_failed' });
  check(doneCalls.length === 1, 'T2-5 done が1回(auth_failed)');
  check(doneCalls[0].ok === false && doneCalls[0].reason === 'rejected', 'T2-6 reason === rejected');
  check(doneCalls[0].error === 'auth_failed', 'T2-7 error === auth_failed');
  check(fetchCallCount === 1, 'T2-8 再試行なし(auth_failed)');

  // rejected: name_taken
  doneCalls = [];
  fetchEntries = [];
  fetchCallCount = 0;
  LTS.api.call('register', { name: 'alice', password: 'pass', requestId: 'req-1' }, function (r) { doneCalls.push(r); }, {
    fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
  });
  resolveFetchOldest({ ok: false, error: 'name_taken' });
  check(doneCalls.length === 1 && doneCalls[0].error === 'name_taken', 'T2-9 name_taken は rejected');
  check(fetchCallCount === 1, 'T2-10 再試行なし(name_taken)');

  // rejected: bad_key
  doneCalls = [];
  fetchEntries = [];
  fetchCallCount = 0;
  LTS.api.call('list', {}, function (r) { doneCalls.push(r); }, {
    fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
  });
  resolveFetchOldest({ ok: false, error: 'bad_key' });
  check(doneCalls.length === 1 && doneCalls[0].error === 'bad_key', 'T2-11 bad_key は rejected');
  check(fetchCallCount === 1, 'T2-12 再試行なし(bad_key)');
});

countGroup('T3 再試行する条件(1つずつ)', function () {
  var fetchFn = makeFakeFetch();

  function newTimers() { return makeFakeTimers(); }

  // fetch reject → retry → 成功
  (function () {
    var timers = newTimers();
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    check(fetchCallCount === 1, 'T3-1 fetch 1回目');
    rejectFetchOldest();
    check(doneCalls.length === 0, 'T3-2 fetch reject 直後はdone未呼出');
    check(timers.count() === 1, 'T3-3 再試行タイマーが1本(フェッチ打ち切りタイマーは消去済み)');
    timers.advance(C.API_RETRY_INTERVAL_SEC * 1000);
    check(fetchCallCount === 2, 'T3-4 再試行でfetch 2回目');
    resolveFetchOldest({ ok: true, name: 'a' });
    check(doneCalls.length === 1 && doneCalls[0].ok === true, 'T3-5 再試行後に成功');
  })();

  // res.ok === false → retry → 成功
  (function () {
    var timers = newTimers();
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    resolveFetchOldest({ ok: false, status: 500 });
    check(doneCalls.length === 0, 'T3-6 res.ok===false 直後はdone未呼出');
    check(timers.count() === 1, 'T3-6b 再試行タイマーが1本');
    timers.advance(C.API_RETRY_INTERVAL_SEC * 1000);
    resolveFetchOldest({ ok: true, name: 'a' });
    check(doneCalls.length === 1 && doneCalls[0].ok === true, 'T3-7 再試行後に成功');
  })();

  // JSON の失敗 → retry → 成功
  (function () {
    var timers = newTimers();
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    // res.json の reject をシミュレート
    var entry = fetchEntries[0];
    entry.ok = true;
    entry.settled = true;
    if (entry.onFulfilled) entry.onFulfilled({ ok: true, json: function () { var p2 = { then: function (cb, eb) { eb(new Error('json fail')); } }; return p2; } });
    check(doneCalls.length === 0, 'T3-8 JSON失敗 直後はdone未呼出');
    check(timers.count() === 1, 'T3-8b 再試行タイマーが1本');
    timers.advance(C.API_RETRY_INTERVAL_SEC * 1000);
    resolveFetchOldest({ ok: true, name: 'a' });
    check(doneCalls.length === 1 && doneCalls[0].ok === true, 'T3-9 再試行後に成功');
  })();

  // ok が boolean でない → retry → 成功
  (function () {
    var timers = newTimers();
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    resolveFetchOldest({ ok: 'yes', name: 'a' });
    check(doneCalls.length === 0, 'T3-10 ok!==boolean 直後はdone未呼出');
    check(timers.count() === 1, 'T3-10b 再試行タイマーが1本');
    timers.advance(C.API_RETRY_INTERVAL_SEC * 1000);
    resolveFetchOldest({ ok: true, name: 'a' });
    check(doneCalls.length === 1 && doneCalls[0].ok === true, 'T3-11 再試行後に成功');
  })();

  // ok:false で error が文字列でない → retry → 成功
  (function () {
    var timers = newTimers();
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    resolveFetchOldest({ ok: false, error: 123 });
    check(doneCalls.length === 0, 'T3-12 error!==string 直後はdone未呼出');
    check(timers.count() === 1, 'T3-12b 再試行タイマーが1本');
    timers.advance(C.API_RETRY_INTERVAL_SEC * 1000);
    resolveFetchOldest({ ok: true, name: 'a' });
    check(doneCalls.length === 1 && doneCalls[0].ok === true, 'T3-13 再試行後に成功');
  })();

  // error === 'busy' → retry → 成功
  (function () {
    var timers = newTimers();
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    resolveFetchOldest({ ok: false, error: 'busy' });
    check(doneCalls.length === 0, 'T3-14a busy 直後はdone未呼出');
    check(timers.count() === 1, 'T3-14b 再試行タイマーが1本');
    timers.advance(C.API_RETRY_INTERVAL_SEC * 1000);
    resolveFetchOldest({ ok: true, name: 'a' });
    check(doneCalls.length === 1 && doneCalls[0].ok === true, 'T3-14 busy は再試行→成功');
  })();

  // error === 'server_error' → retry → 成功
  (function () {
    var timers = newTimers();
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    resolveFetchOldest({ ok: false, error: 'server_error' });
    check(doneCalls.length === 0, 'T3-15a server_error 直後はdone未呼出');
    check(timers.count() === 1, 'T3-15b 再試行タイマーが1本');
    timers.advance(C.API_RETRY_INTERVAL_SEC * 1000);
    resolveFetchOldest({ ok: true, name: 'a' });
    check(doneCalls.length === 1 && doneCalls[0].ok === true, 'T3-15 server_error は再試行→成功');
  })();

  // 打ち切りだけで失敗し、次の試行で成功
  (function () {
    var timers = newTimers();
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    timers.setTime(250000);
    LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    check(fetchCallCount === 1, 'T3-16 fetch 1回目');
    check(timers.count() === 1, 'T3-16b 打ち切りタイマーが1本');
    timers.advance(C.API_ATTEMPT_TIMEOUT_SEC * 1000);
    check(doneCalls.length === 0, 'T3-16c 打ち切り直後はdone未呼出');
    check(timers.count() === 1, 'T3-16d 再試行タイマーが1本');
    timers.advance(C.API_RETRY_INTERVAL_SEC * 1000);
    check(fetchCallCount === 2, 'T3-16e 再試行でfetch 2回目');
    resolveFetchByIndex(1, { ok: true, name: 'a' });
    check(doneCalls.length === 1 && doneCalls[0].ok === true, 'T3-16f 再試行後に成功');
    check(timers.count() === 0, 'T3-16g タイマーは0');
  })();
});

countGroup('T4 失敗が続く: 30秒以内に unavailable', function () {
  var timers = makeFakeTimers();
  var fetchFn = makeFakeFetch();

  // 応答がない場合: fetch が pending のまま
  (function () {
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    timers.setTime(250000);
    var fetchTimes = [];
    var trackingFetch = function (url, init) {
      fetchTimes.push(timers.now() - 250000);
      return fetchFn(url, init);
    };
    LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
      fetch: trackingFetch, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    check(fetchCallCount === 1, 'T4-1 fetch 1回目');
    var steps = timers.runUntilIdle(100);
    check(fetchCallCount === 3, 'T4-2 fetch は3回 (実際=' + fetchCallCount + '回)');
    check(doneCalls.length === 1, 'T4-3 done が呼ばれる');
    check(doneCalls[0].ok === false && doneCalls[0].reason === 'unavailable', 'T4-4 reason === unavailable');
    var elapsed = timers.now() - 250000;
    check(elapsed === C.API_TOTAL_TIMEOUT_SEC * 1000, 'T4-5 30000ms で unavailable (実際=' + elapsed + 'ms)');
    check(timers.count() === 0, 'T4-6 タイマーは0');
    check(JSON.stringify(fetchTimes) === JSON.stringify([0, 12000, 24000]), 'T4-7 fetch 時刻は 0,12000,24000 (実際=' + JSON.stringify(fetchTimes) + ')');
  })();

  // 即時に失敗する場合: res.ok === false が続く
  (function () {
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    timers.setTime(250000);
    var fetchTimes = [];
    var trackingFetch = function (url, init) {
      fetchTimes.push(timers.now() - 250000);
      return fetchFn(url, init);
    };
    LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
      fetch: trackingFetch, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    for (var i = 1; i < 15; i++) {
      resolveFetchOldest({ ok: false, status: 500 });
      timers.advance(C.API_RETRY_INTERVAL_SEC * 1000);
    }
    resolveFetchOldest({ ok: false, status: 500 });
    check(fetchCallCount === 15, 'T4-8 fetch は15回 (実際=' + fetchCallCount + '回)');
    check(doneCalls.length === 1, 'T4-9 done が呼ばれる');
    check(doneCalls[0].ok === false && doneCalls[0].reason === 'unavailable', 'T4-10 reason === unavailable');
    var elapsed = timers.now() - 250000;
    check(elapsed === 28000, 'T4-11 28000ms で unavailable (実際=' + elapsed + 'ms)');
    check(timers.count() === 0, 'T4-12 タイマーは0');
    var expectedTimes = [];
    for (var i = 0; i < 15; i++) expectedTimes.push(i * 2000);
    check(JSON.stringify(fetchTimes) === JSON.stringify(expectedTimes), 'T4-13 fetch 時刻は 0,2000,...,28000 (実際=' + JSON.stringify(fetchTimes) + ')');
  })();
});

countGroup('T5 打ち切りが残り時間で短くなる', function () {
  var timers = makeFakeTimers();
  var fetchFn = makeFakeFetch();

  var doneCalls = [];
  fetchEntries = [];
  fetchCallCount = 0;
  timers.setTime(250000);
  LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
    fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
  });
  check(fetchCallCount === 1, 'T5-1 fetch 1回目');
  check(timers.count() === 1, 'T5-2 タイマーが1本');
  // 1回目の打ち切りは min(10秒, 30秒) = 10秒
  check(timers.nextFireTime() === 250000 + 10000, 'T5-3 1回目の打ち切りは10秒後 (実際=' + (timers.nextFireTime() - 250000) + 'ms後)');

  // 10秒で打ち切り → 再試行タイマー(2秒)がセット → 2秒進めて2回目fetch
  timers.advance(10000);
  check(timers.count() === 1, 'T5-4 再試行待ちタイマーが1本');
  check(timers.nextFireTime() === 260000 + 2000, 'T5-4b 再試行は2秒後');
  timers.advance(2000);
  check(fetchCallCount === 2, 'T5-5 再試行でfetch 2回目');
  // 2回目: 経過12000ms、残り18000ms → min(10秒, 18秒) = 10秒
  check(timers.count() === 1, 'T5-6 2回目の打ち切りタイマーが1本');
  check(timers.nextFireTime() === 262000 + 10000, 'T5-7 2回目の打ち切りは10秒後 (実際=' + (timers.nextFireTime() - 262000) + 'ms後)');

  // さらに10秒で打ち切り → 経過22000ms、残り6000ms → min(10秒, 6秒) = 6秒
  timers.advance(10000);
  timers.advance(2000);
  check(fetchCallCount === 3, 'T5-8 再試行でfetch 3回目');
  check(timers.count() === 1, 'T5-9 3回目の打ち切りタイマーが1本');
  check(timers.nextFireTime() === 274000 + 6000, 'T5-10 3回目の打ち切りは残り時間6秒後 (実際=' + (timers.nextFireTime() - 274000) + 'ms後)');
});

countGroup('T6 addResult: 初回 + 再試行3回 = 計4回送信', function () {
  var timers = makeFakeTimers();
  var fetchFn = makeFakeFetch();

  // 全部失敗 → 4回送信して unavailable
  (function () {
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    timers.setTime(250000);
    LTS.api.call('addResult', { matchId: 'm1', players: [] }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    // 1回目 reject → 2秒待機 → 2回目 reject → 2秒待機 → 3回目 reject → 2秒待機 → 4回目 reject → 2秒待機 → unavailable
    for (var i = 0; i < 4; i++) {
      rejectFetchOldest();
      check(fetchCallCount === i + 1, 'T6-1a fetch ' + (i + 1) + '回目');
      timers.advance(C.API_RETRY_INTERVAL_SEC * 1000);
    }
    check(fetchCallCount === 4, 'T6-1 addResult は 4回送信 (実際=' + fetchCallCount + '回)');
    timers.runUntilIdle(100);
    check(doneCalls.length === 1 && doneCalls[0].reason === 'unavailable', 'T6-2 4回目後は unavailable');
    check(timers.count() === 0, 'T6-3 タイマーは残らない');
  })();

  // 4回目に成功 → 成功
  (function () {
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    timers.setTime(250000);
    LTS.api.call('addResult', { matchId: 'm1', players: [] }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    rejectFetchOldest(); // 1回目
    timers.advance(C.API_RETRY_INTERVAL_SEC * 1000);
    rejectFetchOldest(); // 2回目
    timers.advance(C.API_RETRY_INTERVAL_SEC * 1000);
    rejectFetchOldest(); // 3回目
    timers.advance(C.API_RETRY_INTERVAL_SEC * 1000);
    resolveFetchOldest({ ok: true, applied: true, updated: 2 }); // 4回目
    check(fetchCallCount === 4, 'T6-4 4回送信 (実際=' + fetchCallCount + '回)');
    check(doneCalls.length === 1 && doneCalls[0].ok === true, 'T6-5 4回目に成功');
  })();
});

countGroup('T7 delete: not_found の取り扱い', function () {
  var timers = makeFakeTimers();
  var fetchFn = makeFakeFetch();

  // delete: 初回 not_found → rejected で終了(再試行しない)
  (function () {
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    LTS.api.call('delete', { name: 'alice', password: 'pass' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    resolveFetchOldest({ ok: false, error: 'not_found' });
    check(doneCalls.length === 1, 'T7-1 delete 初回 not_found は done(rejected)');
    check(doneCalls[0].ok === false && doneCalls[0].reason === 'rejected' && doneCalls[0].error === 'not_found', 'T7-2 reason === rejected, error === not_found');
    check(fetchCallCount === 1, 'T7-3 fetch は1回(再試行なし)');
    check(timers.count() === 0, 'T7-4 タイマーは0');
  })();

  // delete: 1回目 busy → 2回目 not_found は成功(2回目以降なので成功)
  (function () {
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    LTS.api.call('delete', { name: 'alice', password: 'pass' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    resolveFetchOldest({ ok: false, error: 'busy' }); // 1回目: retry
    check(doneCalls.length === 0, 'T7-4 1回目 busy はまだ done なし(retry 待ち)');
    timers.advance(C.API_RETRY_INTERVAL_SEC * 1000);
    resolveFetchOldest({ ok: false, error: 'not_found' }); // 2回目: not_found だが2回目なので成功
    check(doneCalls.length === 1 && doneCalls[0].ok === true, 'T7-5 2回目 not_found は成功');
    check(doneCalls[0].data.ok === true, 'T7-6 data === { ok: true }');
  })();

  // 他の action: not_found は常に rejected
  (function () {
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    LTS.api.call('login', { name: 'alice', password: 'pass' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    resolveFetchOldest({ ok: false, error: 'not_found' });
    check(doneCalls.length === 1 && doneCalls[0].reason === 'rejected', 'T7-7 login not_found は rejected');
    check(fetchCallCount === 1, 'T7-8 再試行なし');
  })();
});

countGroup('T8 cancel: 応答待ち中と間隔待ち中', function () {
  var timers = makeFakeTimers();
  var fetchFn = makeFakeFetch();

  // 応答待ち中に cancel
  (function () {
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    var handle = LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    check(fetchCallCount === 1, 'T8-1 fetch 1回目');
    handle.cancel();
    check(doneCalls.length === 1 && doneCalls[0].reason === 'cancelled', 'T8-2 done(cancelled) が1回');
    check(timers.count() === 0, 'T8-3 タイマーは0');
    resolveFetchOldest({ ok: true, name: 'a' });
    check(doneCalls.length === 1, 'T8-4 後続のdoneなし');
    check(fetchCallCount === 1, 'T8-5 追加のfetchなし');
    handle.cancel();
    check(doneCalls.length === 1, 'T8-6 2回目cancel は no-op');
  })();

  // 間隔待ち中に cancel
  (function () {
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    var handle = LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    resolveFetchOldest({ ok: false, error: 'busy' });
    check(doneCalls.length === 0, 'T8-7 retry 待ち中は done なし');
    check(timers.count() === 1, 'T8-8 間隔待ちタイマーあり');
    handle.cancel();
    check(doneCalls.length === 1 && doneCalls[0].reason === 'cancelled', 'T8-9 done(cancelled)');
    check(timers.count() === 0, 'T8-10 タイマーは0');
    timers.advance(C.API_RETRY_INTERVAL_SEC * 1000);
    check(fetchCallCount === 1, 'T8-11 追加のfetchなし');
  })();

  // done 後の cancel は no-op
  (function () {
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    var handle = LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    resolveFetchOldest({ ok: true, name: 'a' });
    check(doneCalls.length === 1, 'T8-12 正常完了');
    handle.cancel();
    check(doneCalls.length === 1, 'T8-13 done 後の cancel は no-op');
  })();
});

countGroup('T9 打ち切った試行の遅い応答を無視', function () {
  var timers = makeFakeTimers();
  var fetchFn = makeFakeFetch();

  var doneCalls = [];
  fetchEntries = [];
  fetchCallCount = 0;
  timers.setTime(250000);
  LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
    fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
  });
  check(fetchCallCount === 1, 'T9-1 fetch 1回目');

  // 10秒で打ち切り → リトライタイマー(2秒) → 2秒進めて2回目fetch
  timers.advance(10000);
  timers.advance(2000);
  check(fetchCallCount === 2, 'T9-2 打ち切り後、再試行のfetch');
  check(doneCalls.length === 0, 'T9-3 打ち切り直後は done なし');

  // 1回目の遅い応答 → 無視される
  resolveFetchByIndex(0, { ok: true, name: 'a' });
  check(doneCalls.length === 0, 'T9-4 1回目の遅い応答は無視');

  // 2回目の打ち切り → リトライタイマー(2秒) → 2秒進めて3回目fetch
  timers.advance(10000);
  timers.advance(2000);
  check(fetchCallCount === 3, 'T9-5 2回目の打ち切り');
  resolveFetchByIndex(1, { ok: true, name: 'a' });
  check(doneCalls.length === 0, 'T9-6 2回目の遅い応答も無視');

  resolveFetchOldest({ ok: true, name: 'a' });
  check(doneCalls.length === 1 && doneCalls[0].ok === true, 'T9-7 3回目で成功');
});

countGroup('T10 再試行の本文が同一 / params 書き換え無効', function () {
  var timers = makeFakeTimers();
  var fetchFn = makeFakeFetch();

  var params = { name: 'alice', password: 'pass' };
  var doneCalls = [];
  fetchEntries = [];
  fetchCallCount = 0;
  LTS.api.call('login', params, function (r) { doneCalls.push(r); }, {
    fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
  });
  var body1 = getFetchBodies()[0];
  resolveFetchOldest({ ok: false, error: 'busy' });
  // params の書き換えは、再試行のタイマーを進める前に行う
  params.name = 'changed';
  params.extra = 'should-not-appear';
  timers.advance(C.API_RETRY_INTERVAL_SEC * 1000);
  var body2 = getFetchBodies()[1];
  check(fetchCallCount === 2, 'T10-1b fetch は2回');
  check(body1 === body2, 'T10-1 再試行の本文は同一(添字 0 と 1 を比較)');

  resolveFetchOldest({ ok: true, name: 'alice' });
  var parsed = JSON.parse(getFetchBodies()[getFetchBodies().length - 1]);
  check(parsed.name === 'alice', 'T10-2 params 書き換え後も本文は元の値');
  check(parsed.extra === undefined, 'T10-3 後から追加したプロパティは含まれない');
});

countGroup('T11 doneの例外 / fetchなし / JSON不可', function () {
  var timers = makeFakeTimers();
  var fetchFn = makeFakeFetch();

  // done の例外は握りつぶす
  (function () {
    var threw = false;
    fetchEntries = [];
    fetchCallCount = 0;
    LTS.api.call('login', { name: 'a', password: 'p' }, function (r) {
      throw new Error('done threw');
    }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    try {
      resolveFetchOldest({ ok: true, name: 'a' });
    } catch (e) {
      threw = true;
    }
    check(threw === false, 'T11-1 done の例外は外に漏れない');
  })();

  // fetch がない環境 → unavailable (グローバル fetch を一時削除)
  (function () {
    var doneCalls = [];
    var origFetch = globalThis.fetch;
    delete globalThis.fetch;
    try {
      LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
        setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
      });
    } finally {
      globalThis.fetch = origFetch;
    }
    check(doneCalls.length === 1 && doneCalls[0].reason === 'unavailable', 'T11-2 fetch なしは unavailable');
  })();

  // setTimeout がない環境 → unavailable (グローバル setTimeout を一時削除)
  (function () {
    var doneCalls = [];
    var origSt = globalThis.setTimeout;
    var origCt = globalThis.clearTimeout;
    delete globalThis.setTimeout;
    delete globalThis.clearTimeout;
    try {
      LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
        fetch: fetchFn, now: timers.now
      });
    } finally {
      globalThis.setTimeout = origSt;
      globalThis.clearTimeout = origCt;
    }
    check(doneCalls.length === 1 && doneCalls[0].reason === 'unavailable', 'T11-3 setTimeout なしは unavailable');
  })();

  // JSON にできない params (circular reference) → rejected / bad_request
  (function () {
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    var circular = { name: 'a' };
    circular.self = circular;
    LTS.api.call('login', circular, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    check(doneCalls.length === 1 && doneCalls[0].reason === 'rejected', 'T11-4 JSON不可は rejected');
    check(doneCalls[0].error === 'bad_request', 'T11-5 error === bad_request');
    check(fetchCallCount === 0, 'T11-6 送信は行われない');
  })();
});

countGroup('T12 並行する2つの call は独立', function () {
  var timers = makeFakeTimers();
  var fetchFn = makeFakeFetch();

  var doneCalls1 = [];
  var doneCalls2 = [];
  fetchEntries = [];
  fetchCallCount = 0;

  var h1 = LTS.api.call('login', { name: 'alice', password: 'p' }, function (r) { doneCalls1.push(r); }, {
    fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
  });
  var h2 = LTS.api.call('stats', { names: ['alice'] }, function (r) { doneCalls2.push(r); }, {
    fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
  });

  check(fetchCallCount === 2, 'T12-1 2つの fetch が呼ばれる');
  var urls = getFetchUrls();
  check(urls[0] === C.GAS_URL && urls[1] === C.GAS_URL, 'T12-2 両方とも GAS_URL');
  var bodies = getFetchBodies();
  var p1 = JSON.parse(bodies[0]);
  var p2 = JSON.parse(bodies[1]);
  check(p1.action === 'login', 'T12-3 call1 は login');
  check(p2.action === 'stats', 'T12-4 call2 は stats');

  h1.cancel();
  check(doneCalls1.length === 1 && doneCalls1[0].reason === 'cancelled', 'T12-5 call1 は cancelled');
  check(doneCalls2.length === 0, 'T12-6 call2 はまだ done なし');

  resolveFetchByIndex(1, { ok: true, users: [] });
  check(doneCalls2.length === 1 && doneCalls2[0].ok === true, 'T12-7 call2 は成功');

  resolveFetchByIndex(0, { ok: true, name: 'alice' });
  check(doneCalls1.length === 1, 'T12-8 call1 の遅い応答は無視');
  check(timers.count() === 0, 'T12-9 タイマーは0');
});

countGroup('T13 追加: json未完了・全終了パスのタイマー・signal.aborted', function () {

  // res は届くが json() が終わらない: 10秒で打ち切り→再試行→全部そうなら30秒で unavailable
  (function () {
    var timers = makeFakeTimers();
    var fetchFn = makeFakeFetch();
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    timers.setTime(250000);
    LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    var entry = fetchEntries[0];
    entry.ok = true;
    entry.settled = true;
    if (entry.onFulfilled) entry.onFulfilled({ ok: true, json: function () { return { then: function () {} }; } });

    var steps = timers.runUntilIdle(100);
    check(fetchCallCount === 3, 'T13-1 fetch は3回 (打ち切り×3) (実際=' + fetchCallCount + '回)');
    check(doneCalls.length === 1, 'T13-2 done が呼ばれる');
    check(doneCalls[0].ok === false && doneCalls[0].reason === 'unavailable', 'T13-3 reason === unavailable');
    check(timers.now() - 250000 === 30000, 'T13-4 30000ms で unavailable');
    check(timers.count() === 0, 'T13-5 タイマーは0');
  })();

  // 成功・rejected・unavailable・cancel のすべての終了後にタイマーが0
  (function () {
    // 成功
    var timers = makeFakeTimers();
    var fetchFn = makeFakeFetch();
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    resolveFetchOldest({ ok: true, name: 'a' });
    check(doneCalls.length === 1 && doneCalls[0].ok === true, 'T13-6 成功');
    check(timers.count() === 0, 'T13-7 成功後はタイマー0');

    // rejected
    doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    resolveFetchOldest({ ok: false, error: 'auth_failed' });
    check(doneCalls.length === 1 && doneCalls[0].reason === 'rejected', 'T13-8 rejected');
    check(timers.count() === 0, 'T13-9 rejected後はタイマー0');

    // unavailable (all fail)
    doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    timers.setTime(250000);
    LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    for (var i = 0; i < 15; i++) {
      resolveFetchOldest({ ok: false, status: 500 });
      if (i < 14) timers.advance(C.API_RETRY_INTERVAL_SEC * 1000);
    }
    check(doneCalls.length === 1 && doneCalls[0].reason === 'unavailable', 'T13-10 unavailable');
    check(timers.count() === 0, 'T13-11 unavailable後はタイマー0');

    // cancel
    doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    var handle = LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    handle.cancel();
    check(doneCalls.length === 1 && doneCalls[0].reason === 'cancelled', 'T13-12 cancel');
    check(timers.count() === 0, 'T13-13 cancel後はタイマー0');
  })();

  // fetch の reject と json の reject を含む経路でもタイマー0
  (function () {
    // fetch reject → retry → 成功 → タイマー0
    var timers = makeFakeTimers();
    var fetchFn = makeFakeFetch();
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    rejectFetchOldest();
    timers.advance(C.API_RETRY_INTERVAL_SEC * 1000);
    resolveFetchOldest({ ok: true, name: 'a' });
    check(doneCalls.length === 1 && doneCalls[0].ok === true, 'T13-14 fetch reject→成功');
    check(timers.count() === 0, 'T13-15 fetch reject経路後はタイマー0');

    // json reject → retry → 成功 → タイマー0
    doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    var entry = fetchEntries[0];
    entry.ok = true;
    entry.settled = true;
    if (entry.onFulfilled) entry.onFulfilled({ ok: true, json: function () { var p2 = { then: function (cb, eb) { eb(new Error('json fail')); } }; return p2; } });
    timers.advance(C.API_RETRY_INTERVAL_SEC * 1000);
    resolveFetchOldest({ ok: true, name: 'a' });
    check(doneCalls.length === 1 && doneCalls[0].ok === true, 'T13-16 json reject→成功');
    check(timers.count() === 0, 'T13-17 json reject経路後はタイマー0');
  })();

  // 打ち切りと cancel で init.signal.aborted が true になる
  (function () {
    // 打ち切り
    var timers = makeFakeTimers();
    var fetchFn = makeFakeFetch();
    var doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    timers.setTime(250000);
    LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    check(fetchEntries[0].init.signal.aborted === false, 'T13-18 初期は aborted=false');
    timers.advance(C.API_ATTEMPT_TIMEOUT_SEC * 1000);
    check(fetchEntries[0].init.signal.aborted === true, 'T13-19 打ち切りで aborted=true');
    check(timers.count() === 1, 'T13-20 再試行タイマーあり');
    timers.advance(C.API_RETRY_INTERVAL_SEC * 1000);
    resolveFetchByIndex(1, { ok: true, name: 'a' });
    check(doneCalls.length === 1 && doneCalls[0].ok === true, 'T13-21 再試行後に成功');

    // cancel
    doneCalls = [];
    fetchEntries = [];
    fetchCallCount = 0;
    var handle = LTS.api.call('login', { name: 'a', password: 'p' }, function (r) { doneCalls.push(r); }, {
      fetch: fetchFn, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now: timers.now
    });
    check(fetchEntries[0].init.signal.aborted === false, 'T13-22 初期は aborted=false(cancelテスト)');
    handle.cancel();
    check(fetchEntries[0].init.signal.aborted === true, 'T13-23 cancel で aborted=true');
    check(doneCalls.length === 1 && doneCalls[0].reason === 'cancelled', 'T13-24 done(cancelled)');
    check(timers.count() === 0, 'T13-25 cancel後はタイマー0');
  })();

});

console.log('検証項目数=' + checked + ' 違反=' + violations);