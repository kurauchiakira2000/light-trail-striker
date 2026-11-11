"use strict";
/* ============================================================
 * protocol.js - 通信プロトコル補助関数（未使用・挙動不変）
 *  循環 cycle 番号の差分・次番号を操作する。
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.protocol = (function () {
    'use strict';
    var C = LTS.config;
    // 循環 cycle 番号の符号付き差 a-b を返す。
    // 結果は -CYCLE_MAX/2 .. CYCLE_MAX/2 の範囲に正規化される。
    // JavaScript の % は被除数の符号に従うため、(x % M + M) % M で正の剰余を得てから
    // M/2 を超える場合は M を引いて負側に折り畳む。
    function cycleDiff(a, b) {
        var M = C.CYCLE_MAX;
        var d = ((a - b) % M + M) % M;
        if (d > M / 2) {
            d = d - M;
        }
        return d;
    }
    // 次の cycle 番号を返す。CYCLE_MAX の次は 1 に戻る（1始まりで循環）。
    function cycleNext(c) {
        return c >= C.CYCLE_MAX ? 1 : c + 1;
    }
    return {
        cycleDiff: cycleDiff,
        cycleNext: cycleNext
    };
})();
//# sourceMappingURL=protocol.js.map