"use strict";
/* ============================================================
 * input.js - 操作入力（PC / ゲームパッド / マウス / スマホ）
 *  6.1 PC操作（重複不可・デフォルト順、進行方向に対する相対回転）
 *   1.[カーソルキー ←=左折 / →=右折]
 *   2.[A=左折 / D=右折]
 *   3.[テンキー4=左折 / 6=右折]
 *   4.[J=左折 / L=右折]
 *   5.[ゲームパッドD-Pad 左=左折 / 右=右折]
 *   6.[マウス左クリック=左折 / 右クリック=右折]
 *  6.2 スマホ: タイプA=スワイプ / タイプB=仮想十字ボタン
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.input = (function () {
    'use strict';
    // キーボード: スキーム -> {左折, 右折} の code
    var KEYMAP = {
        arrows: { l: 'ArrowLeft', r: 'ArrowRight' },
        wasd: { l: 'KeyA', r: 'KeyD' },
        numpad: { l: 'Numpad4', r: 'Numpad6' },
        ijkl: { l: 'KeyJ', r: 'KeyL' }
    };
    var pressed = Object.create(null); // code -> true
    var schemeActive = Object.create(null); // scheme -> 直後に押下された方向 code
    var pendingTurn = Object.create(null); // scheme -> 押下時に決まった turn（ワンショット）
    var pauseRequested = false; // [ESC] キー押下フラグ（ワンショット）
    var pending = {}; // playerId -> {dir, turn} （ワンショット入力）
    var mouseTurn = 0; // マウス折り返し（消費されると0に戻る）
    var gamepadTurn = 0; // ゲームパッド折り返し（-1=左折 / +1=右折）
    var swipeStart = null; // スワイプ開始座標
    function reset() {
        pending = {};
        mouseTurn = 0;
        gamepadTurn = 0;
        schemeActive = Object.create(null);
        pendingTurn = Object.create(null);
    }
    // 文字入力対象の要素か（フォーム入力欄など）。true のときゲーム用キー処理をスキップする。
    function isTypingTarget(e) {
        var target = e.target;
        if (!(target instanceof HTMLElement))
            return false;
        var tag = target.tagName;
        if (tag === 'INPUT') {
            var input = target;
            var type = input.type;
            if (type === 'checkbox' || type === 'radio' || type === 'button' || type === 'submit' || type === 'range') {
                return false;
            }
            if (type === 'text' || type === 'search' || type === 'url' || type === 'tel' || type === 'email' || type === 'password' || type === 'number' || type === '') {
                return true;
            }
            return false;
        }
        if (tag === 'TEXTAREA' || tag === 'SELECT')
            return true;
        if (target.isContentEditable)
            return true;
        return false;
    }
    /* ---------------- キーボード ---------------- */
    function onKeyDown(e) {
        if (isTypingTarget(e))
            return;
        var code = e.code;
        if (code === 'Escape') {
            pauseRequested = true; // 一時停止/再開トグル要求（ワンショット）
            e.preventDefault();
            return;
        }
        if (pressed[code])
            return; // キーリピート（押しっぱなし）は無視して連続入力を抑止
        pressed[code] = true;
        for (var scheme in KEYMAP) {
            var m = KEYMAP[scheme];
            if (code === m.l || code === m.r) {
                schemeActive[scheme] = code; // 現在押されている方向キーを記録（最後に押した方を採用）
                // 押下1回 = 1回の旋回として扱う（押しっぱなしの連続を防ぐ）
                pendingTurn[scheme] = (code === m.l) ? -1 : 1;
                e.preventDefault();
            }
        }
        if (code.indexOf('Arrow') === 0 || code.indexOf('Numpad') === 0 || code === 'Space')
            e.preventDefault();
    }
    function onKeyUp(e) {
        var code = e.code;
        delete pressed[code];
        if (isTypingTarget(e))
            return;
        for (var scheme in KEYMAP) {
            if (schemeActive[scheme] === code) {
                schemeActive[scheme] = null;
                pendingTurn[scheme] = 0;
            }
        }
    }
    /* ---------------- マウス ---------------- */
    function onMouseDown(e) {
        if (e.button === 0)
            mouseTurn = -1; // 左クリック = 進行方向に対して左折
        else if (e.button === 2)
            mouseTurn = 1; // 右クリック = 右折
    }
    function onContext(e) { e.preventDefault(); }
    /* ---------------- ゲームパッド ---------------- */
    function pollGamepad() {
        gamepadTurn = 0;
        if (!navigator.getGamepads)
            return;
        var pads = navigator.getGamepads();
        for (var i = 0; i < pads.length; i++) {
            var p = pads[i]; // pads[i] は null あり得るが、次の行で null チェック済み
            if (!p)
                continue;
            var b = p.buttons, ax = p.axes;
            if (b && b[14] && b[14].pressed) {
                gamepadTurn = -1;
                break;
            } // D-Pad左 = 左折
            if (b && b[15] && b[15].pressed) {
                gamepadTurn = 1;
                break;
            } // D-Pad右 = 右折
            if (ax && ax.length >= 2) {
                if (ax[0] < -0.5) {
                    gamepadTurn = -1;
                    break;
                } // スティック左 = 左折
                if (ax[0] > 0.5) {
                    gamepadTurn = 1;
                    break;
                } // スティック右 = 右折
            }
        }
    }
    /* ---------------- スマホ（スワイプ / 十字キー） ------------ */
    function setPending(playerId, val) {
        var p = pending[playerId] || (pending[playerId] = { dir: -1, turn: 0 });
        if (val.dir >= 0)
            p.dir = val.dir; // dir >= 0 チェック後に代入のため undefined でない
        if (val.turn)
            p.turn = val.turn;
    }
    function attachSwipe(playerId, el) {
        el.addEventListener('touchstart', function (e) {
            var t = e.changedTouches[0];
            swipeStart = { id: playerId, x: t.clientX, y: t.clientY };
        }, { passive: true });
        el.addEventListener('touchmove', function (e) { e.preventDefault(); }, { passive: false });
        el.addEventListener('touchend', function (e) {
            if (!swipeStart || swipeStart.id !== playerId)
                return;
            var t = e.changedTouches[0];
            var dx = t.clientX - swipeStart.x;
            var dy = t.clientY - swipeStart.y;
            swipeStart = null;
            if (Math.abs(dx) < 24 && Math.abs(dy) < 24)
                return; // 24px未満は無視
            var dir;
            if (Math.abs(dx) >= Math.abs(dy))
                dir = dx > 0 ? 1 : 3; // 右 / 左
            else
                dir = dy > 0 ? 2 : 0; // 下 / 上
            setPending(playerId, { dir: dir });
        }, { passive: true });
    }
    function attachDpad(playerId, container) {
        var wrap = document.createElement('div');
        wrap.className = 'touch-dpad';
        var defs = [
            ['d-up', '▲', 0], ['d-down', '▼', 2], ['d-left', '◀', 3], ['d-right', '▶', 1]
        ];
        defs.forEach(function (d) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = d[0];
            b.textContent = d[1];
            b.addEventListener('pointerdown', function (e) {
                e.preventDefault();
                setPending(playerId, { dir: d[2] });
            });
            wrap.appendChild(b);
        });
        container.appendChild(wrap);
        return wrap;
    }
    /* ---------------- 入力の取り出し ---------------- */
    // 戻り値: { dir: 0..3 or -1, turn: -1(左折) / 0 / +1(右折) }
    function sample(playerId, control) {
        var res = { dir: -1, turn: 0 };
        if (KEYMAP[control]) {
            var m = KEYMAP[control];
            var turnVal = pendingTurn[control];
            // 押下1回 = 1回の旋回として扱う（押しっぱなしの連続を防ぐ）
            // pendingTurn は sample() で消費して 0 に戻す
            if (turnVal !== 0 && turnVal !== undefined) {
                pendingTurn[control] = 0;
                res.turn = turnVal;
            }
            return res;
        }
        if (control === 'gamepad') {
            pollGamepad();
            res.turn = gamepadTurn;
            gamepadTurn = 0; // ワンショット: 1フレームに1回だけ
            return res;
        }
        if (control === 'mouse') {
            if (mouseTurn) {
                res.turn = mouseTurn;
                mouseTurn = 0;
            }
            return res;
        }
        if (control === 'swipe' || control === 'dpad') {
            var p = pending[playerId];
            if (p) {
                if (p.dir >= 0) {
                    res.dir = p.dir;
                    p.dir = -1;
                }
                if (p.turn) {
                    res.turn = p.turn;
                    p.turn = 0;
                }
            }
            return res;
        }
        return res;
    }
    function init() {
        window.addEventListener('keydown', onKeyDown);
        window.addEventListener('keyup', onKeyUp);
        window.addEventListener('mousedown', onMouseDown);
        window.addEventListener('contextmenu', onContext);
        window.addEventListener('blur', function () { pressed = Object.create(null); });
    }
    // [ESC] キーの一時停止/再開要求をサンプル（消費）する
    function samplePause() {
        var p = pauseRequested;
        pauseRequested = false;
        return p;
    }
    return {
        init: init, reset: reset, sample: sample, samplePause: samplePause,
        attachSwipe: attachSwipe, attachDpad: attachDpad,
        isTouch: ('ontouchstart' in window) || navigator.maxTouchPoints > 0
    };
})();
//# sourceMappingURL=input.js.map