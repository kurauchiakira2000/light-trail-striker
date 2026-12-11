"use strict";
/* ============================================================
 * netmux.ts - 複数 HostTransport の束ね（段階5-8a）
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.netmux = (function () {
    'use strict';
    function createHostMux(parts, opts) {
        var muxOnMessage = undefined;
        var muxOnPeerClose = undefined;
        var onOther = (opts && opts.onOther) || undefined;
        // 各 part の onMessage / onPeerClose を登録（mux のコールバックへ転送）
        var i = 0;
        while (i < parts.length) {
            (function (p) {
                p.transport.onMessage(function (peerId, msg) {
                    // 試合に参加していない接続（isGame が false）は onOther へ。それ以外は muxOnMessage へ。
                    if (typeof onOther === 'function' && typeof p.isGame === 'function' && p.isGame(peerId) === false) {
                        try {
                            onOther(peerId, msg);
                        }
                        catch (e) { }
                        return;
                    }
                    if (muxOnMessage) {
                        try {
                            muxOnMessage(peerId, msg);
                        }
                        catch (e) { }
                    }
                });
                p.transport.onPeerClose(function (peerId) {
                    if (muxOnPeerClose) {
                        try {
                            muxOnPeerClose(peerId);
                        }
                        catch (e) { }
                    }
                });
            })(parts[i]);
            i++;
        }
        // peerId を持つ最初の part を返す（先頭優先）
        function owner(peerId) {
            var j = 0;
            while (j < parts.length) {
                var p = parts[j];
                var peers = p.transport.peers();
                var k = 0;
                while (k < peers.length) {
                    if (peers[k] === peerId) {
                        return p;
                    }
                    k++;
                }
                j++;
            }
            return null;
        }
        var transport = {
            send: function (peerId, msg) {
                var o = owner(peerId);
                if (o) {
                    o.transport.send(peerId, msg);
                }
            },
            broadcast: function (msg) {
                var j = 0;
                while (j < parts.length) {
                    parts[j].transport.broadcast(msg);
                    j++;
                }
            },
            onMessage: function (cb) {
                muxOnMessage = cb;
            },
            onPeerClose: function (cb) {
                muxOnPeerClose = cb;
            },
            peers: function () {
                var merged = [];
                var j = 0;
                while (j < parts.length) {
                    var p = parts[j];
                    var peers = p.transport.peers();
                    var k = 0;
                    while (k < peers.length) {
                        var pid = peers[k];
                        var dup = false;
                        var l = 0;
                        while (l < merged.length) {
                            if (merged[l] === pid) {
                                dup = true;
                                break;
                            }
                            l++;
                        }
                        if (!dup) {
                            merged.push(pid);
                        }
                        k++;
                    }
                    j++;
                }
                // 昇順ソート（挿入ソート）
                var m = 0;
                while (m < merged.length) {
                    var n = m + 1;
                    while (n < merged.length) {
                        if (merged[n] < merged[m]) {
                            var tmp = merged[m];
                            merged[m] = merged[n];
                            merged[n] = tmp;
                        }
                        n++;
                    }
                    m++;
                }
                return merged;
            },
            closePeer: function (peerId) {
                var o = owner(peerId);
                if (o && o.closePeer) {
                    try {
                        o.closePeer(peerId);
                    }
                    catch (e) { }
                }
            }
        };
        return transport;
    }
    return { createHostMux: createHostMux };
})();
//# sourceMappingURL=netmux.js.map
//# sourceMappingURL=netmux.js.map