"use strict";
/* ============================================================
 * netsession.ts - ホスト端末用ネットワークセッション（段階5-8b-1）
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.netsession = (function () {
    'use strict';
    var C = LTS.config;
    function createHost(opts) {
        var destroyed = false;
        // --- 設定取得 ---
        var settings = opts.settings;
        var count = settings.count;
        // --- ループバック接続（ループバック peerId を知るため先に作成）---
        var hub = LTS.transport.createLoopbackHub();
        var conn = hub.connect();
        var loopbackPeerId = conn.peerId;
        // --- 検証（違反は throw）---
        // 各ゲストの yourIds の各要素は 0〜count-1 の整数
        var g = 0;
        while (g < opts.guests.length) {
            var guest = opts.guests[g];
            var y = 0;
            while (y < guest.yourIds.length) {
                var id = guest.yourIds[y];
                if (typeof id !== 'number' || !Number.isInteger(id) || id < 0 || id >= count) {
                    throw new Error('netsession: guest yourIds 要素が 0〜count-1 の整数ではない');
                }
                y++;
            }
            g++;
        }
        // 同じプレイヤーIDを2つのゲストが担当しない
        var playerOwner = {};
        g = 0;
        while (g < opts.guests.length) {
            guest = opts.guests[g];
            y = 0;
            while (y < guest.yourIds.length) {
                id = guest.yourIds[y];
                if (playerOwner[id] !== undefined) {
                    throw new Error('netsession: 同じプレイヤーIDを2つのゲストが担当している');
                }
                playerOwner[id] = g;
                y++;
            }
            g++;
        }
        // guests の peerId が重複しない
        var peerUsed = {};
        g = 0;
        while (g < opts.guests.length) {
            guest = opts.guests[g];
            if (peerUsed[guest.peerId] !== undefined) {
                throw new Error('netsession: guests の peerId が重複している');
            }
            peerUsed[guest.peerId] = g;
            g++;
        }
        // 各ゲストの peerId が opts.peerTransport.peers() に含まれる
        var transportPeers = opts.peerTransport.peers();
        g = 0;
        while (g < opts.guests.length) {
            guest = opts.guests[g];
            var found = false;
            var t = 0;
            while (t < transportPeers.length) {
                if (transportPeers[t] === guest.peerId) {
                    found = true;
                    break;
                }
                t++;
            }
            if (!found) {
                throw new Error('netsession: ゲストの peerId が peerTransport.peers() に含まれていない');
            }
            g++;
        }
        // ゲストの peerId がループバック peerId と一致しない
        g = 0;
        while (g < opts.guests.length) {
            guest = opts.guests[g];
            if (guest.peerId === loopbackPeerId) {
                throw new Error('netsession: ゲストの peerId がループバック peerId と一致している');
            }
            g++;
        }
        // --- localIds = 0..count-1 からゲスト担当を除いたもの（昇順）---
        var localIds = [];
        var i = 0;
        while (i < count) {
            var owned = false;
            g = 0;
            while (g < opts.guests.length) {
                guest = opts.guests[g];
                y = 0;
                while (y < guest.yourIds.length) {
                    if (guest.yourIds[y] === i) {
                        owned = true;
                        break;
                    }
                    y++;
                }
                if (owned)
                    break;
                g++;
            }
            if (!owned) {
                localIds.push(i);
            }
            i++;
        }
        // --- client を host より先に作る（host.create が init を送信するため）---
        var client = LTS.client.create({
            transport: conn.transport,
            sendAck: false,
            extrapolate: false,
            onEvent: opts.onEvent
        });
        // --- mux を作成 ---
        var muxParts = [
            { transport: hub.host },
            { transport: opts.peerTransport, closePeer: function (id) { opts.peerTransport.closePeer(id); } }
        ];
        var muxOpts = undefined;
        if (typeof opts.onOther === 'function') {
            muxOpts = { onOther: opts.onOther };
            // peerTransport の part に isGame を付ける。guest の peerId なら true、それ以外は false。
            muxParts[1].isGame = function (peerId) {
                var g = 0;
                while (g < opts.guests.length) {
                    if (opts.guests[g].peerId === peerId)
                        return true;
                    g++;
                }
                return false;
            };
        }
        var mux = LTS.netmux.createHostMux(muxParts, muxOpts);
        // --- ゲーム開始後の新規接続を拒否（keepOpen が true のときは lock しない）---
        if (opts.keepOpen !== true) {
            opts.peerTransport.lock();
        }
        // --- host の peers 配列を構築（ローカルクライアント + ゲスト）---
        var peers = [];
        peers.push({
            peerId: loopbackPeerId,
            yourIds: localIds,
            syncEveryFrame: true,
            ackRequired: false,
            remoteControl: false
        });
        g = 0;
        while (g < opts.guests.length) {
            guest = opts.guests[g];
            // 段階6-4c: autopilot===true のゲストは remoteControl:false（ホストの AI が操作する）
            var peer = {
                peerId: guest.peerId,
                yourIds: guest.yourIds,
                syncEveryFrame: false,
                ackRequired: true,
                remoteControl: guest.autopilot === true ? false : true
            };
            // 開始時キック: guest.kickedAtStart===true のときだけ HostPeer に kickedAtStart:true を渡す（それ以外はキー自体を付けない）
            if (guest.kickedAtStart === true) {
                peer.kickedAtStart = true;
            }
            peers.push(peer);
            g++;
        }
        // --- host.create オプションを構築（undefined のキーは付けない）---
        var hostOpts = {
            transport: mux,
            settings: opts.settings,
            version: LTS.config.GAME_VERSION,
            peers: peers
        };
        if (opts.syncMode !== undefined) {
            hostOpts.syncMode = opts.syncMode;
        }
        if (opts.graceCycles !== undefined) {
            hostOpts.graceCycles = opts.graceCycles;
        }
        if (opts.onKick !== undefined) {
            hostOpts.onKick = opts.onKick;
        }
        if (opts.onInRoom !== undefined) {
            hostOpts.onInRoom = opts.onInRoom;
        }
        if (opts.now !== undefined) {
            hostOpts.now = opts.now;
        }
        var host = LTS.host.create(hostOpts);
        // --- init をローカル client へ配送 ---
        hub.pump();
        // --- 1frame 進める ---
        function tick() {
            if (destroyed)
                return;
            hub.pump();
            host.tick();
            hub.pump();
            client.tick();
        }
        // --- 破棄 ---
        function destroy() {
            destroyed = true;
        }
        return {
            host: host,
            client: client,
            state: host.state,
            view: client.view,
            tick: tick,
            localIds: localIds,
            destroy: destroy
        };
    }
    // ---- ゲスト側：参加要求から試合表示まで ----
    function createGuest(opts) {
        var destroyed = false;
        var failed = false;
        var joinReported = false;
        var joinGuest = null;
        var client = null;
        var nowFn = opts.now !== undefined
            ? opts.now
            : (typeof performance !== 'undefined' && performance.now
                ? function () { return performance.now(); }
                : function () { return Date.now(); });
        function statusString() {
            if (destroyed)
                return 'destroyed';
            if (failed)
                return 'failed';
            if (client === null)
                return 'joining';
            if (client.inited)
                return 'playing';
            return 'waiting';
        }
        function handleResult(r) {
            if (destroyed || joinReported)
                return;
            joinReported = true;
            if (r.ok) {
                // welcome 受信：この関数の中で同期的に LTS.client を作成（init の取りこぼし防止）
                var onEventCb = opts.onEvent;
                var onLinkChangeCb = opts.onLinkChange;
                var onKickedMatchEndCb = opts.onKickedMatchEnd;
                var onHostLostCb = opts.onHostLost;
                var onLobbyMessageCb = opts.onLobbyMessage;
                var wrappedOnEvent = onEventCb !== undefined
                    ? function (ev, frame) { if (!destroyed) {
                        var f = onEventCb;
                        if (f)
                            f(ev, frame);
                    } }
                    : undefined;
                var wrappedOnLinkChange = onLinkChangeCb !== undefined
                    ? function (s) { if (!destroyed) {
                        var f = onLinkChangeCb;
                        if (f)
                            f(s);
                    } }
                    : undefined;
                var wrappedOnKickedMatchEnd = onKickedMatchEndCb !== undefined
                    ? function () { if (!destroyed) {
                        var f = onKickedMatchEndCb;
                        if (f)
                            f();
                    } }
                    : undefined;
                var wrappedOnHostLost = onHostLostCb !== undefined
                    ? function () { if (!destroyed) {
                        var f = onHostLostCb;
                        if (f)
                            f();
                    } }
                    : undefined;
                var wrappedOnLobbyMessage = onLobbyMessageCb !== undefined
                    ? function (msg) { if (!destroyed) {
                        var f = onLobbyMessageCb;
                        if (f)
                            f(msg);
                    } }
                    : undefined;
                var clientOpts = {
                    transport: opts.transport,
                    sendAck: true,
                    extrapolate: true,
                    now: nowFn,
                    onEvent: wrappedOnEvent,
                    onLinkChange: wrappedOnLinkChange,
                    onKickedMatchEnd: wrappedOnKickedMatchEnd,
                    onHostLost: wrappedOnHostLost,
                    lobbyWatch: true
                };
                if (opts.onLobbyMessage !== undefined) {
                    clientOpts.onLobbyMessage = wrappedOnLobbyMessage;
                }
                client = LTS.client.create(clientOpts);
                // status は 'waiting'（client 作成済み・init 未受信）
                var joinOk = { ok: true };
                if (typeof r.name === 'string') {
                    joinOk.name = r.name;
                }
                if (r.pending === true) {
                    joinOk.pending = true;
                }
                try {
                    opts.onJoinResult(joinOk);
                }
                catch (e) { }
            }
            else {
                failed = true;
                try {
                    opts.onJoinResult(r);
                }
                catch (e) { }
            }
        }
        if (typeof LTS.netjoin !== 'object' || LTS.netjoin === null || typeof LTS.netjoin.createGuest !== 'function') {
            throw new Error('netsession: netjoin が読み込まれていない');
        }
        joinGuest = LTS.netjoin.createGuest({
            transport: opts.transport,
            version: opts.version !== undefined ? opts.version : C.GAME_VERSION,
            name: opts.name,
            now: nowFn,
            onResult: handleResult
        });
        return {
            status: function () { return statusString(); },
            client: function () { return client; },
            view: function () { return client === null ? null : client.view; },
            setInput: function (rel) { if (client !== null)
                client.setInput(rel); },
            tick: function () {
                if (destroyed || failed)
                    return;
                if (client !== null) {
                    client.tick();
                }
                else if (joinGuest !== null) {
                    joinGuest.tick();
                }
            },
            destroy: function () {
                destroyed = true;
                if (joinGuest !== null) {
                    joinGuest.destroy();
                }
            },
            notifyInRoom: function () {
                if (destroyed || failed || client === null)
                    return false;
                if (client.linkState === 'hostDead')
                    return false;
                try {
                    opts.transport.send({ type: 'inRoom' });
                }
                catch (e) {
                    return false;
                }
                return true;
            },
            // ホストへ ready を送る。送れたら true（destroyed/failed/welcome 前/hostDead/不正な matchId では false）
            notifyReady: function (matchId) {
                if (destroyed || failed || client === null)
                    return false;
                if (client.linkState === 'hostDead')
                    return false;
                if (typeof matchId !== 'string')
                    return false;
                if (matchId.length < 1 || matchId.length > 64)
                    return false;
                try {
                    opts.transport.send({ type: 'ready', matchId: matchId });
                }
                catch (e) {
                    return false;
                }
                return true;
            },
            // ホストへ roomSet を送る。送れたら true（destroyed/failed/welcome 前/hostDead/不正な msg では false）
            // msg にあるキー(control、colorIdx)だけを持つ {type:'roomSet', ...} を送る
            sendRoomSet: function (msg) {
                if (destroyed || failed || client === null)
                    return false;
                if (client.linkState === 'hostDead')
                    return false;
                if (msg === null || typeof msg !== 'object' || Array.isArray(msg))
                    return false;
                if (msg.control === undefined && msg.colorIdx === undefined)
                    return false;
                if (msg.control !== undefined) {
                    if (typeof msg.control !== 'string' || msg.control.length < 1 || msg.control.length > 16 || !/^[A-Za-z0-9_-]+$/.test(msg.control))
                        return false;
                }
                if (msg.colorIdx !== undefined) {
                    if (typeof msg.colorIdx !== 'number' || !Number.isInteger(msg.colorIdx) || msg.colorIdx < 0 || msg.colorIdx >= C.ROOM_COLOR_COUNT)
                        return false;
                }
                var out = { type: 'roomSet' };
                if (msg.control !== undefined)
                    out.control = msg.control;
                if (msg.colorIdx !== undefined)
                    out.colorIdx = msg.colorIdx;
                try {
                    opts.transport.send(out);
                }
                catch (e) {
                    return false;
                }
                return true;
            }
        };
    }
    return { createHost: createHost, createGuest: createGuest };
})();
//# sourceMappingURL=netsession.js.map
//# sourceMappingURL=netsession.js.map