"use strict";
/* ============================================================
 * rules.js - 旋回・セル位置計算の共通ルール
 *  ai.ts の turnStep など、複数モジュールで共通する座標計算を集約。
 *  旋回位置・セル境界判定の共通ルール。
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
    // game.ts の confirmTurns と driver.ts で使用する。
    function atCellBoundary(p) {
        return p.x % 3 === 0 && p.y % 3 === 0;
    }
    // AIの旋回先予測用。セル境界frameでは pos + 新方向×1px となり、game.ts の confirmTurns → moveRiders の
    // 実際の位置と一致する。非境界位置ではセルセンターへスナップした近似値を返す。
    function turnPos(pos, toDir) {
        var sx = Math.round(pos.x / 3) * 3;
        var sy = Math.round(pos.y / 3) * 3;
        var b = C.DIRS[toDir];
        var result = { x: sx + b.x * 1, y: sy + b.y * 1 };
        // スナップ後の結果が元のposと同じセルなら、スナップを適用せず元のposから1px移動
        // （セル境界frameでの実際の移動と同様に、同じ場所で行ったり来たりする無限ループを防ぐ）
        if (cellOf(result.x) === cellOf(pos.x) && cellOf(result.y) === cellOf(pos.y)) {
            result = { x: pos.x + b.x * 1, y: pos.y + b.y * 1 };
        }
        return result;
    }
    // スピン軌跡の Bresenham 線分ラスタライズ。
    // セル座標（cellOf 済み）の始点(x0,y0)から終点(x1,y1)までを順に訪問する
    // セル座標配列を返す。アリーナ範囲外チェックは行わない（呼び出し側で行う）。
    function spinSegmentCells(x0, y0, x1, y1) {
        var cells = [];
        var dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
        var sx = x0 < x1 ? 1 : -1;
        var sy = y0 < y1 ? 1 : -1;
        var err = dx - dy;
        var cx = x0, cy = y0;
        while (true) {
            cells.push({ x: cx, y: cy });
            if (cx === x1 && cy === y1)
                break;
            var e2 = 2 * err;
            if (e2 > -dy) {
                err -= dy;
                cx += sx;
            }
            if (e2 < dx) {
                err += dx;
                cy += sy;
            }
        }
        return cells;
    }
    return {
        cellOf: cellOf,
        atCellBoundary: atCellBoundary,
        turnPos: turnPos,
        spinSegmentCells: spinSegmentCells
    };
})();
//# sourceMappingURL=rules.js.map