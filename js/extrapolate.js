"use strict";
/* ============================================================
 * extrapolate.ts - 補間（通信用。未使用・挙動不変）
 *  host の advance と同じ順序で view を1frameぶん進める。
 *  補間は次の sync でホスト値に上書きされる。
 *  expl.max は暫定値（次の sync で上書きされる）。
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.extrapolate = (function () {
    'use strict';
    // view を1frameぶん補間で進める。
    function step(view, phase) {
        var C = LTS.config;
        if (!C)
            return;
        if (view.ended)
            return; // host は ended 後に frame を進めない
        view.frame++;
        if (phase !== 'playing') { // countdown: host の updateCountdown と同じく countFrame++ のみ
            if (view.countFrame < C.COUNT_STEPS * C.COUNT_STEP) {
                view.countFrame++;
            }
            return;
        }
        // countFrame 進行
        if (view.countFrame < C.COUNT_STEPS * C.COUNT_STEP) {
            view.countFrame++;
        }
        // プレイヤーを id 昇順にソート（id は一意と仮定）
        var players = view.players.slice();
        players.sort(function (a, b) { return a.id - b.id; });
        // パス1: ride / spin（走行・スピン、moveRiders / advanceSpin と同じ手順）
        for (var i = 0; i < players.length; i++) {
            var p = players[i];
            if (p.state === 'ride') {
                var d = C.DIRS[p.dir];
                var trailX = p.x;
                var trailY = p.y;
                p.x += d.x;
                p.y += d.y;
                if (p.path.length > 0) {
                    var lastPath = p.path[p.path.length - 1];
                    if (LTS.rules.cellOf(lastPath.x) !== LTS.rules.cellOf(trailX) || LTS.rules.cellOf(lastPath.y) !== LTS.rules.cellOf(trailY)) {
                        p.path.push({ x: LTS.rules.cellOf(trailX) * 3, y: LTS.rules.cellOf(trailY) * 3 });
                    }
                }
            }
            else if (p.state === 'spin') {
                var dir = C.DIRS[p.dir];
                var px = p.x - dir.x;
                var py = p.y - dir.y;
                var scx = p.spinCX;
                var scy = p.spinCY;
                if (scx === null || scy === null) {
                    // spin 状態で spinCX/spinCY が null は異常だが、型ガードのためスキップ
                    continue;
                }
                p.x += scx * C.SPIN_SPEED;
                p.y += scy * C.SPIN_SPEED;
                p.spinMoved += C.SPIN_SPEED;
                var x0 = LTS.rules.cellOf(px);
                var y0 = LTS.rules.cellOf(py);
                var x1 = LTS.rules.cellOf(p.x - dir.x);
                var y1 = LTS.rules.cellOf(p.y - dir.y);
                var cells = LTS.rules.spinSegmentCells(x0, y0, x1, y1);
                if (p.spinCells === null) {
                    p.spinCells = [];
                }
                for (var j = 0; j < cells.length; j++) {
                    var cx = cells[j].x;
                    var cy = cells[j].y;
                    if (cx >= 0 && cx < C.ARENA && cy >= 0 && cy < C.ARENA) {
                        // spinCells に未登録なら追加（host の cellIdx と同じ cy * C.ARENA + cx）
                        var cellIdx = cy * C.ARENA + cx;
                        var found = false;
                        for (var k = 0; k < p.spinCells.length; k++) {
                            if (p.spinCells[k] === cellIdx) {
                                found = true;
                                break;
                            }
                        }
                        if (!found) {
                            p.spinCells.push(cellIdx);
                        }
                        // path の最後のセルが (cx,cy) と異なれば追加
                        if (p.path.length > 0) {
                            var lastCellX = LTS.rules.cellOf(p.path[p.path.length - 1].x);
                            var lastCellY = LTS.rules.cellOf(p.path[p.path.length - 1].y);
                            if (lastCellX !== cx || lastCellY !== cy) {
                                p.path.push({ x: cx * 3, y: cy * 3 });
                            }
                        }
                        else {
                            p.path.push({ x: cx * 3, y: cy * 3 });
                        }
                    }
                }
                if (p.spinMoved >= p.spinDist) {
                    p.state = 'explode';
                    p.expl = { x: p.x, y: p.y, r: 1, max: C.BOOM_MIN, growing: true }; // max は暫定値
                }
            }
        }
        // パス2: explode（updateExplosions の前半と同じ。誘発爆発は行わない）
        for (var i = 0; i < players.length; i++) {
            var p2 = players[i];
            if (p2.state === 'explode' && p2.expl) {
                var e = p2.expl;
                if (e.growing) {
                    e.r += 1;
                    if (e.r >= e.max) {
                        e.growing = false;
                    }
                }
                else {
                    e.r -= 1;
                    if (e.r <= 1) {
                        p2.state = 'fade';
                        p2.fadeT = 0;
                        p2.expl = null;
                    }
                }
            }
        }
        // パス3: fade（updateFade と同じ）
        for (var i = 0; i < players.length; i++) {
            var p3 = players[i];
            if (p3.state === 'fade') {
                p3.fadeT++;
                if (p3.fadeT >= C.FADE_CYCLES) {
                    p3.state = 'gone';
                }
            }
        }
    }
    return {
        step: step
    };
})();
//# sourceMappingURL=extrapolate.js.map