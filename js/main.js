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
    var state = null;
    var settings = null;
    var viewports = [];
    var running = false;
    var paused = false; // 一時停止状態（[ESC] でトグル）
    var acc = 0;
    var last = 0;
    /* ---------------- ゲーム開始 ---------------- */
    function startGame(s) {
        console.clear(); // ゲームスタート時にコンソールをクリア
        settings = s;
        // Web Audio はユーザー操作（スタート押下）で初期化
        if (LTS.audio) {
            LTS.audio.init();
            LTS.audio.resume();
        }
        if (LTS.input)
            LTS.input.reset();
        // 個性の抽選・初期位置のランダム決定は createGame 内（リトライ時も再抽選）
        state = LTS.game.createGame(settings);
        var container = document.getElementById('viewports');
        container.innerHTML = '';
        viewports = LTS.render.createViewports(settings.count, container);
        // スマホ操作（タイプA=スワイプ / タイプB=仮想十字ボタン）を自機ビューポートへ
        viewports.forEach(function (vp) {
            var ps = settings.players[vp.id]; // startGame 後の running 中のみ参照
            if (!ps.isHuman)
                return;
            if (ps.control === 'swipe')
                LTS.input.attachSwipe(vp.id, vp.canvas);
            else if (ps.control === 'dpad')
                LTS.input.attachDpad(vp.id, vp.el);
        });
        LTS.ui.showStage();
        LTS.ui.hideResult();
        layout();
        LTS.render.resetView();
        acc = 0;
        last = performance.now();
        running = true;
    }
    function layout() {
        if (!viewports.length)
            return;
        var stage = document.getElementById('stage');
        LTS.render.layout(viewports, stage.clientWidth, stage.clientHeight);
    }
    /* ---------------- 勝敗処理 ---------------- */
    function onGameEnd() {
        if (state.winner) {
            LTS.ui.recordWin(state.winner.name);
            LTS.ui.setResult(state.winner.name + ' の勝利！');
        }
        else {
            LTS.ui.setResult('引き分け（DRAW）');
        }
        LTS.ui.showResult();
    }
    // キューイングされたゲーム内イベントを audio などに dispatch し、キューをクリアする。
    function dispatchEvents(state) {
        for (var i = 0; i < state.events.length; i++) {
            var ev = state.events[i];
            if (!LTS.audio && ev.type !== 'turn')
                continue;
            switch (ev.type) {
                case 'turn':
                    LTS.render.onTurnEvent(ev.id, ev.fromDir, ev.toDir);
                    break; // turn は audio 未定義でも処理
                case 'beep':
                    LTS.audio.beep(ev.isGo);
                    break; // beep イベントでは isGo が必ず設定済み
                case 'engineStart':
                    LTS.audio.startEngine(ev.id);
                    break; // engineStart では id が必ず設定済み
                case 'engineStop':
                    LTS.audio.stopEngine(ev.id);
                    break; // engineStop では id が必ず設定済み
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
        state.events.length = 0;
    }
    /* ---------------- 固定ループ ---------------- */
    function loop(now) {
        requestAnimationFrame(loop);
        // [ESC] で一時停止/再開をトグル
        if (running && state && LTS.input && typeof LTS.input.samplePause === 'function') {
            if (LTS.input.samplePause()) {
                paused = !paused;
            }
        }
        if (running && state) {
            if (!paused) {
                acc += now - last;
                last = now;
                // 1/30秒刻みの固定間隔でロジック更新（デバイス性能に依存しない）
                var iter = 0;
                while (acc >= DT_MS && iter < 5) {
                    if (LTS.game.beginFrame(state)) {
                        LTS.game.advance(state, LTS.driver.collectCommands(state));
                    }
                    dispatchEvents(state);
                    acc -= DT_MS;
                    iter++;
                }
                if (acc >= DT_MS)
                    acc = 0; // 追いつかない場合は積算をリセット（スパイラル防止）
                if (state.ended && !state.resultShown) {
                    state.resultShown = true;
                    onGameEnd();
                }
            }
            else {
                // 一時停止中はロジック更新をスキップし、タイムスタンプのみ更新
                last = now;
            }
            // 描画はロジックと独立に毎フレーム実行（一時停止中も描画継続）
            LTS.render.draw(state, viewports, { showPersonality: settings.showPersonality }); // running 中は state/settings が非 null
        }
        else {
            last = now;
        }
    }
    /* ---------------- 起動 ---------------- */
    function boot() {
        LTS.input.init();
        LTS.ui.init({ onStart: startGame });
        window.addEventListener('resize', function () { layout(); });
        window.addEventListener('orientationchange', function () { setTimeout(layout, 100); });
        requestAnimationFrame(loop);
    }
    // 控室へ戻った時などにループを停止する
    function stop() { running = false; state = null; viewports = []; }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    }
    else {
        boot();
    }
    return { startGame: startGame, stop: stop };
})();
//# sourceMappingURL=main.js.map