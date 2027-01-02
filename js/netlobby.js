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
        // 5-11d-3: 開始予告秒数。1〜60 の整数のみ採用し、それ以外は既定の 5。
        var noticeSec = 5;
        var noticeSecOpt = opts.noticeSec;
        if (typeof noticeSecOpt === 'number' && isFinite(noticeSecOpt) && Math.floor(noticeSecOpt) === noticeSecOpt && noticeSecOpt >= 1 && noticeSecOpt <= 60) {
            noticeSec = noticeSecOpt;
        }
        var pendingMode = (opts.pendingMode === true); // 段階6-4d-2a: true のとき確定中・試合中の新規参加を保留にする(既定 false)
        var status = 'opening';
        var roomId = null;
        var guests = [];
        var error = null;
        var rosterLastKey = {}; // 5-11d-2: ゲストごとに最後に送った名簿のキー(JSON.stringify(names))
        // 段階6-4a: 部屋の確定状態とゲストごとのスロット情報
        var confirmed = false; // 部屋確定フラグ（返却時の room.confirmed に反映）
        // 段階6-4c: 部屋設定（色・control）が launch に反映済みか。confirm() または handleRoomSet で変更ありで true、destroy で false
        var roomApplied = false;
        // 段階6-10d / 段階7-B8a: ホスト自身の操作タイプ/colorIdx（部屋画面からの変更）をホスト行の添字ごとに持つ。
        // null なら未設定（getHostSlots の値を使う）。添字 i が未設定なら i 行目は未設定。returnToRoom では維持、destroy でクリア。
        var hostOwn = null;
        var guestSlot = {}; // ゲスト peerId ごとの control/colorIdx/ready
        var roomLastKey = {}; // ゲストごとに最後に送った room のキー(JSON.stringify)
        // 段階6-5b: 準備確認中の matchId（null のときは受け付けない）
        var readyMatchId = null;
        var swappedPeers = {}; // 段階6-4b: 次の room 送信で swapped:true を付けるゲスト
        // 段階6-11b-2a: ゲストの色要求でホスト色が強制交換されたか（次の room 送信で1回だけ有効。destroy で false に戻す。returnToRoom では戻さない）。
        var hostSwapped = false;
        // 段階6-4d-1b: kickGuest したゲストの接続を閉じる時刻(ms)＝now() + JOIN_REJECT_LINGER_MS。tick で猶予時間後に closePeer する。
        var kickClose = {};
        // 段階6-6: 部屋の生存確認用。各ゲスト/保留ピアの最後の応答(keepAliveAck)または参加・復帰時刻(ms)。未定義＝未記録。
        var roomSeen = {};
        // 段階6-6: keepAlive を一度でも送信したゲスト/保留ピア。送信したことのないピアは生存確認の対象外にする（応答を求めていないため）。
        var keepAliveSent = {};
        // 段階7-1b: ゲスト経路取得の前回時刻(ms)。null ＝ 未取得。
        var lastRouteAt = null;
        // ゲスト peerId ごとに最後に取得した経路/RTT。route は null でない値のみ更新、rttMs は毎回更新。
        var guestRoute = {};
        var linkHandle = null;
        var peerT = null;
        var join = null;
        var destroyed = false;
        var attempt = 0;
        var maxAttempts = 3;
        var roundsPlayed = 0; // 開始した試合の数（returnToRoom 後も継続）
        // 5-12g-1: ホストから全ゲストへの定期 keepAlive 送信用。now() 基準の偽時計でも動作する。
        var keepAliveSeq = 0; // keepAlive の連番（単調増加）
        var lastKeepAliveAt = null; // 前回送信時刻(ms)。null ＝ 未送信
        // 段階5-12e-1a: RTT 測定用状態
        var keepAliveSendTimes = {}; // seq → 送信時刻(ms)（直近最大 8 件）
        var sendTimesOrder = []; // keepAliveSendTimes のキーを古い順に保持
        var rttAveragers = {}; // ゲスト peerId ごとの RTT 移動平均
        var lastAckAt = {}; // ゲスト peerId ごとの最後の ack 受信時刻(ms)
        // 5-12d-2: シグナリング切断後の再接続状態
        var sigLost = false; // シグナリング切断中か（status は変わらない）
        var sigAttempts = 0; // 失敗した再接続試行の回数
        var sigNextAt = 0; // 次の再接続試行時刻(ms)
        var sigInFlight = false; // 再接続試行中か
        var sigStartedAt = 0; // 現在の試行の開始時刻(ms)
        var pendingSettings = null; // 5-11d-3: requestStart で保持した設定（launch までの間不変）
        var startAt = 0; // 5-11d-3: 開始予定時刻(ms)＝now() + noticeSec*1000
        var notifiedPeers = {}; // 5-11d-3: startNotice を送信済みのゲスト peerId
        var heldSession = null; // 5-11d-3: 予告から launch され、まだ takeSession されていない session
        // 段階6-13: 直前/現在の試合ID（launch で決定。destroy で null。returnToRoom 後は次の launch まで保持される）。
        var currentMatchId = null;
        // 段階6-13: 試合中の NetHostSession 参照（launch で代入。returnToRoom 後は次の launch まで保持され、
        // buildLastMatchRecord() で戦績を組み立て可能。destroy で null）。
        var lastSession = null;
        // 段階6-5c: 準備確認つき開始で保持した設定（null ＝ 準備確認中でない）
        var readySettings = null;
        // 段階6-5c: 準備確認の期限(ms)
        var readyDeadline = 0;
        var inRoom = {}; // 5-11g-2: 各ゲストが控室にいるか
        var skipWhenAllIn = false; // 5-11g-2: 保持中の予告つき開始が skipWhenAllIn 指定か
        var immediateStart = false; // 5-11g-2: 保持中の開始が予告なし(即時または打ち切り後)か
        var currentState = {
            status: status,
            roomId: roomId,
            guests: guests,
            error: error,
            signalingLost: sigLost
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
                error: error,
                signalingLost: sigLost
            };
        }
        function setFailed(err) {
            status = 'failed';
            error = err;
            // 5-12d-2 / 5-12d-2-8: setFailed 後は再接続を試行しないため、sigLost 関連を整合させる
            sigLost = false;
            sigAttempts = 0;
            sigInFlight = false;
            refreshState();
            emitChange();
        }
        function onLinkOpen(id) {
            if (destroyed) {
                return;
            }
            if (status !== 'opening') {
                // 5-12d-2: 開設後に 'open' が再発火（シグナリング再接続の成功）。同じ ID なら復帰を完了する。
                // 開設時の処理（roomId の確定・peerT/join の作成・status='open' など）は二度と走らせない。
                // id が元の roomId と違うときは無視する（念のため）。
                if (roomId !== null && id === roomId && sigLost) {
                    sigLost = false;
                    sigAttempts = 0;
                    sigInFlight = false;
                    refreshState();
                    emitChange();
                }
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
                // 5-11g-2: ゲストの inRoom 受信で控室フラグを立てる（控室・試合中どちらでも受理済みゲストから受け取る）
                onInRoom: function (peerId) { markInRoom(peerId); },
                // 段階5-12e-1a: ゲストからの keepAliveAck を受け取り、RTT サンプルを記録する
                onKeepAliveAck: function (peerId, seq) {
                    if (destroyed) {
                        return;
                    }
                    var found = false;
                    var k = 0;
                    while (k < guests.length) {
                        if (guests[k].peerId === peerId) {
                            found = true;
                            break;
                        }
                        k = k + 1;
                    }
                    if (!found) {
                        return;
                    }
                    // 段階6-6: 受理済みゲストの keepAliveAck を生存確認の応答として記録する
                    roomSeen[peerId] = now();
                    var sendTime = keepAliveSendTimes[seq];
                    if (sendTime === undefined) {
                        return;
                    }
                    var sample = now() - sendTime;
                    if (sample < 0) {
                        sample = 0;
                    }
                    var av = rttAveragers[peerId];
                    if (av === undefined) {
                        av = LTS.netutil.createRttAverager(C.PING_WINDOW);
                        rttAveragers[peerId] = av;
                    }
                    av.add(sample);
                    lastAckAt[peerId] = now();
                },
                onAccept: function (info) {
                    if (destroyed) {
                        return;
                    }
                    // status==='open' 中の error は直前の start 条件エラーの表示用。
                    // ゲストが受理されて状況が変われば古くなるため null に戻す。
                    error = null;
                    guests.push({ peerId: info.peerId, name: info.name });
                    // 段階6-6: 受理済みゲストの生存確認時刻を記録する（promote 経由でも onAccept から呼ばれるためここで更新される）
                    roomSeen[info.peerId] = now();
                    // 5-11g-2: 受理した時点で控室にいる扱い（予告中に参加したゲストもこれで控室にいる扱いになる）
                    inRoom[info.peerId] = true;
                    // 段階6-4a: guestSlot の割り当て（control:'arrows'、colorIdx は roomSlots 内の使用済み色を除いた最小の色、ready:false）
                    var usedColors = {};
                    var rows = hostRows();
                    var j = 0;
                    while (j < rows.length) {
                        usedColors[rows[j].colorIdx] = true;
                        j = j + 1;
                    }
                    j = 0;
                    while (j < guests.length) {
                        var gslot = guestSlot[guests[j].peerId];
                        if (gslot !== undefined) {
                            usedColors[gslot.colorIdx] = true;
                        }
                        j = j + 1;
                    }
                    var ci = 0;
                    while (ci < C.ROOM_COLOR_COUNT && usedColors[ci]) {
                        ci = ci + 1;
                    }
                    if (ci >= C.ROOM_COLOR_COUNT) {
                        ci = 0;
                    }
                    guestSlot[info.peerId] = { control: 'arrows', colorIdx: ci, ready: false };
                    // 5-11d-2: 受理直後に最新の名簿を全ゲストへ送る（重複送信は sendRosters で抑制）
                    sendRosters();
                    // 段階6-4a: 部屋情報を全ゲストへ送る（重複送信は sendRooms で抑制）
                    sendRooms();
                    refreshState();
                    emitChange();
                },
                // 段階6-4b: 受理済みゲストの roomSet を処理する
                onRoomSet: function (peerId, msg) {
                    handleRoomSet(peerId, msg);
                },
                // 段階6-5b: 受理済みゲストの ready を処理する（pendingMode に依らず常に渡す）
                onReady: function (peerId, matchId) {
                    handleReady(peerId, matchId);
                },
                // 段階6-4d-2a: pendingMode===true のときだけ用名・保留判定・保留通知を join に渡す
                usedNames: pendingMode ? function () {
                    // ホスト行と受理済みゲストの名前（保留中は含めない）を毎回新しく返す
                    var names = [];
                    var rows = hostRows();
                    var i = 0;
                    while (i < rows.length) {
                        names.push(rows[i].name);
                        i = i + 1;
                    }
                    var g = 0;
                    while (g < guests.length) {
                        names.push(guests[g].name);
                        g = g + 1;
                    }
                    return names;
                } : undefined,
                holdWhen: pendingMode ? function () {
                    return confirmed || status === 'starting' || status === 'playing';
                } : undefined,
                holdFullWhen: pendingMode ? function () {
                    if (join === null) {
                        return false;
                    }
                    return LTS.netutil.isRoomFull(guests.length, join.pendingList().length, maxGuests);
                } : undefined,
                onPending: pendingMode ? function (info) {
                    // 段階6-6: 保留中ゲストの生存確認時刻を記録する
                    roomSeen[info.peerId] = now();
                    sendRooms();
                    refreshState();
                    emitChange();
                } : undefined,
                // 段階6-6: pendingMode のときだけ保留中ゲストからの keepAliveAck を生存確認時刻の更新に使う
                onHeldKeepAliveAck: pendingMode ? function (peerId, seq) {
                    roomSeen[peerId] = now();
                } : undefined
            });
            status = 'open';
            refreshState();
            emitChange();
        }
        function onLinkError(e) {
            if (destroyed) {
                return;
            }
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
            // 開設後（open / starting / playing）
            if (e.type === 'disconnected') {
                // 5-12d-2: シグナリング切断。即座に failed にせず、指数バックオフで再接続を試行する。
                // playing 中も sigLost は立てる（上限到達時は playing なら failed にしない）。
                onSignalingDisconnected();
                return;
            }
            // network / unavailable-id / socket-error などは開設後は無視する。
            // 必ず 'disconnected' が続くので、そちらで処理する。status は変えない。
            return;
        }
        // 次の再接続試行時刻を sigAttempts から設定する（上限は配列の最後の要素＝30秒）
        function sigScheduleNext() {
            var delays = C.SIGNALING_RETRY_DELAYS_SEC;
            var idx = sigAttempts < delays.length ? sigAttempts : delays.length - 1;
            sigNextAt = now() + delays[idx] * 1000;
        }
        // 5-12d-2: 開設後の 'disconnected' を受けたときの処理。
        // 即座に failed にせず sigLost を立て、sigNextAt を設定する。状態が変わったら onChange を呼ぶ。
        function onSignalingDisconnected() {
            var prevLost = sigLost;
            if (sigInFlight) {
                // 試行中の切断＝その試行の失敗
                sigAttempts = sigAttempts + 1;
                sigInFlight = false;
            }
            else if (!sigLost) {
                // 最初の切断
                sigLost = true;
                sigAttempts = 0;
            }
            sigScheduleNext();
            if (sigLost !== prevLost) {
                refreshState();
                emitChange();
            }
        }
        // 5-12d-2: シグナリング切断後の再接続試行を 1 回分処理する。
        // playing 中も動作し、上限到達後は playing 以外で failed にする（playing 中は 30 秒間隔で続行）。
        function tickSignaling() {
            if (!sigLost) {
                return;
            }
            var nowMs = now();
            // 試行中のタイムアウト（応答なしで 10 秒超過＝失敗扱い）
            if (sigInFlight && nowMs - sigStartedAt >= C.SIGNALING_ATTEMPT_TIMEOUT_SEC * 1000) {
                sigInFlight = false;
                sigAttempts = sigAttempts + 1;
                sigScheduleNext();
            }
            // 再接続試行
            if (!sigInFlight && nowMs >= sigNextAt && linkHandle) {
                var retried = linkHandle.reconnect();
                if (retried) {
                    sigInFlight = true;
                    sigStartedAt = nowMs;
                }
                else {
                    // 試行を開始できなかった＝失敗
                    sigAttempts = sigAttempts + 1;
                    sigScheduleNext();
                }
            }
            // 上限到達：playing 中は failed にせず 30 秒間隔で再接続を続ける（returnToRoom で open に戻れば次の tick で failed になる）
            if (sigAttempts >= C.SIGNALING_RETRY_DELAYS_SEC.length && status !== 'playing') {
                setFailed('signaling-disconnected');
            }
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
            // この呼び出しでゲスト0人により confirmed が true→false に変わったか（段階6-4d-3 で保留ゲストを自動追加する）
            var autoUnconfirmed = false;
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
            // 段階6-6: 生存確認記録から、guests にも保留リストにも属さなくなった peerId を削除する
            var keep = {};
            var k = 0;
            while (k < newGuests.length) {
                keep[newGuests[k].peerId] = true;
                k = k + 1;
            }
            if (pendingMode && join) {
                var pends = join.pendingList();
                var p2 = 0;
                while (p2 < pends.length) {
                    keep[pends[p2].peerId] = true;
                    p2 = p2 + 1;
                }
            }
            for (var pid in roomSeen) {
                if (keep[pid] !== true) {
                    delete roomSeen[pid];
                }
            }
            for (var pid in keepAliveSent) {
                if (keep[pid] !== true) {
                    delete keepAliveSent[pid];
                }
            }
            // 段階6-4a: ゲストが 0 人になり確定中なら確定を解除する（emitChange は changed のまとめて行う）
            if (newGuests.length === 0 && confirmed) {
                confirmed = false;
                changed = true;
                autoUnconfirmed = true;
            }
            // 段階6-5b: ゲスト0人になったら準備確認も取り消す
            if (readyMatchId !== null && newGuests.length === 0) {
                readyMatchId = null;
            }
            // 5-11d-2 / 段階6-4a: ゲストが guests から消えたら、rosterLastKey / guestSlot / roomLastKey の記録も削除する（peerId は単調増加で再利用しない）
            var next = {};
            var nextSlot = {};
            var nextKey = {};
            var k = 0;
            while (k < newGuests.length) {
                var pid2 = newGuests[k].peerId;
                var prev = rosterLastKey[pid2];
                if (prev !== undefined) {
                    next[pid2] = prev;
                }
                var prevSlot = guestSlot[pid2];
                if (prevSlot !== undefined) {
                    nextSlot[pid2] = prevSlot;
                }
                var prevKey = roomLastKey[pid2];
                if (prevKey !== undefined) {
                    nextKey[pid2] = prevKey;
                }
                k = k + 1;
            }
            rosterLastKey = next;
            guestSlot = nextSlot;
            roomLastKey = nextKey;
            // ゲストから外れた peerId の経路記録も削除する（残るゲストの値は保持する）
            var nextRoute = {};
            var k2 = 0;
            while (k2 < newGuests.length) {
                var pid3 = newGuests[k2].peerId;
                var prevR = guestRoute[pid3];
                if (prevR !== undefined) {
                    nextRoute[pid3] = prevR;
                }
                k2 = k2 + 1;
            }
            guestRoute = nextRoute;
            // 段階6-4b: guests から消えたゲストの swappedPeers も削除する（残るゲストの値は保持する）
            var nextSwapped = {};
            var k3 = 0;
            while (k3 < newGuests.length) {
                var pid4 = newGuests[k3].peerId;
                if (swappedPeers[pid4] === true) {
                    nextSwapped[pid4] = true;
                }
                k3 = k3 + 1;
            }
            swappedPeers = nextSwapped;
            // 5-11g-2: guests から消えたゲストの inRoom の記録も削除する（残るゲストの値は保持する）
            var nextInRoom = {};
            var k2 = 0;
            while (k2 < newGuests.length) {
                var pid3 = newGuests[k2].peerId;
                var prev2 = inRoom[pid3];
                if (prev2 !== undefined) {
                    nextInRoom[pid3] = prev2;
                }
                k2 = k2 + 1;
            }
            inRoom = nextInRoom;
            if (changed) {
                // 状態が古い error を持ったまま通知されないように、
                // error = null を refreshState() より前に行う。
                error = null;
                // 変化があるときだけ currentState を作り直し、
                // UI が参照の変化で更新を判断できるようにする。
                refreshState();
                emitChange();
                // 段階6-4d-3: ゲスト0人による自動解除のときだけ保留ゲストを自動追加する
                if (autoUnconfirmed) {
                    promotePending();
                }
                return true;
            }
            return false;
        }
        // 段階6-6: 部屋の生存確認。応答が滞ったゲスト・保留ピアを接続ごと切断する。
        function checkRoomLiveness() {
            if (destroyed) {
                return;
            }
            if (status !== 'open' && status !== 'starting') {
                return;
            }
            if (!peerT || !join) {
                return;
            }
            var t = now();
            var processed = {};
            // タイマー予告（requestStart）による開始がこのティックで行われる場合、ロビー側でキックせず、
            // 試合側（host.ts）のキック処理に委ねる（launch と同ティックでの排除を避ける）。
            var launchTick = (status === 'starting' && pendingSettings !== null && t >= startAt);
            // 受理済みゲストをチェックする（keepAlive を一度も送っていないピアは応答を求めていないため対象外）
            var g = 0;
            while (g < guests.length) {
                var pid = guests[g].peerId;
                if (processed[pid] !== true) {
                    processed[pid] = true;
                    if (!keepAliveSent[pid]) {
                        continue;
                    }
                    if (launchTick) {
                        continue;
                    }
                    if (roomSeen[pid] === undefined) {
                        roomSeen[pid] = t;
                    }
                    if (t - roomSeen[pid] >= C.ROOM_KICK_SEC * 1000) {
                        try {
                            peerT.closePeer(pid);
                        }
                        catch (e) { }
                        delete roomSeen[pid];
                    }
                }
                g = g + 1;
            }
            // pendingMode のときだけ保留中ゲストもチェックする（keepAlive を一度も送っていないピアは対象外）
            if (pendingMode) {
                var pends = join.pendingList();
                var p = 0;
                while (p < pends.length) {
                    var ppid = pends[p].peerId;
                    if (processed[ppid] !== true) {
                        processed[ppid] = true;
                        if (!keepAliveSent[ppid]) {
                            continue;
                        }
                        if (launchTick) {
                            continue;
                        }
                        if (roomSeen[ppid] === undefined) {
                            roomSeen[ppid] = t;
                        }
                        if (t - roomSeen[ppid] >= C.ROOM_KICK_SEC * 1000) {
                            try {
                                peerT.closePeer(ppid);
                            }
                            catch (e) { }
                            delete roomSeen[ppid];
                        }
                    }
                    p = p + 1;
                }
            }
        }
        // 段階6-4d-3: 確定解除などで保留ゲストを到着順に自動追加する。
        // pendingMode が false、destroyed、join が null、confirmed、status!=='open' のいずれかなら何もしない。
        // join.pendingList() のコピーを取ってから順に join.promote(peerId) を try/catch で呼び、
        // 1件以上成功したら error=null, refreshState(), emitChange() を行う
        //（sendRooms は onAccept 内で呼ばれるため重ねない）。
        // 段階7-B7: 拒否（重複名）で保留が減った場合は、成功が無くても refreshState(), emitChange(), sendRooms() を行う。
        function promotePending() {
            if (!pendingMode) {
                return;
            }
            if (destroyed) {
                return;
            }
            if (join === null) {
                return;
            }
            if (confirmed) {
                return;
            }
            if (status !== 'open') {
                return;
            }
            var pends = join.pendingList();
            var ids = [];
            var i = 0;
            while (i < pends.length) {
                ids.push(pends[i].peerId);
                i = i + 1;
            }
            var pendingBefore = ids.length;
            var success = false;
            var k = 0;
            while (k < ids.length) {
                try {
                    if (join.promote(ids[k])) {
                        success = true;
                    }
                }
                catch (e) { }
                k = k + 1;
            }
            // 段階7-B7: 重複名の保留ゲストは promote で拒否され、保留から外れる
            var pendingReduced = join.pendingList().length < pendingBefore;
            if (success) {
                error = null;
                refreshState();
                emitChange();
                // 段階7-B7: 同じ呼び出しで拒否も起きた場合に備え、最新の保留一覧で room を再送する（変化がなければ sendRooms 内で抑制される）
                if (pendingReduced) {
                    sendRooms();
                }
            }
            else if (pendingReduced) {
                // 段階7-B7: 拒否で保留が減った場合も refreshState / emitChange / sendRooms を行う
                refreshState();
                emitChange();
                sendRooms();
            }
        }
        // 5-11g-2: ゲスト全員が控室にいるか。guests が 1 人以上で、全員の peerId について
        // inRoom[peerId] === true なら true を返す。
        function allInRoom() {
            if (guests.length === 0) {
                return false;
            }
            var k = 0;
            while (k < guests.length) {
                if (inRoom[guests[k].peerId] !== true) {
                    return false;
                }
                k = k + 1;
            }
            return true;
        }
        // 5-11g-2: 予告つき開始（skipWhenAllIn）中に全員が控室に戻ったら予告を打ち切る。
        // status==='starting' かつ pendingSettings!==null かつ skipWhenAllIn かつ allInRoom() のとき、
        // t=now() として t < startAt なら startAt=t、immediateStart=true にする。それ以外は何もしない。
        // emitChange / refreshState は行わず、launch もここから直接呼ばない。
        function maybeCutNotice() {
            if (status !== 'starting') {
                return;
            }
            if (pendingSettings === null) {
                return;
            }
            if (!skipWhenAllIn) {
                return;
            }
            if (!allInRoom()) {
                return;
            }
            var t = now();
            if (t < startAt) {
                startAt = t;
                immediateStart = true;
            }
        }
        // 5-11g-2: ゲストが控室に入ったことを記録する。destroyed なら何もしない。
        // guests に peerId が無ければ無視する。あれば inRoom[peerId]=true にして maybeCutNotice() を呼ぶ。
        // emitChange / refreshState は行わず、launch もここから直接呼ばない。
        function markInRoom(peerId) {
            if (destroyed) {
                return;
            }
            var found = false;
            var k = 0;
            while (k < guests.length) {
                if (guests[k].peerId === peerId) {
                    found = true;
                    break;
                }
                k = k + 1;
            }
            if (!found) {
                return;
            }
            inRoom[peerId] = true;
            maybeCutNotice();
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
        // 段階7-B8a: 先頭にはホストの全行(hostRows)の名前を並べる（1行の場合は従来と同じ結果になる）。
        function makeRoster() {
            var names = [];
            var rows = hostRows();
            var i = 0;
            while (i < rows.length) {
                names.push(rows[i].name);
                i = i + 1;
            }
            var g = 0;
            while (g < guests.length) {
                names.push(guests[g].name);
                g = g + 1;
            }
            return names;
        }
        // 段階7-B8a: ホスト行の添字 slotIndex の上書き(hostOwn)を取り出す。未設定なら null。
        function hostOwnAt(slotIndex) {
            if (hostOwn === null) {
                return null;
            }
            var e = hostOwn[slotIndex];
            return (e !== undefined && e !== null) ? e : null;
        }
        // 段階7-B8a: ホスト行の添字 slotIndex の上書きオブジェクトを用意して返す（無ければ作る）。
        function ensureHostOwn(slotIndex) {
            if (hostOwn === null) {
                hostOwn = [];
            }
            var e = hostOwn[slotIndex];
            if (e === undefined || e === null) {
                e = {};
                hostOwn[slotIndex] = e;
            }
            return e;
        }
        // 段階7-B8a: 色の入れ替え後、全ホスト行(0〜hostCount-1)の色を hostOwn に保存する。
        // control は壊さない。colors は swapColor の結果（全スロットで重複しない色配列）。
        function saveHostColors(colors, hostCount) {
            var i = 0;
            while (i < hostCount) {
                if (typeof colors[i] === 'number') {
                    ensureHostOwn(i).colorIdx = colors[i];
                }
                i = i + 1;
            }
        }
        // 段階6-4a: ホストのローカルプレイヤー行を作成する。
        // getHostSlots を try/catch で呼び、例外・非配列・空配列は既定の 1 行とする。
        // 配列は長さ 1 以上かつ C.ROOM_MAX_PLAYERS - 1 以下に切り詰めて各要素を整形する。
        //   name: LTS.netutil.checkName が ok ならそのまま、不正なら hostDisplayName()
        //   control: /^[A-Za-z0-9_-]{1,16}$/ に合うならそのまま、不正なら 'arrows'
        //   colorIdx: 0 以上 C.ROOM_COLOR_COUNT 未満の整数で他のホスト行と重複しなければそのまま、
        //             不正または重複なら未使用の最小の色
        // 毎回新しいオブジェクトの配列を返す。
        function hostRows() {
            var raw;
            try {
                raw = opts.getHostSlots !== undefined ? opts.getHostSlots() : undefined;
            }
            catch (e) {
                raw = undefined;
            }
            var rows = [];
            if (Array.isArray(raw)) {
                var maxLen = C.ROOM_MAX_PLAYERS - 1;
                var n = raw.length;
                if (n > maxLen) {
                    n = maxLen;
                }
                var usedColors = {};
                var i = 0;
                while (i < n) {
                    var elem = raw[i];
                    var name = hostDisplayName();
                    if (elem !== null && elem !== undefined && typeof elem === 'object' && LTS.netutil && LTS.netutil.checkName) {
                        var nc = LTS.netutil.checkName(elem.name);
                        if (nc.ok) {
                            name = String(elem.name);
                        }
                    }
                    var control = 'arrows';
                    if (elem !== null && elem !== undefined && typeof elem === 'object' && typeof elem.control === 'string' && /^[A-Za-z0-9_-]{1,16}$/.test(elem.control)) {
                        control = elem.control;
                    }
                    var ci = elem !== null && elem !== undefined && typeof elem === 'object' ? elem.colorIdx : undefined;
                    var colorIdx;
                    if (typeof ci === 'number' && isFinite(ci) && Math.floor(ci) === ci && ci >= 0 && ci < C.ROOM_COLOR_COUNT && !usedColors[ci]) {
                        colorIdx = ci;
                        usedColors[ci] = true;
                    }
                    else {
                        colorIdx = 0;
                        while (colorIdx < C.ROOM_COLOR_COUNT && usedColors[colorIdx]) {
                            colorIdx = colorIdx + 1;
                        }
                        if (colorIdx >= C.ROOM_COLOR_COUNT) {
                            colorIdx = 0;
                        }
                        usedColors[colorIdx] = true;
                    }
                    rows.push({ name: name, control: control, colorIdx: colorIdx });
                    i = i + 1;
                }
            }
            if (rows.length === 0) {
                rows.push({ name: hostDisplayName(), control: 'arrows', colorIdx: 0 });
            }
            // 段階6-10d / 段階7-B8a: hostOwn があればホスト行の control/colorIdx を添字ごとに上書きする。
            // colorIdx の重複補正は roomSlots の既存処理に任せる（ここで dedup しない）。
            if (hostOwn !== null) {
                var hi = 0;
                while (hi < rows.length && hi < hostOwn.length) {
                    var own = hostOwn[hi];
                    if (own !== undefined && own !== null) {
                        if (typeof own.control === 'string') {
                            rows[hi].control = own.control;
                        }
                        if (typeof own.colorIdx === 'number' && Number.isInteger(own.colorIdx) && own.colorIdx >= 0 && own.colorIdx < C.ROOM_COLOR_COUNT) {
                            rows[hi].colorIdx = own.colorIdx;
                        }
                    }
                    hi = hi + 1;
                }
            }
            return rows;
        }
        // 段階6-4a: 部屋のスロット配列を作成する。
        // ホスト行(kind:'host', ready:true) に続き、ゲストを参加順に(kind:'guest')並べる。
        // ゲストの colorIdx がホスト行や他ゲストと重複する場合は、そのゲストを
        // 未使用の最小の色に直し、guestSlot も更新する。
        function roomSlots() {
            var slots = [];
            var usedColors = {};
            var hosts = hostRows();
            var i = 0;
            while (i < hosts.length) {
                var h = hosts[i];
                slots.push({ name: h.name, kind: 'host', control: h.control, colorIdx: h.colorIdx, ready: true });
                usedColors[h.colorIdx] = true;
                i = i + 1;
            }
            var g = 0;
            while (g < guests.length) {
                var pid = guests[g].peerId;
                var gs = guestSlot[pid];
                var control = 'arrows';
                var colorIdx = 0;
                var ready = false;
                if (gs !== undefined) {
                    control = gs.control;
                    colorIdx = gs.colorIdx;
                    ready = gs.ready;
                }
                if (typeof colorIdx !== 'number' || !isFinite(colorIdx) || Math.floor(colorIdx) !== colorIdx || colorIdx < 0 || colorIdx >= C.ROOM_COLOR_COUNT || usedColors[colorIdx]) {
                    colorIdx = 0;
                    while (colorIdx < C.ROOM_COLOR_COUNT && usedColors[colorIdx]) {
                        colorIdx = colorIdx + 1;
                    }
                    if (colorIdx >= C.ROOM_COLOR_COUNT) {
                        colorIdx = 0;
                    }
                    if (gs !== undefined) {
                        gs.colorIdx = colorIdx;
                    }
                }
                usedColors[colorIdx] = true;
                var slot = { name: guests[g].name, kind: 'guest', control: control, colorIdx: colorIdx, ready: ready };
                var gr = guestRoute[guests[g].peerId];
                if (gr !== undefined && gr.route !== null) {
                    slot.route = gr.route;
                }
                slots.push(slot);
                g = g + 1;
            }
            return slots;
        }
        // 5-11d-2: 名簿の送信。status==='open' のときだけ、前回とキーが異なるゲストへ送り、
        // 記録を更新する。5-11d-3: 予告中（status==='starting'）も新規参加ゲストへの送付のため許可する。
        function sendRosters() {
            if (status !== 'open' && status !== 'starting') {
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
        // 段階6-4b: 受理済みゲストからの roomSet を処理する。
        // control/colorIdx は netjoin 側で checkUp 済みだが、ここでゲストスロットを更新し、
        // 色の入れ替えが発生したら swapped:true を相手ゲストに設定する。
        // 変化があったときだけ sendRooms()/refreshState()/emitChange() を行う。
        function handleRoomSet(peerId, msg) {
            if (destroyed) {
                return;
            }
            if (status !== 'open') {
                return;
            }
            if (guestSlot[peerId] === undefined) {
                return;
            }
            var gs = guestSlot[peerId];
            var changed = false;
            // control の更新
            if (typeof msg.control === 'string' && msg.control.length >= 1) {
                var allowedIds = [];
                var c = 0;
                var controls = C.CONTROLS;
                while (c < controls.length) {
                    allowedIds.push(controls[c].id);
                    c = c + 1;
                }
                if (typeof LTS.netutil === 'object' && LTS.netutil !== null && typeof LTS.netutil.isValidControl === 'function' && LTS.netutil.isValidControl(msg.control, allowedIds)) {
                    if (gs.control !== msg.control) {
                        gs.control = msg.control;
                        changed = true;
                    }
                }
            }
            // colorIdx の更新（swapColor による入れ替え）
            if (typeof msg.colorIdx === 'number' && Number.isInteger(msg.colorIdx)) {
                var slots = roomSlots();
                var hostCount = 0;
                while (hostCount < slots.length && slots[hostCount].kind === 'host') {
                    hostCount = hostCount + 1;
                }
                // ゲスト自身のスロット配列上の添字（ホスト行＋ゲストの参加順）
                var gIdx = -1;
                var g = 0;
                while (g < guests.length) {
                    if (guests[g].peerId === peerId) {
                        gIdx = g;
                        break;
                    }
                    g = g + 1;
                }
                if (gIdx >= 0) {
                    var myIdx = hostCount + gIdx;
                    var colors = [];
                    var i = 0;
                    while (i < slots.length) {
                        colors.push(slots[i].colorIdx);
                        i = i + 1;
                    }
                    var wanted = msg.colorIdx;
                    var result = LTS.netutil.swapColor(colors, myIdx, wanted);
                    if (result.ok && result.changed) {
                        // 結果の colors をホスト行以降の各ゲストの guestSlot.colorIdx に書き戻す
                        var gg = 0;
                        while (gg < guests.length) {
                            var gpid = guests[gg].peerId;
                            var gslot2 = guestSlot[gpid];
                            if (gslot2 !== undefined) {
                                gslot2.colorIdx = result.colors[hostCount + gg];
                            }
                            gg = gg + 1;
                        }
                        changed = true;
                        // 段階7-B8a: 全ホスト行(0〜hostCount-1)の色を hostOwn に保存する（複数ホスト行にも対応）。
                        // 保存する色は swapColor の結果で、全スロットで重複しない（結果の colors をそのまま使う）。
                        saveHostColors(result.colors, hostCount);
                        // result.swappedSlot が 0 以上 hostCount 未満(交換相手がホスト行)なら hostSwapped = true。
                        // hostCount 以上(ゲスト行)なら従来どおり swappedPeers。-1 なら通知なし。
                        if (typeof result.swappedSlot === 'number' && result.swappedSlot >= 0 && result.swappedSlot < hostCount) {
                            hostSwapped = true;
                        }
                        else if (typeof result.swappedSlot === 'number' && result.swappedSlot >= hostCount) {
                            var sIdx = result.swappedSlot - hostCount;
                            if (sIdx >= 0 && sIdx < guests.length) {
                                swappedPeers[guests[sIdx].peerId] = true;
                            }
                        }
                    }
                }
            }
            // 変化があったときだけ送信・状態更新・通知を行う
            if (changed) {
                roomApplied = true;
                sendRooms();
                refreshState();
                emitChange();
            }
        }
        // 段階6-10d / 段階7-B8a: ホスト自身の control/colorIdx を部屋画面から変更する（ホスト行の添字ごと）。
        // slotIndex は省略時 0。整数でない、または 0〜L-1(L=hostRows().length) の外なら false で何も変えない。
        // 以下のいずれかに該当すると何も変えずに false を返す：
        //  destroyed / status!=='open' / 準備確認中(readySettings!==null) / msg が object でない / control・colorIdx とも無い /
        //  control が 'cpu' 以外で他のホスト行と同じ。
        // control は isValidControl が真のとき採用（'cpu' も含む）。colorIdx は 0 以上 ROOM_COLOR_COUNT 未満の整数のみ採用。
        // colorIdx 採用時は roomSlots() の現在の色配列に swapColor(colors, slotIndex, wanted) を適用し、変化があれば guestSlot の色を書き戻し、
        // 交換相手がゲストなら swappedPeers に入れる。色の入れ替え後は全ホスト行の色を hostOwn に保存する。
        // 何か変わったときだけ roomApplied = true として sendRooms()/refreshState()/emitChange() し、変わらなければ true を返して何もしない。
        function setHostOwn(msg, slotIndex) {
            if (destroyed) {
                return false;
            }
            if (status !== 'open') {
                return false;
            }
            if (readySettings !== null) {
                return false;
            } // 準備確認中
            if (msg === null || typeof msg !== 'object') {
                return false;
            }
            // 段階7-B8a: 対象のホスト行の添字（省略時は 0）。整数でなければ false、0〜L-1 の外なら false
            var target = (slotIndex === undefined) ? 0 : slotIndex;
            if (typeof target !== 'number' || Number.isInteger(target) === false) {
                return false;
            }
            var hostLen = hostRows().length;
            if (target < 0 || target >= hostLen) {
                return false;
            }
            // まず両方を検証し、不正なら何も変えずに false を返す
            if (typeof msg.control !== 'undefined') {
                if (typeof msg.control !== 'string') {
                    return false;
                }
                var allowedIds = [];
                var c = 0;
                var controls = C.CONTROLS;
                while (c < controls.length) {
                    allowedIds.push(controls[c].id);
                    c = c + 1;
                }
                if (typeof LTS.netutil !== 'object' || LTS.netutil === null || typeof LTS.netutil.isValidControl !== 'function') {
                    return false;
                }
                if (LTS.netutil.isValidControl(msg.control, allowedIds) === false) {
                    return false;
                }
                // 段階7-B8a: 'cpu' 以外の control が他のホスト行と同じなら false で何も変えない（'cpu' は複数行に置ける）
                if (msg.control !== 'cpu') {
                    var checkRows = hostRows();
                    var cr = 0;
                    while (cr < checkRows.length) {
                        if (cr !== target && checkRows[cr].control === msg.control) {
                            return false;
                        }
                        cr = cr + 1;
                    }
                }
            }
            if (typeof msg.colorIdx !== 'undefined') {
                if (Number.isInteger(msg.colorIdx) === false || msg.colorIdx < 0 || msg.colorIdx >= C.ROOM_COLOR_COUNT) {
                    return false;
                }
            }
            // 採用：何か変わったか（対象行の hostOwn が未設定なら新規設定として扱う）
            var ownBefore = hostOwnAt(target);
            var changed = false;
            if (typeof msg.control !== 'undefined' && (ownBefore === null || ownBefore.control !== msg.control)) {
                changed = true;
            }
            if (typeof msg.colorIdx !== 'undefined' && (ownBefore === null || ownBefore.colorIdx !== msg.colorIdx)) {
                changed = true;
            }
            if (!changed) {
                return true;
            } // 同値の再設定：何も送らない
            if (typeof msg.control !== 'undefined') {
                ensureHostOwn(target).control = msg.control;
            }
            // colorIdx：hostOwn を更新するより前に roomSlots() の現在の色配列で swap する（対象行の現行色を基準にするため）
            if (typeof msg.colorIdx !== 'undefined') {
                var slots = roomSlots();
                var hostCount = 0;
                while (hostCount < slots.length && slots[hostCount].kind === 'host') {
                    hostCount = hostCount + 1;
                }
                var colors = [];
                var i = 0;
                while (i < slots.length) {
                    colors.push(slots[i].colorIdx);
                    i = i + 1;
                }
                var result = LTS.netutil.swapColor(colors, target, msg.colorIdx);
                if (result.ok && result.changed) {
                    // 結果の colors をホスト行以降の各ゲストの guestSlot.colorIdx に書き戻す（handleRoomSet のゲスト側処理と同じ流れ）
                    var gg = 0;
                    while (gg < guests.length) {
                        var gpid = guests[gg].peerId;
                        var gslot2 = guestSlot[gpid];
                        if (gslot2 !== undefined) {
                            gslot2.colorIdx = result.colors[hostCount + gg];
                        }
                        gg = gg + 1;
                    }
                    // 段階7-B8a: 全ホスト行の色を hostOwn に保存する（全スロットで重複しない結果をそのまま保存する）
                    saveHostColors(result.colors, hostCount);
                    // 交換相手がゲスト行ならそのゲストに swapped:true を次の room で付ける
                    if (typeof result.swappedSlot === 'number' && result.swappedSlot >= hostCount) {
                        var sIdx = result.swappedSlot - hostCount;
                        if (sIdx >= 0 && sIdx < guests.length) {
                            swappedPeers[guests[sIdx].peerId] = true;
                        }
                    }
                }
                else {
                    // 交換なし（同じ色の再設定など）：対象行の色だけを保存する
                    ensureHostOwn(target).colorIdx = msg.colorIdx;
                }
            }
            roomApplied = true;
            sendRooms();
            refreshState();
            emitChange();
            return true;
        }
        // 段階6-11b-2a: ゲストの色要求でホスト色が強制交換されたかを1回だけ返す。読み出した後は false に戻す。
        // destroyed でも例外を出さず false を返す。state()/refreshState()/onChange の発火は変更しない。
        function takeSwapped() {
            var v = hostSwapped;
            hostSwapped = false;
            return v;
        }
        // 段階6-5b: ゲストからの ready を処理する。checkUp 済みで matchId が一致する受理済みゲストだけを ready にする。
        function handleReady(peerId, matchId) {
            if (destroyed) {
                return;
            }
            if (readyMatchId === null) {
                return;
            }
            if (matchId !== readyMatchId) {
                return;
            }
            if (status !== 'open' && status !== 'starting') {
                return;
            }
            var found = false;
            var k = 0;
            while (k < guests.length) {
                if (guests[k].peerId === peerId) {
                    found = true;
                    break;
                }
                k = k + 1;
            }
            if (!found) {
                return;
            }
            var gs = guestSlot[peerId];
            if (gs === undefined) {
                return;
            }
            if (gs.ready === true) {
                return;
            }
            gs.ready = true;
            sendRooms();
            refreshState();
            emitChange();
        }
        // 段階6-5b: 準備確認を始める。成功で matchId を返す。失敗は null（error は変更しない）。
        function beginReadyCheck() {
            if (destroyed) {
                return null;
            }
            if (status !== 'open') {
                return null;
            }
            if (confirmed === false) {
                return null;
            }
            syncGuests();
            if (guests.length === 0) {
                return null;
            }
            if (peerT === null) {
                return null;
            }
            readyMatchId = LTS.netutil.makeMatchId(random);
            var g = 0;
            while (g < guests.length) {
                var pid = guests[g].peerId;
                var gs = guestSlot[pid];
                if (gs !== undefined) {
                    gs.ready = false;
                }
                g = g + 1;
            }
            var g2 = 0;
            while (g2 < guests.length) {
                var pid2 = guests[g2].peerId;
                try {
                    // 直上で readyMatchId を代入済みのため非 null（非nullアサーション: 代入直後の参照なので安全）
                    peerT.send(pid2, { type: 'readyCheck', matchId: readyMatchId });
                }
                catch (e) { }
                g2 = g2 + 1;
            }
            sendRooms();
            refreshState();
            emitChange();
            return readyMatchId;
        }
        // 段階6-5b: 準備確認を取り消す。
        function cancelReadyCheck() {
            if (readyMatchId === null) {
                return;
            }
            readyMatchId = null;
            var g = 0;
            while (g < guests.length) {
                var pid = guests[g].peerId;
                var gs = guestSlot[pid];
                if (gs !== undefined) {
                    gs.ready = false;
                }
                g = g + 1;
            }
            sendRooms();
            refreshState();
            emitChange();
        }
        // 段階6-5c: 準備確認つきで開始する（確定中のみ）。成功で true。
        // 失敗時は error を設定して refreshState()/emitChange() を行う（startConditionOk の流儀）。
        function requestReadyStart(settings) {
            if (destroyed) {
                error = 'closed';
                refreshState();
                emitChange();
                return false;
            }
            if (readySettings !== null) {
                // 準備確認中は二重に開始できない（error は変更しない）
                refreshState();
                emitChange();
                return false;
            }
            if (status !== 'open') {
                error = 'not-open';
                refreshState();
                emitChange();
                return false;
            }
            // 開始直前にゲスト一覧を最新化する
            syncGuests();
            if (guests.length === 0) {
                error = 'no-guests';
                refreshState();
                emitChange();
                return false;
            }
            // 段階7-B8a: ホストの行数 L を加算する（プレイヤー ID はホスト行 0〜L-1、ゲスト L〜L+g-1）
            if (typeof settings.count !== 'number' || settings.count < guests.length + hostRows().length) {
                error = 'too-many-guests';
                refreshState();
                emitChange();
                return false;
            }
            if (confirmed === false) {
                // 確定中だけ準備確認つき開始を受け付ける（error は変更しない）
                refreshState();
                emitChange();
                return false;
            }
            // 準備確認を開始する（失敗すれば null。status は open のまま）
            if (beginReadyCheck() === null) {
                return false;
            }
            readySettings = JSON.parse(JSON.stringify(settings));
            readyDeadline = now() + C.ROOM_READY_TIMEOUT_SEC * 1000;
            error = null;
            status = 'starting';
            refreshState();
            emitChange();
            return true;
        }
        // 段階6-5c: 準備確認の残り秒(ceil、0未満にならない)。準備確認中以外は null。
        function readyStartRemaining() {
            if (status === 'starting' && readySettings !== null) {
                var remaining = Math.ceil((readyDeadline - now()) / 1000);
                if (remaining < 0) {
                    return 0;
                }
                return remaining;
            }
            return null;
        }
        // 段階6-5c: 準備確認から抜けて open に戻す（開始しない）。roomLastKey は変えない。
        function returnFromReady(err) {
            readySettings = null;
            readyMatchId = null;
            var g = 0;
            while (g < guests.length) {
                var pid = guests[g].peerId;
                var gs = guestSlot[pid];
                if (gs !== undefined) {
                    gs.ready = false;
                }
                g = g + 1;
            }
            status = 'open';
            error = err;
            sendRooms();
            refreshState();
            emitChange();
        }
        // 段階6-5b: 準備状態を返す。ready はゲスト参加順。毎回新しいオブジェクトで、destroyed でも例外なし。
        function readyState() {
            var readyArr = [];
            var g = 0;
            while (g < guests.length) {
                var pid = guests[g].peerId;
                var gs = guestSlot[pid];
                readyArr.push(gs !== undefined && gs.ready === true);
                g = g + 1;
            }
            var allReady = guests.length > 0;
            var g2 = 0;
            while (g2 < readyArr.length) {
                if (readyArr[g2] !== true) {
                    allReady = false;
                    break;
                }
                g2 = g2 + 1;
            }
            return { matchId: readyMatchId, ready: readyArr, allReady: allReady };
        }
        // 段階6-4d-1b: ゲストを部屋から退出させる（open、確定中を含む。成功で true）。
        // 失敗時は何もせず error も変更しない。成功時は roomKick を送信し、
        // JOIN_REJECT_LINGER_MS 後の tick で closePeer する（closePeer は tick 側で行う）。
        function kickGuest(peerId) {
            if (destroyed) {
                return false;
            }
            if (status !== 'open') {
                return false;
            }
            if (!peerT) {
                return false;
            }
            // 受理済みゲストか確認する
            var found = false;
            var k = 0;
            while (k < guests.length) {
                if (guests[k].peerId === peerId) {
                    found = true;
                    break;
                }
                k = k + 1;
            }
            if (!found) {
                return false;
            }
            // roomKick を送信する（例外は握りつぶす）
            try {
                peerT.send(peerId, { type: 'roomKick' });
            }
            catch (e) { }
            // 猶予時間後に接続を閉じる時刻を記録する
            kickClose[peerId] = now() + C.JOIN_REJECT_LINGER_MS;
            // guests から外す
            var nextGuests = [];
            var g = 0;
            while (g < guests.length) {
                if (guests[g].peerId !== peerId) {
                    nextGuests.push(guests[g]);
                }
                g = g + 1;
            }
            guests = nextGuests;
            // 関連記録から peerId を削除する
            delete guestSlot[peerId];
            delete roomLastKey[peerId];
            delete rosterLastKey[peerId];
            delete swappedPeers[peerId];
            delete inRoom[peerId];
            delete rttAveragers[peerId];
            delete lastAckAt[peerId];
            delete roomSeen[peerId];
            delete keepAliveSent[peerId];
            delete guestRoute[peerId];
            // ゲストが 0 人になり確定中なら確定を解除する
            var autoUnconfirmed = (guests.length === 0 && confirmed);
            if (guests.length === 0 && confirmed) {
                confirmed = false;
            }
            // 段階6-5b: ゲスト0人になったら準備確認も取り消す
            if (readyMatchId !== null && guests.length === 0) {
                readyMatchId = null;
            }
            error = null;
            refreshState();
            emitChange();
            sendRosters();
            sendRooms();
            // 段階6-4d-3: ゲスト0人による自動解除のときだけ保留ゲストを自動追加する
            if (autoUnconfirmed) {
                promotePending();
            }
            return true;
        }
        // 段階6-4a: 各ゲストへ room メッセージを送信する。
        // status==='open' / 'starting' かつ peerT があるときだけ送り、
        // JSON.stringify で作ったキーが前回と同じなら送らない（重複送信抑制）。
        // slots はコピーを送り、例外は握りつぶす。swapped は段階6-4b で付与する。
        function sendRooms() {
            if (status !== 'open' && status !== 'starting') {
                return;
            }
            if (!peerT) {
                return;
            }
            var slots = roomSlots();
            var slotsCopy = slots.slice();
            // ホスト行は常に先頭にまとまっているため、ホスト行数を数えてゲストの添字を求める
            var hostCount = 0;
            while (hostCount < slots.length && slots[hostCount].kind === 'host') {
                hostCount = hostCount + 1;
            }
            var g = 0;
            while (g < guests.length) {
                var peerId = guests[g].peerId;
                var you = hostCount + g;
                var msg = { type: 'room', confirmed: confirmed, you: you, slots: slotsCopy, pending: pendingMode ? lobby.pendingList() : [] };
                // swapped を除いた通常形のキーで重複送信を抑制し、roomLastKey も通常形で更新する
                var key = JSON.stringify(msg);
                var doSend = false;
                if (swappedPeers[peerId] === true) {
                    // swapped:true 付きの room は通常形のキーが前回と同じでも必ず1回送り、送ったら swappedPeers から外す
                    msg.swapped = true;
                    doSend = true;
                    delete swappedPeers[peerId];
                }
                else if (roomLastKey[peerId] !== key) {
                    doSend = true;
                }
                if (doSend) {
                    try {
                        peerT.send(peerId, msg);
                    }
                    catch (e) { }
                }
                roomLastKey[peerId] = key;
                g = g + 1;
            }
            // 段階6-4d-2a: pendingMode=true なら保留中のゲストにも room を送る（you=-1、roomLastKey で重複抑制）
            if (pendingMode && join) {
                var pends = join.pendingList();
                var p = 0;
                while (p < pends.length) {
                    var ppid = pends[p].peerId;
                    var msg2 = { type: 'room', confirmed: confirmed, you: -1, slots: slotsCopy, pending: lobby.pendingList() };
                    var key2 = JSON.stringify(msg2);
                    if (roomLastKey[ppid] !== key2) {
                        try {
                            peerT.send(ppid, msg2);
                        }
                        catch (e) { }
                    }
                    roomLastKey[ppid] = key2;
                    p = p + 1;
                }
            }
        }
        // 最初のリンク作成（開設開始）
        attempt = 0;
        var firstId = generateRoomId(random);
        startLink(firstId);
        // 開始条件の共通検査（start() と requestStart() で共有）。
        // OK なら true。NG は error を設定し false（呼び出し側が refreshState()/emitChange() を行う）。
        function startConditionOk(settings) {
            if (destroyed) {
                error = 'closed';
                return false;
            }
            if (status !== 'open') {
                error = 'not-open';
                return false;
            }
            // 開始直前にゲスト一覧を最新化（tick の合間に抜けたゲストを除く）
            // status==='open' なので join/peerT は非 null（onLinkOpen で代入済み）
            syncGuests();
            if (guests.length === 0) {
                error = 'no-guests';
                return false;
            }
            // 段階7-B8a: ホストの行数 L を加算する
            if (typeof settings.count !== 'number' || settings.count < guests.length + hostRows().length) {
                error = 'too-many-guests';
                return false;
            }
            return true;
        }
        // start() の本体（session を作る処理）。start() と requestStart()（予告後の launch）で共有。
        // join.start()、peerT.lock()、settings の整形、netsession.createHost、status='playing'、roundsPlayed+1 を行う。
        // 段階6-5c: kickedPeerIds に含まれるゲストは kickedAtStart: true で netsession に渡す
        function launch(settings, kickedPeerIds) {
            // 実行開始
            // 段階6-13: 試合IDを決定（準備確認の matchId 優先、それ以外は新規生成）
            currentMatchId = readyMatchId !== null ? readyMatchId : LTS.netutil.makeMatchId(random);
            // status==='open' 中の error は直前の start 条件エラーの表示用。
            // 実行に進めば古くなるため null に戻す（status==='failed' の error は消さない）。
            error = null;
            // 全員が試合に入るので、控室フラグを全員 false に戻す（5-11g-2）
            inRoom = {};
            status = 'starting';
            // peerT は status==='open' のとき onLinkOpen で代入済みのため非 null
            // join は破棄せず残す（試合後も部屋を維持するため）。
            // 段階6-4d-2b: pendingMode===true では join.start()/peerT.lock() は呼ばない。
            // keepOpen:true で peerTransport.lock() を呼ばせず、onOther で試合に参加していない接続（試合中の新規 hello 等）を
            // join.feed へ回す。join.tick() は tick() で回し、保留・切断を処理する。
            if (pendingMode) {
                // join.start()/lock() は呼ばない（netsession 側で lock しない）
            }
            else {
                if (join) {
                    join.start();
                }
                peerT.lock();
            }
            // 入力は書き換えない：settings のディープコピーを作る
            var settingsCopy = JSON.parse(JSON.stringify(settings));
            // 段階7-B8a: ホストのローカルプレイヤー行数 L。プレイヤー ID はホスト行が 0〜L-1、
            // ゲストが参加順に L〜L+g-1、残りが CPU（roomSlots の並びと同じ）。
            var hostLen2 = hostRows().length;
            // players[L+k] の name を guests[k].name に、isHuman を true にする（ゲスト k はプレイヤー ID L+k を担当）
            var players = settingsCopy.players;
            if (players) {
                var k = 0;
                while (k < guests.length) {
                    var pid = hostLen2 + k;
                    if (players[pid]) {
                        players[pid].name = guests[k].name;
                        players[pid].isHuman = true;
                    }
                    k = k + 1;
                }
            }
            // ホスト端末の driver は isHuman かつリモート操作でない行のローカル入力を読むため、
            // ゲスト枠とホスト行以外の人間枠は CPU にする
            // 段階7-B8a: 添字 0〜L-1（ホストの行）の isHuman は、渡された settings の値を保つ。L+g 以降は false。
            if (players) {
                var q = hostLen2 + guests.length;
                while (q < players.length) {
                    if (players[q]) {
                        players[q].isHuman = false;
                    }
                    q = q + 1;
                }
            }
            // 段階6-4c: roomApplied が true のときだけ、部屋設定（色・control・CPU化）を players に反映する
            if (roomApplied === true && players) {
                // a. 各ホスト行(0〜L-1)の colorIdx/control を players[0〜L-1] に設定
                //    control === 'cpu' のときはその行を CPU 化し（isHuman=false、name の末尾に '(CPU)'）、
                //    control は元の値を残す（CONTROLS に 'cpu' は無いため上書きしない）。colorIdx は従来どおり反映。
                //    それ以外は従来どおり（CONTROLS の id のときのみ control を上書き、isHuman は変更しない）。
                var rows = hostRows();
                // 使用済み色を記録（a と b で使った色を除外するため）
                var usedColors = {};
                var hr = 0;
                while (hr < rows.length && hr < players.length) {
                    if (players[hr]) {
                        players[hr].colorIdx = rows[hr].colorIdx;
                        usedColors[rows[hr].colorIdx] = true;
                        var rc = rows[hr].control;
                        if (rc === 'cpu') {
                            players[hr].isHuman = false;
                            players[hr].name = players[hr].name + '(CPU)';
                            // players[hr].control は変更しない（元の値を残す）
                        }
                        else if (typeof rc === 'string') {
                            var c2 = 0;
                            var rcOk = false;
                            var ctrlList = C.CONTROLS;
                            while (c2 < ctrlList.length) {
                                if (ctrlList[c2].id === rc) {
                                    rcOk = true;
                                    break;
                                }
                                c2 = c2 + 1;
                            }
                            if (rcOk) {
                                players[hr].control = rc;
                            }
                        }
                    }
                    hr = hr + 1;
                }
                // b. 各ゲスト k の colorIdx / control / isHuman / name を反映（プレイヤー ID は L+k）
                var k2 = 0;
                while (k2 < guests.length) {
                    var pid = hostLen2 + k2;
                    var gslot = guestSlot[guests[k2].peerId];
                    if (players[pid] && gslot !== undefined) {
                        players[pid].colorIdx = gslot.colorIdx;
                        usedColors[gslot.colorIdx] = true;
                        if (gslot.control === 'cpu') {
                            players[pid].isHuman = false;
                            players[pid].name = guests[k2].name + '(CPU)';
                        }
                        else if (gslot.control !== undefined && gslot.control !== null) {
                            // CONTROLS の id のときだけ control を変更
                            var controls = C.CONTROLS;
                            var c = 0;
                            var isValidControl = false;
                            while (c < controls.length) {
                                if (controls[c].id === gslot.control) {
                                    isValidControl = true;
                                    break;
                                }
                                c = c + 1;
                            }
                            if (isValidControl) {
                                players[pid].control = gslot.control;
                            }
                        }
                    }
                    k2 = k2 + 1;
                }
                // c. 残りの枠（index >= L + ゲスト数）に未使用色を小さい順に割り当て
                var q2 = hostLen2 + guests.length;
                while (q2 < players.length) {
                    if (players[q2]) {
                        var ci = 0;
                        while (ci < C.ROOM_COLOR_COUNT && usedColors[ci]) {
                            ci = ci + 1;
                        }
                        if (ci < C.ROOM_COLOR_COUNT) {
                            players[q2].colorIdx = ci;
                            usedColors[ci] = true;
                        }
                    }
                    q2 = q2 + 1;
                }
            }
            var sessionGuests = [];
            k = 0;
            while (k < guests.length) {
                var gslot2 = guestSlot[guests[k].peerId];
                // 段階7-B8a: ゲスト k の操作するプレイヤー ID は L + k
                var entry = { peerId: guests[k].peerId, yourIds: [hostLen2 + k] };
                // 段階6-5c: 準備確認の期限切れ開始でキックされたゲストは kickedAtStart: true（init は送るが sync は送らない）
                if (kickedPeerIds !== undefined && kickedPeerIds.indexOf(guests[k].peerId) >= 0) {
                    entry.kickedAtStart = true;
                }
                // 段階6-4c: roomApplied が true かつ control==='cpu' のゲストだけ autopilot:true を付ける
                if (roomApplied === true && gslot2 !== undefined && gslot2.control === 'cpu') {
                    entry.autopilot = true;
                }
                sessionGuests.push(entry);
                k = k + 1;
            }
            // 段階6-4d-2b: pendingMode===true なら keepOpen:true/onOther を渡し、試合中の新規接続を join が保留する
            var nsOpts = {
                settings: settingsCopy,
                peerTransport: peerT, // non-null: onLinkOpen で代入済み
                guests: sessionGuests,
                now: now,
                onEvent: onEvent !== undefined ? onEvent : function () { },
                onKick: onKick,
                // 5-11g-2: 試合中のゲスト inRoom 受信で控室フラグを立てる（returnToRoom 後の即時開始で使用）
                onInRoom: markInRoom,
                syncMode: C.SYNC_MODE,
                graceCycles: C.SYNC_GRACE_CYCLES
            };
            if (pendingMode) {
                nsOpts.keepOpen = true;
                nsOpts.onOther = function (peerId, msg) {
                    if (join) {
                        join.feed(peerId, msg);
                    }
                };
            }
            var sess = null;
            try {
                // peerT は status==='open' のとき onLinkOpen で設定済みのため非 null
                sess = LTS.netsession.createHost(nsOpts);
                // 段階6-13: 試合中の session 参照を保持（buildLastMatchRecord で state を参照するため）
                lastSession = sess;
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
        }
        // 段階6-10d: ゲスト peerId ごとの「今は新鮮な RTT 平均(ms)」を返す。
        // rttAveragers[peerId].average() が null でなく、かつ lastAckAt[peerId] が
        // LOBBY_PING_STALE_SEC 以内なら Math.round した平均を返す。それ以外は null。
        // keepAlive の送信側と pings() で共通に使う（msg.rtt は従来と同一）。
        function freshRtt(peerId) {
            var av = rttAveragers[peerId];
            if (av === undefined) {
                return null;
            }
            var avg = av.average();
            if (avg === null) {
                return null;
            }
            var ack = lastAckAt[peerId];
            if (ack === undefined) {
                return null;
            }
            if (now() - ack > C.LOBBY_PING_STALE_SEC * 1000) {
                return null;
            }
            return Math.round(avg);
        }
        // 段階6-10d: ゲストと同じ並びで freshRtt の結果を返す。毎回新しい配列。
        // destroyed でも例外を出さず空配列を返す。
        function pings() {
            if (destroyed) {
                return [];
            }
            var out = [];
            var g = 0;
            while (g < guests.length) {
                out.push(freshRtt(guests[g].peerId));
                g = g + 1;
            }
            return out;
        }
        var lobby = {
            state: function () {
                return currentState;
            },
            tick: function () {
                if (destroyed) {
                    return;
                }
                // 5-12d-2: シグナリング切断後の再接続試行。status に関わらず（playing 中も）毎 tick 行うため、status 判定より前に置く。
                tickSignaling();
                // 段階6-4d-1b: kickGuest 後の猶予時間が経過した接続を閉じる。peerT が無ければ何もしない。
                if (peerT) {
                    var nowMs = now();
                    for (var closePid in kickClose) {
                        if (nowMs >= kickClose[closePid]) {
                            try {
                                peerT.closePeer(Number(closePid));
                            }
                            catch (e) { }
                            delete kickClose[closePid];
                        }
                    }
                }
                // 段階6-4d-2b: pendingMode===true で試合中は join.tick() を回し、保留ゲストの hello/切断を処理する（syncGuests は呼ばない）。
                if (pendingMode && status === 'playing' && join) {
                    join.tick();
                }
                // 5-11d-3: 予告中（status==='starting'）も、参加・離脱・名簿送付を処理するため tick を続ける
                if (status !== 'open' && status !== 'starting') {
                    return;
                }
                if (!join || !peerT) {
                    return;
                }
                join.tick();
                // 段階6-6: 部屋の生存確認（status が open/starting のブロック内）。同 tick の syncGuests で closePeer の結果を guests に反映させるため syncGuests の前に置く。
                checkRoomLiveness();
                syncGuests();
                // 5-11d-2: 変化があれば最新の名簿を全ゲストへ送る（重複送信は sendRosters で抑制）。
                // 5-11d-3: 予告中も新規参加ゲストへの名簿送付のため送る。
                sendRosters();
                // 段階6-4a: 部屋情報を全ゲストへ送る（重複送信は sendRooms で抑制）。
                sendRooms();
                // 段階6-5c: 準備確認つき開始（pendingSettings が null のときだけ動く）
                if (status === 'starting' && pendingSettings === null && readySettings !== null) {
                    syncGuests();
                    if (guests.length === 0) {
                        returnFromReady('no-guests');
                        return;
                    }
                    var rs = readyState();
                    if (rs.allReady) {
                        // 全員 ready：そのまま開始する
                        var s = readySettings;
                        readySettings = null;
                        var sess = launch(s);
                        readyMatchId = null;
                        if (sess !== null) {
                            heldSession = sess;
                        }
                        return;
                    }
                    if (now() >= readyDeadline) {
                        // 期限到達：未 ready のゲストをキックして開始する（全員未 ready なら開始しない）
                        var kickedIds = [];
                        var g = 0;
                        while (g < guests.length) {
                            var pid = guests[g].peerId;
                            var gslot = guestSlot[pid];
                            if (gslot === undefined || gslot.ready !== true) {
                                kickedIds.push(pid);
                            }
                            g = g + 1;
                        }
                        if (kickedIds.length === guests.length) {
                            returnFromReady('ready-timeout');
                            return;
                        }
                        var s2 = readySettings;
                        readySettings = null;
                        var sess2 = launch(s2, kickedIds);
                        readyMatchId = null;
                        if (sess2 !== null) {
                            heldSession = sess2;
                        }
                        return;
                    }
                }
                if (status === 'starting' && pendingSettings !== null) {
                    // 5-11g-2: 離脱で全員が控室になった場合の予告打ち切り
                    maybeCutNotice();
                    var nowMs = now();
                    if (nowMs >= startAt) {
                        // 予告期限到達：ゲスト一覧を最新にしてから開始条件を再確認
                        syncGuests();
                        if (guests.length === 0) {
                            status = 'open';
                            error = 'no-guests';
                            pendingSettings = null;
                            skipWhenAllIn = false;
                            immediateStart = false;
                            notifiedPeers = {};
                            startAt = 0;
                            refreshState();
                            emitChange();
                            return;
                        }
                        // 段階7-B8a: ホストの行数 L を加算する
                        if (typeof pendingSettings.count !== 'number' || pendingSettings.count < guests.length + hostRows().length) {
                            status = 'open';
                            error = 'too-many-guests';
                            pendingSettings = null;
                            skipWhenAllIn = false;
                            immediateStart = false;
                            notifiedPeers = {};
                            startAt = 0;
                            refreshState();
                            emitChange();
                            return;
                        }
                        // 条件を満たす：launch を実行し、できた session を内部に保持する（takeSession で受け渡し）
                        var sess = launch(pendingSettings);
                        pendingSettings = null;
                        skipWhenAllIn = false;
                        immediateStart = false;
                        notifiedPeers = {};
                        startAt = 0;
                        if (sess !== null) {
                            heldSession = sess;
                        }
                        // launch が失敗した場合は status==='failed'／error が launch 内で設定済み（session は保持しない）
                        return;
                    }
                    // まだ期限前：通知済みでないゲスト（予告中に参加したゲスト）に残り秒を送る
                    var remaining = Math.ceil((startAt - nowMs) / 1000);
                    if (remaining >= 1 && remaining <= 60) {
                        var g = 0;
                        while (g < guests.length) {
                            var pid = guests[g].peerId;
                            if (!notifiedPeers[pid]) {
                                try {
                                    peerT.send(pid, { type: 'startNotice', sec: remaining });
                                }
                                catch (e) { }
                                notifiedPeers[pid] = true;
                            }
                            g = g + 1;
                        }
                    }
                }
            },
            // 5-12g-1: 全ゲストへ {type:'keepAlive', seq} を 1 秒間隔で送る。
            // 段階5-12e-1a: 全ゲストに同じ seq で送り、そのゲストの直近 RTT 平均が得られ鮮度以内なら rtt を載せる。
            // destroyed / 対象外の status / peerT なし / 間隔未達 は何もしない（例外を投げない）。
            // tick() からは呼ばず、main.ts の loop / setInterval から呼び出す。
            heartbeat: function () {
                if (destroyed) {
                    return;
                }
                if (status !== 'open' && status !== 'starting' && status !== 'playing') {
                    return;
                }
                if (!peerT) {
                    return;
                }
                var t = now();
                if (lastKeepAliveAt !== null && t - lastKeepAliveAt < C.KEEPALIVE_INTERVAL_SEC * 1000) {
                    return;
                }
                lastKeepAliveAt = t;
                keepAliveSeq = keepAliveSeq + 1;
                var seq = keepAliveSeq;
                // 送信時刻を記録（直近最大 8 件）
                keepAliveSendTimes[seq] = t;
                sendTimesOrder.push(seq);
                while (sendTimesOrder.length > 8) {
                    var oldSeq = sendTimesOrder[0];
                    sendTimesOrder.shift();
                    delete keepAliveSendTimes[oldSeq];
                }
                // ゲストから外れた peerId の averager / 最終 ack 時刻を捨てる
                var guestSet = {};
                var g2 = 0;
                while (g2 < guests.length) {
                    guestSet[guests[g2].peerId] = true;
                    g2 = g2 + 1;
                }
                for (var pid in rttAveragers) {
                    if (!guestSet[pid]) {
                        delete rttAveragers[pid];
                        delete lastAckAt[pid];
                    }
                }
                var g = 0;
                while (g < guests.length) {
                    var peerId = guests[g].peerId;
                    var msg = { type: 'keepAlive', seq: seq };
                    var rtt = freshRtt(peerId);
                    if (rtt !== null) {
                        msg.rtt = rtt;
                    }
                    try {
                        peerT.send(peerId, msg);
                    }
                    catch (e) { }
                    keepAliveSent[peerId] = true;
                    g = g + 1;
                }
                // 段階6-6: pendingMode のとき、保留中の各ゲストにも keepAlive を送る（rtt は載せない）
                if (pendingMode && join) {
                    var pends = join.pendingList();
                    var p = 0;
                    while (p < pends.length) {
                        var ppid = pends[p].peerId;
                        try {
                            peerT.send(ppid, { type: 'keepAlive', seq: seq });
                        }
                        catch (e) { }
                        keepAliveSent[ppid] = true;
                        p = p + 1;
                    }
                }
                // 段階7-1b: 経路取得（ROUTE_UPDATE_SEC 間隔、初回は即時）。保留中は対象外。
                // status の条件は heartbeat と同じ（playing 中も取得する）。コールバック内で destroyed / 対象外ゲストは無視する。
                if (lastRouteAt === null || t - lastRouteAt >= C.ROUTE_UPDATE_SEC * 1000) {
                    lastRouteAt = t;
                    var transport = peerT; // この関数の冒頭で !peerT ガード済みのため非 null
                    var g = 0;
                    while (g < guests.length) {
                        var peerId = guests[g].peerId;
                        (function (pid2) {
                            transport.getRoute(pid2, function (info) {
                                if (destroyed) {
                                    return;
                                }
                                var found = false;
                                var k = 0;
                                while (k < guests.length) {
                                    if (guests[k].peerId === pid2) {
                                        found = true;
                                        break;
                                    }
                                    k = k + 1;
                                }
                                if (!found) {
                                    return;
                                }
                                var prev = guestRoute[pid2];
                                var nextRoute = (prev !== undefined) ? prev.route : null;
                                if (info.route !== null) {
                                    nextRoute = info.route;
                                }
                                var changed = false;
                                if (prev === undefined) {
                                    if (nextRoute !== null) {
                                        changed = true;
                                    }
                                }
                                else if (prev.route !== nextRoute) {
                                    changed = true;
                                }
                                guestRoute[pid2] = { route: nextRoute, rttMs: info.rttMs };
                                if (changed) {
                                    sendRooms();
                                    refreshState();
                                    emitChange();
                                }
                            });
                        })(peerId);
                        g = g + 1;
                    }
                }
            },
            // TODO(type): settings は game/settings と同じ構造（netlobby では players と count のみ使用）
            start: function (settings) {
                if (!startConditionOk(settings)) {
                    refreshState();
                    emitChange();
                    return null;
                }
                return launch(settings);
            },
            // 5-11d-3: 開始予告付きで試合を開始する。予告中も部屋は開いたまま（join.start()/peerT.lock() は呼ばない）。
            // 開始条件の検査は start() と同じ。条件を満たすとき status='starting' にし、保持した settings に基づき
            // tick() で launch() する（takeSession() で受け渡す）。
            requestStart: function (settings, reqOpts) {
                if (!startConditionOk(settings)) {
                    refreshState();
                    emitChange();
                    return false;
                }
                error = null;
                status = 'starting';
                // 設定のディープコピーを保持（launch までの間、呼び出し側の変更を受けない）
                pendingSettings = JSON.parse(JSON.stringify(settings));
                skipWhenAllIn = (reqOpts !== undefined && reqOpts.skipWhenAllIn === true);
                immediateStart = false;
                notifiedPeers = {};
                if (skipWhenAllIn && allInRoom()) {
                    // 全ゲストが控室にいる：予告なしで即時開始（startAt は now() で、次の tick で launch）
                    immediateStart = true;
                    startAt = now();
                    // startNotice は送らない
                }
                else {
                    startAt = now() + noticeSec * 1000;
                    // 現在のゲスト全員に startNotice を送る（予告中に参加したゲストには tick で残り秒を送る）
                    if (peerT) {
                        var g = 0;
                        while (g < guests.length) {
                            var pid = guests[g].peerId;
                            try {
                                peerT.send(pid, { type: 'startNotice', sec: noticeSec });
                            }
                            catch (e) { }
                            notifiedPeers[pid] = true;
                            g = g + 1;
                        }
                    }
                }
                refreshState();
                emitChange();
                return true;
            },
            // 5-11d-3: 予告から launch された session を一度だけ返す（start() で作った session は返さない）。なければ null。
            takeSession: function () {
                var sess = heldSession;
                heldSession = null;
                return sess;
            },
            // 5-11d-3: 予告中の残り秒(ceil、0 未満にならない)。予告待ち以外は null。
            startCountdown: function () {
                if (status !== 'starting' || pendingSettings === null) {
                    return null;
                }
                if (immediateStart) {
                    return null;
                }
                var remaining = Math.ceil((startAt - now()) / 1000);
                if (remaining < 0) {
                    return 0;
                }
                return remaining;
            },
            // 試合後も部屋を維持して再開する（ホストが「開設をやめる」まで同じ部屋コードを使う）。
            // status==='playing' のときだけ有効。peerT.unlock()/join.reopen() で新規参加を再受付し、
            // 切断済みゲストを guests から除外する。session / host 自体の破棄は呼び出し側（match/main）が行う。
            returnToRoom: function () {
                if (status !== 'playing') {
                    return false;
                }
                // 段階6-13: 試合終了後も lastSession を保持し、次の launch で上書きされるまで
                // buildLastMatchRecord() で戦績を組み立てられる（currentMatchId も保持する）。destroy で null。
                // 段階6-4d-2b: pendingMode===true では launch で lock しないため、ここでも unlock しない（join.reopen()/tick() は従来どおり）。
                if (!pendingMode && peerT) {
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
                syncGuests(); // 切断したゲストを guests から外す（ゲスト0人なら確定も解除する）
                // 段階6-6: 復帰時点で生存確認時刻を再初期化し、試合中の長時間滞在をペナルティにしない（保留ゲストも含める）
                var t = now();
                var g2 = 0;
                while (g2 < guests.length) {
                    roomSeen[guests[g2].peerId] = t;
                    g2 = g2 + 1;
                }
                if (pendingMode && join) {
                    var pends = join.pendingList();
                    var p3 = 0;
                    while (p3 < pends.length) {
                        roomSeen[pends[p3].peerId] = t;
                        p3 = p3 + 1;
                    }
                }
                // 段階6-4a: 全ゲストの ready を false に戻す
                for (var pid in guestSlot) {
                    var gs = guestSlot[pid];
                    if (gs !== undefined) {
                        gs.ready = false;
                    }
                }
                // 段階6-5b: 準備確認も取り消す
                readyMatchId = null;
                // 5-11d-2: 名簿送信記録をクリアし、全員に名簿を再送する
                rosterLastKey = {};
                // 段階6-4a: room 送信記録もクリアし、最新の部屋情報を再送する
                roomLastKey = {};
                // 段階5-12e-1a: 試合前の古い RTT 値をロビーに出さないよう、全ゲストの averager と最終 ack 時刻をリセットする
                rttAveragers = {};
                lastAckAt = {};
                sendRosters();
                sendRooms();
                refreshState();
                emitChange();
                // 段階6-4d-3: confirmed が true のままなら promotePending 内で何もしない
                promotePending();
                return true;
            },
            // 段階6-4a: 部屋を確定する。open でゲスト 1 人以上のときだけ成功し true を返す。
            // 既に確定済みなら追加の処理なく true を返す。失敗時は error（'not-open' / 'no-guests'）を設定し false。
            confirm: function () {
                if (destroyed || status !== 'open') {
                    error = 'not-open';
                    refreshState();
                    emitChange();
                    return false;
                }
                syncGuests();
                if (guests.length === 0) {
                    error = 'no-guests';
                    refreshState();
                    emitChange();
                    return false;
                }
                if (confirmed) {
                    return true;
                }
                confirmed = true;
                roomApplied = true;
                error = null;
                refreshState();
                emitChange();
                sendRooms();
                return true;
            },
            // 段階6-4a: 部屋の確定を解除する。確定中のときだけ有効。
            // confirm と同じ順序（refreshState → emitChange → sendRooms）に揃える。
            unconfirm: function () {
                // 段階6-5c: 準備確認中は確定を解除しない
                if (readySettings !== null) {
                    return;
                }
                if (confirmed) {
                    confirmed = false;
                    // 段階6-5b: 準備確認も取り消す
                    if (readyMatchId !== null) {
                        readyMatchId = null;
                        var g = 0;
                        while (g < guests.length) {
                            var pid = guests[g].peerId;
                            var gs = guestSlot[pid];
                            if (gs !== undefined) {
                                gs.ready = false;
                            }
                            g = g + 1;
                        }
                    }
                    refreshState();
                    emitChange();
                    sendRooms();
                    // 段階6-4d-3: 確定解除で保留ゲストを到着順に自動追加する
                    promotePending();
                }
            },
            // 段階6-4d-1b: ゲストを部屋から退出させる（open、確定中を含む）。成功で true。
            kickGuest: function (peerId) {
                return kickGuest(peerId);
            },
            // 段階6-4a: 部屋の現在の状態（confirmed と slots のコピー）を返す。
            // 毎回新しいオブジェクトで、destroyed でも例外を出さない。
            roomState: function () {
                return { confirmed: confirmed, slots: roomSlots() };
            },
            // 段階6-5b: 準備確認を始める。成功で matchId を返す。
            beginReadyCheck: function () {
                return beginReadyCheck();
            },
            // 段階6-5b: 準備確認を取り消す。
            cancelReadyCheck: function () {
                cancelReadyCheck();
            },
            // 段階6-5c: 準備確認つきで開始する（確定中のみ）。成功で true。
            requestReadyStart: function (settings) {
                return requestReadyStart(settings);
            },
            // 段階6-5c: 準備確認の残り秒(ceil、0未満にならない)。準備確認中以外は null。
            readyStartRemaining: function () {
                return readyStartRemaining();
            },
            // 段階6-5b: 準備状態を返す。ready はゲスト参加順。
            readyState: function () {
                return readyState();
            },
            // 段階6-4d-2a: 保留中の名前を到着順で返す。pendingMode が false または join が null なら []。
            pendingList: function () {
                if (!pendingMode) {
                    return [];
                }
                if (!join) {
                    return [];
                }
                var src = join.pendingList();
                var result = [];
                var i = 0;
                while (i < src.length) {
                    result.push({ name: src[i].name });
                    i = i + 1;
                }
                return result;
            },
            // 段階6-10d: ゲストと同じ並びの RTT 平均(ms)。未測定・古い値は null。毎回新しい配列。
            pings: pings,
            // 段階6-10d: ホスト自身の操作タイプ/colorIdx を部屋画面から変更する。
            setHostOwn: setHostOwn,
            takeSwapped: takeSwapped,
            // 段階7-1b: ゲスト参加順の経路情報の配列。未取得は { route: null, rttMs: null }。
            // 返した値を書き換えても内部に影響しない。destroyed なら空配列。
            routes: function () {
                if (destroyed) {
                    return [];
                }
                var out = [];
                var g = 0;
                while (g < guests.length) {
                    var pid = guests[g].peerId;
                    var r = guestRoute[pid];
                    if (r === undefined) {
                        out.push({ route: null, rttMs: null });
                    }
                    else {
                        out.push({ route: r.route, rttMs: r.rttMs });
                    }
                    g = g + 1;
                }
                return out;
            },
            // 段階6-13: 直前/現在の試合ID（launch で決定、destroy で null。returnToRoom 後は次の launch まで保持される。destroyed でも例外なし。）
            lastMatchId: function () {
                return currentMatchId;
            },
            // 段階6-13: 直前/現在の試合の戦績記録を組み立てる（サーバ加算はトラックB4。ここでは組み立てのみ）。
            // 試合中（session.state.ended === true）でない場合は null。毎回新しいオブジェクトを返し、外部書き換えの影響を受けない。
            buildLastMatchRecord: function () {
                try {
                    var sess2 = lastSession;
                    if (sess2 === null) {
                        return null;
                    }
                    var state = sess2.state;
                    if (!state || state.ended !== true) {
                        return null;
                    }
                    var players = state.players;
                    var inputs = [];
                    var i = 0;
                    while (i < players.length) {
                        var p = players[i];
                        inputs.push({
                            id: p.id,
                            name: p.name,
                            isHuman: p.isHuman === true,
                            isGuestAccount: /^ゲスト[0-9]+$/.test(p.name),
                            kicked: p.kicked === true
                        });
                        i = i + 1;
                    }
                    var input = {
                        matchId: currentMatchId !== null ? currentMatchId : '',
                        aborted: state.aborted === true,
                        winnerId: state.winner ? state.winner.id : null,
                        players: inputs
                    };
                    return LTS.netutil.buildMatchRecord(input);
                }
                catch (e) {
                    return null;
                }
            },
            roundsPlayed: function () {
                return roundsPlayed;
            },
            destroy: function () {
                if (destroyed) {
                    return;
                }
                destroyed = true;
                // 段階6-4a: 部屋の確定状態とゲストスロット記録をリセットする
                confirmed = false;
                roomApplied = false;
                hostOwn = null; // 段階6-10d: ホスト自身の設定もクリアする
                hostSwapped = false; // 段階6-11b-2a: 交換通知フラグもクリアする
                guestSlot = {};
                roomLastKey = {};
                swappedPeers = {};
                kickClose = {};
                roomSeen = {};
                keepAliveSent = {};
                guestRoute = {};
                // 段階6-5b: 準備確認もリセットする
                readyMatchId = null;
                // 段階6-13: 試合IDとセッション参照をリセットする
                currentMatchId = null;
                lastSession = null;
                // 段階6-5c: 準備確認つき開始の状態もリセットする
                readySettings = null;
                readyDeadline = 0;
                // 5-12d-2: シグナリング再接続状態をすべて停止する（destroy 後は reconnect を呼ばない）
                sigLost = false;
                sigAttempts = 0;
                sigInFlight = false;
                // 5-11d-3: 予告から launch され、まだ takeSession されていない session はここで破棄する。
                // start() で直接返した session の破棄は従来どおり呼び出し側（match.destroy）が行う。
                if (heldSession) {
                    try {
                        heldSession.destroy();
                    }
                    catch (e) { }
                    heldSession = null;
                }
                pendingSettings = null;
                skipWhenAllIn = false;
                immediateStart = false;
                notifiedPeers = {};
                startAt = 0;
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
        // 5-11e-1: ゲストが最後に受信した名簿・startNotice
        var roster = [];
        var startNoticeSec = null;
        var lastRosterJson = null;
        // 5-11e-1: 新しい init が届いたら startNoticeSec を null に戻すための前回値
        var lastInitCount = 0;
        // 5-11e-2: takeMatch で消費した client.initCount の値（初期値 0）。
        // hasNewMatch() は client.initCount > consumedInit で新しい試合の有無を判定する。
        var consumedInit = 0;
        // 段階5-12e-1b: ホストから最後に受信した keepAlive の rtt(ms)。waiting のときだけ出力。
        var pingMs = null;
        // 段階6-7b: ゲスト側の部屋・準備確認・キック状態
        var room = null; // 最後に受信した room（slots / pending はコピー済み）
        var lastRoomJson = null; // room の重複抑止用キー（swapped:true のときは毎回受信）
        var readyCheckId = null; // 最後に受信した readyCheck の matchId
        var lastReadyReplied = null; // 最後に guest.notifyReady を送った matchId
        var kicked = false; // roomKick を受信したら true（接続はここで閉じない）
        var pendingJoin = false; // welcome.pending で参加保留中。you >= 0 の room で false に戻る
        var ownName = null; // welcome の name（無ければ opts.name）
        var currentState = {
            status: status,
            roomId: roomId,
            error: error,
            roster: roster,
            startNoticeSec: startNoticeSec,
            pingMs: pingMs,
            room: room,
            readyCheckId: readyCheckId,
            kicked: kicked,
            pendingJoin: pendingJoin,
            ownName: ownName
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
                error: error,
                roster: roster.slice(),
                startNoticeSec: startNoticeSec,
                pingMs: pingMs,
                room: room,
                readyCheckId: readyCheckId,
                kicked: kicked,
                pendingJoin: pendingJoin,
                ownName: ownName
            };
        }
        // 5-11e-2: 新しい init が届いていて、まだ takeMatch で受け取っていないか。
        // destroyed でなく、guest!==null、guest.client()!==null、client.initCount > consumedInit のとき true。
        // 例外を投げない。
        function hasNewMatch() {
            if (destroyed) {
                return false;
            }
            if (guest === null) {
                return false;
            }
            var cl = guest.client();
            if (cl === null) {
                return false;
            }
            return cl.initCount > consumedInit;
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
            // 段階5-12e-1b: 失敗時は控室の pingMs もクリアする（host-lost 後などに古い RTT を出さない）
            pingMs = null;
            // 段階6-7b: 保留中の参加・未返信の readyCheck はリセットする（room / kicked / ownName は残す）
            pendingJoin = false;
            readyCheckId = null;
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
                    pendingJoin = (r.pending === true);
                    ownName = (typeof r.name === 'string') ? r.name : name;
                    status = (guest !== null) ? guest.status() : 'waiting';
                    refreshState();
                    emitChange();
                },
                onEvent: onEvent,
                // 5-11e-1 / 段階6-7b: ロビーメッセージ（roster / startNotice / room / readyCheck / roomKick）の受信
                onLobbyMessage: function (msg) {
                    if (destroyed) {
                        return;
                    }
                    if (msg.type === 'roster') {
                        var json = JSON.stringify(msg.names);
                        if (json === lastRosterJson) {
                            return;
                        }
                        roster = msg.names.slice();
                        lastRosterJson = json;
                        refreshState();
                        emitChange();
                    }
                    else if (msg.type === 'startNotice') {
                        startNoticeSec = msg.sec;
                        refreshState();
                        emitChange();
                    }
                    else if (msg.type === 'room') {
                        // swapped:true は色交換などで毎回反映する。それ以外は同一内容なら重複送信として無視する。
                        if (msg.swapped !== true && JSON.stringify(msg) === lastRoomJson) {
                            return;
                        }
                        lastRoomJson = JSON.stringify(msg);
                        // slots / pending を要素ごとにコピー（内部の書き換えを防ぐ）
                        var slotsCopy = [];
                        var si = 0;
                        while (si < msg.slots.length) {
                            var s = msg.slots[si];
                            var slotCopy = { name: s.name, kind: s.kind, control: s.control, colorIdx: s.colorIdx, ready: s.ready };
                            if (s.route !== undefined) {
                                slotCopy.route = s.route;
                            }
                            slotsCopy.push(slotCopy);
                            si = si + 1;
                        }
                        var pendingCopy = [];
                        var pi = 0;
                        while (pi < msg.pending.length) {
                            var pend = msg.pending[pi];
                            pendingCopy.push({ name: pend.name });
                            pi = pi + 1;
                        }
                        room = { confirmed: msg.confirmed, you: msg.you, slots: slotsCopy, pending: pendingCopy, swapped: msg.swapped };
                        // 保留中の参加がこの room で成立した（you >= 0）
                        if (pendingJoin === true && msg.you >= 0) {
                            pendingJoin = false;
                        }
                        refreshState();
                        emitChange();
                    }
                    else if (msg.type === 'readyCheck') {
                        readyCheckId = msg.matchId;
                        // 保留中・試合中（taken）でなければ即座に ready を返す。taken のときは returnToRoom で返信する。
                        if (pendingJoin !== true && taken === false && guest !== null) {
                            if (guest.notifyReady(msg.matchId)) {
                                lastReadyReplied = msg.matchId;
                            }
                        }
                        refreshState();
                        emitChange();
                    }
                    else if (msg.type === 'roomKick') {
                        kicked = true;
                        // 接続は閉じない（ホストが約1秒後に閉じる）。error は上書きしない。
                        refreshState();
                        emitChange();
                    }
                    else if (msg.type === 'reject') {
                        // 段階7-B7: 保留中の参加要求が拒否された（重複名など）。保留中でなければ無視する。
                        if (pendingJoin === true) {
                            setFailed(msg.reason);
                        }
                    }
                }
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
                    if (gst === 'playing') {
                        // 5-11e-2: 新しい試合の init がまだ takeMatch で消費されていなければ待機に戻し、
                        // 既に届いていれば playing のままにする（1 試合目の init 受信後は従来どおり playing）。
                        var target = hasNewMatch() ? 'playing' : 'waiting';
                        if (status !== target) {
                            status = target;
                            refreshState();
                            emitChange();
                        }
                    }
                    else if (gst === 'joining' || gst === 'waiting') {
                        if (status !== gst) {
                            status = gst;
                            refreshState();
                            emitChange();
                        }
                    }
                    // 5-11e-1: 新しい init が届いたら startNoticeSec を null に戻す（taken の間は tick そのものを呼ばないためここでは監視しない）。
                    var cl2 = guest.client();
                    if (cl2 !== null && cl2.initCount > lastInitCount) {
                        lastInitCount = cl2.initCount;
                        if (startNoticeSec !== null) {
                            startNoticeSec = null;
                            refreshState();
                            emitChange();
                        }
                    }
                    // 段階5-12e-1b: pingMs を client.hostRtt から反映。
                    // waiting のときだけ client.hostRtt を出し、それ以外や hostDead では null にする。
                    // 値が変わったときだけ refreshState + emitChange（毎 tick は呼ばない）。
                    //   cl3.linkState !== 'hostDead' は到達不能：gst==='waiting'/'playing' の時点で
                    //   waiting/playing の分岐で hostDead なら setFailed('host-lost') で return しており、
                    //   ここには到達しない。status==='waiting' なら cl3 !== null も常に真
                    //   （netsession.ts statusString: waiting ⟺ client!==null && !inited）だが、
                    //   型ガードとして cl3 !== null を残す。
                    var cl3 = guest.client();
                    var newPing = null;
                    if (status === 'waiting' && cl3 !== null) {
                        newPing = cl3.hostRtt;
                    }
                    if (newPing !== pingMs) {
                        pingMs = newPing;
                        refreshState();
                        emitChange();
                    }
                }
            },
            // 5-11e-2: hasNewMatch()（createGuestLobby スコープのローカル関数）で新しい試合の有無を判定する。
            // ゲストセッションを MatchHandle に引き渡す。取得後は lobby.tick() が guest.tick() を呼ばず、
            // 以後の駆動は MatchHandle が行う（二重 tick 防止）。host-lost は MatchHandle 側（linkState === 'hostDead'）
            // で検出する（5-10b-3）。
            // opts.keepRoom === true のときは guest セッションを破棄せずロビーが保持し続ける（連続試合用）。
            // match.createGuest は throw しない（src/match.ts 行57-102 に throw 文なし）ため try/catch は入れない。
            takeMatch: function (readInput, opts) {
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
                if (!hasNewMatch()) {
                    return null;
                }
                var handle;
                if (opts !== undefined && opts.keepRoom === true) {
                    handle = LTS.match.createGuest(guest, { readInput: readInput, ownsGuest: false });
                }
                else {
                    handle = LTS.match.createGuest(guest, { readInput: readInput });
                }
                taken = true;
                // hasNewMatch() で guest.client() !== null を確認済みのため非nullアサーション
                consumedInit = guest.client().initCount;
                return handle;
            },
            // 5-11e-2: 新しい試合の有無を公開（createGuestLobby スコープの同名ローカル関数をそのまま公開）。
            hasNewMatch: hasNewMatch,
            // 5-11e-2: 試合後の控室復帰。成功時は taken=false、status = hasNewMatch() ? 'playing' : 'waiting'、
            // startNoticeSec は変更しない（結果画面の間に届いた予告を残す）、refreshState と emitChange を 1 回行い true を返す。
            // 以下のいずれかに該当すると false を返し何も変えない：destroyed / guest===null / taken===false /
            // status==='failed' または 'closed' / client.linkState==='hostDead'。
            returnToRoom: function () {
                if (destroyed) {
                    return false;
                }
                if (guest === null) {
                    return false;
                }
                if (taken === false) {
                    return false;
                }
                if (status === 'failed' || status === 'closed') {
                    return false;
                }
                var cl = guest.client();
                if (cl !== null && cl.linkState === 'hostDead') {
                    return false;
                }
                // 段階6-7b: 試合中に届いた readyCheck の未返信 matchId を先に保存し、null に戻す（emit 時点で state に反映済みにする）
                var rid = readyCheckId;
                readyCheckId = null;
                taken = false;
                status = hasNewMatch() ? 'playing' : 'waiting';
                // startNoticeSec は変更しない
                refreshState();
                emitChange();
                // 5-11g-3: 控室(waiting)に戻ったときだけホストへ知らせる。新しい試合がすでに届いている('playing')ときは送らない。
                if (status === 'waiting' && guest !== null) {
                    guest.notifyInRoom();
                }
                // 段階6-7b: 保留中の readyCheck があればここで返信する。notifyReady の戻り値が true のときだけ lastReadyReplied を更新する。
                if (status === 'waiting' && rid !== null && rid !== lastReadyReplied && pendingJoin !== true && guest !== null) {
                    if (guest.notifyReady(rid)) {
                        lastReadyReplied = rid;
                    }
                }
                return true;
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
            // 段階6-7b: ホストへ roomSet を送る。
            // 何も送らず false を返す条件: destroyed / guest===null / status!=='waiting' / pendingJoin / kicked / taken。
            // 形式検査: msg が object で control / colorIdx の少なくとも一方がある。
            //   control があるなら LTS.netutil.isValidControl(control, CONTROLS の id 一覧) が真、
            //   colorIdx があるなら 0 以上 ROOM_COLOR_COUNT 未満の整数(Number.isInteger)。
            //   未知のキーは送らない（control / colorIdx のみ取り出して guest.sendRoomSet に渡す）。
            // 戻り値は guest.sendRoomSet の結果。ローカルの room は書き換えない（ホストからの room を待つ）。
            setOwn: function (msg) {
                if (destroyed === true) {
                    return false;
                }
                if (guest === null) {
                    return false;
                }
                if (status !== 'waiting') {
                    return false;
                }
                if (pendingJoin === true) {
                    return false;
                }
                if (kicked === true) {
                    return false;
                }
                if (taken === true) {
                    return false;
                }
                if (msg === null || typeof msg !== 'object') {
                    return false;
                }
                var hasControl = typeof msg.control === 'string';
                var hasColorIdx = typeof msg.colorIdx === 'number';
                if (hasControl === false && hasColorIdx === false) {
                    return false;
                }
                if (hasControl === true) {
                    var allowedIds = [];
                    var c = 0;
                    var controls = C.CONTROLS;
                    while (c < controls.length) {
                        allowedIds.push(controls[c].id);
                        c = c + 1;
                    }
                    if (typeof LTS.netutil !== 'object' || LTS.netutil === null || typeof LTS.netutil.isValidControl !== 'function') {
                        return false;
                    }
                    if (LTS.netutil.isValidControl(msg.control, allowedIds) === false) {
                        return false;
                    }
                }
                var colorIdxValue = undefined;
                if (hasColorIdx === true) {
                    var rawCi = msg.colorIdx;
                    if (typeof rawCi !== 'number' || Number.isInteger(rawCi) === false || rawCi < 0 || rawCi >= C.ROOM_COLOR_COUNT) {
                        return false;
                    }
                    colorIdxValue = rawCi;
                }
                // 未知のキーは送らない（control / colorIdx のみ取り出して渡す）
                var sendMsg = {};
                if (hasControl === true) {
                    sendMsg.control = msg.control;
                }
                if (hasColorIdx === true) {
                    sendMsg.colorIdx = colorIdxValue;
                }
                return guest.sendRoomSet(sendMsg);
            },
            destroy: function () {
                if (destroyed) {
                    return;
                }
                destroyed = true;
                releaseResources();
                // failed のあとでも error は消さない（status のみ closed にする）
                status = 'closed';
                pingMs = null; // 段階5-12e-1b: destroy 後は pingMs を null にする
                refreshState();
                // destroy 後は onChange を呼ばない
            }
        };
        return lobby;
    }
    return { createHostLobby: createHostLobby, createGuestLobby: createGuestLobby };
})();
//# sourceMappingURL=netlobby.js.map