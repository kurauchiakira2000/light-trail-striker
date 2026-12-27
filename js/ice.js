"use strict";
/* ============================================================
 * ice.ts - 段階7-3b: GAS から ICE / TURN 認証情報を取得するモジュール
 * LTS.ice を公開する。LTS.config のみに依存する。
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.ice = (function () {
    'use strict';
    var C = LTS.config;
    var STUN_ENTRY = { urls: C.STUN_URL, username: '', credential: '' };
    // 内部状態
    // 'idle' = 未取得 / 'loading' = 取得中 / 'ok' = 取得成功 / 'fail' = 取得失敗
    var state = 'idle';
    var servers = null;
    var generation = 0; // load の世代番号。古い呼び出しの応答で上書きされないようにする。
    // 現在進行中の load のキャンセル用。新しい load が始まると、古いものの done を null で1回だけ呼ぶ。
    var currentDone = null;
    var currentCalled = false; // 現在の load の done が呼ばれたか
    var currentTimerId = null; // 現在の load のタイマー ID
    function isTurnUrl(u) {
        return u.indexOf('turn:') === 0 || u.indexOf('turns:') === 0;
    }
    // 応答 JSON を IceServer[] に絞り込む。不正なら null。
    function filterServers(raw) {
        if (raw === null || raw === undefined)
            return null;
        if (raw.ok !== true)
            return null;
        if (!Array.isArray(raw.iceServers))
            return null;
        var out = [];
        for (var i = 0; i < raw.iceServers.length && out.length < 10; i++) {
            var s = raw.iceServers[i];
            if (s === null || s === undefined || typeof s !== 'object')
                continue;
            var urls = s.urls;
            var urlList = [];
            if (typeof urls === 'string') {
                urlList = [urls];
            }
            else if (Array.isArray(urls)) {
                for (var k = 0; k < urls.length; k++) {
                    if (typeof urls[k] === 'string')
                        urlList.push(urls[k]);
                }
            }
            else {
                continue;
            }
            var hasTurn = false;
            for (var j = 0; j < urlList.length; j++) {
                if (isTurnUrl(urlList[j])) {
                    hasTurn = true;
                    break;
                }
            }
            if (!hasTurn)
                continue;
            var username = s.username;
            var credential = s.credential;
            if (typeof username !== 'string' || username === '')
                continue;
            if (typeof credential !== 'string' || credential === '')
                continue;
            // 余分なプロパティはコピーしない（urls / username / credential のみ）
            out.push({ urls: urlList, username: username, credential: credential });
        }
        return out;
    }
    // STUN 1 件 + TURN リストを毎回新しいコピーで返す。
    function copyServers(list) {
        var base = [{ urls: C.STUN_URL, username: '', credential: '' }];
        if (list) {
            for (var i = 0; i < list.length; i++) {
                var s = list[i];
                base.push({ urls: s.urls.slice(), username: s.username, credential: s.credential });
            }
        }
        return base;
    }
    return {
        // GAS_URL + '?key=' + 共有キー + '&action=ice' を GET で取得する。
        // done は成功・失敗・タイムアウトのどれでも必ず1回だけ呼ばれる。
        // done の例外は握りつぶす。load は例外を投げない。
        load: function (done, opts) {
            opts = opts || {};
            var fetchFn = opts.fetch || (typeof fetch !== 'undefined' ? fetch : null);
            var setTimeoutFn = opts.setTimeout || (typeof setTimeout !== 'undefined' ? setTimeout : null);
            var clearTimeoutFn = opts.clearTimeout || (typeof clearTimeout !== 'undefined' ? clearTimeout : null);
            // 環境に fetch / setTimeout / clearTimeout が無い場合は失敗として扱う
            if (!fetchFn || !setTimeoutFn || !clearTimeoutFn) {
                try {
                    done(null);
                }
                catch (e) { }
                return;
            }
            // 段階7-3c: 先行する load があれば、その done を null で1回だけ呼ぶ。
            // state と servers は古い呼び出しで変更しない（finish の gen ガードで保護）。
            if (currentDone !== null && !currentCalled) {
                currentCalled = true;
                if (currentTimerId !== null) {
                    clearTimeoutFn(currentTimerId);
                    currentTimerId = null;
                }
                try {
                    currentDone(null);
                }
                catch (e) { }
            }
            currentDone = null;
            currentCalled = false;
            currentTimerId = null;
            // 開始時に loading に移行し、servers は null にする（取得中は STUN のみ）
            state = 'loading';
            servers = null;
            var gen = ++generation;
            var timerId = null;
            var called = false;
            currentDone = done;
            function finish(serversResult) {
                if (called)
                    return;
                called = true;
                if (gen !== generation)
                    return; // 古い呼び出し：state/servers/currentDone を変更しない
                currentCalled = true;
                currentDone = null;
                currentTimerId = null;
                if (timerId !== null) {
                    clearTimeoutFn(timerId);
                    timerId = null;
                }
                try {
                    done(serversResult);
                }
                catch (e) {
                    // done の例外は握りつぶす
                }
            }
            // タイムアウト
            var timeoutMs = (C && typeof C.ICE_FETCH_TIMEOUT_SEC === 'number' ? C.ICE_FETCH_TIMEOUT_SEC : 5) * 1000;
            timerId = setTimeoutFn(function () {
                if (called)
                    return;
                if (gen !== generation)
                    return; // 古い呼び出しのタイマーは state/servers を変更しない
                state = 'fail';
                servers = null;
                finish(null);
            }, timeoutMs);
            currentTimerId = timerId;
            var url = C.GAS_URL + '?key=' + C.GAS_SHARED_KEY + '&action=ice';
            try {
                fetchFn(url, { method: 'GET' }).then(function (res) {
                    if (called)
                        return;
                    if (gen !== generation)
                        return;
                    if (!res.ok) {
                        state = 'fail';
                        servers = null;
                        finish(null);
                        return;
                    }
                    res.json().then(function (json) {
                        if (called)
                            return;
                        if (gen !== generation)
                            return;
                        var filtered = filterServers(json);
                        if (filtered === null) {
                            state = 'fail';
                            servers = null;
                            finish(null);
                        }
                        else {
                            state = 'ok';
                            servers = filtered;
                            finish(filtered);
                        }
                    }, function () {
                        if (called)
                            return;
                        if (gen !== generation)
                            return;
                        state = 'fail';
                        servers = null;
                        finish(null);
                    });
                }, function () {
                    if (called)
                        return;
                    if (gen !== generation)
                        return;
                    state = 'fail';
                    servers = null;
                    finish(null);
                });
            }
            catch (e) {
                if (called)
                    return;
                if (gen !== generation)
                    return;
                state = 'fail';
                servers = null;
                finish(null);
            }
        },
        // 直近の load 結果（成功時のみ）を STUN_URL 1件 + TURN サーバーとして返す。毎回新しいコピー。
        // 未取得／取得中／失敗時は STUN のみ。前回の成功分は使い回さない。
        servers: function () {
            if (state === 'ok' && servers) {
                return copyServers(servers);
            }
            return copyServers(null);
        },
        // URL のクエリに relay=1 がある場合だけ true。省略時は location.search を使い、
        // location が無い環境では false。
        forceRelay: function (search) {
            var s;
            if (search !== undefined) {
                s = search;
            }
            else if (typeof location !== 'undefined' && location && typeof location.search === 'string') {
                s = location.search;
            }
            else {
                return false;
            }
            var q = s;
            if (q.indexOf('?') === 0)
                q = q.slice(1);
            var params = q.split('&');
            for (var i = 0; i < params.length; i++) {
                var p = params[i];
                var eq = p.indexOf('=');
                var key = eq >= 0 ? p.slice(0, eq) : p;
                var val = eq >= 0 ? p.slice(eq + 1) : '';
                if (key === 'relay' && val === '1')
                    return true;
            }
            return false;
        }
    };
})();
//# sourceMappingURL=ice.js.map