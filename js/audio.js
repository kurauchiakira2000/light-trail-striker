"use strict";
/* ============================================================
 * audio.js - Web Audio API によるサウンド生成
 *  1. カウント音: 「3」「2」「1」= C4(261.6Hz) / 「GO!」= C5(523.2Hz)
 *  2. 走行音: トーンの低い電子ループ音（音量控えめ・プレイヤー毎）
 *  3. スピン音: 周波数変調の「キュルキュル」電子音
 *  4. 爆発音: ノイズ交じりの電子爆発音
 *  5. 勝者確定時: 全走行音・効果音を停止（消音）
 * ============================================================ */
window.Tron = window.Tron || {};
Tron.audio = (function () {
    'use strict';
    var ctx = null;
    var master = null;
    var engines = {}; // playerId -> { osc, gain }
    var enabled = false;
    function init() {
        if (ctx) {
            if (ctx.state === 'suspended')
                ctx.resume();
            return;
        }
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC)
            return;
        ctx = new AC();
        master = ctx.createGain();
        master.gain.value = 0.9;
        master.connect(ctx.destination);
        enabled = true;
    }
    function ready() { return enabled && ctx && ctx.state === 'running'; } // ready() が true なら ctx/master は非 null
    /* --- 1. カウント音 --------------------------------------- */
    function beep(isGo) {
        if (!ready())
            return;
        var t = ctx.currentTime; // ready() で ctx は非 null
        var osc = ctx.createOscillator(); // ready() で ctx は非 null
        var g = ctx.createGain(); // ready() で ctx は非 null
        osc.type = 'square';
        osc.frequency.value = isGo ? 523.2 : 261.6; // GO は1オクターブ高いド(C5)
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.22, t + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
        osc.connect(g);
        g.connect(master); // ready() で master は非 null
        osc.start(t);
        osc.stop(t + 0.3);
    }
    /* --- 2. 走行音（低音エレクトロニクロープ） --------------- */
    function startEngine(id) {
        if (!ready() || engines[id])
            return;
        var t = ctx.currentTime; // ready() で ctx は非 null
        var osc = ctx.createOscillator(); // ready() で ctx は非 null
        var sub = ctx.createOscillator(); // ready() で ctx は非 null
        var lp = ctx.createBiquadFilter(); // ready() で ctx は非 null
        var g = ctx.createGain(); // ready() で ctx は非 null
        osc.type = 'sawtooth';
        osc.frequency.value = 58 + (id % 3) * 4; // 控えめな低音
        sub.type = 'square';
        sub.frequency.value = 29 + (id % 3) * 2;
        lp.type = 'lowpass';
        lp.frequency.value = 320;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.035, t + 0.15); // 音量は控えめ
        osc.connect(lp);
        sub.connect(lp);
        lp.connect(g);
        g.connect(master); // ready() で master は非 null
        osc.start(t);
        sub.start(t);
        engines[id] = { osc: osc, sub: sub, gain: g };
    }
    function stopEngine(id) {
        var e = engines[id];
        if (!e || !ctx) {
            delete engines[id];
            return;
        }
        var t = ctx.currentTime; // !ctx で早期 return 済み
        try {
            e.gain.gain.cancelScheduledValues(t);
            e.gain.gain.setValueAtTime(Math.max(e.gain.gain.value, 0.0001), t);
            e.gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
            e.osc.stop(t + 0.15);
            e.sub.stop(t + 0.15);
        }
        catch (err) { /* already stopped */ } // TODO(type): catch 変数の型
        delete engines[id];
    }
    /* --- 3. スピン音（ブレーキをかけたような「キュルキュル」摩擦音） ---- */
    function spin() {
        if (!ready())
            return;
        var t = ctx.currentTime; // ready() で ctx は非 null
        // 複数のオシレーターで「キュルキュル」摩擦音を模す
        var osc1 = ctx.createOscillator(); // ready() で ctx は非 null
        var osc2 = ctx.createOscillator(); // ready() で ctx は非 null
        var g = ctx.createGain(); // ready() で ctx は非 null
        osc1.type = 'sawtooth';
        osc2.type = 'square';
        // 周波数を2倍程度に上げ、急速な周波数変調でキュルキュル感を出す（ブレーキ音風）
        osc1.frequency.setValueAtTime(440, t);
        osc1.frequency.linearRampToValueAtTime(1100, t + 0.05);
        osc1.frequency.linearRampToValueAtTime(380, t + 0.11);
        osc1.frequency.linearRampToValueAtTime(1000, t + 0.17);
        osc1.frequency.linearRampToValueAtTime(320, t + 0.24);
        osc2.frequency.setValueAtTime(680, t);
        osc2.frequency.linearRampToValueAtTime(1360, t + 0.05);
        osc2.frequency.linearRampToValueAtTime(600, t + 0.11);
        osc2.frequency.linearRampToValueAtTime(1200, t + 0.17);
        osc2.frequency.linearRampToValueAtTime(480, t + 0.24);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.17, t + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.26);
        osc1.connect(g);
        osc2.connect(g);
        g.connect(master); // ready() で master は非 null
        osc1.start(t);
        osc1.stop(t + 0.28);
        osc2.start(t);
        osc2.stop(t + 0.28);
    }
    /* --- 4. 爆発音（重厚で低音が響くドーンという音） ---------- */
    var noiseBuf = null;
    function getNoise() {
        if (noiseBuf)
            return noiseBuf;
        var len = Math.floor(ctx.sampleRate * 1.0); // getNoise は explosion() から呼ばれ、ready() チェック済み
        noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate); // 同様
        var d = noiseBuf.getChannelData(0);
        for (var i = 0; i < len; i++)
            d[i] = Math.random() * 2 - 1;
        return noiseBuf;
    }
    function explosion() {
        if (!ready())
            return;
        var t = ctx.currentTime; // ready() で ctx は非 null
        // ノイズ（低域を強調してドカンと重く）
        var src = ctx.createBufferSource(); // ready() で ctx は非 null
        src.buffer = getNoise();
        var lp = ctx.createBiquadFilter(); // ready() で ctx は非 null
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(1500, t);
        lp.frequency.exponentialRampToValueAtTime(70, t + 1.0);
        var g = ctx.createGain(); // ready() で ctx は非 null
        g.gain.setValueAtTime(0.55, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 1.0);
        src.connect(lp);
        lp.connect(g);
        g.connect(master); // ready() で master は非 null
        src.start(t);
        src.stop(t + 1.05);
        // 低音1: 超重低音ドーン（40Hz〜15Hz、最も重い）
        var osc1 = ctx.createOscillator(); // ready() で ctx は非 null
        var og1 = ctx.createGain(); // ready() で ctx は非 null
        osc1.type = 'sine';
        osc1.frequency.setValueAtTime(40, t);
        osc1.frequency.exponentialRampToValueAtTime(15, t + 0.9);
        og1.gain.setValueAtTime(0.7, t);
        og1.gain.exponentialRampToValueAtTime(0.0001, t + 1.0);
        osc1.connect(og1);
        og1.connect(master); // ready() で master は非 null
        osc1.start(t);
        osc1.stop(t + 1.05);
        // 低音2: 中低域インパクト（80Hz〜30Hz）
        var osc2 = ctx.createOscillator(); // ready() で ctx は非 null
        var og2 = ctx.createGain(); // ready() で ctx は非 null
        osc2.type = 'sine';
        osc2.frequency.setValueAtTime(80, t);
        osc2.frequency.exponentialRampToValueAtTime(30, t + 0.7);
        og2.gain.setValueAtTime(0.45, t);
        og2.gain.exponentialRampToValueAtTime(0.0001, t + 0.8);
        osc2.connect(og2);
        og2.connect(master); // ready() で master は非 null
        osc2.start(t);
        osc2.stop(t + 0.85);
    }
    /* --- 5. 全停止（勝者確定時） ----------------------------- */
    function stopAll() {
        if (!ctx)
            return;
        Object.keys(engines).forEach(function (id) { stopEngine(id); });
        // 効果音は master を一時的にミュートして消音
        try {
            master.gain.cancelScheduledValues(ctx.currentTime); // !ctx で早期 return 済み
            master.gain.setValueAtTime(0.0001, ctx.currentTime); // 同様
        }
        catch (e) { /* noop */ } // TODO(type): catch 変数の型
    }
    function resume() {
        if (!ctx)
            return;
        try {
            master.gain.cancelScheduledValues(ctx.currentTime);
            master.gain.setValueAtTime(0.9, ctx.currentTime);
        }
        catch (e) { } // !ctx で早期 return 済み // TODO(type): catch 変数の型
    }
    return {
        init: init, ready: ready, beep: beep,
        startEngine: startEngine, stopEngine: stopEngine,
        spin: spin, explosion: explosion,
        stopAll: stopAll, resume: resume
    };
})();
//# sourceMappingURL=audio.js.map