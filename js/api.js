"use strict";
/* ============================================================
 * api.ts - 段階7-B2: GAS(users.gs) API を呼ぶ共通層
 * LTS.api を公開する。LTS.config のみに依存する。
 * どこからも呼ばない(未使用・挙動不変)。
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.api = (function () {
    'use strict';
    var C = LTS.config;
    // 送信先と共有キー（config から取得。テストでは config の差し替えは想定しない）
    var GAS_URL = C.GAS_URL;
    var SHARED_KEY = C.GAS_SHARED_KEY;
    return {
        call: function (action, params, done, opts) {
            opts = opts || {};
            var fetchFn = opts.fetch || (typeof fetch !== 'undefined' ? fetch : null);
            var setTimeoutFn = opts.setTimeout || (typeof setTimeout !== 'undefined' ? setTimeout : null);
            var clearTimeoutFn = opts.clearTimeout || (typeof clearTimeout !== 'undefined' ? clearTimeout : null);
            var nowFn = opts.now || (function () { return Date.now(); });
            if (!fetchFn || !setTimeoutFn || !clearTimeoutFn) {
                try {
                    done({ ok: false, reason: 'unavailable' });
                }
                catch (e) { }
                return { cancel: function () { } };
            }
            var TOTAL_MS = C.API_TOTAL_TIMEOUT_SEC * 1000;
            var ATTEMPT_MS = C.API_ATTEMPT_TIMEOUT_SEC * 1000;
            var INTERVAL_MS = C.API_RETRY_INTERVAL_SEC * 1000;
            var IS_ADD_RESULT = (action === 'addResult');
            var MAX_ATTEMPTS = 1 + C.API_ADD_RESULT_MAX_RETRIES;
            var body;
            try {
                var merged = {};
                if (params && typeof params === 'object' && !Array.isArray(params)) {
                    for (var k in params) {
                        if (Object.prototype.hasOwnProperty.call(params, k)) {
                            merged[k] = params[k];
                        }
                    }
                }
                // key と action は常にこちらの値を優先（params で上書きされない）
                merged.key = SHARED_KEY;
                merged.action = action;
                body = JSON.stringify(merged);
            }
            catch (e) {
                try {
                    done({ ok: false, reason: 'rejected', error: 'bad_request' });
                }
                catch (ee) { }
                return { cancel: function () { } };
            }
            var doneCalled = false;
            var canceled = false;
            var timerId = null;
            var fetchTimerId = null; // 現在の試行のフェッチ打ち切りタイマー（callDone からクリアするため call スコープ）
            var abortController = null;
            var attemptCount = 0;
            var startTime = nowFn();
            function callDone(result) {
                if (doneCalled)
                    return;
                doneCalled = true;
                if (timerId !== null) {
                    clearTimeoutFn(timerId);
                    timerId = null;
                }
                if (fetchTimerId !== null) {
                    clearTimeoutFn(fetchTimerId);
                    fetchTimerId = null;
                }
                if (abortController) {
                    try {
                        abortController.abort();
                    }
                    catch (e) { }
                    abortController = null;
                }
                try {
                    done(result);
                }
                catch (e) { }
            }
            function cancel() {
                if (doneCalled)
                    return;
                canceled = true;
                callDone({ ok: false, reason: 'cancelled' });
            }
            function classifyResponse(json) {
                if (json === null || json === undefined || typeof json !== 'object') {
                    return { kind: 'retry' };
                }
                if (json.ok === true) {
                    return { kind: 'success' };
                }
                if (json.ok === false && typeof json.error === 'string') {
                    if (json.error === 'busy' || json.error === 'server_error') {
                        return { kind: 'retry' };
                    }
                    return { kind: 'rejected', error: json.error };
                }
                return { kind: 'retry' };
            }
            function onResponse(json) {
                if (doneCalled || canceled)
                    return;
                var result = classifyResponse(json);
                if (result.kind === 'success') {
                    callDone({ ok: true, data: json });
                    return;
                }
                if (result.kind === 'rejected') {
                    // delete の特例: not_found は初回なら rejected で終了（再試行なし）、2回目以降なら成功
                    if (action === 'delete' && result.error === 'not_found') {
                        if (attemptCount >= 2) {
                            callDone({ ok: true, data: { ok: true } });
                            return;
                        }
                        // 初回は not_found で rejected で終了（再試行しない）
                        callDone({ ok: false, reason: 'rejected', error: 'not_found' });
                        return;
                    }
                    callDone({ ok: false, reason: 'rejected', error: result.error });
                    return;
                }
                scheduleRetry();
            }
            // 打ち切りタイマーを消す共通処理
            function clearFetchTimer() {
                if (fetchTimerId !== null) {
                    clearTimeoutFn(fetchTimerId);
                    fetchTimerId = null;
                }
            }
            function onFetchFailure() {
                if (doneCalled || canceled)
                    return;
                clearFetchTimer();
                scheduleRetry();
            }
            function scheduleRetry() {
                if (doneCalled || canceled)
                    return;
                if (!IS_ADD_RESULT) {
                    var now = nowFn();
                    var elapsed = now - startTime;
                    if (elapsed + INTERVAL_MS >= TOTAL_MS) {
                        callDone({ ok: false, reason: 'unavailable' });
                        return;
                    }
                }
                else {
                    if (attemptCount >= MAX_ATTEMPTS) {
                        callDone({ ok: false, reason: 'unavailable' });
                        return;
                    }
                }
                timerId = setTimeoutFn(function () {
                    if (doneCalled || canceled)
                        return;
                    timerId = null;
                    doAttempt();
                }, INTERVAL_MS);
            }
            function doAttempt() {
                if (doneCalled || canceled)
                    return;
                attemptCount++;
                if (typeof AbortController !== 'undefined') {
                    abortController = new AbortController();
                }
                var now = nowFn();
                var attemptTimeoutMs;
                if (!IS_ADD_RESULT) {
                    var remaining = TOTAL_MS - (now - startTime);
                    if (remaining <= 0) {
                        callDone({ ok: false, reason: 'unavailable' });
                        return;
                    }
                    attemptTimeoutMs = remaining < ATTEMPT_MS ? remaining : ATTEMPT_MS;
                }
                else {
                    attemptTimeoutMs = ATTEMPT_MS;
                }
                var settled = false;
                var init = {
                    method: 'POST',
                    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                    body: body
                };
                if (abortController) {
                    init.signal = abortController.signal;
                }
                try {
                    var promise = fetchFn(GAS_URL, init);
                    fetchTimerId = setTimeoutFn(function () {
                        if (settled || doneCalled || canceled)
                            return;
                        settled = true;
                        if (abortController) {
                            try {
                                abortController.abort();
                            }
                            catch (e) { }
                            abortController = null;
                        }
                        onFetchFailure();
                    }, attemptTimeoutMs);
                    promise.then(function (res) {
                        if (settled || doneCalled || canceled)
                            return;
                        // 打ち切りタイマーは res.json() の完了まで消さない
                        if (!res || !res.ok) {
                            settled = true;
                            clearFetchTimer();
                            onFetchFailure();
                            return;
                        }
                        res.json().then(function (json) {
                            if (settled || doneCalled || canceled)
                                return;
                            settled = true;
                            clearFetchTimer();
                            onResponse(json);
                        }, function () {
                            if (settled || doneCalled || canceled)
                                return;
                            settled = true;
                            clearFetchTimer();
                            onFetchFailure();
                        });
                    }, function () {
                        if (settled || doneCalled || canceled)
                            return;
                        settled = true;
                        clearFetchTimer();
                        onFetchFailure();
                    });
                }
                catch (e) {
                    if (settled || doneCalled || canceled)
                        return;
                    settled = true;
                    clearFetchTimer();
                    onFetchFailure();
                }
            }
            doAttempt();
            return { cancel: cancel };
        }
    };
})();
//# sourceMappingURL=api.js.map