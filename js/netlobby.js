"use strict";
/* ============================================================
 * netlobby.ts - ホスト側ロビー管理（段階5-10b-2a）
 * LTS.netlobby.createHostLobby を提供する。
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.netlobby = (function () {
    'use strict';
    var C = LTS.config;
    // 部屋 ID 生成：ROOM_CODE_PREFIX + ROOM_CODE_LEN 文字（ROOM_CODE_CHARS から、random を使用）
    // netutil.generateRoomCode と同じアルゴリズム。random は呼び出し元から注入（LTS.rng は使わない）。
    function generateRoomId(rand) {
        var chars = C.ROOM_CODE_CHARS;
        var len = chars.length;
        var code = '';
        var i = 0;
        while (i < C.ROOM_CODE_LEN) {
            var idx = Math.floor(rand() * len);
            if (isNaN(idx) || idx < 0) {
                idx = 0;
            }
            else if (idx >= len) {
                idx = len - 1;
            }
            code = code + chars.charAt(idx);
            i = i + 1;
        }
        return C.ROOM_CODE_PREFIX + code;
    }
    function createHostLobby(opts) {
        var maxGuests = opts.maxGuests;
        var version = (opts.version !== undefined) ? opts.version : C.GAME_VERSION;
        var random = (opts.random !== undefined) ? opts.random : Math.random;
        var now = (opts.now !== undefined) ? opts.now : Date.now;
        var onChange = opts.onChange;
        var Peer = opts.Peer; // TODO(type): peerlink 経由で注入される任意のコンストラクタ（PeerJS 非依存のため any）
        var peerOptions = opts.peerOptions; // TODO(type): peerlink へそのまま渡す任意のオプション（PeerJS 非依存のため any）
        var status = 'opening';
        var roomId = null;
        var guests = [];
        var error = null;
        var linkHandle = null;
        var peerT = null;
        var join = null;
        var destroyed = false;
        var attempt = 0;
        var maxAttempts = 3;
        var currentState = {
            status: status,
            roomId: roomId,
            guests: guests,
            error: error
        };
        function emitChange() {
            if (destroyed) {
                return;
            }
            if (onChange) {
                try {
                    onChange(currentState);
                }
                catch (e) { }
            }
        }
        function refreshState() {
            currentState = {
                status: status,
                roomId: roomId,
                guests: guests.slice(),
                error: error
            };
        }
        function setFailed(err) {
            status = 'failed';
            error = err;
            refreshState();
            emitChange();
        }
        function onLinkOpen(id) {
            if (destroyed) {
                return;
            }
            if (status !== 'opening') {
                return;
            }
            roomId = id;
            // linkHandle は startLink で直前に設定済みのため非 null（peerlink.createHost の戻り値）
            peerT = LTS.peertransport.createHostTransport({ host: linkHandle.host, firstPeerId: 100 });
            join = LTS.netjoin.createHost({
                transport: peerT,
                version: version,
                maxGuests: maxGuests,
                now: now,
                kick: function (peerId) {
                    if (peerT) {
                        peerT.closePeer(peerId);
                    }
                },
                onAccept: function (info) {
                    if (destroyed) {
                        return;
                    }
                    // status==='open' 中の error は直前の start 条件エラーの表示用。
                    // ゲストが受理されて状況が変われば古くなるため null に戻す。
                    error = null;
                    guests.push({ peerId: info.peerId, name: info.name });
                    refreshState();
                    emitChange();
                }
            });
            status = 'open';
            refreshState();
            emitChange();
        }
        function onLinkError(e) {
            if (destroyed) {
                return;
            }
            if (status === 'playing') {
                return;
            } // 試合中のシグナリング切断は既存接続に影響しないため無視
            if (status === 'opening') {
                if (e.type === 'unavailable-id') {
                    attempt = attempt + 1;
                    if (linkHandle) {
                        try {
                            linkHandle.destroy();
                        }
                        catch (e2) { }
                        linkHandle = null;
                    }
                    if (attempt < maxAttempts) {
                        // 新しい ID で作り直し
                        var newId = generateRoomId(random);
                        startLink(newId);
                        return;
                    }
                    // 3 回失敗
                    setFailed('unavailable-id');
                    return;
                }
                // その他のエラー（開設中）
                setFailed(e.type);
                return;
            }
            // status === 'open'
            if (e.type === 'disconnected') {
                setFailed('signaling-disconnected');
                return;
            }
            setFailed(e.type);
        }
        function startLink(id) {
            linkHandle = LTS.peerlink.createHost({
                id: id,
                Peer: Peer,
                peerOptions: peerOptions,
                onOpen: onLinkOpen,
                onError: onLinkError
            });
        }
        // guests を peerT.peers() と突き合わせて更新（抜けたゲストは外す）
        // 変化があれば error=null → refreshState → emitChange を行い、true を返す
        function syncGuests() {
            if (!join || !peerT) {
                return false;
            }
            var transportPeers = peerT.peers();
            var peerSet = {};
            var i = 0;
            while (i < transportPeers.length) {
                peerSet[transportPeers[i]] = true;
                i = i + 1;
            }
            var newGuests = [];
            var g = 0;
            while (g < guests.length) {
                var guest = guests[g];
                if (peerSet[guest.peerId]) {
                    newGuests.push(guest);
                }
                g = g + 1;
            }
            var changed = (newGuests.length !== guests.length);
            if (!changed) {
                var j = 0;
                while (j < newGuests.length) {
                    if (newGuests[j].peerId !== guests[j].peerId || newGuests[j].name !== guests[j].name) {
                        changed = true;
                        break;
                    }
                    j = j + 1;
                }
            }
            guests = newGuests;
            if (changed) {
                // 状態が古い error を持ったまま通知されないように、
                // error = null を refreshState() より前に行う。
                error = null;
                // 変化があるときだけ currentState を作り直し、
                // UI が参照の変化で更新を判断できるようにする。
                refreshState();
                emitChange();
                return true;
            }
            return false;
        }
        // 最初のリンク作成（開設開始）
        attempt = 0;
        var firstId = generateRoomId(random);
        startLink(firstId);
        var lobby = {
            state: function () {
                return currentState;
            },
            tick: function () {
                if (destroyed) {
                    return;
                }
                if (status !== 'open') {
                    return;
                }
                if (!join || !peerT) {
                    return;
                }
                join.tick();
                syncGuests();
            },
            // TODO(type): settings は game/settings と同じ構造（netlobby では players と count のみ使用）
            start: function (settings) {
                if (destroyed) {
                    error = 'closed';
                    refreshState();
                    emitChange();
                    return null;
                }
                if (status !== 'open') {
                    error = 'not-open';
                    refreshState();
                    emitChange();
                    return null;
                }
                // 開始直前にゲスト一覧を最新化（tick の合間に抜けたゲストを除く）
                // status==='open' なので join/peerT は非 null（onLinkOpen で代入済み）
                syncGuests();
                if (guests.length === 0) {
                    error = 'no-guests';
                    refreshState();
                    emitChange();
                    return null;
                }
                if (typeof settings.count !== 'number' || settings.count < guests.length + 1) {
                    error = 'too-many-guests';
                    refreshState();
                    emitChange();
                    return null;
                }
                // 実行開始
                // status==='open' 中の error は直前の start 条件エラーの表示用。
                // 実行に進めば古くなるため null に戻す（status==='failed' の error は消さない）。
                error = null;
                status = 'starting';
                // peerT は status==='open' のとき onLinkOpen で代入済みのため非 null
                if (join) {
                    try {
                        join.destroy();
                    }
                    catch (e) { }
                    join = null;
                }
                peerT.lock();
                // 入力は書き換えない：settings のディープコピーを作る
                var settingsCopy = JSON.parse(JSON.stringify(settings));
                // players[k+1] の name を guests[k].name に、isHuman を true にする（ゲスト k はプレイヤー ID k+1 を担当、ホストは 0）
                var players = settingsCopy.players;
                if (players) {
                    var k = 0;
                    while (k < guests.length) {
                        var pid = k + 1;
                        if (players[pid]) {
                            players[pid].name = guests[k].name;
                            players[pid].isHuman = true;
                        }
                        k = k + 1;
                    }
                }
                var sessionGuests = [];
                k = 0;
                while (k < guests.length) {
                    sessionGuests.push({ peerId: guests[k].peerId, yourIds: [k + 1] });
                    k = k + 1;
                }
                var sess = null;
                try {
                    // peerT は status==='open' のとき onLinkOpen で設定済みのため非 null
                    sess = LTS.netsession.createHost({
                        settings: settingsCopy,
                        peerTransport: peerT, // non-null: onLinkOpen で代入済み
                        guests: sessionGuests,
                        now: now,
                        onEvent: function () { },
                        onKick: function () { },
                        syncMode: 'strict'
                    });
                    // onEvent/onKick は 5-10b-3 で配線する（ここでは空関数）
                    status = 'playing';
                    refreshState();
                    emitChange();
                    return sess;
                }
                catch (e) {
                    status = 'failed';
                    error = String(e);
                    refreshState();
                    emitChange();
                    return null;
                }
            },
            destroy: function () {
                if (destroyed) {
                    return;
                }
                destroyed = true;
                if (join) {
                    try {
                        join.destroy();
                    }
                    catch (e) { }
                    join = null;
                }
                if (linkHandle) {
                    try {
                        linkHandle.destroy();
                    }
                    catch (e) { }
                    linkHandle = null;
                }
                // start で得た NetHostSession の破棄は呼び出し側（match.destroy）が行うので、ここでは呼ばない
                status = 'closed';
                refreshState();
                // destroy 後は onChange を呼ばない
            }
        };
        return lobby;
    }
    return { createHostLobby: createHostLobby };
})();
//# sourceMappingURL=netlobby.js.map