"use strict";
/* ============================================================
 * host.js - ゲームホスト（通信用。未使用・挙動不変）
 *
 * 責務:
 *  - GameState の唯一の所有者。host.create 内で LTS.game.createGame を呼び、
 *    その後は host 内部のみが state を更新する。外部から state を差し替えない。
 *  - 乱数は createGame / AI 内でホストのみが引く。クライアントは乱数を引かない。
 *  - 入力は peerId でピアを特定し検証する（メッセージ内の playerId は信用しない）。
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.host = (function () {
    'use strict';
    var C = LTS.config;
    // ゲームホストを作成する。
    // opts.settings は LTS.game.createGame にそのまま渡す。
    function create(opts) {
        var state = LTS.game.createGame(opts.settings);
        var version = opts.version || '0.0.0';
        var settings = opts.settings;
        // 静的プレイヤー情報（init で1回だけ送る）
        var staticPlayers = [];
        for (var i = 0; i < state.players.length; i++) {
            var p = state.players[i];
            staticPlayers.push({ id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman });
        }
        // ピアごとの内部状態を構築
        var peers = [];
        for (var i = 0; i < opts.peers.length; i++) {
            var src = opts.peers[i];
            peers.push({
                peerId: src.peerId,
                yourIds: src.yourIds,
                syncEveryFrame: src.syncEveryFrame,
                held: 0,
                sentLens: [],
                lastAckCycle: 0,
                endedSynced: false,
                pending: []
            });
        }
        // 各ピアに init を送信
        var showPersonality = !!settings.showPersonality;
        for (var i = 0; i < peers.length; i++) {
            var peer = peers[i];
            opts.transport.send(peer.peerId, {
                type: 'init',
                version: version,
                players: staticPlayers,
                yourIds: peer.yourIds,
                showPersonality: showPersonality
            });
        }
        // 1フレーム分のイベント退避用（全ピア判定後に空にする）
        var pendingEvents = [];
        var stats = {
            syncSent: 0,
            syncOkAccepted: 0,
            syncOkRejected: 0,
            takeCalls: 0,
            takeOnNonRide: 0
        };
        // リモート入力の取り出し口（driver に渡す）
        var remote = {
            has: function (id) {
                for (var i = 0; i < peers.length; i++) {
                    if (peers[i].yourIds[0] === id)
                        return true;
                }
                return false;
            },
            take: function (id) {
                stats.takeCalls++;
                var targetPeer = null;
                var targetPlayer = null;
                for (var i = 0; i < peers.length; i++) {
                    if (peers[i].yourIds[0] === id) {
                        targetPeer = peers[i];
                        break;
                    }
                }
                for (var i = 0; i < state.players.length; i++) {
                    if (state.players[i].id === id) {
                        targetPlayer = state.players[i];
                        break;
                    }
                }
                if (targetPeer && targetPlayer && targetPlayer.state !== 'ride') {
                    stats.takeOnNonRide++;
                }
                var h = targetPeer ? targetPeer.held : 0;
                if (targetPeer)
                    targetPeer.held = 0;
                return h;
            }
        };
        // 受信メッセージ処理（syncOk のみ処理）
        opts.transport.onMessage(function (peerId, msg) {
            if (msg.type !== 'syncOk')
                return;
            var peer = null;
            for (var i = 0; i < peers.length; i++) {
                if (peers[i].peerId === peerId) {
                    peer = peers[i];
                    break;
                }
            }
            if (!peer)
                return; // 該当ピアが無ければ無視（なりすまし等）
            var input = msg.input;
            var ok = false;
            if (input === -1 || input === 0 || input === 1) {
                if (typeof msg.cycle === 'number') {
                    if (Math.abs(LTS.protocol.cycleDiff(msg.cycle, state.cycle)) <= C.SYNC_CYCLE_TOLERANCE) {
                        ok = true;
                    }
                }
            }
            if (ok) {
                stats.syncOkAccepted++;
                if (input === -1 || input === 1) {
                    peer.held = input;
                }
                // input === 0 は held を変更しない
                peer.lastAckCycle = msg.cycle;
            }
            else {
                stats.syncOkRejected++;
            }
        });
        // 1frame進める（sync の送信を含む）
        function tick() {
            var advanced = LTS.game.beginFrame(state);
            if (advanced) {
                LTS.game.advance(state, LTS.driver.collectCommands(state, remote));
            }
            // 今回分のイベントを退避し、state.events はクリア
            for (var ei = 0; ei < state.events.length; ei++) {
                pendingEvents.push(state.events[ei]);
            }
            state.events.length = 0;
            // 各ピアの pending キューに今回分のイベントを追加（未送信分は次フレームまで保持）
            for (var pi = 0; pi < peers.length; pi++) {
                var peer = peers[pi];
                for (var ei = 0; ei < pendingEvents.length; ei++) {
                    peer.pending.push(pendingEvents[ei]);
                }
            }
            var anySent = false;
            for (var pi = 0; pi < peers.length; pi++) {
                var peer = peers[pi];
                var sendSync = false;
                if (state.phase === 'countdown') {
                    sendSync = true;
                }
                else if (state.ended) {
                    if (!peer.endedSynced) {
                        sendSync = true;
                        peer.endedSynced = true;
                    }
                }
                else if (state.phase === 'playing') {
                    if (peer.syncEveryFrame) {
                        sendSync = true;
                    }
                    else if ((state.playFrame - 1) % C.CYCLE_FRAMES === 0) {
                        sendSync = true;
                    }
                }
                if (sendSync) {
                    // turn は peer.yourIds に含まれる id のものだけ、他は全部
                    var events = [];
                    for (var ei = 0; ei < peer.pending.length; ei++) {
                        var ev = peer.pending[ei];
                        if (ev.type === 'turn') {
                            var isYours = false;
                            for (var yi = 0; yi < peer.yourIds.length; yi++) {
                                if (peer.yourIds[yi] === ev.id) {
                                    isYours = true;
                                    break;
                                }
                            }
                            if (!isYours)
                                continue;
                        }
                        events.push(ev);
                    }
                    peer.pending = []; // 送信したらキューを空にする
                    var players = LTS.snapshot.makePlayers(state, peer.sentLens);
                    var syncMsg = {
                        type: 'sync',
                        cycle: state.cycle,
                        frame: state.frame,
                        playFrame: state.playFrame,
                        countFrame: state.countFrame,
                        phase: state.phase,
                        ended: state.ended,
                        winnerId: state.winner ? state.winner.id : null,
                        full: false,
                        players: players,
                        events: events
                    };
                    opts.transport.send(peer.peerId, syncMsg);
                    stats.syncSent++;
                    anySent = true;
                    // sentLens を現在の state で更新
                    var newLens = [];
                    for (var i = 0; i < state.players.length; i++) {
                        var sp = state.players[i];
                        newLens.push({ pathLen: sp.path.length, spinLen: sp.spinCells ? sp.spinCells.length : 0 });
                    }
                    peer.sentLens = newLens;
                }
            }
            // 全ピアについて判定が終わった後に pendingEvents を空にする
            pendingEvents.length = 0;
        }
        return {
            state: state,
            tick: tick,
            remote: remote,
            stats: stats
        };
    }
    return {
        create: create
    };
})();
//# sourceMappingURL=host.js.map