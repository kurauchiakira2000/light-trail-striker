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
    var running = false;
    var paused = false; // 一時停止状態（[ESC] でトグル）
    var acc = 0;
    var last = 0;
    var shownLink = 'ok'; // リンク通知の前回表示状態
    /* ---------------- ゲーム開始 ---------------- */
    function startGame(s) {
        disposeHost(); // ホストパネルを開いたままローカル開始した場合の破棄
        if (match)
            match.destroy();
        match = null;
        console.clear(); // ゲームスタート時にコンソールをクリア
        // 個性の抽選・初期位置のランダム決定は createGame 内（リトライ時も再抽選）
        // ホスト端末は毎frame sync のクライアントを介して描画する。ゲーム状態は host が所有する。
        var localSession = LTS.session.create({ settings: s, onEvent: onGameEvent });
        var m = LTS.match.createLocal(localSession);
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
        startMatch(m, d);
    }
    /* ---------------- 試合開始（共通入口）--------------- */
    // handle で渡された試合を表示設定 d とともに開始する。startGame（ローカル）からのみ呼ばれるが、
    // match/display をこの関数で保持するため、将来のネットワーク経路からも共通して使える。
    function startMatch(handle, d) {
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
        // スマホ操作（タイプA=スワイプ / タイプB=仮想十字ボタン）を人間プレイヤーのビューポートへ
        viewports.forEach(function (vp) {
            var control = d.humanControls[vp.playerId];
            if (control === undefined)
                return;
            if (control === 'swipe')
                LTS.input.attachSwipe(vp.playerId, vp.canvas);
            else if (control === 'dpad')
                LTS.input.attachDpad(vp.playerId, vp.el);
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
    /* ---------------- ホスト（部屋を開く） ---------------- */
    // ホスト側ロビー。開設中〜試合開始まで保持し、disposeHost / closeHost で破棄する。
    // 宣言はファイル先頭（var hostLobby）にあるため、ここでは代入のみ行う。
    // 控室から「オンライン対戦を開く」が押された時。二重開設・試合中は無視。
    function openHost() {
        if (hostLobby !== null)
            return; // 既に開設済み
        if (match !== null)
            return; // 試合中は開設しない
        var lobby = LTS.netlobby.createHostLobby({
            maxGuests: 5,
            onChange: function (s) { LTS.ui.updateHostPanel(s); },
            onEvent: onGameEvent // (ev, frame) は onGameEvent と同シグネチャ
        });
        hostLobby = lobby;
        LTS.ui.showHostPanel();
        LTS.ui.updateHostPanel(lobby.state());
    }
    // ホスト側ロビーから試合を開始する。settings は ui.getSettings() と同じ形。
    function startHostMatch(settings) {
        if (hostLobby === null)
            return;
        // settings のディープコピーを作り、ホスト端末（player 0）を人間操作にする
        var settingsCopy = JSON.parse(JSON.stringify(settings));
        settingsCopy.players[0].isHuman = true;
        var sess = hostLobby.start(settingsCopy);
        if (sess === null) {
            // 開始条件未満（no-guests / too-many-guests 等）。エラー表示のみでロビーは保持する。
            LTS.ui.updateHostPanel(hostLobby.state());
            return;
        }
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
        var d = {
            playerIds: [0],
            humanControls: { 0: settingsCopy.players[0].control },
            showPersonality: settingsCopy.showPersonality
        };
        try {
            startMatch(handle, d);
        }
        catch (e) {
            disposeHost();
            console.error(e);
        }
    }
    // ホスト側ロビーを破棄してパネルを閉じる。冪等。
    function disposeHost() {
        if (hostLobby === null)
            return;
        hostLobby.destroy();
        hostLobby = null;
        LTS.ui.hideHostPanel();
    }
    // 「控室を閉じる」ボタンから呼ばれる。disposeHost と同じ。
    function closeHost() {
        disposeHost();
    }
    function layout() {
        if (!viewports.length)
            return;
        var stage = document.getElementById('stage');
        LTS.render.layout(viewports, stage.clientWidth, stage.clientHeight);
    }
    /* ---------------- 勝敗処理 ---------------- */
    function onGameEnd() {
        var r = match.result();
        if (r.aborted) {
            // 試合中断（通信異常）：戦績に反映しない
            LTS.ui.setResult('試合中断（通信異常）');
        }
        else if (r.winnerName !== null) {
            if (match.recordsStats) {
                LTS.ui.recordWin(r.winnerName);
            }
            LTS.ui.setResult(r.winnerName + ' の勝利！');
        }
        else {
            LTS.ui.setResult('引き分け（DRAW）');
        }
        LTS.ui.showResult();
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
        } // 試合中の status==='playing' では内部で早期 return する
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
                LTS.render.draw(mv, viewports, { showPersonality: display.showPersonality });
            }
        }
        else {
            last = now;
        }
    }
    /* ---------------- 起動 ---------------- */
    function boot() {
        LTS.input.init();
        LTS.ui.init({ onStart: startGame, onHostOpen: openHost, onHostStart: startHostMatch, onHostClose: closeHost });
        window.addEventListener('resize', function () { layout(); });
        window.addEventListener('orientationchange', function () { setTimeout(layout, 100); });
        requestAnimationFrame(loop);
    }
    // 控室へ戻った時などにループを停止する
    function stop() {
        running = false;
        if (match)
            match.destroy();
        match = null;
        display = null;
        viewports = [];
        LTS.ui.clearNotices(); // 控室へ戻る際に通知を消去
        shownLink = 'ok'; // リンク通知状態をリセット
        disposeHost(); // ホスト側ロビーも破棄（match.destroy の後）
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
    return { startGame: startGame, startMatch: startMatch, stop: stop, getSession: getSession, getHostLobby: getHostLobby };
})();
//# sourceMappingURL=main.js.map