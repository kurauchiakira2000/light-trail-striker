"use strict";
/* ============================================================
 * peertransport.js - PeerLink 上の Transport 実装（段階5-6a）
 * PeerLinkConn / PeerLinkHost（PeerJS 非依存）をラップし、
 * HostTransport / ClientTransport を提供する。
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.peertransport = (function () {
    'use strict';
    var C = LTS.config;
    // ---- 統計の初期化（全項目0） ----
    function newStats() {
        return {
            sent: 0,
            received: 0,
            maxSentLen: 0,
            maxRecvLen: 0,
            badJson: 0,
            oversize: 0,
            sendErrors: 0,
            callbackErrors: 0,
            rejectedConn: 0
        };
    }
    // 統計のコピー（オブジェクトスプレッド禁止のため各項目を個別に代入）
    function statsCopy(stats) {
        var out;
        out = {
            sent: stats.sent,
            received: stats.received,
            maxSentLen: stats.maxSentLen,
            maxRecvLen: stats.maxRecvLen,
            badJson: stats.badJson,
            oversize: stats.oversize,
            sendErrors: stats.sendErrors,
            callbackErrors: stats.callbackErrors,
            rejectedConn: stats.rejectedConn
        };
        return out;
    }
    // ---- 受信データのパース ----
    // data が string でない / maxLen を超える / JSON.parse に失敗したら {ok:false}。
    // 成功したら {ok:true, msg}。
    function parseIncoming(data, maxLen, stats) {
        if (typeof data !== 'string') {
            stats.badJson++;
            return { ok: false };
        }
        if (data.length > maxLen) {
            stats.oversize++;
            return { ok: false };
        }
        stats.received++;
        if (data.length > stats.maxRecvLen) {
            stats.maxRecvLen = data.length;
        }
        try {
            return { ok: true, msg: JSON.parse(data) };
        }
        catch (e) {
            stats.badJson++;
            return { ok: false };
        }
    }
    // ---- 送信 ----
    // JSON.stringify の例外・undefined、conn.send の例外を捕捉して sendErrors を増やす。
    // 成功したら sent++ と maxSentLen を更新して true を返す。
    function safeSend(conn, msg, stats) {
        var s;
        try {
            s = JSON.stringify(msg);
        }
        catch (e) {
            stats.sendErrors++;
            return false;
        }
        if (s === undefined) {
            stats.sendErrors++;
            return false;
        }
        try {
            conn.send(s);
        }
        catch (e) {
            stats.sendErrors++;
            return false;
        }
        stats.sent++;
        if (s.length > stats.maxSentLen) {
            stats.maxSentLen = s.length;
        }
        return true;
    }
    // ---- ホスト側トランスポート ----
    function createHostTransport(opts) {
        var maxRecvLen = (opts.maxRecvLen !== undefined) ? opts.maxRecvLen : C.MAX_MSG_BYTES_UP;
        var nextPeerId = (opts.firstPeerId !== undefined) ? opts.firstPeerId : 1;
        var locked = false;
        var conns = {}; // 切断後は delete
        var order = []; // 昇順維持
        var closed = {}; // 切断通知済みフラグ
        var hostOnMessage = undefined;
        var hostOnPeerClose = undefined;
        var onOpenCb = undefined;
        var stats = newStats();
        // peerId の接続を解除し、onPeerClose を1回だけ呼ぶ。
        function handleClose(peerId) {
            if (!conns[peerId] || closed[peerId])
                return;
            closed[peerId] = true;
            delete conns[peerId];
            // order から除去（昇順はそのまま維持）
            for (var i = 0; i < order.length; i++) {
                if (order[i] === peerId) {
                    order.splice(i, 1);
                    break;
                }
            }
            if (hostOnPeerClose) {
                try {
                    hostOnPeerClose(peerId);
                }
                catch (e) {
                    stats.callbackErrors++;
                }
            }
        }
        opts.host.onConnection(function (conn) {
            if (locked) {
                stats.rejectedConn++;
                try {
                    conn.close();
                }
                catch (e) {
                }
                return;
            }
            var peerId = nextPeerId++;
            conns[peerId] = conn;
            // order へ昇順で挿入（nextPeerId は単調増加なので重複しない）
            var insertIdx = order.length;
            for (var i = 0; i < order.length; i++) {
                if (order[i] > peerId) {
                    insertIdx = i;
                    break;
                }
            }
            order.splice(insertIdx, 0, peerId);
            conn.onData(function (data) {
                if (!conns[peerId])
                    return; // 切断後は無視
                var r = parseIncoming(data, maxRecvLen, stats);
                if (!r.ok)
                    return;
                if (!hostOnMessage)
                    return; // 未設定なら捨てる
                try {
                    hostOnMessage(peerId, r.msg);
                }
                catch (e) {
                    stats.callbackErrors++;
                }
            });
            conn.onClose(function () {
                handleClose(peerId);
            });
            if (onOpenCb) {
                try {
                    onOpenCb(peerId);
                }
                catch (e) {
                    stats.callbackErrors++;
                }
            }
        });
        var transport = {
            send: function (peerId, msg) {
                var conn = conns[peerId];
                if (!conn)
                    return;
                safeSend(conn, msg, stats);
            },
            broadcast: function (msg) {
                for (var i = 0; i < order.length; i++) {
                    var conn = conns[order[i]];
                    if (!conn)
                        continue;
                    safeSend(conn, msg, stats);
                }
            },
            onMessage: function (cb) {
                hostOnMessage = cb;
            },
            onPeerClose: function (cb) {
                hostOnPeerClose = cb;
            },
            peers: function () {
                var copy = [];
                for (var i = 0; i < order.length; i++) {
                    copy.push(order[i]);
                }
                return copy;
            },
            closePeer: function (peerId) {
                var conn = conns[peerId];
                if (conn) {
                    try {
                        conn.close();
                    }
                    catch (e) {
                    }
                    handleClose(peerId); // handleClose 内で二重通知しない
                }
            },
            lock: function () {
                locked = true;
            },
            unlock: function () {
                locked = false;
            },
            onPeerOpen: function (cb) {
                onOpenCb = cb;
            },
            // 段階7-1a: 経路・RTT 取得（未使用・挙動不変。後段で wiring する）
            getRoute: function (peerId, cb) {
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
                    catch (e) {
                        stats.callbackErrors++;
                    }
                }
                var conn = conns[peerId];
                if (!conn || typeof conn.getRoute !== 'function') {
                    finish({ route: null, rttMs: null });
                    return;
                }
                conn.getRoute(function (info) {
                    // 完了前にそのピアが切断された場合は null
                    if (!conns[peerId]) {
                        finish({ route: null, rttMs: null });
                        return;
                    }
                    finish(info);
                });
            },
            stats: function () {
                return statsCopy(stats);
            }
        };
        return transport;
    }
    // ---- クライアント側トランスポート ----
    function createClientTransport(opts) {
        var maxRecvLen = (opts.maxRecvLen !== undefined) ? opts.maxRecvLen : C.MAX_MSG_BYTES_DOWN;
        var cbMsg = undefined;
        var cbClose = undefined;
        var closedFlag = false;
        var stats = newStats();
        opts.conn.onData(function (data) {
            if (closedFlag)
                return;
            var r = parseIncoming(data, maxRecvLen, stats);
            if (!r.ok)
                return;
            if (!cbMsg)
                return;
            try {
                cbMsg(r.msg);
            }
            catch (e) {
                stats.callbackErrors++;
            }
        });
        opts.conn.onClose(function () {
            if (closedFlag)
                return;
            closedFlag = true;
            if (cbClose) {
                try {
                    cbClose();
                }
                catch (e) {
                    stats.callbackErrors++;
                }
            }
        });
        var transport = {
            send: function (msg) {
                if (closedFlag)
                    return;
                safeSend(opts.conn, msg, stats);
            },
            onMessage: function (cb) {
                cbMsg = cb;
            },
            onClose: function (cb) {
                cbClose = cb;
            },
            stats: function () {
                return statsCopy(stats);
            }
        };
        return transport;
    }
    return {
        createHostTransport: createHostTransport,
        createClientTransport: createClientTransport
    };
})();
//# sourceMappingURL=peertransport.js.map