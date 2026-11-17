/* ============================================================
 * main.js - 起動 / 固定タイムステップのゲームループ / 画面遷移
 *  2. 30FPS固定デルタタイム（1/30秒）でロジック更新、描画は独立
 * ============================================================ */
window.LTS = window.LTS || {};

LTS.main = (function () {
  'use strict';

  var C: LTS.Config = LTS.config;
  var DT_MS: number = 1000 / C.FPS;   // 約33.33ms

  var session: LTS.GameSession | null = null;   // GameSession を所有。ホストが state の唯一所有者。
  var settings: { count: number; showPersonality: boolean; players: LTS.PlayerRowData[] } | null = null;
  var viewports: LTS.Viewport[] = [];
  var running: boolean = false;
  var paused: boolean = false;   // 一時停止状態（[ESC] でトグル）
  var acc: number = 0;
  var last: number = 0;
  var shownLink: 'ok' | 'lost' | 'kicked' | 'hostDead' = 'ok';  // リンク通知の前回表示状態

  /* ---------------- ゲーム開始 ---------------- */
  function startGame(s: { count: number; showPersonality: boolean; players: LTS.PlayerRowData[] }): void {
    console.clear();  // ゲームスタート時にコンソールをクリア
    LTS.ui.clearNotices();  // 通知をクリア
    shownLink = 'ok';       // リンク通知状態をリセット
    settings = s;

    // Web Audio はユーザー操作（スタート押下）で初期化
    if (LTS.audio) { LTS.audio.init(); LTS.audio.resume(); }
    if (LTS.input) LTS.input.reset();

    // 個性の抽選・初期位置のランダム決定は createGame 内（リトライ時も再抽選）
    // ホスト端末は毎frame sync のクライアントを介して描画する。ゲーム状態は host が所有する。
    session = LTS.session.create({ settings: settings, onEvent: onGameEvent });

    var container: HTMLElement = document.getElementById('viewports')!;
    container.innerHTML = '';
    viewports = LTS.render.createViewports(settings.count, container);

    // スマホ操作（タイプA=スワイプ / タイプB=仮想十字ボタン）を自機ビューポートへ
    viewports.forEach(function (vp) {
      var ps = settings!.players[vp.playerId];  // startGame 後の running 中のみ参照
      if (!ps.isHuman) return;
      if (ps.control === 'swipe') LTS.input.attachSwipe(vp.playerId, vp.canvas);
      else if (ps.control === 'dpad') LTS.input.attachDpad(vp.playerId, vp.el);
    });

    LTS.ui.showStage();
    LTS.ui.hideResult();
    layout();
    LTS.render.resetView();
    acc = 0;
    last = performance.now();
    running = true;
  }

  function layout(): void {
    if (!viewports.length) return;
    var stage: HTMLElement = document.getElementById('stage')!;
    LTS.render.layout(viewports, stage.clientWidth, stage.clientHeight);
  }

  /* ---------------- 勝敗処理 ---------------- */
  function onGameEnd(): void {
    if (session!.state.aborted) {
      // 試合中断（通信異常）：戦績に反映しない
      LTS.ui.setResult('試合中断（通信異常）');
    } else if (session!.state.winner) {
      LTS.ui.recordWin(session!.state.winner.name);
      LTS.ui.setResult(session!.state.winner.name + ' の勝利！');
    } else {
      LTS.ui.setResult('引き分け（DRAW）');
    }
    LTS.ui.showResult();
  }

  // ゲーム内イベントを audio / render へ dispatch する。
  // turn は audio が無くても処理。それ以外は audio が無ければスキップ。
  function onGameEvent(ev: LTS.GameEvent, frame: number): void {
    if (ev.type === 'kick') {
      var kp = settings ? settings.players[ev.id] : undefined;
      LTS.ui.showVanishNotice(kp ? kp.name : ('プレイヤー' + (ev.id + 1)));
      return;  // kick はここで処理を終了（engineStop は別 case で音を停止）
    }
    if (!LTS.audio && ev.type !== 'turn') return;
    switch (ev.type) {
      case 'turn': LTS.render.onTurnEvent(ev.id, ev.fromDir, ev.toDir, frame); break;
      case 'beep': LTS.audio.beep(ev.isGo); break;
      case 'engineStart': LTS.audio.startEngine(ev.id); break;
      case 'engineStop': LTS.audio.stopEngine(ev.id); break;
      case 'spin': LTS.audio.spin(); break;
      case 'explosion': LTS.audio.explosion(); break;
      case 'stopAll': LTS.audio.stopAll(); break;
    }
  }

  /* ---------------- 固定ループ ---------------- */
  function loop(now: number): void {
    requestAnimationFrame(loop);

    // [ESC] で一時停止/再開をトグル
    if (running && session && LTS.input && typeof LTS.input.samplePause === 'function') {
      if (LTS.input.samplePause()) {
        paused = !paused;
      }
    }

    if (running && session) {
      if (!paused) {
        acc += now - last;
        last = now;

        // 1/30秒刻みの固定間隔でロジック更新（デバイス性能に依存しない）
        var iter: number = 0;
        while (acc >= DT_MS && iter < 5) {
          session.tick();
          acc -= DT_MS;
          iter++;
        }
        if (acc >= DT_MS) acc = 0;   // 追いつかない場合は積算をリセット（スパイラル防止）

        // リンク状態の変化を通知（変化時のみ）
        var curLink = session.client.linkState;
        if (curLink !== shownLink) {
          shownLink = curLink;
          if (curLink === 'ok') {
            LTS.ui.hideLinkNotice();
          } else {
            LTS.ui.showLinkNotice(curLink);
          }
        }

        if (session.state.ended && !session.state.resultShown) {
          session.state.resultShown = true;
          onGameEnd();
        }
      } else {
        // 一時停止中はロジック更新をスキップし、タイムスタンプのみ更新
        last = now;
      }

      // 描画はロジックと独立に毎フレーム実行（一時停止中も描画継続）
      // 描画は session.view(ViewState)から。ゲーム状態は host が所有。
      if (session.view.frame > 0) {
        LTS.render.draw(session.view, viewports, { showPersonality: settings!.showPersonality });
      }
    } else {
      last = now;
    }
  }

  /* ---------------- 起動 ---------------- */
  function boot(): void {
    LTS.input.init();
    LTS.ui.init({ onStart: startGame });

    window.addEventListener('resize', function () { layout(); });
    window.addEventListener('orientationchange', function () { setTimeout(layout, 100); });

    requestAnimationFrame(loop);
  }

  // 控室へ戻った時などにループを停止する
  function stop(): void {
    running = false;
    session = null;
    viewports = [];
    LTS.ui.clearNotices();  // 控室へ戻る際に通知を消去
    shownLink = 'ok';       // リンク通知状態をリセット
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  // デバッグ・手動確認用。現在の GameSession を返す（未開始時は null）。
  function getSession(): LTS.GameSession | null {
    return session;
  }

  return { startGame: startGame, stop: stop, getSession: getSession };
})();
