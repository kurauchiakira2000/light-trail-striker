"use strict";
/* ============================================================
 * netmux.ts - 複数 HostTransport の束ね（段階5-8a。未使用・挙動不変）
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.netmux = (function () {
    'use strict';
    function createHostMux(parts) {
        var muxOnMessage = undefined;
        var muxOnPeerClose = undefined;
        // 各 part の onMessage / onPeerClose を登録（mux のコールバックへ転送）
        var i = 0;
        while (i < parts.length) {
            var part = parts[i];
            part.transport.onMessage(function (peerId, msg) {
                if (muxOnMessage) {
                    try {
                        muxOnMessage(peerId, msg);
                    }
                    catch (e) { }
                }
            });
            part.transport.onPeerClose(function (peerId) {
                if (muxOnPeerClose) {
                    try {
                        muxOnPeerClose(peerId);
                    }
                    catch (e) { }
                }
            });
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