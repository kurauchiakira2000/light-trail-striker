"use strict";
/* ============================================================
 * rng.ts - 擬似乱数ソース（Math.random または外部注入のシード乱数）
 * game.ts / ai.ts の乱数はすべてこのモジュール経由にすることで、
 * headless.js 側でシードを固定した再現可能なプレイテストを行えるようにする。
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.rng = (function () {
    'use strict';
    // 既定の乱数ソースは Math.random をそのまま呼び出す関数。
    // setSource() で別の関数（mulberry32 など）に差し替え可能。
    var source = function () { return Math.random(); };
    // mulberry32: 32bit シード付き擬似乱数ジェネレータ（決定論的・再現可能）
    // 0.0 <= x < 1.0 の一様乱数を返す関数を生成する。
    function mulberry32(s) {
        return function () {
            s |= 0;
            s = (s + 0x6D2B79F5) | 0;
            var t = Math.imul(s ^ (s >>> 15), 1 | s);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }
    // 次の乱数を返す（0.0 <= x < 1.0）。既定は Math.random()。
    function next() {
        return source();
    }
    // 乱数ソースを関数で差し替える（headless.js などでシード乱数を注入する際に使用）。
    function setSource(fn) {
        source = fn;
    }
    // 数値シードで mulberry32 に基づくソースを設定する。
    function seed(s) {
        source = mulberry32(s);
    }
    return {
        next: next,
        setSource: setSource,
        seed: seed
    };
})();
//# sourceMappingURL=rng.js.map