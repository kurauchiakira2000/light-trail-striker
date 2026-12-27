"use strict";
/* ============================================================
 * peerlink.ts - PeerJS を使ったシグナリング・データチャネルの薄いラッパ（段階5-10a）
 * PeerLinkConn / PeerLinkHost（src/lts.d.ts）を実装し、LTS.peerlink を公開する。
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.peerlink = (function () {
    'use strict';
    // PeerJS のコンストラクタを解決する。opts.Peer → window.Peer → window.peerjs.Peer の順。
    // PeerJS の型定義は持たないため any（外部ライブラリ）。
    function findPeerCtor(peerCtor) {
        if (peerCtor) {
            return peerCtor;
        }
        if (typeof window !== 'undefined' && window.Peer) {
            return window.Peer;
        }
        if (typeof window !== 'undefined' && window.peerjs && window.peerjs.Peer) {
            return window.peerjs.Peer;
        }
        throw new Error('peerlink: PeerJS が読み込まれていない');
    }
    // Peer() に渡すオプションを作る。peerOptions からシグナリングサーバー設定のみコピーし、
    // config.iceServers は LTS.ice.servers() から取得する（LTS.ice が無い場合は STUN のみ）。
    // LTS.ice.forceRelay() が true のとき iceTransportPolicy='relay' を付ける。
    function makePeerOptions(opts) {
        var po = { debug: 0 };
        var C = LTS.config;
        if (LTS.ice) {
            po.config = { iceServers: LTS.ice.servers() };
            if (LTS.ice.forceRelay()) {
                po.config.iceTransportPolicy = 'relay';
            }
        }
        else {
            po.config = { iceServers: [{ urls: C.STUN_URL }] };
        }
        if (opts && opts.peerOptions) {
            var o = opts.peerOptions;
            // PeerJS はオプションを既定値にスプレッドで重ねるため、undefined を渡すと既定値が消える。
            // 値が undefined ではないものだけコピーし、未指定の既定値は PeerJS 側に残す。
            if (o.host !== undefined) {
                po.host = o.host;
            }
            if (o.port !== undefined) {
                po.port = o.port;
            }
            if (o.path !== undefined) {
                po.path = o.path;
            }
            if (o.secure !== undefined) {
                po.secure = o.secure;
            }
            if (o.key !== undefined) {
                po.key = o.key;
            }
        }
        return po;
    }
    // 段階7-1a: ICE stats レポートから経路種別と RTT を解析する純関数。
    // reports: RTCStatsReport を配列にしたもの（テストではプレーンオブジェクトの配列）。
    // 選択中の candidate-pair の local/remote candidateType から direct/relay を判定し、
    // currentRoundTripTime(秒) を ms に四捨五入する。例外は投げない。
    function parseRoute(reports) {
        'use strict';
        if (!Array.isArray(reports)) {
            return { route: null, rttMs: null };
        }
        var pair = null;
        var transportReport = null;
        var i = 0;
        while (i < reports.length) {
            var r = reports[i];
            if (r && r.type === 'transport') {
                transportReport = r;
                break;
            }
            i++;
        }
        function findReport(id) {
            var j = 0;
            if (id == null) {
                return null;
            }
            while (j < reports.length) {
                var r2 = reports[j];
                if (r2 && r2.id === id) {
                    return r2;
                }
                j++;
            }
            return null;
        }
        if (transportReport && transportReport.selectedCandidatePairId != null) {
            pair = findReport(transportReport.selectedCandidatePairId);
        }
        if (!pair) {
            // フォールバック: selected===true または nominated===true かつ state==='succeeded'
            var k = 0;
            while (k < reports.length) {
                var r = reports[k];
                if (r && r.type === 'candidate-pair') {
                    if (r.selected === true || (r.nominated === true && r.state === 'succeeded')) {
                        pair = r;
                        break;
                    }
                }
                k++;
            }
        }
        if (!pair) {
            return { route: null, rttMs: null };
        }
        var local = findReport(pair.localCandidateId);
        var remote = findReport(pair.remoteCandidateId);
        var lt = local ? local.candidateType : null;
        var rt = remote ? remote.candidateType : null;
        var route = null;
        if (lt === 'relay' || rt === 'relay') {
            route = 'relay';
        }
        else if ((lt === 'host' || lt === 'srflx' || lt === 'prflx') &&
            (rt === 'host' || rt === 'srflx' || rt === 'prflx')) {
            route = 'direct';
        }
        else {
            route = null;
        }
        var rttMs = null;
        var rtt = pair.currentRoundTripTime;
        if (typeof rtt === 'number' && isFinite(rtt) && rtt >= 0) {
            rttMs = Math.round(rtt * 1000);
        }
        return { route: route, rttMs: rttMs };
    }
    // PeerJS のデータチャネル（dc）を PeerLinkConn にラップする。
    function wrapConn(dc) {
        var dataCb = null;
        var closeCb = null;
        var closed = false;
        if (dc) {
            dc.on('data', function (data) {
                if (closed) {
                    return;
                }
                if (!dataCb) {
                    return;
                }
                try {
                    dataCb(data);
                }
                catch (e) {
                    // コールバックの例外は握りつぶす
                }
            });
            dc.on('close', function () {
                if (closed) {
                    return;
                }
                closed = true;
                if (closeCb) {
                    try {
                        closeCb();
                    }
                    catch (e) { }
                }
            });
            dc.on('error', function () {
                if (closed) {
                    return;
                }
                closed = true;
                if (closeCb) {
                    try {
                        closeCb();
                    }
                    catch (e) { }
                }
            });
        }
        var conn = {
            onData: function (cb) {
                dataCb = cb;
            },
            onClose: function (cb) {
                closeCb = cb;
            },
            send: function (data) {
                if (closed || !dc || !dc.open) {
                    throw new Error('peerlink: 接続が閉じている');
                }
                dc.send(data);
            },
            close: function () {
                if (closed || !dc) {
                    return;
                }
                dc.close();
            },
            // 段階7-1a: 経路・RTT 取得（未使用・挙動不変。後段で wiring する）
            getRoute: function (cb) {
                'use strict';
                var called = false;
                function finish(info) {
                    if (called) {
                        return;
                    }
                    called = true;
                    try {
                        cb(info);
                    }
                    catch (e) { /* cb の例外は握りつぶす（2回目を呼ばない） */ }
                }
                if (closed || !dc || !dc.peerConnection || typeof dc.peerConnection.getStats !== 'function') {
                    finish({ route: null, rttMs: null });
                    return;
                }
                try {
                    dc.peerConnection.getStats().then(function (reports) {
                        if (closed) {
                            finish({ route: null, rttMs: null });
                            return;
                        }
                        try {
                            var arr = [];
                            reports.forEach(function (r) { arr.push(r); });
                            finish(parseRoute(arr));
                        }
                        catch (e) {
                            finish({ route: null, rttMs: null });
                        }
                    }, function () {
                        if (closed) {
                            finish({ route: null, rttMs: null });
                            return;
                        }
                        finish({ route: null, rttMs: null });
                    });
                }
                catch (e) {
                    finish({ route: null, rttMs: null });
                }
            }
        };
        return conn;
    }
    // ホスト側：シグナリングサーバーに登録し、着信データチャネルを待つ。
    function createHost(opts) {
        opts = opts || {};
        var P = findPeerCtor(opts && opts.Peer);
        var po = makePeerOptions(opts);
        var peer = opts.id !== undefined ? new P(opts.id, po) : new P(po);
        var myId = null;
        var destroyed = false;
        var connCb = null;
        peer.on('open', function (id) {
            myId = id;
            if (opts.onOpen) {
                try {
                    opts.onOpen(id);
                }
                catch (e) { }
            }
        });
        peer.on('connection', function (dc) {
            var w = wrapConn(dc);
            var notifyOpened = function () {
                if (destroyed) {
                    return;
                }
                if (connCb) {
                    try {
                        connCb(w);
                    }
                    catch (e) { }
                }
                else {
                    try {
                        w.close();
                    }
                    catch (e) { }
                }
            };
            if (dc.open) {
                notifyOpened();
            }
            else {
                dc.on('open', function () {
                    if (destroyed) {
                        return;
                    }
                    notifyOpened();
                });
            }
        });
        peer.on('error', function (e) {
            if (destroyed) {
                return;
            }
            if (opts.onError) {
                try {
                    opts.onError({ type: e.type || 'unknown', message: String(e.message || e) });
                }
                catch (ee) { }
            }
        });
        peer.on('disconnected', function () {
            if (destroyed) {
                return;
            }
            if (opts.onError) {
                try {
                    opts.onError({ type: 'disconnected', message: 'シグナリングサーバーとの接続が切れた' });
                }
                catch (ee) { }
            }
        });
        var host = {
            onConnection: function (cb) {
                connCb = cb;
            },
            close: function () {
                destroyHandle();
            }
        };
        function destroyHandle() {
            if (destroyed) {
                return;
            }
            destroyed = true;
            try {
                peer.destroy();
            }
            catch (e) { }
        }
        // シグナリング切断後に、同じ ID での再登録を試みる（PeerJS 1.5.5 の挙動、lib/peerjs.min.js より根拠）:
        // 成功時は同じ ID で 'open' が再発火し、失敗時は 'error' のあと必ず 'disconnected' が発火する。
        // destroyed なら false。それ以外は peer.reconnect() を試行し、例外なら false を返す（例外は投げない）。
        function reconnect() {
            if (destroyed) {
                return false;
            }
            try {
                peer.reconnect();
                return true;
            }
            catch (e) {
                return false;
            }
        }
        return {
            host: host,
            id: function () { return myId; },
            destroy: destroyHandle,
            reconnect: reconnect
        };
    }
    // ゲスト側：ホストへデータチャネルを開く。
    function connect(opts) {
        opts = opts || {};
        var P = findPeerCtor(opts && opts.Peer);
        var po = makePeerOptions(opts);
        var peer = new P(po);
        var destroyed = false;
        var opened = false;
        var errored = false;
        var dc = null;
        peer.on('open', function () {
            if (destroyed) {
                return;
            }
            dc = peer.connect(opts.hostId, { serialization: 'json', reliable: true });
            var w = wrapConn(dc);
            dc.on('open', function () {
                if (destroyed) {
                    return;
                }
                if (opened) {
                    return;
                }
                opened = true;
                if (opts.onOpen) {
                    try {
                        opts.onOpen(w);
                    }
                    catch (e) { }
                }
            });
            // open 前の close/error は 'connect-failed' として onError に変換（1回だけ）。open 後は wrapConn の close コールバックで通知される。
            dc.on('close', function () {
                if (destroyed) {
                    return;
                }
                if (opened) {
                    return;
                }
                if (errored) {
                    return;
                }
                errored = true;
                if (opts.onError) {
                    try {
                        opts.onError({ type: 'connect-failed', message: '接続が開く前に閉じた' });
                    }
                    catch (e) { }
                }
            });
            dc.on('error', function () {
                if (destroyed) {
                    return;
                }
                if (opened) {
                    return;
                }
                if (errored) {
                    return;
                }
                errored = true;
                if (opts.onError) {
                    try {
                        opts.onError({ type: 'connect-failed', message: '接続が開く前に閉じた' });
                    }
                    catch (e) { }
                }
            });
        });
        peer.on('error', function (e) {
            if (destroyed) {
                return;
            }
            if (opts.onError) {
                try {
                    opts.onError({ type: e.type || 'unknown', message: String(e.message || e) });
                }
                catch (ee) { }
            }
        });
        peer.on('disconnected', function () {
            if (destroyed) {
                return;
            }
            if (opened) {
                return;
            }
            if (errored) {
                return;
            }
            if (opts.onError) {
                try {
                    opts.onError({ type: 'disconnected', message: 'シグナリングサーバーとの接続が切れた' });
                }
                catch (ee) { }
            }
        });
        function destroyHandle() {
            if (destroyed) {
                return;
            }
            destroyed = true;
            try {
                peer.destroy();
            }
            catch (e) { }
        }
        return { destroy: destroyHandle };
    }
    return {
        createHost: createHost,
        connect: connect,
        // 段階7-1a: 経路・RTT 解析（未使用・挙動不変）
        parseRoute: parseRoute
    };
})();
//# sourceMappingURL=peerlink.js.map