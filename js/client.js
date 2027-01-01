"use strict";
/* ============================================================
 * client.js - ゲームクライアント（Session とネットワーククライアントで使用）
 *  補間は extrapolate.ts(LTS.extrapolate)で行い、sync を受信しないframeだけ tick() で適用する。
 *  古い sync の判定は補間で進む view.frame ではなく、最後に適用した sync の frame で行う。
 *  GameClient はゲーム状態作成を呼ばず、GameState も参照しない（ViewState のみ）。
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.client = (function () {
    'use strict';
    // ゲームクライアントを作成する。
    function create(opts) {
        var transport = opts.transport;
        var onEvent = opts.onEvent;
        var sendAck = opts.sendAck !== false; // 既定 true
        var doExtrapolate = opts.extrapolate !== false; // 既定 true
        // 最後に適用した sync の frame（古い sync 判定用）。init でも -1 に戻す。
        var lastSyncFrame = -1;
        // sync を受信しないで補間で進めた連続frame数（CLIENT_MAX_EXTRAPOLATE で上限）
        var extrapolatedSinceSync = 0;
        // 累計tick数（resync送信間隔判定用。initでリセットしない）
        var tickCount = 0;
        // 最後にresyncを送信したtickCount。-1で未送信。
        var lastResyncAt = -1;
        // 時計(ms)。opts.now があればそれを使い、無ければ tickCount*1000/FPS（tick 由来）
        // tickCount を参照するクロージャなので、tickCount の宣言より後ろで定義する。
        var nowFn = opts.now !== undefined ? opts.now : function () { return tickCount * 1000 / LTS.config.FPS; };
        // 最後に sync/hold/init を受けた時刻(ms)。lost/kicked 判定用
        var lastSignalAt = 0;
        // 最後に何らかの信号(keepAlive を含む)を受けた時刻(ms)。hostDead 判定用
        // nowFn は直上で定義済みなので、ここで nowFn() を評価して初期化する（巻き上げで打ち消されない）。
        var lastAnyAt = nowFn();
        // kicked 中に ended の sync を受けて onKickedMatchEnd を通知済みか（1回だけ通知するため）
        var kickedMatchEndNotified = false;
        // linkState を遷移させる（後戻りしない。同じ状態なら何もしない）。
        // hostDead へ遷移したときだけ onHostLost を1回呼ぶ。
        function setLink(s) {
            var _a, _b;
            if (client.linkState === s)
                return;
            client.linkState = s;
            (_a = opts.onLinkChange) === null || _a === void 0 ? void 0 : _a.call(opts, s);
            if (s === 'hostDead') {
                (_b = opts.onHostLost) === null || _b === void 0 ? void 0 : _b.call(opts);
            }
        }
        // lobbyWatch: init 前と試合終了後（試合中でない状態）で、keepAlive を含む
        // 無音が LOBBY_HOST_DEAD_SEC 続いたら hostDead にする。
        // opts.lobbyWatch !== true のときは何もしない（ホスト端末自身のクライアントなど）。
        // linkState が 'hostDead' なら何もしない（後戻りしない）。
        function lobbyWatch() {
            if (!opts.lobbyWatch)
                return;
            if (client.linkState === 'hostDead')
                return;
            var C = LTS.config;
            var EPS = 1e-6;
            if (nowFn() - lastAnyAt >= C.LOBBY_HOST_DEAD_SEC * 1000 - EPS) {
                setLink('hostDead');
            }
        }
        // view は同一参照を保ち、中身だけ更新する。
        var view = { frame: 0, countFrame: 0, ended: false, players: [] };
        // 今回の tick で sync を適用したか（init で false、sync 適用時に true）
        var gotSyncThisFrame = false;
        // 確認済みの path/spin の長さ（ack 作成用）
        var confirmedPath = [];
        var confirmedSpin = [];
        var client = {
            view: view,
            inited: false,
            initCount: 0,
            linkState: 'ok',
            yourIds: [],
            showPersonality: false,
            cycle: 0,
            phase: 'countdown',
            winnerId: null,
            needResync: false,
            stalled: false,
            syncApplied: 0,
            rejectedMsgs: 0,
            aborted: false,
            pings: [],
            hostRtt: null,
            heldInput: 0,
            frameInCycle: 0,
            ackedCycle: 0,
            setInput: function (rel) {
                if (rel === -1 || rel === 1) {
                    client.heldInput = rel;
                }
                // rel === 0 は無視
            },
            tick: function () {
                if (!client.inited) {
                    lobbyWatch();
                    return;
                }
                tickCount++;
                var C = LTS.config;
                var EPS = 1e-6;
                if (!client.view.ended && client.linkState !== 'hostDead') {
                    var tNow = nowFn();
                    if (tNow - lastAnyAt >= C.CLIENT_HOST_DEAD_SEC * 1000 - EPS) {
                        setLink('hostDead');
                    }
                    else if (client.linkState !== 'kicked' && tNow - lastSignalAt >= C.CLIENT_KICKED_SEC * 1000 - EPS) {
                        setLink('kicked');
                    }
                    else if (client.linkState === 'ok' && tNow - lastSignalAt >= C.CLIENT_LOST_MSG_SEC * 1000 - EPS) {
                        setLink('lost');
                    }
                }
                else if (client.view.ended) {
                    lobbyWatch();
                }
                if (gotSyncThisFrame) {
                    gotSyncThisFrame = false;
                    client.stalled = false;
                    extrapolatedSinceSync = 0;
                }
                else if (doExtrapolate) {
                    if (extrapolatedSinceSync < LTS.config.CLIENT_MAX_EXTRAPOLATE) {
                        LTS.extrapolate.step(view, client.phase);
                        extrapolatedSinceSync++;
                        client.stalled = false;
                    }
                    else {
                        // 上限に達したら補間せず view を止める（match 終了後は stalled を立てない）
                        client.stalled = !view.ended;
                    }
                }
                // needResync が true のとき、CYCLE_FRAMES tick 以上経過（または未送信）で resync を送る。
                // kicked 中は syncOk/resync を送信しない。
                if (client.linkState !== 'kicked' && client.needResync && !client.view.ended) {
                    if (lastResyncAt < 0 || tickCount - lastResyncAt >= LTS.config.CYCLE_FRAMES) {
                        transport.send({ type: 'resync' });
                        lastResyncAt = tickCount;
                    }
                }
                if (client.phase !== 'playing')
                    return;
                if (client.cycle < 1)
                    return;
                if (client.view.ended)
                    return;
                client.frameInCycle++;
                if (sendAck && client.linkState !== 'kicked' && client.frameInCycle >= LTS.config.SYNC_ACK_FRAME && client.ackedCycle !== client.cycle) {
                    transport.send({ type: 'syncOk', cycle: client.cycle, input: client.heldInput, lens: client.ackLens() });
                    client.ackedCycle = client.cycle;
                    client.heldInput = 0;
                }
            },
            ackLens: function () {
                var out = [];
                for (var i = 0; i < confirmedPath.length; i++) {
                    out.push({ pathLen: confirmedPath[i], spinLen: confirmedSpin[i] });
                }
                return out;
            }
        };
        // 配列のコピーを返すヘルパー（参照共有を避けるため）
        function copyNumberArray(arr) {
            var out = [];
            for (var i = 0; i < arr.length; i++) {
                out.push(arr[i]);
            }
            return out;
        }
        // 受信ハンドラを登録する。
        transport.onMessage(function (msg) {
            var _a;
            // ホスト停止中は全メッセージを無視する。
            if (client.linkState === 'hostDead') {
                return;
            }
            try {
                // メッセージサイズ（stringify 例外/undefined は Infinity で拒否）
                var bytes = Infinity;
                try {
                    bytes = JSON.stringify(msg).length;
                }
                catch (e) {
                    bytes = Infinity;
                }
                var r = LTS.validate.checkDown(msg, bytes);
                if (!r.ok) {
                    client.rejectedMsgs++;
                    return;
                }
                // ロビーメッセージ（startNotice / roster / room / readyCheck）：init 前でも届き、リンク状態や時刻には触らない
                if (msg.type === 'startNotice' || msg.type === 'roster' || msg.type === 'room' || msg.type === 'readyCheck' || msg.type === 'roomKick' || msg.type === 'reject') {
                    if (opts.onLobbyMessage) {
                        try {
                            if (msg.type === 'roster') {
                                opts.onLobbyMessage({ type: 'roster', names: msg.names.slice() });
                            }
                            else if (msg.type === 'room') {
                                // slots/pending はコピーを新規オブジェクトに作って渡す（参照共有を避ける）。
                                // swapped は undefined のときはキー自体を付けない。
                                var outSlots = [];
                                var si = 0;
                                while (si < msg.slots.length) {
                                    var slot = msg.slots[si];
                                    var outSlot = {
                                        name: slot.name, kind: slot.kind, control: slot.control, colorIdx: slot.colorIdx, ready: slot.ready
                                    };
                                    if (slot.route !== undefined) {
                                        outSlot.route = slot.route;
                                    }
                                    outSlots.push(outSlot);
                                    si++;
                                }
                                var outPending = [];
                                var pi = 0;
                                while (pi < msg.pending.length) {
                                    outPending.push({ name: msg.pending[pi].name });
                                    pi++;
                                }
                                var roomOut = {
                                    type: 'room',
                                    confirmed: msg.confirmed,
                                    you: msg.you,
                                    slots: outSlots,
                                    pending: outPending
                                };
                                if (msg.swapped !== undefined) {
                                    roomOut.swapped = msg.swapped;
                                }
                                opts.onLobbyMessage(roomOut);
                            }
                            else if (msg.type === 'readyCheck') {
                                opts.onLobbyMessage({ type: 'readyCheck', matchId: msg.matchId });
                            }
                            else if (msg.type === 'reject') {
                                // 段階7-B7: welcome の後に届く reject（保留ゲストの重複名など）を onLobbyMessage に渡す
                                opts.onLobbyMessage({ type: 'reject', reason: msg.reason });
                            }
                            else {
                                opts.onLobbyMessage(msg.type === 'roomKick' ? { type: 'roomKick' } : msg);
                            }
                        }
                        catch (e) {
                            // コールバック例外は拒否扱いにしない（rejectedMsgs を増やさない）
                        }
                    }
                    return;
                }
                if (msg.type === 'keepAlive') {
                    // 着信あり：lastAnyAt だけリセット（lastSignalAt は戻さない）。init 前でも有効。
                    lastAnyAt = nowFn();
                    // 段階5-12e-1b: keepAlive の rtt を hostRtt に保存。
                    // validate.checkDown で rtt は「未定義」または「有限の 0 以上の整数」に保証済みのため、
                    // 未定義なら null、それ以外はそのまま msg.rtt を代入する（追加の型・範囲チェックは不要）。
                    client.hostRtt = (msg.rtt === undefined) ? null : msg.rtt;
                    // 同じ seq の keepAliveAck を返す。send の例外は他の処理に影響させない。
                    try {
                        transport.send({ type: 'keepAliveAck', seq: msg.seq });
                    }
                    catch (e) {
                        // send 失敗は無害に無視（lastAnyAt / hostRtt の更新は維持する）
                    }
                    return;
                }
                if (msg.type === 'init') {
                    // --- init を受信 ---
                    var initMsg = msg;
                    // view.players を id 順に newViewPlayer で作る（ビューを置き換えず中身を更新）
                    var newPlayers = [];
                    for (var i = 0; i < initMsg.players.length; i++) {
                        newPlayers.push(LTS.snapshot.newViewPlayer(initMsg.players[i]));
                    }
                    view.players = newPlayers;
                    client.yourIds = copyNumberArray(initMsg.yourIds);
                    client.showPersonality = initMsg.showPersonality;
                    client.frameInCycle = 0;
                    client.ackedCycle = 0;
                    client.heldInput = 0;
                    client.cycle = 0;
                    client.phase = 'countdown';
                    client.winnerId = null;
                    client.needResync = false;
                    lastSyncFrame = -1;
                    view.frame = 0;
                    view.countFrame = 0;
                    view.ended = false;
                    // confirmedPath/confirmedSpin を初期化
                    confirmedPath = [];
                    confirmedSpin = [];
                    for (var i = 0; i < initMsg.players.length; i++) {
                        confirmedPath.push(0);
                        confirmedSpin.push(0);
                    }
                    client.inited = true;
                    client.initCount++;
                    client.aborted = false;
                    client.pings = [];
                    client.hostRtt = null; // 新しい試合の開始なので RTT はリセット（控室で測定し直すまで null）
                    extrapolatedSinceSync = 0;
                    client.stalled = false;
                    // リンク状態と時刻を初期化
                    lastSignalAt = nowFn();
                    lastAnyAt = nowFn();
                    kickedMatchEndNotified = false;
                    setLink('ok');
                    return;
                }
                // inited でなければそれ以降は無視する。
                if (!client.inited) {
                    return;
                }
                if (msg.type === 'hold') {
                    // 着信あり：無音タイマーをリセットし、lost から ok に戻す（view/cycle は変更しない）。
                    lastSignalAt = nowFn();
                    lastAnyAt = nowFn();
                    if (client.linkState === 'lost') {
                        setLink('ok');
                    }
                    return;
                }
                if (msg.type !== 'sync') {
                    return;
                }
                var syncMsg = msg;
                // 古いメッセージなら無視する。view.frame は補間で進むため、
                // 最後に適用した sync の frame (lastSyncFrame) と比較する。
                if (syncMsg.frame < lastSyncFrame) {
                    return;
                }
                // キック中は ended の sync だけ適用する。それ以外は無視（タイマーも戻さない）。
                if (client.linkState === 'kicked') {
                    if (syncMsg.ended !== true) {
                        return;
                    }
                    // ended の sync：onKickedMatchEnd を1回だけ通知する。
                    if (!kickedMatchEndNotified) {
                        kickedMatchEndNotified = true;
                        (_a = opts.onKickedMatchEnd) === null || _a === void 0 ? void 0 : _a.call(opts);
                    }
                }
                // cycle が変更された場合は frameInCycle をリセットしてから cycle を更新する。
                // phase が 'countdown' のあいだの cycle=0 同士では何も起きない。
                if (syncMsg.cycle !== client.cycle) {
                    if (!(client.phase === 'countdown' && client.cycle === 0 && syncMsg.cycle === 0)) {
                        client.frameInCycle = 0;
                    }
                    client.cycle = syncMsg.cycle;
                }
                // view の各項目を msg から更新する。
                lastSyncFrame = syncMsg.frame;
                view.frame = syncMsg.frame;
                view.countFrame = syncMsg.countFrame;
                view.ended = syncMsg.ended;
                client.phase = syncMsg.phase;
                client.winnerId = syncMsg.winnerId;
                // 中断は終端状態。一度 true になったら戻さない（init を除く）。
                if (syncMsg.aborted === true)
                    client.aborted = true;
                // pings は undefined なら直前の値を保持し、ある場合はコピーを保存（参照共有しない）。
                if (syncMsg.pings !== undefined) {
                    client.pings = copyNumberArray(syncMsg.pings);
                }
                // 今回の tick で sync を適用した
                gotSyncThisFrame = true;
                extrapolatedSinceSync = 0;
                client.stalled = false;
                client.syncApplied++;
                // applyPlayers の結果で needResync を更新。
                // full===true かつ applyPlayers が true を返したら needResync=false にする。
                // full===false の場合は needResync を変更しない（false に戻さない）。
                var applied = LTS.snapshot.applyPlayers(view, syncMsg.players);
                if (syncMsg.full === true && applied) {
                    client.needResync = false;
                    lastResyncAt = -1;
                }
                else if (!applied) {
                    client.needResync = true;
                }
                // 確認済み長を記録（applyPlayers の直後）
                confirmedPath = [];
                confirmedSpin = [];
                for (var i = 0; i < view.players.length; i++) {
                    var vp = view.players[i];
                    confirmedPath.push(vp.path.length);
                    confirmedSpin.push(vp.spinCells === null ? 0 : vp.spinCells.length);
                }
                // events を順に見て通知する（applyPlayers の後）。
                // type が 'turn' のものは ev.id が yourIds に含まれる場合だけ、
                // それ以外の type はすべて通知する。
                if (onEvent) {
                    for (var i = 0; i < syncMsg.events.length; i++) {
                        var ev = syncMsg.events[i];
                        if (ev.type === 'turn') {
                            var isYours = false;
                            for (var j = 0; j < client.yourIds.length; j++) {
                                if (client.yourIds[j] === ev.id) {
                                    isYours = true;
                                    break;
                                }
                            }
                            if (!isYours) {
                                continue;
                            }
                        }
                        onEvent(ev, syncMsg.frame);
                    }
                }
                // キックでなければタイマーをリセットし、lost から ok に戻す。
                if (client.linkState !== 'kicked') {
                    lastSignalAt = nowFn();
                    lastAnyAt = nowFn();
                    if (client.linkState === 'lost') {
                        setLink('ok');
                    }
                }
            }
            catch (e) {
                // 予期しない例外も破棄扱い（クライアントを落とさない）
                client.rejectedMsgs++;
            }
        });
        // 切断（ホスト停止）検出：transport.onClose があれば hostDead へ遷移させる。
        transport.onClose(function () {
            setLink('hostDead');
        });
        return client;
    }
    return {
        create: create
    };
})();
//# sourceMappingURL=client.js.map