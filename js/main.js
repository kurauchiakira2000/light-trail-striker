"use strict";
/* ============================================================
 * main.js - 起動 / 固定タイムステップのゲームループ / 画面遷移
 *  2. 30FPS固定デルタタイム（1/30秒）でロジック更新、描画は独立
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.main = (function () {
    'use strict';
    var C = LTS.config;
    var DT_MS = 1000 / C.FPS; // 約33.33ms
    var match = null; // 試合ハンドル。ローカルでは GameSession を包む。
    var display = null; // 現在の試合の表示設定。試合間のみ保持。
    var viewports = [];
    var hostLobby = null; // ホスト側ロビー（部屋を開いた間のみ非 null）
    var hostLobbyTimer = null; // 5-12g-1: hostLobby.heartbeat() の定期タイマー ID（1000ms）
    var hostPendingDisplay = null; // requestStart から launch までの間、表示設定を保持する
    var roomUi = null; // 6-10b: ホストの部屋画面コンポーネント（#room）。openHost で作成、disposeHost で破棄。
    var lastReadyRemaining = undefined; // 6-10b: 直前の readyStartRemaining（変化時だけ render する）
    var hostReadyMsgShown = false; // 6-11a-fix2: 「ゲストの準備を待っています」メッセージ表示中フラグ（showMessage の連打防止）
    var guestLobby = null; // ゲスト側ロビー（参加中〜試合引き渡しまで非 null）
    var guestControl = 'arrows'; // ゲスト側の操作タイプ（arrows / swipe / dpad 等）
    var guestTaken = false; // takeMatch 後の無限リトライ防止フラグ
    var guestPanelOpen = false; // ゲストパネル表示中か
    var guestAutoCloseAt = null; // ゲスト結果画面の自動閉じ予定時刻(ms)。null ならタイマー未設定
    var guestAutoCloseShown = null; // ゲスト結果画面に最後に表示した残り秒(秒)。重複表示防止用
    var guestReadyIdAtTake = null; // ゲストの試合開始時点の readyCheckId。新しい readyCheck の検出に使う。
    var guestInitialControlSent = false; // 参加成立後に guestLobby.setOwn({control: guestControl}) を1回送ったか
    var guestSwappedUntil = 0; // 6-11b-2b: ゲストの room.swapped 通知を掲出し続ける終了時刻(ms)
    var guestLastRoomRef = null; // 6-11b-2b: 最後に swapped 判定した room 参照（同一 room の重複通知防止）
    var guestSwappedTimer = null; // 6-11b-2b: ゲスト swapped 通知の遅延再描画タイマー ID
    var hostSwappedUntil = 0; // 6-11b-2b: ホストの swapped 通知を掲出し続ける終了時刻(ms)
    var hostSwappedTimer = null; // 6-11b-2b: ホスト swapped 通知の遅延再描画タイマー ID
    var guestKickedExit = false; // 6-11b-2b: ゲストがキックされ控室へ戻るべき（onChange 内での破棄を避け loop で実行）
    var guestKickedAt = null; // 6-11b-2b-fix: kicked を最初に検出した時刻(ms)。null なら未検出。3 秒経過後に控室へ戻す
    var guestRejectShown = false; // 段階6-11b-3: ゲスト参加拒否のダイアログを1回出したか（joinGuest / disposeGuest で戻す）
    var guestCodeFails = 0; // 段階6-11b-3: ルームコード連続失敗回数（コード誤り系のみカウント、他でリセット）
    var guestCodeLockUntil = 0; // 段階6-11b-3: ルームコード入力待機の解除時刻(ms)。joinGuest の時刻比較だけで解除される
    var guestLockTimer = null; // 段階6-11b-3: 待機関連タイマー ID（disposeGuest で解放。設定は現ステップでは行わない）
    var guestWantedOwn = null; // ホストが結果画面の間は変更が無視されるため、希望値を保持して部屋復帰後に再送する
    var iceLoading = false; // 段階7-3b: ICE / TURN 認証情報の取得中フラグ（二重押し・相互排他防止）
    var iceGen = 0; // 段階7-3b: ICE 取得の世代番号。取り消し判定に使用する。
    var usersStore = null; // 段階7-B3c: ユーザー管理画面のストア。boot で1回だけ作成。
    var usersUi = null; // 段階7-B3c: ユーザー管理画面のコンポーネント。boot で1回だけ作成。
    var usersMode = 'loading'; // 段階7-B4: usersui から onModeChange で通知されるモード
    var localMatchId = null; // 段階7-B6a: ローカル試合の戦績用 matchId（startGame ごとに新規生成）
    var statsGen = 0; // 段階7-B6b: stats 取得の世代番号。古い応答を無視するために使う。
    var statsHandle = null; // 段階7-B6b: 実行中の stats 呼び出し（cancel 用）。無ければ null。
    // 段階7-B6c: 控室用の refreshStats とは別に、部屋画面用の戦績を保持する。
    var roomStatsEntries = []; // 取得済みの戦績（部屋画面用）
    var roomStatsKey = ''; // 取得した名前を連結したキー（空なら未取得）
    var roomStatsGen = 0; // 部屋用 stats 取得の世代番号。古い応答を無視する。
    var roomStatsHandle = null; // 実行中の部屋用 stats 呼び出し（cancel 用）
    var roomStatsTimer = null; // 取り直しのタイマー ID（1 本だけ保持する）
    var ROOM_STATS_RETRY_MAX_MS = 5000; // ゲストが試合から部屋に戻った後にもう1回取り直すまでの時間(ms)
    var hostSlotCount = 1; // 段階7-B8b: ホストのローカルプレイヤー行数 L（部屋を開くときに1回だけ決める）
    // ゲスト結果画面の自動閉じタイマーを解除する。冪等（複数回呼んでも安全）。
    // カウントダウン表示を出していたとき(guestAutoCloseShown !== null)だけ ui.hideMessage() を呼ぶ。
    function clearGuestAutoClose() {
        if (guestAutoCloseShown !== null) {
            LTS.ui.hideMessage();
        }
        guestAutoCloseAt = null;
        guestAutoCloseShown = null;
    }
    var running = false;
    var paused = false; // 一時停止状態（[ESC] でトグル）
    var acc = 0;
    var last = 0;
    var shownLink = 'ok'; // リンク通知の前回表示状態
    /* ---------------- ゲーム開始 ---------------- */
    function startGame(s) {
        localMatchId = LTS.netutil.makeMatchId(); // 段階7-B6a: ローカル試合ごとに戦績用 matchId を作る
        disposeHost(); // ホストパネルを開いたままローカル開始した場合の破棄
        disposeGuest(); // ゲストパネルを開いたままローカル開始した場合の破棄
        if (match)
            match.destroy();
        match = null;
        console.clear(); // ゲームスタート時にコンソールをクリア
        var m = null;
        try {
            // 個性の抽選・初期位置のランダム決定は createGame 内（リトライ時も再抽選）
            // ホスト端末は毎frame sync のクライアントを介して描画する。ゲーム状態は host が所有する。
            var localSession = LTS.session.create({ settings: s, onEvent: onGameEvent });
            m = LTS.match.createLocal(localSession);
            // s から表示設定を組み立て、共通入口 startMatch へ委譲する。
            // playerIds は [0..s.count-1]、humanControls は isHuman なプレイヤーの playerId → control。
            var d = {
                playerIds: [],
                humanControls: {},
                showPersonality: s.showPersonality
            };
            for (var i = 0; i < s.count; i++) {
                d.playerIds.push(i);
            }
            for (var k = 0; k < s.players.length; k++) {
                if (s.players[k].isHuman) {
                    d.humanControls[k] = s.players[k].control;
                }
            }
            // m は try 内の createLocal で必ず代入済みのため非 null（startMatch は非 null の MatchHandle を要求）
            startMatch(m, d);
        }
        catch (e) {
            abortMatchStart(m);
            console.error(e);
        }
    }
    /* ---------------- 試合開始（共通入口）--------------- */
    // handle で渡された試合を表示設定 d とともに開始する。startGame（ローカル）からのみ呼ばれるが、
    // match/display をこの関数で保持するため、将来のネットワーク経路からも共通して使える。
    function startMatch(handle, d) {
        // 試合開始時に古いメッセージを残さない（ui.ts 側は msgBox 未生成でも例外にならない）
        LTS.ui.hideMessage();
        // 既存の match があり、かつ handle と別のオブジェクトなら破棄する
        if (match !== null && match !== handle)
            match.destroy();
        match = handle;
        display = d;
        // 試合開始の前処理（startGame から集約）
        LTS.ui.clearNotices(); // 通知をクリア
        shownLink = 'ok'; // リンク通知状態をリセット
        // Web Audio はユーザー操作（スタート押下→startGame→startMatch）で初期化
        if (LTS.audio) {
            LTS.audio.init();
            LTS.audio.resume();
        }
        if (LTS.input)
            LTS.input.reset();
        var container = document.getElementById('viewports');
        container.innerHTML = '';
        viewports = LTS.render.createViewports(d.playerIds.length, container, d.playerIds);
        // スマホ操作（タッチ操作 [画面左=左折 / 画面右=右折]）を人間プレイヤーのビューポートへ
        viewports.forEach(function (vp) {
            var control = d.humanControls[vp.playerId];
            if (control === undefined)
                return;
            if (control === 'touch')
                LTS.input.attachTouch(vp.playerId, vp.canvas);
        });
        LTS.ui.showStage();
        LTS.ui.hideResult();
        LTS.ui.setRetryVisible(match.canRetry); // match = handle 直前なので match は非 null
        layout();
        LTS.render.resetView();
        acc = 0;
        last = performance.now();
        running = true;
    }
    // startMatch が途中で例外を投げた時の共通ロールバック。冪等。
    // match / display / viewports / running / paused を初期状態に戻し、
    // handle が渡されていれば destroy してからロビー（控室）へ戻る。
    // stop() は呼ばない（stop は ui.backBtn から呼ばれ、showLobby は呼び出し側で行う経路のため）。
    function abortMatchStart(handle) {
        running = false;
        paused = false;
        if (handle !== null) {
            try {
                handle.destroy();
            }
            catch (e) { }
        }
        match = null;
        display = null;
        viewports = [];
        LTS.ui.clearNotices();
        shownLink = 'ok';
        LTS.ui.showLobby();
    }
    // 6-10b: 部屋画面(#room)を表示し、控室(#lobby)を隠す。ui.showLobby/showStage は変更しない。
    function showRoomScreen() {
        var lobbyEl = document.getElementById('lobby');
        var roomEl = document.getElementById('room');
        if (lobbyEl)
            lobbyEl.classList.add('hidden');
        if (roomEl)
            roomEl.classList.remove('hidden');
        if (roomUi !== null)
            roomUi.show();
    }
    // 6-10b-10b-fix: 部屋画面(#room)を隠し、roomUi を非表示にする。#lobby の表示は変えない。
    // beginHostMatch の startMatch 直前で呼び、試合開始時に #lobby が再表示されないようにする。
    function hideRoomOnly() {
        var roomEl = document.getElementById('room');
        if (roomEl)
            roomEl.classList.add('hidden');
        if (roomUi !== null)
            roomUi.hide();
    }
    // 6-10b: 部屋画面(#room)を隠し、控室(#lobby)を表示する。
    function hideRoomScreen() {
        var lobbyEl = document.getElementById('lobby');
        var roomEl = document.getElementById('room');
        if (roomEl)
            roomEl.classList.add('hidden');
        if (lobbyEl)
            lobbyEl.classList.remove('hidden');
        if (roomUi !== null)
            roomUi.hide();
    }
    // 6-10b: roomState().slots が RoomSlot[] として整合するか検査し、整合しなければ例外を投げて止める。
    function checkRoomSlots(slots) {
        var i = 0;
        while (i < slots.length) {
            var s = slots[i];
            if (s === null || s === undefined) {
                throw new Error('buildHostRoomInput: slots[' + i + '] が null/undefined です');
            }
            if (typeof s.name !== 'string') {
                throw new Error('buildHostRoomInput: slots[' + i + '].name が文字列ではありません');
            }
            if (s.kind !== 'host' && s.kind !== 'guest' && s.kind !== 'cpu') {
                throw new Error('buildHostRoomInput: slots[' + i + '].kind が不正です');
            }
            if (typeof s.control !== 'string') {
                throw new Error('buildHostRoomInput: slots[' + i + '].control が文字列ではありません');
            }
            if (typeof s.colorIdx !== 'number' || !isFinite(s.colorIdx) || Math.floor(s.colorIdx) !== s.colorIdx) {
                throw new Error('buildHostRoomInput: slots[' + i + '].colorIdx が整数ではありません');
            }
            if (typeof s.ready !== 'boolean') {
                throw new Error('buildHostRoomInput: slots[' + i + '].ready が真偽値ではありません');
            }
            i = i + 1;
        }
    }
    // 6-10b: ホストの部屋画面用 RoomViewInput を組み立てる。
    // roomState().slots が RoomSlot[] と整合しない場合は止めて報告する（checkRoomSlots で例外）。
    function buildHostRoomInput(lobby) {
        var state = lobby.state();
        var roomState = lobby.roomState();
        var slots = roomState.slots;
        checkRoomSlots(slots);
        // 段階6-10d: slots の並び(ホスト行が先頭、続いてゲスト)に合わせて pingMs を作る。
        // kind==='guest' の n 番目は lobby.pings()[n]、それ以外は null。
        var pingMs = [];
        var j = 0;
        while (j < slots.length) {
            var s = slots[j];
            var ping = null;
            if (s.kind === 'guest') {
                // slots 中のゲスト行の参加順 n（host 行は数えない）
                var n = 0;
                var k = 0;
                while (k < j) {
                    if (slots[k].kind === 'guest') {
                        n = n + 1;
                    }
                    k = k + 1;
                }
                ping = lobby.pings()[n];
            }
            pingMs.push(ping);
            j = j + 1;
        }
        var busy = state.status === 'starting' || lobby.readyStartRemaining() !== null;
        // 段階7-B6c: 部屋画面の行に出す戦績を用意する（対象が変わっていれば取り直す）
        ensureRoomStats(slots);
        return {
            role: 'host',
            roomCode: state.roomId !== null ? state.roomId : null,
            confirmed: roomState.confirmed,
            slots: slots,
            you: 0,
            pending: lobby.pendingList(),
            pingMs: pingMs,
            pendingJoin: false,
            kicked: false,
            swapped: performance.now() < hostSwappedUntil, // 6-11b-2b: ゲストからの色要求でホスト色が強制交換された通知（期間中だけ true）
            busy: busy,
            readyRemainingSec: lobby.readyStartRemaining(),
            statsTexts: roomStatsTexts(slots)
        };
    }
    // 6-11b-1: ゲストの部屋画面用 RoomViewInput を組み立てる。state = lobby.state()。
    // room が null/undefined のときは confirmed:false / slots:[] / you:-1 / pending:[]。
    // あるときは room からコピー（配列はコピー）。pingMs は slots と同長の null 配列（you が範囲内なら state.pingMs）。
    function buildGuestRoomInput(lobby) {
        var state = lobby.state();
        var room = state.room;
        var confirmed = false;
        var slots = [];
        var you = -1;
        var pending = [];
        if (room !== null && room !== undefined) {
            confirmed = room.confirmed === true;
            slots = room.slots.slice();
            you = typeof room.you === 'number' ? room.you : -1;
            pending = room.pending.slice();
        }
        var pingMs = [];
        var i = 0;
        while (i < slots.length) {
            pingMs.push(null);
            i = i + 1;
        }
        if (you >= 0 && you < slots.length) {
            var pm = state.pingMs;
            pingMs[you] = (pm !== undefined && pm !== null) ? pm : null;
        }
        // 段階7-B6c: 部屋画面の行に出す戦績を用意する（対象が変わっていれば取り直す）
        ensureRoomStats(slots);
        return {
            role: 'guest',
            roomCode: state.roomId !== null ? state.roomId : null,
            confirmed: confirmed,
            slots: slots,
            you: you,
            pending: pending,
            pingMs: pingMs,
            pendingJoin: state.pendingJoin === true,
            kicked: state.kicked === true,
            swapped: performance.now() < guestSwappedUntil, // 6-11b-2b: ホストからの room.swapped 通知（guestSwappedUntil 期間中だけ true）
            busy: false,
            readyRemainingSec: null,
            statsTexts: roomStatsTexts(slots)
        };
    }
    // 段階7-B4: usersui のモード変更通知。offline ならオンライン対戦ボタンを無効にする。
    function onModeChange(mode) {
        usersMode = mode;
        if (mode === 'offline') {
            var hostBtn = document.getElementById('onlineHostBtn');
            var guestBtn = document.getElementById('onlineGuestBtn');
            if (hostBtn)
                hostBtn.disabled = true;
            if (guestBtn)
                guestBtn.disabled = true;
        }
    }
    /* ---------------- 戦績の取得（段階7-B6b） ---------------- */
    // 実行中の stats 取得を取り消す（世代も進めて、遅れて届く応答を無視する）。
    function cancelStats() {
        statsGen = statsGen + 1;
        if (statsHandle !== null) {
            var h = statsHandle;
            statsHandle = null;
            try {
                h.cancel();
            }
            catch (e) { /* 取り消しの失敗は無視する */ }
        }
    }
    // 控室の各プレイヤー行に出す戦績を GAS の stats から取り直す。
    // usersMode が 'offline'、または対象が0人なら何もしない。
    // 成功なら LTS.ui.setStats に渡す。失敗は何も表示しない。
    // 世代番号を持ち、古い応答は無視する。実行中の古い呼び出しは cancel する。
    function refreshStats() {
        try {
            if (usersMode === 'offline')
                return;
            if (typeof LTS.api !== 'object' || LTS.api === null)
                return;
            if (typeof LTS.users !== 'object' || LTS.users === null)
                return;
            var usersMod = LTS.users;
            if (typeof usersMod.statsNames !== 'function')
                return;
            var joinedNames = [];
            if (usersStore !== null) {
                var st = usersStore.state();
                var i = 0;
                while (i < st.joined.length) {
                    joinedNames.push(st.joined[i].name);
                    i = i + 1;
                }
            }
            var names = usersMod.statsNames(joinedNames);
            if (names.length === 0)
                return; // 対象が0人なら何もしない
            cancelStats(); // 実行中の古い呼び出しを取り消す
            var myGen = ++statsGen;
            var finished = false;
            var handle = LTS.api.call('stats', { names: names }, function (result) {
                if (myGen !== statsGen)
                    return; // 古い応答は無視する
                finished = true;
                statsHandle = null;
                if (!result.ok)
                    return; // 失敗は何も表示しない
                var data = result.data;
                var users = data ? data.users : null;
                if (!Array.isArray(users))
                    return;
                var list = [];
                var k = 0;
                while (k < users.length) {
                    var u = users[k];
                    if (u && typeof u === 'object' && typeof u.name === 'string') {
                        list.push({ name: u.name, games: u.games, wins: u.wins });
                    }
                    k = k + 1;
                }
                LTS.ui.setStats(list);
            });
            // api.call から戻った時点でまだ応答が来ていなければ実行中として保持する
            if (!finished && myGen === statsGen)
                statsHandle = handle;
        }
        catch (e) {
            // stats の取得失敗は控室の操作に影響させない
        }
    }
    /* ---------------- 部屋画面の戦績（段階7-B6c） ---------------- */
    // 実行中の部屋用 stats 取得を取り消す（世代も進めて、遅れて届く応答を無視する）。
    function cancelRoomStats() {
        roomStatsGen = roomStatsGen + 1;
        if (roomStatsHandle !== null) {
            var h = roomStatsHandle;
            roomStatsHandle = null;
            try {
                h.cancel();
            }
            catch (e) { /* 取り消しの失敗は無視する */ }
        }
    }
    // 取得した名前のキーを空にする（次の描画で取り直す）。
    function clearRoomStatsKey() {
        roomStatsKey = '';
    }
    // 部屋用の呼び出しを取り消し、タイマーを消し、戦績とキーを空にする。冪等。
    function resetRoomStats() {
        cancelRoomStats();
        if (roomStatsTimer !== null) {
            clearTimeout(roomStatsTimer);
            roomStatsTimer = null;
        }
        roomStatsEntries = [];
        roomStatsKey = '';
    }
    // ホスト・ゲストの両方の部屋が閉じていたら、部屋用の戦績の状態を片付ける。
    function cleanupRoomStatsIfClosed() {
        if (hostLobby === null && guestLobby === null)
            resetRoomStats();
    }
    // 部屋画面の行に出す戦績の対象名（kind が 'cpu' でないスロットの名前を並び順に集める）。
    function roomStatNames(slots) {
        var names = [];
        var i = 0;
        while (i < slots.length) {
            var s = slots[i];
            if (s !== null && s !== undefined && s.kind !== 'cpu' && typeof s.name === 'string') {
                names.push(s.name);
            }
            i = i + 1;
        }
        return names;
    }
    // 部屋画面の行に出す戦績の文言（slots と同じ並び）。LTS.users が無い場合は全行 ''。
    function roomStatsTexts(slots) {
        var out = [];
        var usersMod = null;
        if (typeof LTS.users === 'object' && LTS.users !== null) {
            if (typeof LTS.users.statsText === 'function')
                usersMod = LTS.users;
        }
        var i = 0;
        while (i < slots.length) {
            var s = slots[i];
            if (usersMod !== null) {
                out.push(usersMod.statsText(s.name, s.kind !== 'cpu', roomStatsEntries));
            }
            else {
                out.push('');
            }
            i = i + 1;
        }
        return out;
    }
    // 部屋画面を（試合中でなければ）再描画する。ホスト/ゲストの開いている方を使う。
    function rerenderRoomScreen() {
        if (roomUi === null)
            return;
        if (match !== null)
            return;
        if (hostLobby !== null) {
            roomUi.render(buildHostRoomInput(hostLobby));
            return;
        }
        if (guestLobby !== null) {
            roomUi.render(buildGuestRoomInput(guestLobby));
        }
    }
    // ゲストが試合から部屋に戻った後、ホストの送信が遅れた場合のためにもう1回取り直す。
    // タイマーは1本だけにする。
    function scheduleRoomStatsRetry() {
        if (roomStatsTimer !== null) {
            clearTimeout(roomStatsTimer);
            roomStatsTimer = null;
        }
        roomStatsTimer = setTimeout(function () {
            roomStatsTimer = null;
            if (guestLobby === null)
                return;
            if (match !== null)
                return;
            clearRoomStatsKey(); // キーを空にして取り直させる
            rerenderRoomScreen();
        }, ROOM_STATS_RETRY_MAX_MS);
    }
    // 部屋画面の行に出す戦績を GAS の stats から取り直す（部屋用。控室用の refreshStats とは別）。
    // usersMode が 'offline'、試合中、対象が0件なら何もしない。
    // 取得した名前のキーが前回と同じなら何もしない。成功なら保持し、部屋画面を再描画する。
    // 失敗は何も表示せず、前の値を残す（同じキーでは呼び直さない）。古い応答は無視する。
    function ensureRoomStats(slots) {
        try {
            if (usersMode === 'offline')
                return;
            if (match !== null)
                return;
            if (typeof LTS.api !== 'object' || LTS.api === null)
                return;
            if (typeof LTS.users !== 'object' || LTS.users === null)
                return;
            var usersMod = LTS.users;
            if (typeof usersMod.statsNames !== 'function')
                return;
            var names = usersMod.statsNames(roomStatNames(slots));
            if (names.length === 0)
                return; // 対象が0件なら何もしない
            var key = names.join('\n');
            if (key === roomStatsKey)
                return; // 前回と同じ対象なら何もしない
            roomStatsKey = key; // 呼ぶ前にキーを記録する（失敗しても呼び直さない）
            cancelRoomStats(); // 実行中の古い呼び出しを取り消す
            var myGen = ++roomStatsGen;
            var finished = false;
            var handle = LTS.api.call('stats', { names: names }, function (result) {
                if (myGen !== roomStatsGen)
                    return; // 古い応答は無視する
                finished = true;
                roomStatsHandle = null;
                if (!result.ok)
                    return; // 失敗は何も表示せず、前の値を残す
                var data = result.data;
                var users = data ? data.users : null;
                if (!Array.isArray(users))
                    return;
                var list = [];
                var k = 0;
                while (k < users.length) {
                    var u = users[k];
                    if (u && typeof u === 'object' && typeof u.name === 'string') {
                        list.push({ name: u.name, games: u.games, wins: u.wins });
                    }
                    k = k + 1;
                }
                roomStatsEntries = list;
                rerenderRoomScreen(); // match === null で roomUi があれば部屋画面を再描画する
            });
            // api.call から戻った時点でまだ応答が来ていなければ実行中として保持する
            if (!finished && myGen === roomStatsGen)
                roomStatsHandle = handle;
        }
        catch (e) {
            // stats の取得失敗は部屋画面の操作に影響させない
        }
    }
    /* ---------------- ホスト（部屋を開く） ---------------- */
    // ホスト側ロビー。開設中〜試合開始まで保持し、disposeHost / closeHost で破棄する。
    // 宣言はファイル先頭（var hostLobby）にあるため、ここでは代入のみ行う。
    // 控室から「オンライン対戦を開く」が押された時。二重開設・試合中は無視。
    // ゲストパネルが開いている場合も開設しない（ゲスト参加と排他）。
    function openHost() {
        if (usersMode === 'offline')
            return; // オフラインは何もしない
        if (guestPanelOpen)
            return; // ゲストパネル開中は開設しない
        if (hostLobby !== null)
            return; // 既に開設済み
        if (match !== null)
            return; // 試合中は開設しない
        if (iceLoading)
            return; // ICE 取得中は二重押しを無視
        // 段階7-B8b: ホストのローカルプレイヤー数 L を、部屋を開くときに usersStore の参加人数から1回だけ決める。
        // usersStore がない、または 0 人の場合は 1。
        var joinCount = 1;
        if (usersStore !== null) {
            var joinedLen = usersStore.state().joined.length;
            if (joinedLen > 0)
                joinCount = joinedLen;
        }
        if (joinCount >= C.ROOM_MAX_PLAYERS) {
            // 6人(ROOM_MAX_PLAYERS)以上はホストになれない。ICE の取得も部屋の開設もしない。
            LTS.ui.showMessage('ネット対戦のホストは5人までです。ユーザー管理で参加を5人以下にしてください');
            return;
        }
        hostSlotCount = joinCount;
        if (!LTS.ice) {
            // LTS.ice が無い環境では ICE 取得をスキップして従来どおり開設する
            openHostAfterIce();
            return;
        }
        iceLoading = true;
        var myIceGen = ++iceGen;
        LTS.ui.showMessage('接続の準備をしています');
        LTS.ice.load(function (servers) {
            if (myIceGen !== iceGen)
                return; // 取り消し済み：iceLoading も表示も変えずに戻る
            iceLoading = false;
            LTS.ui.hideMessage();
            // 開始条件を再確認
            if (guestPanelOpen)
                return;
            if (hostLobby !== null)
                return;
            if (match !== null)
                return;
            openHostAfterIce();
        });
    }
    // ICE 取得後（または LTS.ice 未定義時）にホストロビーを開設する。openHost のガード済み前提。
    function openHostAfterIce() {
        // 段階7-B8b: ホストの行数 L に応じてゲストの上限を ROOM_MAX_PLAYERS - L にする。
        var lobby = LTS.netlobby.createHostLobby({
            maxGuests: C.ROOM_MAX_PLAYERS - hostSlotCount,
            // ホストのローカルプレイヤー行（name / control / colorIdx）。LTS.users がある場合は hostSlots の結果を使う。
            // LTS.users がない場合は従来どおり getSettings().players[0] の1行を返す。
            getHostSlots: function () {
                var usersMod = null;
                if (typeof LTS.users === 'object' && LTS.users !== null && typeof LTS.users.hostSlots === 'function') {
                    usersMod = LTS.users;
                }
                if (usersMod !== null) {
                    // タッチ端末判定は LTS.input.isTouch（無い場合は false）
                    var isTouch = false;
                    if (typeof LTS.input !== 'undefined' && LTS.input !== null && typeof LTS.input.isTouch === 'boolean') {
                        isTouch = LTS.input.isTouch;
                    }
                    return usersMod.hostSlots(LTS.ui.getSettings().players, hostSlotCount, isTouch);
                }
                var p = LTS.ui.getSettings().players[0];
                return [{ name: p.name, control: p.control, colorIdx: p.colorIdx }];
            },
            getHostName: function () { return LTS.ui.getSettings().players[0].name; },
            // 確定中・試合中の新規ゲストは保留にする。保留の表示は 6-10b で配線する。
            pendingMode: true,
            onChange: function (s) {
                // 6-10b: 部屋画面を再描画する（ui.updateHostPanel は呼ばない。旧 hostPanel の DOM は削除せず呼ばなくなるだけ）
                if (hostLobby === null)
                    return;
                // 6-11b-2b: ゲストの色要求でホスト色が強制交換されたら、ROOM_SWAPPED_NOTICE_SEC 秒間通知を掲出する。
                // takeSwapped は onChange からのみ呼び出し、1回だけ true を返す（取りこぼし防止）。
                if (hostLobby !== null && hostLobby.takeSwapped()) {
                    if (hostSwappedTimer !== null) {
                        clearTimeout(hostSwappedTimer);
                        hostSwappedTimer = null;
                    }
                    hostSwappedUntil = performance.now() + C.ROOM_SWAPPED_NOTICE_SEC * 1000;
                    hostSwappedTimer = setTimeout(function () {
                        if (hostLobby !== null && roomUi !== null && match === null) {
                            roomUi.render(buildHostRoomInput(hostLobby));
                        }
                    }, C.ROOM_SWAPPED_NOTICE_SEC * 1000 + 50);
                }
                if (roomUi !== null)
                    roomUi.render(buildHostRoomInput(hostLobby));
            },
            onEvent: onGameEvent // (ev, frame) は onGameEvent と同シグネチャ
        });
        hostLobby = lobby;
        // 5-12g-1: requestAnimationFrame が止まっても keepAlive を送り続けるため、1 秒間隔で heartbeat を呼ぶ。
        // openHost は hostLobby !== null で二重起動をガードするため、タイマーも 1 本だけになる。
        // 6-10d: 部屋画面が表示中（試合中は除く）なら ping を反映して再描画する。
        hostLobbyTimer = setInterval(function () {
            if (hostLobby !== null) {
                hostLobby.heartbeat();
                if (hostLobby !== null && roomUi !== null && match === null) {
                    roomUi.render(buildHostRoomInput(hostLobby));
                }
            }
        }, 1000);
        // 6-10b: 部屋画面コンポーネントを作成し、画面を切り替えて初回描画する。
        // ui.showHostPanel() / ui.updateHostPanel() は呼ばない（旧 hostPanel の DOM は削除せず呼ばなくなるだけ）。
        roomUi = LTS.roomui.create({
            role: 'host',
            onConfirm: function () {
                if (hostLobby === null)
                    return;
                hostLobby.confirm();
                if (roomUi !== null)
                    roomUi.render(buildHostRoomInput(hostLobby));
            },
            onUnconfirm: function () {
                if (hostLobby === null)
                    return;
                hostLobby.unconfirm();
                if (roomUi !== null)
                    roomUi.render(buildHostRoomInput(hostLobby));
            },
            onStart: function () {
                if (hostLobby === null)
                    return;
                // 6-10b: 開始ボタン。startHostMatch と同様の settings / MatchDisplay を作り、
                // requestReadyStart で準備確認つき開始を予約する（5-11d-3 の流れ）。
                var settings = LTS.ui.getSettings();
                var settingsCopy = JSON.parse(JSON.stringify(settings));
                // 段階7-B8b: ホストの行数 L と各行の control は、部屋の kind==='host' の行から取る。
                var roomSlots = hostLobby.roomState().slots;
                var hostLen = 0;
                while (hostLen < roomSlots.length && roomSlots[hostLen].kind === 'host') {
                    hostLen = hostLen + 1;
                }
                var hostControls = [];
                var h = 0;
                while (h < hostLen) {
                    var rowControl = roomSlots[h].control;
                    hostControls.push(rowControl);
                    if (settingsCopy.players[h]) {
                        // 添字 0〜L-1 は部屋の control を反映し、isHuman は control が 'cpu' 以外。name は変えない。
                        settingsCopy.players[h].control = rowControl;
                        settingsCopy.players[h].isHuman = rowControl !== 'cpu';
                    }
                    h = h + 1;
                }
                // 添字 L 以降は CPU 行（ネット対戦のゲスト枠は netlobby.launch で上書きする）
                for (var k = hostLen; k < settingsCopy.players.length; k++) {
                    if (settingsCopy.players[k]) {
                        settingsCopy.players[k].name = 'CPU-' + (k - hostLen + 1);
                        settingsCopy.players[k].isHuman = false;
                        settingsCopy.players[k].control = 'cpu';
                    }
                }
                // ホストの行が全部 CPU のときは入力を貼らず観戦表示にする（playerIds:[0] は残す。
                // launch 側で players[..].isHuman=false に上書きされ、host の AI が操作する）。
                // playerIds / humanControls は LTS.users.hostDisplay の結果を使う（無い環境は従来どおり player 0 のみ）。
                var hd;
                var usersMod = null;
                if (typeof LTS.users === 'object' && LTS.users !== null && typeof LTS.users.hostDisplay === 'function') {
                    usersMod = LTS.users;
                }
                if (usersMod !== null) {
                    hd = usersMod.hostDisplay(hostControls);
                }
                else {
                    hd = { playerIds: [0], humanControls: {} };
                    if (hostControls.length > 0 && hostControls[0] !== 'cpu') {
                        hd.humanControls[0] = hostControls[0];
                    }
                }
                var d = {
                    playerIds: hd.playerIds.slice(),
                    humanControls: hd.humanControls,
                    showPersonality: settingsCopy.showPersonality
                };
                if (!hostLobby.requestReadyStart(settingsCopy)) {
                    // 開始条件未満等。失敗理由は netlobby.ts の requestReadyStart で state().error に入る
                    // ('closed' / 'not-open' / 'no-guests' / 'too-many-guests' / その他)。error に応じて文言を出し分ける。
                    var err = hostLobby.state().error;
                    var msg;
                    if (err === 'no-guests') {
                        msg = 'ゲストがいません';
                    }
                    else if (err === 'too-many-guests') {
                        msg = '参加人数が多すぎます';
                    }
                    else if (err === 'not-open') {
                        msg = '部屋が開いていません';
                    }
                    else if (err === 'closed') {
                        msg = '部屋が閉じています';
                    }
                    else {
                        msg = 'ゲームを開始できません';
                    }
                    LTS.ui.showMessage(msg);
                    if (roomUi !== null)
                        roomUi.render(buildHostRoomInput(hostLobby));
                    return;
                }
                hostPendingDisplay = d;
            },
            onLeave: function () { closeHost(); },
            onKick: function (slotIndex) {
                // 6-10c: ホストの部屋画面からゲストをキックする（確認ダイアログつき）
                // 部屋が開いていなければ何もしない
                if (hostLobby === null)
                    return;
                // スロット行を取得し、slotIndex の行が guest でなければ何もしない
                var input = buildHostRoomInput(hostLobby);
                var slots = input.slots;
                if (slotIndex < 0 || slotIndex >= slots.length)
                    return;
                if (slots[slotIndex].kind !== 'guest')
                    return;
                // slots[0..slotIndex] の guest 行の個数 n を数え、guests[n-1] が参加順での対象ゲスト
                var n = 0;
                var i = 0;
                while (i <= slotIndex) {
                    if (slots[i].kind === 'guest')
                        n = n + 1;
                    i = i + 1;
                }
                var guests = hostLobby.state().guests;
                if (n <= 0 || n > guests.length)
                    return; // guests[n-1] が無ければ何もしない
                var target = guests[n - 1];
                var peerId = target.peerId;
                var name = target.name;
                // 確認ダイアログを表示。はい(0) でキック、いいえ(1) で何もしない。
                // name は showDialog 側で textContent に設定されるためそのまま渡す。
                LTS.ui.showDialog({
                    message: name + 'を退出させますか？',
                    buttons: [{ label: 'はい', primary: true }, { label: 'いいえ' }],
                    onChoose: function (idx) {
                        if (idx !== 0)
                            return; // いいえは何もしない
                        // 再度 hostLobby の有効性と、同一 peerId/name のゲストがまだ在籍中かを確認
                        if (hostLobby === null)
                            return;
                        var curGuests = hostLobby.state().guests;
                        var stillJoined = false;
                        var g = 0;
                        while (g < curGuests.length) {
                            if (curGuests[g].peerId === peerId && curGuests[g].name === name) {
                                stillJoined = true;
                                break;
                            }
                            g = g + 1;
                        }
                        if (!stillJoined)
                            return; // いなければ何もしない
                        var ok = hostLobby.kickGuest(peerId);
                        if (!ok) {
                            LTS.ui.showMessage('退出させられませんでした');
                        }
                        // いずれの場合も最後に部屋画面を再描画する
                        if (roomUi !== null)
                            roomUi.render(buildHostRoomInput(hostLobby));
                    }
                });
            },
            onSetOwn: function (msg, slotIndex) {
                // 6-10d-2 / 段階7-B8b: ホスト自身(対象のホスト行)の操作タイプ/色を変更する。ホスト名は変更不可＝ログイン名固定。
                var ok = hostLobby !== null && hostLobby.setHostOwn(msg, slotIndex);
                // 結果にかかわらず部屋画面を再描画する
                if (hostLobby !== null && roomUi !== null) {
                    roomUi.render(buildHostRoomInput(hostLobby));
                }
                if (!ok) {
                    LTS.ui.showMessage('設定を変更できませんでした');
                }
            },
            onCancelRequest: function () {
                // 6-11 で配線。ホストでは使わない。
            }
        });
        showRoomScreen();
        if (roomUi !== null)
            roomUi.render(buildHostRoomInput(lobby));
    }
    // ホスト側ロビーから試合を開始する。settings は ui.getSettings() と同じ形。
    // 6-10: 6-10b 以降は openHost 内の onStart（requestReadyStart 経路）を使用するため、本関数は未使用になる。
    // ui.init の onHostStart 登録は残す。廃止判断は 6-10 最後に行う（「6-10 最後に廃止判断」）。
    function startHostMatch(settings) {
        if (hostLobby === null)
            return;
        // settings のディープコピーを作り、ホスト端末（player 0）を人間操作にする
        var settingsCopy = JSON.parse(JSON.stringify(settings));
        settingsCopy.players[0].isHuman = true;
        var d = {
            playerIds: [0],
            humanControls: { 0: settingsCopy.players[0].control },
            showPersonality: settingsCopy.showPersonality
        };
        if (hostLobby.roundsPlayed() === 0) {
            // 初回：即座に試合を開始する
            var sess = hostLobby.start(settingsCopy);
            if (sess === null) {
                // 開始条件未満（no-guests / too-many-guests 等）。エラー表示のみでロビーは保持する。
                LTS.ui.updateHostPanel(hostLobby.state());
                return;
            }
            beginHostMatch(sess, d);
        }
        else {
            // 2試合目以降：全ゲストが控室にいれば予告なしで、いなければ予告つきで、部屋を維持したまま開始を予約する
            if (!hostLobby.requestStart(settingsCopy, { skipWhenAllIn: true })) {
                LTS.ui.updateHostPanel(hostLobby.state());
                return;
            }
            hostPendingDisplay = d;
        }
    }
    // ホスト試合の実際の開始。createHost(sess) → startMatch を行う。
    // 例外時は sess.destroy、disposeHost、abortMatchStart、console.error と従来と同じ処理を行う。
    function beginHostMatch(sess, d) {
        var handle;
        try {
            handle = LTS.match.createHost(sess);
        }
        catch (e) {
            try {
                sess.destroy();
            }
            catch (e2) { }
            disposeHost();
            console.error(e);
            return;
        }
        try {
            // 6-10b-10b-fix: 部屋画面(#room)だけを隠して試合画面へ移行する。#lobby の表示は変えないため、
            // 試合開始時に控室(#lobby)が一瞬再表示されることはない。
            // 控室へ戻す（#lobby を再表示する）従来の動作は hideRoomScreen / disposeHost が担う（disposeHost は変更しない）。
            hideRoomOnly();
            if (roomUi !== null)
                roomUi.hide();
            startMatch(handle, d);
        }
        catch (e) {
            abortMatchStart(handle);
            disposeHost();
            console.error(e);
        }
    }
    // ホスト側ロビーを破棄してパネルを閉じる。冪等。
    function disposeHost() {
        // ICE 取得中の場合は取り消す（hostLobby===null の早期 return より前で行う）
        if (iceLoading) {
            iceLoading = false;
            iceGen++;
            LTS.ui.hideMessage();
        }
        if (hostLobby === null)
            return;
        if (hostLobbyTimer !== null) {
            clearInterval(hostLobbyTimer);
            hostLobbyTimer = null;
        }
        hostLobby.destroy();
        hostLobby = null;
        hostPendingDisplay = null;
        hostSwappedUntil = 0;
        if (hostSwappedTimer !== null) {
            clearTimeout(hostSwappedTimer);
            hostSwappedTimer = null;
        }
        // 6-10b: 部屋画面コンポーネントを破棄し、画面を控室に戻す（冪等）。
        if (roomUi !== null) {
            roomUi.destroy();
            roomUi = null;
        }
        hideRoomScreen();
        LTS.ui.hideHostPanel();
        cleanupRoomStatsIfClosed(); // 段階7-B6c: 両方の部屋が閉じたら部屋用の戦績の状態を片付ける
    }
    // 「控室を閉じる」ボタンから呼ばれる。disposeHost と同じ。
    function closeHost() {
        disposeHost();
        refreshStats(); // 段階7-B6b: 控室に戻るので戦績を取り直す（disposeHost の中では呼ばない）
    }
    /* ---------------- ゲスト参加 ---------------- */
    // 段階7-B7: 「参加」中の名前を1つ返す。usersStore が無い場合や参加者がちょうど1人でない場合は null。
    function guestJoinNameNow() {
        if (usersStore === null)
            return null;
        if (typeof LTS.users !== 'object' || LTS.users === null)
            return null;
        var st = usersStore.state();
        var names = [];
        var i = 0;
        while (i < st.joined.length) {
            names.push(st.joined[i].name);
            i = i + 1;
        }
        return LTS.users.guestJoinName(names);
    }
    // 段階7-B7: 参加ユーザーが1人でないときのダイアログ
    function showGuestOneUserDialog() {
        LTS.ui.showDialog({
            message: 'ゲストとして参加するには、参加ユーザーを1人にしてください。',
            buttons: [{ label: 'OK', primary: true }],
            onChoose: function () { }
        });
    }
    // 「オンライン対戦に参加する」が押された時。ホスト開設中・試合中・パネル開中は無視。
    // パネルだけ開き、部屋コード・名前は入力後に joinGuest で必要になるため、ここではロビーを作らない。
    function openGuest() {
        if (usersMode === 'offline')
            return; // オフラインは何もしない
        if (hostLobby !== null)
            return; // ホスト用ロビーが開いている場合は参加しない
        if (match !== null)
            return; // 試合中は参加しない
        if (guestPanelOpen)
            return; // パネルが既に開いている場合は何もしない
        if (iceLoading)
            return; // ICE 取得中は二重押しを無視
        if (usersStore === null)
            return; // 段階7-B7: ユーザー管理が読み込まれていない場合は参加しない
        var name = guestJoinNameNow(); // 段階7-B7: 「参加」中の名前を取得
        if (name === null) { // 段階7-B7: 参加者が1人でない場合はダイアログを出して開かない
            showGuestOneUserDialog();
            return;
        }
        LTS.ui.setGuestName(name); // ゲスト名を表示（span）
        LTS.ui.showGuestPanel();
        guestPanelOpen = true;
    }
    // ゲストパネルの「参加」から呼ばれる。パネル閉中・試合中は無視。
    // 既に connecting / joining / waiting / playing のロビーを持つ場合は二重参加防止で何もしない。
    // failed / closed のロビーは破棄してからやり直す（パネルは閉じない）。
    function joinGuest(roomCode, control) {
        if (!guestPanelOpen)
            return; // パネルが閉じていれば参加しない
        // 段階6-11b-3: ルームコード連続失敗による入力待機中は参加を受け付けない（ロビーは作らない）
        if (performance.now() < guestCodeLockUntil) {
            var remain = Math.ceil((guestCodeLockUntil - performance.now()) / 1000);
            LTS.ui.showMessage('しばらくお待ちください(あと' + remain + '秒)');
            return;
        }
        if (match !== null)
            return; // 試合中は参加しない
        if (usersStore === null)
            return; // 段階7-B7: ユーザー管理が読み込まれていない場合は参加しない
        var name = guestJoinNameNow(); // 段階7-B7: 「参加」中の名前を取得
        if (name === null) { // 段階7-B7: 参加者が1人でない場合はダイアログを出して何もしない
            showGuestOneUserDialog();
            return;
        }
        // name はここでは string であることが保証される
        var nameStr = name; // 明示的な型変換で TypeScript に narrow
        guestRejectShown = false; // 段階6-11b-3: 新しい参加試行なので拒否ダイアログ表示フラグを戻す
        if (guestLobby !== null) {
            var st = guestLobby.state();
            if (st.status === 'connecting' || st.status === 'joining' || st.status === 'waiting' || st.status === 'playing') {
                return; // 二重参加防止
            }
            guestLobby.destroy(); // failed / closed のロビーを破棄してからやり直す
            guestLobby = null;
        }
        if (iceLoading)
            return; // ICE 取得中は二重押しを無視
        if (!LTS.ice) {
            joinGuestAfterIce(roomCode, nameStr, control);
            return;
        }
        iceLoading = true;
        var myIceGen = ++iceGen;
        LTS.ui.showMessage('接続の準備をしています');
        LTS.ice.load(function (servers) {
            if (myIceGen !== iceGen)
                return; // 取り消し済み：iceLoading も表示も変えずに戻る
            iceLoading = false;
            LTS.ui.hideMessage();
            // 条件を再確認
            if (!guestPanelOpen)
                return;
            if (match !== null)
                return;
            joinGuestAfterIce(roomCode, nameStr, control);
        });
    }
    // ICE 取得後（または LTS.ice 未定義時）にゲスト参加を開始する。
    function joinGuestAfterIce(roomCode, name, control) {
        guestControl = control;
        guestTaken = false;
        guestInitialControlSent = false; // 参加成立後に guestLobby.setOwn({control: guestControl}) を1回送るフラグ
        guestWantedOwn = null; // 6-15-fix3: 新しい参加時に保持していた希望値をリセット
        guestKickedAt = null; // 6-11b-2b-fix: 新しい参加時には kicked 検出時刻をリセット
        var created = LTS.netlobby.createGuestLobby({
            roomCode: roomCode,
            name: name,
            onChange: function (s) {
                LTS.ui.updateGuestPanel(s);
                onGuestStateChanged(s);
            },
            onEvent: onGameEvent
        });
        guestLobby = created;
        // invalid-room / invalid-name は作成時に失敗し onChange が呼ばれないため、必ず state() を通知する
        LTS.ui.updateGuestPanel(guestLobby.state());
        onGuestStateChanged(guestLobby.state());
    }
    // ゲストの参加状態変化に応じて画面を切り替え、部屋画面を描画する。
    // 参加成立前は従来どおり旧 guestPanel が表示されたまま。参加成立で #lobby ごと隠れ #room が出る。
    function onGuestStateChanged(s) {
        if (guestLobby === null)
            return; // ガード（未参加時は何もしない）
        // 6-11b-2b-fix: kicked を最初に検出した時刻を記録する（failed 遷移より前でも検出可。起点は最初の検出時刻）
        if (s.kicked === true && guestKickedAt === null) {
            guestKickedAt = performance.now();
        }
        // 6-11b-2b: 新しい room メッセージを受信し、かつ room.swapped === true なら、
        // ROOM_SWAPPED_NOTICE_SEC 秒間 swapped 通知を掲出する（room 参照が変わったときだけ判定し重複を防ぐ）
        var room = s.room;
        if (room !== null && room !== undefined && room !== guestLastRoomRef) {
            guestLastRoomRef = room;
            if (room.swapped === true) {
                if (guestSwappedTimer !== null) {
                    clearTimeout(guestSwappedTimer);
                    guestSwappedTimer = null;
                }
                guestSwappedUntil = performance.now() + C.ROOM_SWAPPED_NOTICE_SEC * 1000;
                guestSwappedTimer = setTimeout(function () {
                    if (guestLobby !== null && roomUi !== null && match === null) {
                        roomUi.render(buildGuestRoomInput(guestLobby));
                    }
                }, C.ROOM_SWAPPED_NOTICE_SEC * 1000 + 50);
            }
            // 6-15-fix3: ホストが結果画面の間は変更が無視されるため、希望値を保持して部屋復帰後に再送する
            // 1つの room 参照につき再送は1回まで（guestLastRoomRef で重複を防ぐ）
            if (guestWantedOwn !== null && s.pendingJoin !== true && s.kicked !== true) {
                var you = typeof room.you === 'number' ? room.you : -1;
                if (you >= 0 && you < room.slots.length) {
                    if (room.swapped === true) {
                        guestWantedOwn = null; // ホストによる強制変更を尊重し、奪い返さない
                    }
                    else {
                        var slot = room.slots[you];
                        var diff = {};
                        var hasDiff = false;
                        if (guestWantedOwn.control !== undefined && slot.control !== guestWantedOwn.control) {
                            diff.control = guestWantedOwn.control;
                            hasDiff = true;
                        }
                        if (guestWantedOwn.colorIdx !== undefined && slot.colorIdx !== guestWantedOwn.colorIdx) {
                            diff.colorIdx = guestWantedOwn.colorIdx;
                            hasDiff = true;
                        }
                        if (!hasDiff) {
                            guestWantedOwn = null; // 差分なし＝反映完了
                        }
                        else if (guestLobby !== null && !guestLobby.setOwn(diff)) {
                            // setOwn が false のときは保持して次の room で再試行（guestWantedOwn はそのまま）
                        }
                        // setOwn が true のときは次の room 参照で反映確認（diff が空になれば guestWantedOwn = null）
                    }
                }
            }
        }
        if (s.status === 'waiting' || s.status === 'playing') {
            if (s.ownName !== null) {
                // 段階6-11b-3: 参加成立したのでルームコード失敗カウントをリセットする
                guestCodeFails = 0;
                // 参加成立：部屋画面コンポーネントを作成（1回だけ）し、試合中でなければ画面を切り替えて初回描画する
                if (roomUi === null) {
                    roomUi = LTS.roomui.create({
                        role: 'guest',
                        onSetOwn: function (msg) {
                            var ok = guestLobby !== null && guestLobby.setOwn(msg);
                            // 結果にかかわらず部屋画面を再描画する
                            if (roomUi !== null && guestLobby !== null) {
                                roomUi.render(buildGuestRoomInput(guestLobby));
                            }
                            // 結果にかかわらず希望値を保持（結果画面の間は変更が無視されるため、部屋復帰後に再送する）
                            if (guestWantedOwn === null)
                                guestWantedOwn = {};
                            if (msg.control !== undefined)
                                guestWantedOwn.control = msg.control;
                            if (msg.colorIdx !== undefined)
                                guestWantedOwn.colorIdx = msg.colorIdx;
                            if (!ok) {
                                LTS.ui.showMessage('設定を変更できませんでした');
                            }
                        },
                        onLeave: function () { closeGuest(); },
                        onCancelRequest: function () {
                            // 接続を閉じて控室へ戻る（6-11b-2b）
                            closeGuest();
                        },
                        onConfirm: function () {
                            // ゲストでは使わない（6-11b-2 で配線）
                        },
                        onUnconfirm: function () {
                            // ゲストでは使わない（6-11b-2 で配線）
                        },
                        onStart: function () {
                            // ゲストでは使わない（6-11b-2 で配線）
                        },
                        onKick: function (slotIndex) {
                            // ゲストでは使わない（6-11b-2 で配線）
                        }
                    });
                }
                if (match === null && roomUi !== null) {
                    showRoomScreen();
                    roomUi.render(buildGuestRoomInput(guestLobby));
                }
                // 参加直後の初期操作タイプ：pendingJoin 中は送らない。setOwn が true を返したときだけフラグを立てる。
                if (!guestInitialControlSent && s.pendingJoin !== true) {
                    if (guestLobby !== null && guestLobby.setOwn({ control: guestControl })) {
                        guestInitialControlSent = true;
                    }
                }
            }
        }
        else if (s.status === 'failed' || s.status === 'closed') {
            if (s.kicked === true && s.status === 'failed') {
                // 6-11b-2b: ホストにより退出させられた。旧パネルに戻さずメッセージは出さず（loop 側で3秒後に表示）、loop 側で控室へ戻す。
                guestKickedExit = true;
            }
            else {
                // 段階7-3c: 接続失敗系は「接続できません」ダイアログを1回出す。ルームコードの失敗回数には数えない。
                var connectFailed = ['connect-failed', 'connect-timeout', 'timeout', 'network', 'server-error', 'socket-error', 'socket-closed', 'disconnected', 'webrtc'];
                // 段階6-11b-3: 拒否理由に応じたダイアログを1回だけ出す（status==='failed' かつ kicked でない場合のみ。guestRejectShown===true のときは2回目以降は出さない）
                if (s.status === 'failed' && guestRejectShown === false) {
                    var err = s.error;
                    var msg = null;
                    if (err !== null && connectFailed.indexOf(err) >= 0) {
                        msg = '接続できません';
                    }
                    else if (err === 'full') {
                        msg = 'ルームは満席です。';
                    }
                    else if (err === 'peer-unavailable' || err === 'closed') {
                        msg = 'ルームが見つかりません。ルームコードを確認してください。';
                    }
                    else if (err === 'version') {
                        msg = 'ゲームのバージョンが異なるため参加できません。';
                    }
                    else if (err === 'duplicate') {
                        msg = '同じ名前のユーザーが既に参加しています。';
                    }
                    if (msg !== null) {
                        LTS.ui.showDialog({
                            message: msg,
                            buttons: [{ label: 'OK', primary: true }],
                            onChoose: function () { }
                        });
                        guestRejectShown = true;
                    }
                }
                // 段階6-11b-3: ルームコード失敗カウント。接続失敗系は数えない（増やさず戻さず）。
                // コード自体の誤り('peer-unavailable' / 'closed' / 'invalid-room')だけをカウントし、
                // その他の失敗（満席・バージョン違い・重複名など）では 0 に戻す。
                if (s.error !== null && connectFailed.indexOf(s.error) >= 0) {
                    // 数えない
                }
                else if (s.error === 'peer-unavailable' || s.error === 'closed' || s.error === 'invalid-room') {
                    guestCodeFails = guestCodeFails + 1;
                }
                else {
                    guestCodeFails = 0;
                }
                if (guestCodeFails >= C.ROOM_CODE_FAIL_MAX) {
                    // 段階6-11b-3: 失敗上限に達したら入力を ROOM_CODE_LOCK_SEC 秒間待機させる。カウントはリセットし、ロックは joinGuest の時刻比較でのみ解除する。
                    guestCodeLockUntil = performance.now() + C.ROOM_CODE_LOCK_SEC * 1000;
                    guestCodeFails = 0;
                    LTS.ui.showMessage('部屋コードの入力を' + C.ROOM_CODE_LOCK_SEC + '秒間受け付けません');
                }
                if (roomUi !== null) {
                    roomUi.destroy();
                    roomUi = null;
                }
                hideRoomScreen();
            }
        }
        // 'connecting' / 'joining' は何もしない（旧 guestPanel が表示されたまま）
    }
    // ゲストの試合を開始する。guestLobby が playing で未取得・未試合のときだけ進める。
    // loop の毎フレーム呼ばれるため、条件を満たさない間は何もしない。
    function tryStartGuestMatch() {
        if (guestLobby === null)
            return;
        if (guestTaken)
            return; // 無限リトライ防止：取得済みなら何もしない
        if (match !== null)
            return; // 試合中は開始しない
        var st = guestLobby.state();
        if (st.status !== 'playing')
            return; // まだ試合開始していない
        var ids = guestLobby.yourIds();
        if (ids.length === 0) {
            // 到達しないはず（status==='playing' なら inited かつ yourIds は非空）。
            // 次のフレームの loop で再試行される。
            return;
        }
        guestTaken = true; // 無限リトライ防止：先に立てる
        // 現在の自分の操作タイプを room の slots[you].control から決定（無ければ従来の guestControl のまま）。
        // control が文字列かつ you が範囲内のとき、CONTROLS の id か 'cpu' のときだけ採用する。
        var room = st.room;
        if (room !== null && room !== undefined) {
            var slots = room.slots;
            var you = typeof room.you === 'number' ? room.you : -1;
            if (you >= 0 && you < slots.length && typeof slots[you].control === 'string') {
                var slotControl = slots[you].control;
                var ok = (slotControl === 'cpu');
                var ci = 0;
                while (!ok && ci < C.CONTROLS.length) {
                    if (C.CONTROLS[ci].id === slotControl) {
                        ok = true;
                    }
                    ci = ci + 1;
                }
                if (ok)
                    guestControl = slotControl;
            }
        }
        var handle;
        var d = {
            playerIds: [ids[0]],
            humanControls: {},
            showPersonality: true
        };
        if (guestControl === 'cpu') {
            // CPU 操作：入力なし（RelInput の 0）。humanControls は空のまま（入力を貼らない）。
            handle = guestLobby.takeMatch(function () { return 0; }, { keepRoom: true });
        }
        else {
            handle = guestLobby.takeMatch(guestLobby.makeReadInput(guestControl), { keepRoom: true });
            // humanControls の計算プロパティは TS の ES5 ターゲットで通らないため、
            // オブジェクト生成後に代入する書き方にする（{ [ids[0]]: guestControl } に相当）。
            d.humanControls[ids[0]] = guestControl;
        }
        if (handle === null) {
            console.error('takeMatch returned null');
            disposeGuest();
            return;
        }
        // 試合開始時点での readyCheckId を保存（undefined は null として扱う）。新しい readyCheck の検出に使う（6-11a-fix）。
        var readyIdAtTake = guestLobby.state().readyCheckId;
        guestReadyIdAtTake = readyIdAtTake !== undefined ? readyIdAtTake : null;
        // showPersonality は、ホストの設定をゲストに送る仕組みがまだ無いため true 固定とする。
        try {
            // ゲストのときも #room を隠して試合画面へ移行する（#lobby が再表示されない）
            hideRoomOnly();
            startMatch(handle, d);
        }
        catch (e) {
            abortMatchStart(handle);
            disposeGuest();
            console.error(e);
        }
    }
    // ゲスト試合のロールオーバー。結果画面にいる間に次の試合の init が届いた場合に切り替える。
    // 先頭で guestLobby の null チェックを行い、null なら即 return する。
    // match が非 null のときは試合を破棄して表示状態をリセットし、guestTaken を false に戻す。
    // returnToRoom() が true（status='playing'）なら、同じフレームの tryStartGuestMatch が新しい試合を取得する。
    // false の場合は控室へ戻り、guestLobby を破棄する（rolloverGuestMatch の中で disposeGuest される場合がある）。
    function rolloverGuestMatch() {
        clearGuestAutoClose(); // ロールオーバーで結果画面を抜けるのでタイマーを解除（冪等）
        var gl = guestLobby;
        if (gl === null)
            return;
        if (match !== null) {
            running = false;
            paused = false;
            match.destroy();
            match = null;
            display = null;
            viewports = [];
            LTS.ui.clearNotices();
            shownLink = 'ok';
        }
        guestTaken = false;
        if (!gl.returnToRoom()) {
            LTS.ui.showLobby();
            LTS.ui.showMessage('ホストとの接続が切れたため、参加を終了しました');
            disposeGuest();
        }
    }
    // ゲスト側ロビーを破棄してパネルを閉じる。冪等。
    function disposeGuest() {
        // ICE 取得中の場合は取り消す
        if (iceLoading) {
            iceLoading = false;
            iceGen++;
            LTS.ui.hideMessage();
        }
        clearGuestAutoClose(); // ゲストロビー破棄時に結果画面タイマーも解除（冪等）
        if (guestLobby !== null) {
            guestLobby.destroy();
            guestLobby = null;
        }
        guestTaken = false;
        guestInitialControlSent = false; // 参加直後の初期操作タイプ送信フラグを戻す
        guestWantedOwn = null; // 6-15-fix3: ゲストロビー破棄時に保持していた希望値をリセット
        guestReadyIdAtTake = null; // ゲストロビー破棄時に試合開始時点の readyCheckId もリセット（6-11a-fix）
        guestSwappedUntil = 0;
        guestLastRoomRef = null;
        if (guestSwappedTimer !== null) {
            clearTimeout(guestSwappedTimer);
            guestSwappedTimer = null;
        }
        guestKickedExit = false;
        guestKickedAt = null;
        // 段階6-11b-3: 拒否ダイアログ表示フラグを戻す（次回の参加試行で再表示できるように）。ロック解除は joinGuest の時刻比較のみで行うため、
        // guestCodeFails / guestCodeLockUntil はここで戻さない（部屋を閉じてもロックを維持する）。
        guestRejectShown = false;
        if (guestLockTimer !== null) {
            clearTimeout(guestLockTimer);
            guestLockTimer = null;
        }
        // roomUi はホストと共有。ホスト側ロビーがない（ホストの部屋画面を開いていない）ときだけ破棄する。
        if (hostLobby === null && roomUi !== null) {
            roomUi.destroy();
            roomUi = null;
            hideRoomScreen();
        }
        if (guestPanelOpen) {
            guestPanelOpen = false;
            LTS.ui.hideGuestPanel();
        }
        cleanupRoomStatsIfClosed(); // 段階7-B6c: 両方の部屋が閉じたら部屋用の戦績の状態を片付ける
    }
    // 「ゲストパネルを閉じる」から呼ばれる。disposeGuest と同じ。
    function closeGuest() {
        disposeGuest();
        refreshStats(); // 段階7-B6b: 控室に戻るので戦績を取り直す（disposeGuest の中では呼ばない）
    }
    function layout() {
        if (!viewports.length)
            return;
        var stage = document.getElementById('stage');
        LTS.render.layout(viewports, stage.clientWidth, stage.clientHeight);
    }
    /* ---------------- 勝敗処理 ---------------- */
    // 段階7-B6a: 試合終了時に戦績を GAS の addResult で加算する（1回だけ呼ばれる）。
    // match.kind が 'local': localRecordInput → buildMatchRecord → resultParams。
    // 'host': hostLobby.buildLastMatchRecord() → resultParams。'guest' は何も送らない。
    // resultParams が null の場合と usersMode が 'offline' の場合は送らない。
    // 送信の成否は画面に何も出さない。例外はここで握りつぶし、結果表示に影響させない。
    function sendMatchResult() {
        try {
            if (usersMode === 'offline')
                return;
            if (match === null)
                return;
            if (typeof LTS.users !== 'object' || LTS.users === null)
                return;
            var usersMod = LTS.users;
            if (typeof usersMod.localRecordInput !== 'function' || typeof usersMod.resultParams !== 'function')
                return;
            var record = null;
            if (match.kind === 'local') {
                var sess = match.session;
                if (sess === null)
                    return;
                var mid = localMatchId !== null ? localMatchId : '';
                record = LTS.netutil.buildMatchRecord(usersMod.localRecordInput(mid, sess.state));
            }
            else if (match.kind === 'host') {
                if (hostLobby === null)
                    return;
                record = hostLobby.buildLastMatchRecord();
            }
            else {
                return; // 'guest' は送らない
            }
            var params = usersMod.resultParams(record);
            if (params === null)
                return;
            if (!LTS.api)
                return;
            // 送信の成否は画面に出さない（成功したときだけ、控室の戦績を取り直す）
            LTS.api.call('addResult', params, function (result) {
                if (result.ok) {
                    refreshStats(); // 段階7-B6b: 加算に成功したら表示を更新する
                    clearRoomStatsKey(); // 段階7-B6c: 部屋用の戦績も取り直す
                    rerenderRoomScreen(); // 部屋にいれば再描画する
                }
            });
        }
        catch (e) {
            // 戦績送信の失敗や例外は結果表示に影響させない
        }
    }
    function onGameEnd() {
        var r = match.result();
        if (r.aborted) {
            // 試合中断（通信異常）：戦績に反映しない
            LTS.ui.setResult('試合中断（通信異常）');
        }
        else if (r.winnerName !== null) {
            LTS.ui.setResult(r.winnerName + ' の勝利！');
        }
        else {
            LTS.ui.setResult('引き分け（DRAW）');
        }
        LTS.ui.showResult();
        sendMatchResult(); // 段階7-B6a: 戦績を送る（失敗しても結果表示は変えない）
    }
    // ゲーム内イベントを audio / render へ dispatch する。
    // turn は audio が無くても処理。それ以外は audio が無ければスキップ。
    function onGameEvent(ev, frame) {
        if (ev.type === 'kick') {
            var mv = match !== null ? match.view() : null;
            var kp = mv !== null ? mv.players[ev.id] : undefined;
            LTS.ui.showVanishNotice(kp ? kp.name : ('プレイヤー' + (ev.id + 1)));
            return; // kick はここで処理を終了（engineStop は別 case で音を停止）
        }
        if (!LTS.audio && ev.type !== 'turn')
            return;
        switch (ev.type) {
            case 'turn':
                LTS.render.onTurnEvent(ev.id, ev.fromDir, ev.toDir, frame);
                break;
            case 'beep':
                LTS.audio.beep(ev.isGo);
                break;
            case 'engineStart':
                LTS.audio.startEngine(ev.id);
                break;
            case 'engineStop':
                LTS.audio.stopEngine(ev.id);
                break;
            case 'spin':
                LTS.audio.spin();
                break;
            case 'explosion':
                LTS.audio.explosion();
                break;
            case 'stopAll':
                LTS.audio.stopAll();
                break;
        }
    }
    /* ---------------- 固定ループ ---------------- */
    function loop(now) {
        requestAnimationFrame(loop);
        if (hostLobby !== null) {
            hostLobby.tick();
            // 5-12g-1: 定期 keepAlive（setInterval でも送るが、loop 側からも呼んで送り漏らしを防ぐ。
            // 間隔未達時は heartbeat 内部で何もしない）。
            hostLobby.heartbeat();
            LTS.ui.setHostCountdown(hostLobby.startCountdown());
            // 6-10b: 準備確認の残り秒が変わったときだけ部屋画面を再描画する。
            var rem = hostLobby.readyStartRemaining();
            var prevReadyRemaining = lastReadyRemaining;
            if (rem !== lastReadyRemaining) {
                lastReadyRemaining = rem;
                if (roomUi !== null)
                    roomUi.render(buildHostRoomInput(hostLobby));
            }
            // 6-11a-fix2: ホスト側。rem !== null の間は毎フレーム判定し、準備待ち（rem <= C.ROOM_READY_TIMEOUT_SEC - 1 かつ allReady === false）
            // のときだけ「ゲストの準備を待っています」を表示する。準備確認終了（rem が null に変わる）や allReady === true のときは消す。
            // hostReadyMsgShown で同じ表示状態の showMessage 連打を防ぐ。
            if (rem !== null) {
                var allReady = hostLobby.readyState().allReady;
                var wantShow = rem <= C.ROOM_READY_TIMEOUT_SEC - 1 && allReady === false;
                if (wantShow) {
                    if (!hostReadyMsgShown) {
                        LTS.ui.showMessage('ゲストの準備を待っています');
                        hostReadyMsgShown = true;
                    }
                }
                else if (hostReadyMsgShown) {
                    LTS.ui.hideMessage();
                    hostReadyMsgShown = false;
                }
            }
            else if (prevReadyRemaining != null) {
                // rem が null に変わった（準備確認が終了） → メッセージを消す
                if (hostReadyMsgShown) {
                    LTS.ui.hideMessage();
                    hostReadyMsgShown = false;
                }
            }
            var held = hostLobby.takeSession();
            if (held !== null) {
                if (hostPendingDisplay !== null) {
                    beginHostMatch(held, hostPendingDisplay);
                }
                else {
                    try {
                        held.destroy();
                    }
                    catch (e) { }
                }
                hostPendingDisplay = null;
            }
            // beginHostMatch の中で disposeHost される場合があるので、以降で hostLobby を参照しない
        }
        if (guestLobby !== null) {
            if (guestKickedExit) {
                // 6-11b-2b-fix: kicked 検出から ROOM_KICKED_NOTICE_SEC 秒経過するまで控室復帰を保留する。
                // それまでは tick など既存処理を続ける（failed 後は guestLobby.tick() は早期returnするため例外は出ない）。
                if (guestKickedAt !== null && performance.now() - guestKickedAt >= C.ROOM_KICKED_NOTICE_SEC * 1000) {
                    // 6-11b-2b: ゲストがキックされた。onChange コールバック内でのロビー破棄を避け、
                    // ここで stop()/disposeGuest() を実行して控室へ戻す。
                    guestKickedExit = false;
                    if (match !== null) {
                        stop(); // match を破棄し disposeGuest/disposeHost も行う（guestKickedExit も false に戻す）
                        LTS.ui.showLobby();
                    }
                    else {
                        disposeGuest(); // guestLobby / roomUi / ゲストパネルを破棄し控室へ戻す
                    }
                    LTS.ui.showMessage('ホストにより退出させられました');
                    refreshStats(); // 段階7-B6b: 控室へ戻ったので戦績を取り直す
                }
                else {
                    if (guestLobby !== null) {
                        guestLobby.tick();
                        tryStartGuestMatch();
                    }
                }
            }
            else {
                if (guestTaken && guestLobby.hasNewMatch()) {
                    rolloverGuestMatch();
                }
                if (guestLobby !== null) {
                    guestLobby.tick();
                    tryStartGuestMatch();
                } // ゲストロビーの tick と試合引き渡し
                // ゲストの結果画面を、ホストの準備確認(readyCheck)受信後 RESULT_AUTOCLOSE_SEC 秒で自動的に閉じる
                // readyCheckId が null でなく、かつ試合開始時の readyCheckId(guestReadyIdAtTake) と異なるときだけ
                // （新しい readyCheck を受けたときだけ）自動閉じを行う。readyCheckId が undefined は null として扱う（6-11a-fix）。
                if (guestLobby !== null &&
                    guestTaken &&
                    match !== null &&
                    match.resultShown() &&
                    guestLobby.state().readyCheckId !== null &&
                    (guestLobby.state().readyCheckId !== undefined ? guestLobby.state().readyCheckId : null) !== guestReadyIdAtTake) {
                    if (guestAutoCloseAt === null) {
                        // loop の now(rAF のタイムスタンプ) を起点にする
                        guestAutoCloseAt = now + C.RESULT_AUTOCLOSE_SEC * 1000;
                    }
                    var remain = Math.ceil((guestAutoCloseAt - now) / 1000);
                    if (remain > 0 && remain !== guestAutoCloseShown) {
                        guestAutoCloseShown = remain;
                        LTS.ui.showMessage(remain + '秒後にゲームを開始します');
                    }
                    if (now >= guestAutoCloseAt) {
                        clearGuestAutoClose();
                        backToLobby();
                    }
                }
                else {
                    // 条件を満たさなくなったら(readyCheckId が null、match が null 等)タイマーを解除する
                    clearGuestAutoClose();
                }
            } // guestKickedExit の else ブロックを閉じる
        } // guestLobby !== null ブロックを閉じる
        // [ESC] で一時停止/再開をトグル
        if (running && match && match.canPause && LTS.input && typeof LTS.input.samplePause === 'function') {
            if (LTS.input.samplePause()) {
                paused = !paused;
            }
        }
        if (running && match) {
            if (!paused) {
                acc += now - last;
                last = now;
                // 1/30秒刻みの固定間隔でロジック更新（デバイス性能に依存しない）
                var iter = 0;
                while (acc >= DT_MS && iter < 5) {
                    match.tick();
                    acc -= DT_MS;
                    iter++;
                }
                if (acc >= DT_MS)
                    acc = 0; // 追いつかない場合は積算をリセット（スパイラル防止）
                // リンク状態の変化を通知（変化時のみ）
                var curLink = match.linkState();
                if (curLink !== shownLink) {
                    shownLink = curLink;
                    if (curLink === 'ok') {
                        LTS.ui.hideLinkNotice();
                    }
                    else {
                        LTS.ui.showLinkNotice(curLink);
                    }
                }
                if (match.hasEnded() && !match.resultShown()) {
                    match.markResultShown();
                    onGameEnd();
                }
            }
            else {
                // 一時停止中はロジック更新をスキップし、タイムスタンプのみ更新
                last = now;
            }
            // 描画はロジックと独立に毎フレーム実行（一時停止中も描画継続）
            // 描画は session.view(ViewState)から。ゲーム状態は host が所有。
            var mv = match.view();
            if (display !== null && mv !== null && mv.frame > 0) {
                // ゲスト試合中のみ ping バーを描画（それ以外は matchPingBarsFor が null を返すので描かれない）。
                // display.playerIds[0] はゲストの自分のプレイヤーID（startMatch 呼出元で playerIds: [ids[0]] と設定済み）。
                var pb = LTS.netutil.matchPingBarsFor(match.kind, mv.ended, match.linkState(), match.pings(), display.playerIds[0]);
                LTS.render.draw(mv, viewports, { showPersonality: display.showPersonality, pingBars: pb });
            }
        }
        else {
            last = now;
        }
    }
    // 段階7-B3c: ユーザー管理画面から控室へ戻る。
    function onGoLobby() {
        if (usersUi !== null)
            usersUi.hide();
        // 参加者（ユーザー管理画面で参加したユーザー）の名前一覧を控室に反映する
        var names = [];
        if (usersStore !== null) {
            var st = usersStore.state();
            var j = 0;
            while (j < st.joined.length) {
                names.push(st.joined[j].name);
                j = j + 1;
            }
        }
        LTS.ui.setJoined(names);
        // 段階7-B8c: 参加が6人の場合はホストになれない(仕様7.1)。オフラインは無効のまま。
        var hostBtn = document.getElementById('onlineHostBtn');
        if (hostBtn)
            hostBtn.disabled = usersMode === 'offline' || names.length >= C.ROOM_MAX_PLAYERS;
        LTS.ui.showLobby();
        refreshStats(); // 段階7-B6b: 控室を表示したので戦績を取り直す
    }
    // 段階7-B4: 終了処理。ホスト/ゲストを破棄し、ユーザー画面を閉じて破棄し、#app を隠して終了メッセージを出す。冪等。
    function onQuit() {
        cancelStats(); // 段階7-B6b: 実行中の stats 取得を取り消す
        disposeHost();
        disposeGuest();
        cleanupRoomStatsIfClosed(); // 段階7-B6c: 部屋用の戦績の状態も片付ける
        LTS.ui.hideMessage();
        if (usersUi !== null) {
            usersUi.hide();
            usersUi.destroy();
            usersUi = null;
        }
        if (usersStore !== null) {
            usersStore.destroy();
            usersStore = null;
        }
        var app = document.getElementById('app');
        if (app)
            app.classList.add('hidden');
        if (!document.querySelector('.users-quit')) {
            var div = document.createElement('div');
            div.className = 'users-quit';
            div.textContent = '終了しました。再読み込みしてください';
            document.body.appendChild(div);
        }
    }
    // 段階7-B3c: ユーザー管理画面を開く。試合中は何もしない。ホスト/ゲストのパネルと取得中の ICE を片付けてから表示する。
    // 終了後（usersUi === null）は何もしない。
    function openUsers() {
        if (usersUi === null)
            return;
        if (match !== null)
            return;
        disposeHost();
        disposeGuest();
        LTS.ui.hideMessage();
        var lobbyEl = document.getElementById('lobby');
        if (lobbyEl)
            lobbyEl.classList.add('hidden');
        if (usersUi !== null)
            usersUi.show();
    }
    /* ---------------- 起動 ---------------- */
    function boot() {
        LTS.input.init();
        LTS.ui.init({ onStart: startGame, onHostOpen: openHost, onHostStart: startHostMatch, onHostClose: closeHost, onGuestOpen: openGuest, onGuestJoin: joinGuest, onGuestClose: closeGuest });
        // 段階7-B3c: ユーザー管理画面と控室の接続。LTS.users / LTS.usersui が無い場合は何もしない（従来どおり控室を表示）。
        if (LTS.users && LTS.usersui) {
            usersStore = LTS.users.create({ maxJoined: LTS.users.detectMaxJoined() });
            usersUi = LTS.usersui.create({
                store: usersStore,
                showDialog: LTS.ui.showDialog,
                onGoLobby: onGoLobby,
                onQuit: onQuit,
                onModeChange: onModeChange
            });
            var adminBtn = document.getElementById('userAdminBtn');
            if (adminBtn) {
                adminBtn.addEventListener('click', function () { openUsers(); });
            }
            var lobbyEl = document.getElementById('lobby');
            if (lobbyEl)
                lobbyEl.classList.add('hidden');
            if (usersUi !== null)
                usersUi.show();
        }
        window.addEventListener('resize', function () { layout(); });
        window.addEventListener('orientationchange', function () { setTimeout(layout, 100); });
        requestAnimationFrame(loop);
    }
    // 試合後の控室復帰。ホストのオンライン試合（match!==null かつ hostLobby!==null）のときは
    // 部屋を維持して returnToRoom する。それ以外は従来どおり stop() 経由で破棄して控室へ戻る。
    function backToLobby() {
        clearGuestAutoClose(); // 結果画面を手動で閉じた場合もタイマーを解除（冪等）
        if (hostLobby !== null && match !== null) {
            running = false;
            paused = false;
            match.destroy();
            match = null;
            display = null;
            viewports = [];
            LTS.ui.clearNotices();
            shownLink = 'ok';
            var hl = hostLobby;
            var kept = hl.returnToRoom();
            if (!kept) {
                disposeHost();
            }
            LTS.ui.showLobby();
            if (kept) {
                // 6-10b: 部屋を維持して控室に戻った場合は #room を表示して再描画する（ui.updateHostPanel は呼ばない）
                clearRoomStatsKey(); // 段階7-B6c: 部屋に戻るので戦績を取り直す（描画の前）
                showRoomScreen();
                if (roomUi !== null)
                    roomUi.render(buildHostRoomInput(hl));
            }
        }
        else if (guestLobby !== null && match !== null) {
            // ゲストのオンライン試合（match!==null かつ guestLobby!==null）のときは
            // 部屋を維持して returnToRoom する。それ以外は従来どおり stop() 経由で破棄して控室へ戻る。
            running = false;
            paused = false;
            match.destroy();
            match = null;
            display = null;
            viewports = [];
            LTS.ui.clearNotices();
            shownLink = 'ok';
            guestTaken = false;
            var gl = guestLobby;
            kept = gl.returnToRoom();
            if (!kept) {
                disposeGuest();
            }
            LTS.ui.showLobby();
            if (!kept) {
                LTS.ui.showMessage('ホストとの接続が切れたため、参加を終了しました');
            }
            if (kept) {
                // ホストと同じ：showLobby の後に #room を表示して再描画する（ui.updateGuestPanel は呼ばない）
                clearRoomStatsKey(); // 段階7-B6c: 部屋に戻るので戦績を取り直す（描画の前）
                showRoomScreen();
                if (roomUi !== null)
                    roomUi.render(buildGuestRoomInput(gl));
                scheduleRoomStatsRetry(); // 段階7-B6c: 5秒後にもう1回取り直す（ホストの送信が遅れた場合のため）
            }
        }
        else {
            LTS.ui.showLobby();
            stop();
        }
        refreshStats(); // 段階7-B6b: 控室へ戻ったので戦績を取り直す
    }
    // 控室へ戻った時などにループを停止する
    function stop() {
        running = false;
        clearGuestAutoClose(); // ループ停止時にゲスト結果画面のタイマーも解除（冪等）
        if (match)
            match.destroy();
        match = null;
        display = null;
        viewports = [];
        LTS.ui.clearNotices(); // 控室へ戻る際に通知を消去
        shownLink = 'ok'; // リンク通知状態をリセット
        disposeHost(); // ホスト側ロビーも破棄（match.destroy の後）
        disposeGuest(); // ゲスト側ロビーも破棄（match.destroy の後。guestLobby.destroy が linkHandle を閉じる）
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    }
    else {
        boot();
    }
    // デバッグ・手動確認用。現在の GameSession を返す（未開始時は null）。
    function getSession() {
        return match ? match.session : null;
    }
    // デバッグ・手動確認用。現在のホスト側ロビーを返す（未開設時は null）。
    function getHostLobby() {
        return hostLobby;
    }
    // デバッグ・手動確認用。現在のゲスト側ロビーを返す（未参加時は null）。
    function getGuestLobby() {
        return guestLobby;
    }
    return { startGame: startGame, startMatch: startMatch, stop: stop, backToLobby: backToLobby, getSession: getSession, getHostLobby: getHostLobby, getGuestLobby: getGuestLobby };
})();
//# sourceMappingURL=main.js.map