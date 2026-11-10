"use strict";
/* ============================================================
 * rules.js - 旋回・セル位置計算の共通ルール
 *  ai.ts の turnStep など、複数モジュールで共通する座標計算を集約。
 *  このモジュール単体では挙動を変更しない（既存計算をそのまま移植）。
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.rules = (function () {
    'use strict';
    var C = LTS.config;
    // ピクセル→セルインデックス（1cell=3px）
    function cellOf(v) {
        return Math.floor(v / 3 + 0.5);
    }
    // 指定点がグリッドのセル境界上にあるか（x,y とも 3 の倍数）。
    // この段階では未使用（段階2-3で使用予定）。
    function atCellBoundary(p) {
        return p.x % 3 === 0 && p.y % 3 === 0;
    }
    // 旋回フレームの新しい基準座標（ai.ts turnStep と同じ計算）。
    // 基準座標(軌跡生成点)から新しい進行方向に1px進んだ点が新しい基準座標となる。
    // 直進中に蓄積しうる ±1px 以内のずれを、旋回時点で 1grid(3px) のセルセンターに
    // スナップしてリセットする（game.js turnJump と同一計算）。
    function turnPos(pos, toDir) {
        var sx = Math.round(pos.x / 3) * 3;
        var sy = Math.round(pos.y / 3) * 3;
        var b = C.DIRS[toDir];
        var result = { x: sx + b.x * 1, y: sy + b.y * 1 };
        // スナップ後の結果が元のposと同じセルなら、スナップを適用せず元のposから1px移動
        // （game.js turnJump と同一挙動。同じ場所で行ったり来たりする無限ループを防ぐ）
        if (cellOf(result.x) === cellOf(pos.x) && cellOf(result.y) === cellOf(pos.y)) {
            result = { x: pos.x + b.x * 1, y: pos.y + b.y * 1 };
        }
        return result;
    }
    return {
        cellOf: cellOf,
        atCellBoundary: atCellBoundary,
        turnPos: turnPos
    };
})();
//# sourceMappingURL=rules.js.map