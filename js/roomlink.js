"use strict";
/* ============================================================
 * roomlink.js - 部屋の生存確認（段階4-6）
 *  試合中の生存確認(client/host の hold/keepAlive)とは別。
 *  onMessage を占有するため、試合開始時は destroy して client に切り替える。
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.roomlink = (function () {
    'use strict';
    var C = LTS.config;
    var KEEPALIVE_INTERVAL_MS = C.KEEPALIVE_INTERVAL_SEC * 1000;
    var ROOM_KICK_MS = C.ROOM_KICK_SEC * 1000;
    function createHost(opts) {
        var transport = opts.transport;
        var now = opts.now;
        var onKick = opts.onKick;
        var peers = [];
        var lastSendAt = null;
        var seq = 0;
        var destroyed = false;
        transport.onMessage(function (peerId, msg) {
            if (destroyed)
                return;
            if (msg.type !== 'keepAliveAck')
                return;
            for (var i = 0; i < peers.length; i++) {
                if (peers[i].peerId === peerId && !peers[i].kicked) {
                    peers[i].lastAckAt = now();
                    return;
                }
            }
        });
        function tick() {
            if (destroyed)
                return;
            var t = now();
            if (lastSendAt === null || t - lastSendAt >= KEEPALIVE_INTERVAL_MS) {
                seq++;
                for (var i = 0; i < peers.length; i++) {
                    if (!peers[i].kicked) {
                        transport.send(peers[i].peerId, { type: 'keepAlive', seq: seq });
                    }
                }
                lastSendAt = t;
            }
            // (2) 応答滞りピアをキック（送信の後に判定）
            for (var i = 0; i < peers.length; i++) {
                if (!peers[i].kicked && t - peers[i].lastAckAt >= ROOM_KICK_MS) {
                    peers[i].kicked = true;
                    onKick === null || onKick === void 0 ? void 0 : onKick(peers[i].peerId);
                }
            }
        }
        return {
            addPeer: function (peerId) {
                if (destroyed)
                    return;
                for (var i = 0; i < peers.length; i++) {
                    if (peers[i].peerId === peerId)
                        return;
                }
                peers.push({ peerId: peerId, lastAckAt: now(), kicked: false });
            },
            removePeer: function (peerId) {
                for (var i = 0; i < peers.length; i++) {
                    if (peers[i].peerId === peerId) {
                        peers.splice(i, 1);
                        return;
                    }
                }
            },
            tick: tick,
            peerLastAckAt: function (peerId) {
                for (var i = 0; i < peers.length; i++) {
                    if (peers[i].peerId === peerId)
                        return peers[i].lastAckAt;
                }
                return -1;
            },
            kickedCount: function () {
                var c = 0;
                for (var i = 0; i < peers.length; i++) {
                    if (peers[i].kicked)
                        c++;
                }
                return c;
            },
            destroy: function () {
                destroyed = true;
            }
        };
    }
    function createGuest(opts) {
        var transport = opts.transport;
        var now = opts.now;
        var onHostLost = opts.onHostLost;
        var lastRecvAt = now();
        var hostLostFlag = false;
        var notified = false;
        var destroyed = false;
        transport.onMessage(function (msg) {
            if (destroyed)
                return;
            if (msg.type !== 'keepAlive')
                return;
            if (typeof msg.seq !== 'number')
                return;
            transport.send({ type: 'keepAliveAck', seq: msg.seq });
            lastRecvAt = now();
        });
        function tick() {
            if (destroyed)
                return;
            if (!notified && now() - lastRecvAt >= C.ROOM_KICK_SEC * 1000) {
                hostLostFlag = true;
                notified = true;
                onHostLost === null || onHostLost === void 0 ? void 0 : onHostLost();
            }
        }
        return {
            tick: tick,
            hostLost: function () {
                return hostLostFlag;
            },
            destroy: function () {
                destroyed = true;
            }
        };
    }
    return { createHost: createHost, createGuest: createGuest };
})();
//# sourceMappingURL=roomlink.js.map