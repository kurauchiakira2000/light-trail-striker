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
        var onEvent = opts.onEvent; // 5-10b-3-3d-1: netsession.createHost にそのまま渡す
        var onKick = opts.onKick || function () { }; // 5-10b-3-3d-1: 未指定時は空関数（挙動を変えない）
        var Peer = opts.Peer; // TODO(type): peerlink 経由で注入される任意のコンストラクタ（PeerJS 非依存のため any）
        var peerOptions = opts.peerOptions; // TODO(type): peerlink へそのまま渡す任意のオプション（PeerJS 非依存のため any）
        var getHostName = opts.getHostName; // 5-11d-2: ホスト名取得関数（未指定時は常に 'ホスト'）
        var status = 'opening';
        var roomId = null;
        var guests = [];
        var error = null;
        var rosterLastKey = {}; // 5-11d-2: ゲストごとに最後に送った名簿のキー(JSON.stringify(names))
        var linkHandle = null;
        var peerT = null;
        var join = null;
        var destroyed = false;
        var attempt = 0;
        var maxAttempts = 3;
        var roundsPlayed = 0; // 開始した試合の数（returnToRoom 後も継続）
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
                    // 5-11d-2: 受理直後に最新の名簿を全ゲストへ送る（重複送信は sendRosters で抑制）
                    sendRosters();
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
            // 5-11d-2: 記録は、ゲストが guests から消えたら、削除する（peerId は単調増加で再利用しない）
            var next = {};
            var k = 0;
            while (k < newGuests.length) {
                var pid2 = newGuests[k].peerId;
                var prev = rosterLastKey[pid2];
                if (prev !== undefined) {
                    next[pid2] = prev;
                }
                k = k + 1;
            }
            rosterLastKey = next;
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
        // 5-11d-2: ホスト名の整形。getHostName() を try/catch で呼び、例外・非文字列・
        // checkName が不正と判定する名前は 'ホスト' にフォールバックする。
        // checkName は { ok, reason, weight } を返し、正規化後の名前は返さないため、
        // ok のときのみそのまま採用する。
        function hostDisplayName() {
            var raw;
            try {
                raw = getHostName !== undefined ? getHostName() : 'ホスト';
            }
            catch (e) {
                return 'ホスト';
            }
            if (typeof raw !== 'string') {
                return 'ホスト';
            }
            if (LTS.netutil && LTS.netutil.checkName) {
                var nc = LTS.netutil.checkName(raw);
                if (nc.ok) {
                    return raw;
                }
            }
            return 'ホスト';
        }
        // 5-11d-2: 名簿の作成。ホストが先頭、ゲストは参加順。
        function makeRoster() {
            var names = [hostDisplayName()];
            var g = 0;
            while (g < guests.length) {
                names.push(guests[g].name);
                g = g + 1;
            }
            return names;
        }
        // 5-11d-2: 名簿の送信。status==='open' のときだけ、前回とキーが異なるゲストへ送り、
        // 記録を更新する。
        function sendRosters() {
            if (status !== 'open') {
                return;
            }
            if (!peerT) {
                return;
            }
            var names = makeRoster();
            var key = JSON.stringify(names);
            var g = 0;
            while (g < guests.length) {
                var peerId = guests[g].peerId;
                if (rosterLastKey[peerId] !== key) {
                    try {
                        peerT.send(peerId, { type: 'roster', names: names.slice() });
                    }
                    catch (e) { }
                    rosterLastKey[peerId] = key;
                }
                g = g + 1;
            }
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
                // 5-11d-2: 変化があれば最新の名簿を全ゲストへ送る（重複送信は sendRosters で抑制）
                sendRosters();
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
                // join は破棄せず残す（試合後も部屋を維持するため）。start() で以降の hello は 'started' で拒否。
                if (join) {
                    join.start();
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
                // ホスト端末の driver は isHuman かつリモート操作でない行のローカル入力を読むため、
                // ゲスト枠とプレイヤー0以外の人間枠は CPU にする
                if (players) {
                    var q = guests.length + 1;
                    while (q < players.length) {
                        if (players[q]) {
                            players[q].isHuman = false;
                        }
                        q = q + 1;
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
                        onEvent: onEvent !== undefined ? onEvent : function () { },
                        onKick: onKick,
                        syncMode: 'strict'
                    });
                    // onEvent/onKick は createHostLobby の opts から受け取り、netsession.createHost へそのまま渡す（5-10b-3-3d-1）
                    status = 'playing';
                    roundsPlayed = roundsPlayed + 1; // 試合を 1 回開始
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
            // 試合後も部屋を維持して再開する（ホストが「開設をやめる」まで同じ部屋コードを使う）。
            // status==='playing' のときだけ有効。peerT.unlock()/join.reopen() で新規参加を再受付し、
            // 切断済みゲストを guests から除外する。session / host 自体の破棄は呼び出し側（match/main）が行う。
            returnToRoom: function () {
                if (status !== 'playing') {
                    return false;
                }
                if (peerT) {
                    peerT.unlock();
                }
                if (join) {
                    join.reopen();
                }
                // 5-11d-2: 切断済みのゲストを join の表から除くため tick を実行する
                if (join) {
                    join.tick();
                }
                status = 'open';
                error = null;
                syncGuests(); // 切断したゲストを guests から外す
                // 5-11d-2: 名簿送信記録をクリアし、全員に名簿を再送する
                rosterLastKey = {};
                sendRosters();
                refreshState();
                emitChange();
                return true;
            },
            roundsPlayed: function () {
                return roundsPlayed;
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
    // ゲスト側ロビー管理（段階5-10b-2b-1）
    // peerlink に接続タイムアウトが無く、ICE が止まったままになりうるため、モジュール内定数でタイムアウトを持つ
    var NET_CONNECT_TIMEOUT_SEC = 20;
    function createGuestLobby(opts) {
        var roomCodeInput = opts.roomCode;
        var name = opts.name;
        var version = (opts.version !== undefined) ? opts.version : C.GAME_VERSION;
        var Peer = opts.Peer; // TODO(type): peerlink 経由で注入される任意のコンストラクタ（PeerJS 非依存のため any）
        var peerOptions = opts.peerOptions; // TODO(type): peerlink へそのまま渡す任意のオプション（PeerJS 非依存のため any）
        var now = (opts.now !== undefined) ? opts.now : (function () { return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now(); });
        var connectTimeoutSec = (opts.connectTimeoutSec !== undefined) ? opts.connectTimeoutSec : NET_CONNECT_TIMEOUT_SEC;
        var onChange = opts.onChange;
        var onEvent = opts.onEvent;
        var status = 'connecting';
        var roomId = null;
        var error = null;
        var startedAt = null;
        var linkHandle = null;
        var guest = null;
        var destroyed = false;
        var taken = false; // takeMatch 後に true。true の間は lobby.tick() が guest.tick() を呼ばず、MatchHandle が駆動する。
        var currentState = {
            status: status,
            roomId: roomId,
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
                error: error
            };
        }
        // 接続ハンドルとゲストセッションを解放する。冪等。
        function releaseResources() {
            if (linkHandle) {
                try {
                    linkHandle.destroy();
                }
                catch (e) { }
                linkHandle = null;
            }
            if (guest) {
                try {
                    guest.destroy();
                }
                catch (e) { }
                guest = null;
            }
        }
        function setFailed(err) {
            status = 'failed';
            error = err;
            refreshState();
            releaseResources();
            emitChange();
        }
        function onLinkOpen(conn) {
            if (destroyed) {
                return;
            }
            if (status !== 'connecting') {
                return;
            }
            var transport = LTS.peertransport.createClientTransport({ conn: conn });
            guest = LTS.netsession.createGuest({
                transport: transport,
                name: name,
                version: version,
                now: now,
                onJoinResult: function (r) {
                    if (destroyed) {
                        return;
                    }
                    if (!r.ok) {
                        setFailed(r.reason);
                        return;
                    }
                    // ok: true → guest.status() に合わせる（通常 'waiting'）。
                    // guest は onLinkOpen で代入済み。onJoinResult は netsession 側で joinReported により1回だけ呼ばれるため、
                    // この時点で guest は非 null（releaseResources は setFailed 経由でしか呼ばれず、ok:true の時点では未呼出し）
                    status = (guest !== null) ? guest.status() : 'waiting';
                    refreshState();
                    emitChange();
                },
                onEvent: onEvent
            });
            status = 'joining';
            refreshState();
            emitChange();
        }
        function onLinkError(e) {
            if (destroyed) {
                return;
            }
            if (status !== 'connecting') {
                return;
            }
            setFailed(e.type);
        }
        // 作成時の検証：接続しない失敗では onChange を呼ばない（戻り値を返す前のため state() で確認できる）
        var normalized = LTS.netutil.normalizeRoomCode(roomCodeInput);
        if (normalized === null) {
            status = 'failed';
            error = 'invalid-room';
            refreshState();
        }
        else {
            var nameCheck = LTS.netutil.checkName(name);
            if (!nameCheck.ok) {
                status = 'failed';
                error = 'invalid-name';
                refreshState();
            }
            else {
                roomId = normalized;
                startedAt = now();
                linkHandle = LTS.peerlink.connect({
                    hostId: roomId,
                    Peer: Peer,
                    peerOptions: peerOptions,
                    onOpen: onLinkOpen,
                    onError: onLinkError
                });
                refreshState();
            }
        }
        var lobby = {
            state: function () {
                return currentState;
            },
            tick: function () {
                if (destroyed) {
                    return;
                }
                // takeMatch 後は MatchHandle がゲストセッションを駆動するため、ロビーは tick しない（二重 tick 防止）。
                // ホスト消失の判定も MatchHandle 側（linkState === 'hostDead'）で行う（5-10b-3）。
                if (taken) {
                    return;
                }
                if (status === 'failed' || status === 'closed') {
                    return;
                }
                if (status === 'connecting') {
                    if (startedAt !== null && now() - startedAt >= connectTimeoutSec * 1000) {
                        setFailed('connect-timeout');
                        return;
                    }
                }
                if (guest !== null) {
                    guest.tick();
                    // guest.tick() 内で onJoinResult(!ok) → setFailed → releaseResources で guest が null になることがある
                    if (guest === null) {
                        return;
                    }
                    var gst = guest.status();
                    if (gst === 'failed') {
                        // 到達不能の防御コード（onJoinResult(!ok) で setFailed→releaseResources で guest=null になるため）。
                        // 万一到達した場合は error を null にせず資源も解放する setFailed を使用する。
                        setFailed('join-failed');
                        return;
                    }
                    // waiting/playing でホスト消失（client().linkState === 'hostDead'）
                    if (gst === 'waiting' || gst === 'playing') {
                        var cl = guest.client();
                        if (cl !== null && cl.linkState === 'hostDead') {
                            setFailed('host-lost');
                            return;
                        }
                    }
                    if (status !== gst && (gst === 'joining' || gst === 'waiting' || gst === 'playing')) {
                        status = gst;
                        refreshState();
                        emitChange();
                    }
                }
            },
            // ゲストセッションを MatchHandle に引き渡す。取得後は lobby.tick() が guest.tick() を呼ばず、
            // 以後の駆動は MatchHandle が行う（二重 tick 防止）。host-lost は MatchHandle 側（linkState === 'hostDead'）
            // で検出する（5-10b-3）。
            // match.createGuest は throw しない（src/match.ts 行57-102 に throw 文なし）ため try/catch は入れない。
            takeMatch: function (readInput) {
                if (destroyed) {
                    return null;
                }
                if (status !== 'playing') {
                    return null;
                }
                if (guest === null) {
                    return null;
                }
                if (taken) {
                    return null;
                }
                var handle = LTS.match.createGuest(guest, { readInput: readInput });
                taken = true;
                return handle;
            },
            // 自分の担当プレイヤーIDのコピーを返す。
            // destroyed / guest === null / guest.client() === null / !client.inited のときは空配列 [] を返す。
            // takeMatch 後も destroy 前なら guest を保持し続けるため同じ値を返す（main.ts の startMatch 用 playerIds/humanControls に使用）。
            // 毎回新しい配列（slice のコピー）を返し、呼び出し側の書き換えで内部を壊さない。例外を投げない。
            yourIds: function () {
                if (destroyed) {
                    return [];
                }
                if (guest === null) {
                    return [];
                }
                var cl = guest.client();
                if (cl === null) {
                    return [];
                }
                if (!cl.inited) {
                    return [];
                }
                return cl.yourIds.slice();
            },
            // control をそのまま LTS.input.sample に渡して相対入力を作る関数を返す。
            // 評価順: destroyed または guest===null → 0 / client===null または !inited または yourIds.length===0 → 0 /
            // yourIds[0] のプレイヤーが view に見つからない → 0 / それ以外は toRelInput(sample(id, control), そのプレイヤーの dir)
            // ゲストは 1 人 1 プレイヤー、netlobby.start が yourIds=[k+1] 固定（src/netlobby.ts 行274 付近）のため、
            // 複数の担当プレイヤー（yourIds が 2 以上）は今は扱わず yourIds[0] のみ使用する。
            // sample / toRelInput は例外を投げない実装（input.ts sample は全分岐で {dir,turn} を返し、netutil.toRelInput は typeof チェックで guard する）
            // ため try/catch は入れず、LTS.input が未定義などの異常時は呼び出し側で差し替え／確保する前提とする。
            makeReadInput: function (control) {
                return function () {
                    if (destroyed) {
                        return 0;
                    }
                    if (guest === null) {
                        return 0;
                    }
                    var cl = guest.client();
                    if (cl === null) {
                        return 0;
                    }
                    if (!cl.inited) {
                        return 0;
                    }
                    if (cl.yourIds.length === 0) {
                        return 0;
                    }
                    var id = cl.yourIds[0];
                    var view = guest.view();
                    if (view === null) {
                        return 0;
                    }
                    var p = view.players[id];
                    if (p === undefined) {
                        return 0;
                    }
                    var cmd = LTS.input.sample(id, control);
                    return LTS.netutil.toRelInput(cmd, p.dir);
                };
            },
            destroy: function () {
                if (destroyed) {
                    return;
                }
                destroyed = true;
                releaseResources();
                // failed のあとでも error は消さない（status のみ closed にする）
                status = 'closed';
                refreshState();
                // destroy 後は onChange を呼ばない
            }
        };
        return lobby;
    }
    return { createHostLobby: createHostLobby, createGuestLobby: createGuestLobby };
})();
//# sourceMappingURL=netlobby.js.map