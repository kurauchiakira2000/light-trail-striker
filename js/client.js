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
        // 連続無信号tick数（ホストからの sync/hold/keepAlive などの着信でリセット。lost/kicked 判定に使用）
        var silentTicks = 0;
        // 連続無任意信号tick数（hold/keepAlive/sync などあらゆる着信でリセット。hostDead 判定に使用）
        var anySignalTicks = 0;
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
                if (!client.inited)
                    return;
                tickCount++;
                // ホストからの無信号が続くと linkState を遷移させる（ok→lost→kicked→hostDead、後戻りなし）。
                if (!client.view.ended && client.linkState !== 'hostDead') {
                    silentTicks++;
                    anySignalTicks++;
                }
                if (anySignalTicks >= LTS.config.CLIENT_HOST_DEAD_SEC * LTS.config.FPS) {
                    setLink('hostDead');
                }
                else if (client.linkState !== 'kicked' && silentTicks >= LTS.config.CLIENT_KICKED_SEC * LTS.config.FPS) {
                    setLink('kicked');
                }
                else if (client.linkState === 'ok' && silentTicks >= LTS.config.CLIENT_LOST_MSG_SEC * LTS.config.FPS) {
                    setLink('lost');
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
                if (sendAck && client.linkState !== 'kicked' && client.frameInCycle >= LTS.config.CYCLE_FRAMES && client.ackedCycle !== client.cycle) {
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
                    client.aborted = false;
                    client.pings = [];
                    extrapolatedSinceSync = 0;
                    client.stalled = false;
                    // リンク状態とタイマーを初期化
                    silentTicks = 0;
                    anySignalTicks = 0;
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
                    silentTicks = 0;
                    anySignalTicks = 0;
                    if (client.linkState === 'lost') {
                        setLink('ok');
                    }
                    return;
                }
                if (msg.type === 'keepAlive') {
                    // 着信あり：anySignal タイマーだけリセット（silentTicks は戻さない）。
                    anySignalTicks = 0;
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
                    silentTicks = 0;
                    anySignalTicks = 0;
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