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
            yourIds: [],
            showPersonality: false,
            cycle: 0,
            phase: 'countdown',
            winnerId: null,
            needResync: false,
            stalled: false,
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
                if (client.phase !== 'playing')
                    return;
                if (client.cycle < 1)
                    return;
                if (client.view.ended)
                    return;
                client.frameInCycle++;
                if (sendAck && client.frameInCycle >= LTS.config.CYCLE_FRAMES && client.ackedCycle !== client.cycle) {
                    transport.send({ type: 'syncOk', cycle: client.cycle, input: client.heldInput });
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
                extrapolatedSinceSync = 0;
                client.stalled = false;
                return;
            }
            // inited でなければ sync は無視する。
            if (!client.inited) {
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
            // 今回の tick で sync を適用した
            gotSyncThisFrame = true;
            extrapolatedSinceSync = 0;
            client.stalled = false;
            // applyPlayers が false を返したら needResync = true（自動では戻さない）。
            if (!LTS.snapshot.applyPlayers(view, syncMsg.players)) {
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
        });
        return client;
    }
    return {
        create: create
    };
})();
//# sourceMappingURL=client.js.map