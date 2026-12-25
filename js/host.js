"use strict";
/* ============================================================
 * host.js - ゲームホスト（lens/resync/full、kick・keepAlive・hold・resend、validate・レート制限、中断 aborted の sync 送信）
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
        // 同期モードと猶予 cycle 数を決定（maxLag: 許容する遅れ cycle 数。grace なら graceCycles、strict なら 0）
        var syncMode = opts.syncMode || C.SYNC_MODE;
        var graceCycles = opts.graceCycles !== undefined ? opts.graceCycles : C.SYNC_GRACE_CYCLES;
        var maxLag = (syncMode === 'grace') ? graceCycles : 0;
        // ゲストは sync 受信後 (SYNC_ACK_FRAME-1) frame 後に syncOk を返すぶん。RTT から引く
        var GUEST_ACK_DELAY_MS = (C.SYNC_ACK_FRAME - 1) * 1000 / C.FPS;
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
                yourIds: src.yourIds.slice(),
                syncEveryFrame: src.syncEveryFrame,
                ackRequired: src.ackRequired !== false, // 未指定なら true
                remoteControl: src.remoteControl !== false, // 未指定なら true（false のピアはネットワーク入力で操作せず、remote.has の対象外）
                held: 0,
                sentLens: [],
                confirmedLens: state.players.map(function () { return { pathLen: 0, spinLen: 0 }; }),
                needFull: false,
                lastAckCycle: 0,
                lastAckTick: -1,
                endedSynced: false,
                kicked: false,
                pending: [],
                // ackRequired:false のピアは LTS.netutil を参照しない（ローカル Session で netutil 未読込でも動くため）
                rtt: (src.ackRequired !== false) && LTS.netutil ? LTS.netutil.createRttAverager(C.PING_WINDOW) : null,
                sendLog: [],
                lastRttAt: -1
            });
        }
        // 統計（kickedAtStart 処理で stats.kicks を使うため、init 送信より前に宣言する）
        var stats = {
            syncSent: 0,
            syncOkAccepted: 0,
            pingSamples: 0, // 受理された syncOk から得た RTT サンプル累計
            kicks: 0, // キック累計
            syncOkRejected: 0,
            takeCalls: 0,
            takeOnNonRide: 0,
            waitFrames: 0,
            holdSent: 0, // 待機中に健全ピアへ送った hold 累計
            resendSent: 0, // 待機中に遅れピアへ再送した sync 累計
            keepAliveSent: 0, // キック後ピアへ送った keepAlive 累計
            resyncReceived: 0,
            fullSent: 0,
            rejectedMsgs: 0, // validate で拒否した受信メッセージ累計
            rateLimited: 0 // レート制限で拒否した syncOk 累計
        };
        // 開始時キック(kickedAtStart): 準備確認の期限切れなどで開始時点でキック済みのピア。
        // kickPlayer で ride/spin/explode を fade にし、stats.kicks を増やし、opts.onKick を try/catch で通知する。
        // kickedAtStart 未指定・false のとき、このループは何も行わず挙動は完全に従来どおり。
        // init は続く送信ループで従来どおり送る（kicked だからといって init を省略しない）。
        // playing 以降のこのピアへの sync 送信は、tick の通常キック判定（peer.kicked === true は対象外）で止まる。
        for (var pi = 0; pi < peers.length; pi++) {
            var srcPeer = opts.peers[pi];
            if (srcPeer.kickedAtStart === true) {
                var peer = peers[pi];
                peer.kicked = true;
                for (var yi = 0; yi < peer.yourIds.length; yi++) {
                    LTS.game.kickPlayer(state, peer.yourIds[yi]);
                }
                stats.kicks++;
                if (opts.onKick) {
                    try {
                        opts.onKick(peer.peerId, peer.yourIds.slice());
                    }
                    catch (e) { }
                }
            }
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
        // 直近の tick が待機だったか（waiting() で返す）
        var waitingFlag = false;
        var tickCount = 0; // ホスト内 tick 累計（待機中も毎 tick インクリメント）
        var waitTicks = 0; // 待機中の連続 tick 数（待機解除で0に戻す）
        var keepAliveSeq = 0; // keepAlive の連番（単調増加）
        // lens 検証: Array で長さ===players.length、各要素が object で pathLen/spinLen が整数かつ 0 以上、
        // pathLen <= 現在の state.players[i].path.length、spinLen <= spinCells 長
        function validateLens(lens) {
            if (!Array.isArray(lens))
                return false;
            if (lens.length !== state.players.length)
                return false;
            for (var i = 0; i < lens.length; i++) {
                var l = lens[i];
                if (typeof l !== 'object' || l === null)
                    return false;
                if (!Number.isInteger(l.pathLen) || !Number.isInteger(l.spinLen))
                    return false;
                if (l.pathLen < 0 || l.spinLen < 0)
                    return false;
                var sp = state.players[i];
                if (l.pathLen > sp.path.length)
                    return false;
                if (l.spinLen > (sp.spinCells ? sp.spinCells.length : 0))
                    return false;
            }
            return true;
        }
        // 各プレイヤーについて、その yourIds を持つ ackRequired なピア（owner）の RTT を pings に格納する。
        // owner なし（ホスト自身・CPU 等）＝ -1、キック・未測定・average 無し・1 秒以上無応答 ＝ -2、それ以外は移動平均の整数 ms。
        function computePings() {
            var out = [];
            for (var i = 0; i < state.players.length; i++) {
                var owner = null;
                for (var pi = 0; pi < peers.length; pi++) {
                    var cand = peers[pi];
                    if (cand.ackRequired && cand.yourIds.indexOf(i) >= 0) {
                        owner = cand;
                        break;
                    }
                }
                if (!owner) {
                    out.push(-1);
                    continue;
                }
                if (owner.kicked) {
                    out.push(-2);
                    continue;
                }
                if (owner.rtt === null) {
                    out.push(-2);
                    continue;
                }
                var avg = owner.rtt.average();
                if (avg === null) {
                    out.push(-2);
                    continue;
                }
                if (now() - owner.lastRttAt >= C.PING_NO_RESPONSE_MS) {
                    out.push(-2);
                    continue;
                }
                out.push(Math.round(avg));
            }
            return out;
        }
        // リモート入力の取り出し口（driver に渡す）
        var remote = {
            has: function (id) {
                for (var i = 0; i < peers.length; i++) {
                    // remoteControl が true のピアのみ remote.has の対象とする。
                    // yourIds が空配列でも yourIds[0] は undefined となり undefined === number は false になるため例外にはならない
                    if (peers[i].remoteControl !== false && peers[i].yourIds.length > 0 && peers[i].yourIds[0] === id)
                        return true;
                }
                return false;
            },
            take: function (id) {
                stats.takeCalls++;
                var targetPeer = null;
                var targetPlayer = null;
                for (var i = 0; i < peers.length; i++) {
                    if (peers[i].remoteControl !== false && peers[i].yourIds.length > 0 && peers[i].yourIds[0] === id) {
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
        // 時計（未指定は Date.now）とピアごとレートリミッタ
        var now = opts.now || Date.now;
        var rate = LTS.validate.createRateLimiter(now);
        // syncOk と resync を処理。入力は validate.checkUp とレート制限(syncOk のみ)を通す
        opts.transport.onMessage(function (peerId, msg) {
            try {
                // メッセージサイズ（stringify 例外/undefined は Infinity で拒否）
                var bytes = Infinity;
                try {
                    bytes = JSON.stringify(msg).length;
                }
                catch (e) {
                    bytes = Infinity;
                }
                var r = LTS.validate.checkUp(msg, bytes);
                if (!r.ok) {
                    stats.rejectedMsgs++;
                    return;
                }
                // syncOk のみピアごとレート制限。拒否時は syncOkRejected を増やさない。
                if (msg.type === 'syncOk') {
                    if (!rate.allow(peerId)) {
                        stats.rateLimited++;
                        return;
                    }
                }
                var peer = null;
                for (var i = 0; i < peers.length; i++) {
                    if (peers[i].peerId === peerId) {
                        peer = peers[i];
                        break;
                    }
                }
                if (!peer)
                    return; // 該当ピアが無ければ無視（なりすまし等）
                if (msg.type === 'resync') {
                    if (peer.ackRequired) {
                        peer.needFull = true;
                        stats.resyncReceived++;
                    }
                    return;
                }
                if (msg.type === 'inRoom') {
                    if (opts.onInRoom) {
                        try {
                            opts.onInRoom(peerId);
                        }
                        catch (e) { }
                    }
                    return;
                }
                if (msg.type !== 'syncOk')
                    return;
                var input = msg.input;
                var ok = false;
                if (input === -1 || input === 0 || input === 1) {
                    if (typeof msg.cycle === 'number') {
                        if (Math.abs(LTS.protocol.cycleDiff(msg.cycle, state.cycle)) <= C.SYNC_CYCLE_TOLERANCE) {
                            ok = true;
                        }
                    }
                }
                // lens 検証（msg.lens が存在する場合のみ）
                if (ok && msg.lens) {
                    ok = validateLens(msg.lens);
                }
                if (ok) {
                    stats.syncOkAccepted++;
                    if (input === -1 || input === 1) {
                        peer.held = input;
                    }
                    // input === 0 は held を変更しない
                    peer.lastAckCycle = msg.cycle;
                    peer.lastAckTick = tickCount; // 最後に ack を受理した tick
                    // sync 送信時刻からの RTT サンプル（ゲスト補正を差し引く。同一 cycle の重複 ack は splice で二重計上防止）
                    var tNow = now();
                    if (peer.rtt) {
                        for (var li = 0; li < peer.sendLog.length; li++) {
                            if (peer.sendLog[li].cycle === msg.cycle) {
                                var sample = tNow - peer.sendLog[li].t - GUEST_ACK_DELAY_MS;
                                if (sample < 0)
                                    sample = 0;
                                peer.rtt.add(sample);
                                peer.lastRttAt = tNow;
                                peer.sendLog.splice(li, 1);
                                stats.pingSamples++;
                                break;
                            }
                        }
                    }
                    // lens が正しければ confirmedLens にコピー（参照共有しない）
                    if (msg.lens) {
                        peer.confirmedLens = msg.lens.map(function (l) { return { pathLen: l.pathLen, spinLen: l.spinLen }; });
                    }
                }
                else {
                    stats.syncOkRejected++;
                }
            }
            catch (e) {
                // 予期しない例外も破棄扱い（ホストを落とさない）
                stats.rejectedMsgs++;
            }
        });
        // 1frame進める（sync の送信を含む）
        function tick() {
            tickCount++;
            // キック判定: playing 中、ack を要求する未キックピアについて、
            // KICK_SEC*FPS tick 間 ack が無ければキックする（段階4-5b-1）。
            // kick で state が ended になっても後述の sync 送信（ended sync 1回）のため処理を続行する。
            if (state.phase === 'playing' && !state.ended) {
                for (var pi = 0; pi < peers.length; pi++) {
                    var peer = peers[pi];
                    if (peer.ackRequired && !peer.kicked) {
                        if (peer.lastAckTick < 0) {
                            // playing 開始時点での初期化（それ以前の ack は待たない）
                            peer.lastAckTick = tickCount;
                        }
                        else if (waitingFlag && LTS.protocol.cycleDiff(peer.lastAckCycle, state.cycle) >= 0) {
                            // 厳密同期の待機中は現在の cycle に新しい sync が無く、返答済みのピアは返答できない。
                            // lastAckTick を更新してキックしない（健全なゲストの巻き添えキック防止）。
                            peer.lastAckTick = tickCount;
                        }
                        else if (tickCount - peer.lastAckTick >= C.KICK_SEC * C.FPS) {
                            peer.kicked = true;
                            for (var yi = 0; yi < peer.yourIds.length; yi++) {
                                LTS.game.kickPlayer(state, peer.yourIds[yi]);
                            }
                            stats.kicks++;
                            if (opts.onKick) {
                                opts.onKick(peer.peerId, peer.yourIds.slice());
                            }
                        }
                    }
                }
            }
            // keepAlive: キック済みピアへの生存確認（ended 後も送る。tick() の先頭付近で行う）
            if (tickCount % (C.KEEPALIVE_INTERVAL_SEC * C.FPS) === 0) {
                for (var pi = 0; pi < peers.length; pi++) {
                    var peer = peers[pi];
                    if (peer.kicked) {
                        keepAliveSeq++;
                        opts.transport.send(peer.peerId, { type: 'keepAlive', seq: keepAliveSeq });
                        stats.keepAliveSent++;
                    }
                }
            }
            // 待機判定: 次の beginFrame で新しい cycle が始まる直前（state.playFrame % CYCLE_FRAMES === 0）に、
            // 全ピアの ack が揃っているかを確認する。待機中は state を一切進めない（＝ホストとクライアントのずれを防ぐ）。
            // cycle 1 の開始（state.cycle が 0→1 になる直前）は待たない（state.cycle >= 1 の条件でスキップ）。
            if (state.phase === 'playing' && !state.ended && state.cycle >= 1 && (state.playFrame % C.CYCLE_FRAMES) === 0) {
                var shouldWait = false;
                for (var pi = 0; pi < peers.length; pi++) {
                    var peer = peers[pi];
                    if (peer.ackRequired && !peer.kicked && LTS.protocol.cycleDiff(peer.lastAckCycle, state.cycle) < -maxLag) {
                        shouldWait = true;
                        break;
                    }
                }
                if (shouldWait) {
                    // 待機: beginFrame もイベント処理も sync 送信も行わない
                    stats.waitFrames++;
                    waitTicks++;
                    // 待機中の hold / resend 送信（WAIT_HOLD_INTERVAL_FRAMES 毎に1回）
                    if (waitTicks % C.WAIT_HOLD_INTERVAL_FRAMES === 0) {
                        for (var pi = 0; pi < peers.length; pi++) {
                            var peer = peers[pi];
                            if (peer.kicked || !peer.ackRequired)
                                continue;
                            var lagging = LTS.protocol.cycleDiff(peer.lastAckCycle, state.cycle) < -maxLag;
                            if (!lagging) {
                                // 健全なピアへ hold を送信
                                opts.transport.send(peer.peerId, { type: 'hold', cycle: state.cycle });
                                stats.holdSent++;
                            }
                            else {
                                // 遅れているピア（待機の原因）へ sync を再送（events 空、pending は消費しない）
                                var ackLens = [];
                                for (var i = 0; i < state.players.length; i++) {
                                    if (peer.needFull) {
                                        ackLens.push({ pathLen: 0, spinLen: 0 });
                                    }
                                    else if (peer.ackRequired) {
                                        ackLens.push(peer.confirmedLens[i]);
                                    }
                                    else {
                                        ackLens.push(peer.sentLens[i]);
                                    }
                                }
                                var players = LTS.snapshot.makePlayers(state, ackLens);
                                var resendMsg = {
                                    type: 'sync',
                                    cycle: state.cycle,
                                    frame: state.frame,
                                    playFrame: state.playFrame,
                                    countFrame: state.countFrame,
                                    phase: state.phase,
                                    ended: state.ended,
                                    winnerId: state.winner ? state.winner.id : null,
                                    full: peer.needFull,
                                    aborted: state.aborted === true,
                                    players: players,
                                    events: []
                                };
                                opts.transport.send(peer.peerId, resendMsg);
                                stats.resendSent++;
                                if (peer.needFull)
                                    peer.needFull = false;
                            }
                        }
                    }
                    waitingFlag = true;
                    return;
                }
            }
            waitingFlag = false;
            waitTicks = 0; // 待機解除
            var advanced = LTS.game.beginFrame(state);
            if (advanced) {
                LTS.game.advance(state, LTS.driver.collectCommands(state, remote));
            }
            // 今回分のイベントを退避し、state.events はクリア
            for (var ei = 0; ei < state.events.length; ei++) {
                pendingEvents.push(state.events[ei]);
            }
            state.events.length = 0;
            // 各ピアの pending キューに今回分のイベントを追加（未送信分は次フレームまで保持）。
            // キック済みピアには積まない：積む対象から kicked を除外する。これにより、
            // ended の sync に載せるイベントはキック時点で溜まっていた分のみとなる。
            for (var pi = 0; pi < peers.length; pi++) {
                var peer = peers[pi];
                if (peer.kicked)
                    continue;
                for (var ei = 0; ei < pendingEvents.length; ei++) {
                    peer.pending.push(pendingEvents[ei]);
                }
            }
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
                    if (peer.kicked) {
                        // キック済みピアには通常の sync は送らない（ended の1回は上記ブロックで送信）
                    }
                    else if (peer.syncEveryFrame) {
                        sendSync = true;
                    }
                    else if ((state.playFrame - 1) % C.CYCLE_FRAMES === 0) {
                        sendSync = true;
                    }
                }
                if (sendSync) {
                    // 送信直前：ackRequired なピアかつ playing 中かつ未終了・未キックなら sendLog に今回の cycle を記録する（待機中の再送は対象外）
                    if (peer.ackRequired && state.phase === 'playing' && !state.ended && !peer.kicked) {
                        if (peer.sendLog.length === 0 || peer.sendLog[peer.sendLog.length - 1].cycle !== state.cycle) {
                            peer.sendLog.push({ cycle: state.cycle, t: now() });
                        }
                        if (peer.sendLog.length > 8) {
                            peer.sendLog.shift();
                        }
                    }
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
                    // needFull なら全員 {0,0}、ackRequired なピアは confirmedLens、それ以外は sentLens
                    var ackLens = [];
                    for (var i = 0; i < state.players.length; i++) {
                        if (peer.needFull) {
                            ackLens.push({ pathLen: 0, spinLen: 0 });
                        }
                        else if (peer.ackRequired) {
                            ackLens.push(peer.confirmedLens[i]);
                        }
                        else {
                            ackLens.push(peer.sentLens[i]);
                        }
                    }
                    var players = LTS.snapshot.makePlayers(state, ackLens);
                    var syncMsg = {
                        type: 'sync',
                        cycle: state.cycle,
                        frame: state.frame,
                        playFrame: state.playFrame,
                        countFrame: state.countFrame,
                        phase: state.phase,
                        ended: state.ended,
                        winnerId: state.winner ? state.winner.id : null,
                        full: peer.needFull,
                        aborted: state.aborted === true,
                        players: players,
                        events: events
                    };
                    if (peer.ackRequired) {
                        syncMsg.pings = computePings();
                    }
                    opts.transport.send(peer.peerId, syncMsg);
                    stats.syncSent++;
                    if (peer.needFull)
                        stats.fullSent++;
                    peer.needFull = false;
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
        // waiting(): 直近の tick が待機だったかを返す
        // peerAckCycle(peerId): そのピアの lastAckCycle を返す（テスト用）
        return {
            state: state,
            tick: tick,
            remote: remote,
            stats: stats,
            pings: function () { return computePings(); },
            waiting: function () { return waitingFlag; },
            peerAckCycle: function (peerId) {
                for (var i = 0; i < peers.length; i++) {
                    if (peers[i].peerId === peerId)
                        return peers[i].lastAckCycle;
                }
                return 0;
            }
        };
    }
    return {
        create: create
    };
})();
//# sourceMappingURL=host.js.map