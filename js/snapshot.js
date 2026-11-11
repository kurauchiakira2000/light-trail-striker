"use strict";
/* ============================================================
 * snapshot.js - スナップショット作成・適用（通信用。未使用・挙動不変）
 *  ホストの GameState から sync メッセージ用のプレイヤー配列を作成し、
 *  クライアントの ViewState に適用する。
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.snapshot = (function () {
    'use strict';
    var SNAP_KEYS = [
        'id', 'x', 'y', 'dir', 'state',
        'spinCX', 'spinCY', 'spinMoved', 'spinDist', 'spinStartFrame',
        'expl', 'fadeT', 'personality', 'kimagureSub',
        'pathFrom', 'pathAdd', 'spinCellsFrom', 'spinCellsAdd'
    ];
    function newViewPlayer(sp) {
        return {
            id: sp.id,
            name: sp.name,
            color: sp.color,
            isHuman: sp.isHuman,
            x: 0, y: 0, dir: 0,
            state: 'ride',
            path: [],
            spinCells: null,
            spinCX: null, spinCY: null,
            spinMoved: 0, spinDist: 0,
            expl: null,
            fadeT: -1,
            personality: null,
            kimagureSub: null
        };
    }
    function copyPoint(pt) {
        return { x: pt.x, y: pt.y };
    }
    function copyExpl(expl) {
        if (expl === null)
            return null;
        return { x: expl.x, y: expl.y, r: expl.r, max: expl.max, growing: expl.growing };
    }
    function makePlayers(state, ack) {
        var snaps = [];
        for (var i = 0; i < state.players.length; i++) {
            var p = state.players[i];
            var a = ack[i] || { pathLen: 0, spinLen: 0 };
            var pathFrom = a.pathLen;
            if (pathFrom > p.path.length) {
                pathFrom = p.path.length;
            }
            var pathAdd = [];
            for (var j = pathFrom; j < p.path.length; j++) {
                pathAdd.push(copyPoint(p.path[j]));
            }
            var spinCellsFrom;
            var spinCellsAdd = [];
            if (p.spinCells === null) {
                spinCellsFrom = -1;
            }
            else {
                spinCellsFrom = a.spinLen;
                if (spinCellsFrom > p.spinCells.length) {
                    spinCellsFrom = p.spinCells.length;
                }
                for (var j = spinCellsFrom; j < p.spinCells.length; j++) {
                    spinCellsAdd.push(p.spinCells[j]);
                }
            }
            var spinStartFrame = null;
            if (p.spinStartFrame !== undefined) {
                spinStartFrame = p.spinStartFrame;
            }
            var expl = null;
            if (p.expl !== null) {
                expl = copyExpl(p.expl);
            }
            var snap = {
                id: p.id,
                x: p.x,
                y: p.y,
                dir: p.dir,
                state: p.state,
                spinCX: p.spinCX,
                spinCY: p.spinCY,
                spinMoved: p.spinMoved,
                spinDist: p.spinDist,
                spinStartFrame: spinStartFrame,
                expl: expl,
                fadeT: p.fadeT,
                personality: p.personality,
                kimagureSub: p.kimagureSub,
                pathFrom: pathFrom,
                pathAdd: pathAdd,
                spinCellsFrom: spinCellsFrom,
                spinCellsAdd: spinCellsAdd
            };
            snaps.push(snap);
        }
        return snaps;
    }
    function applyPlayers(view, snaps) {
        var ok = true;
        for (var i = 0; i < snaps.length; i++) {
            var snap = snaps[i];
            var vp = view.players[snap.id];
            if (!vp)
                continue;
            if (snap.pathFrom > vp.path.length) {
                ok = false;
                continue;
            }
            vp.path.length = snap.pathFrom;
            for (var j = 0; j < snap.pathAdd.length; j++) {
                vp.path.push(copyPoint(snap.pathAdd[j]));
            }
            var viewSpinLen = (vp.spinCells === null) ? 0 : vp.spinCells.length;
            if (snap.spinCellsFrom < 0) {
                vp.spinCells = null;
            }
            else if (snap.spinCellsFrom === 0 && snap.spinCellsAdd.length === 0 && vp.spinCells === null) {
                vp.spinCells = null;
            }
            else {
                if (snap.spinCellsFrom > viewSpinLen) {
                    ok = false;
                    continue;
                }
                if (vp.spinCells === null) {
                    vp.spinCells = [];
                }
                vp.spinCells.length = snap.spinCellsFrom;
                for (var j = 0; j < snap.spinCellsAdd.length; j++) {
                    vp.spinCells.push(snap.spinCellsAdd[j]);
                }
            }
            vp.x = snap.x;
            vp.y = snap.y;
            vp.dir = snap.dir;
            vp.state = snap.state;
            vp.spinCX = snap.spinCX;
            vp.spinCY = snap.spinCY;
            if (snap.spinStartFrame === null) {
                delete vp.spinStartFrame;
            }
            else {
                vp.spinStartFrame = snap.spinStartFrame;
            }
            vp.spinMoved = snap.spinMoved;
            vp.spinDist = snap.spinDist;
            vp.expl = copyExpl(snap.expl);
            vp.fadeT = snap.fadeT;
            vp.personality = snap.personality;
            vp.kimagureSub = snap.kimagureSub;
        }
        return ok;
    }
    function project(p) {
        var vp = {
            id: p.id,
            name: p.name,
            color: p.color,
            isHuman: p.isHuman,
            x: p.x,
            y: p.y,
            dir: p.dir,
            state: p.state,
            path: [],
            spinCells: null,
            spinCX: p.spinCX,
            spinCY: p.spinCY,
            spinMoved: p.spinMoved,
            spinDist: p.spinDist,
            expl: copyExpl(p.expl),
            fadeT: p.fadeT,
            personality: p.personality,
            kimagureSub: p.kimagureSub
        };
        for (var i = 0; i < p.path.length; i++) {
            vp.path.push(copyPoint(p.path[i]));
        }
        if (p.spinCells !== null && p.spinCells.length > 0) {
            vp.spinCells = [];
            for (var i = 0; i < p.spinCells.length; i++) {
                vp.spinCells.push(p.spinCells[i]);
            }
        }
        if (p.spinStartFrame !== undefined) {
            vp.spinStartFrame = p.spinStartFrame;
        }
        return vp;
    }
    return {
        makePlayers: makePlayers,
        applyPlayers: applyPlayers,
        newViewPlayer: newViewPlayer,
        project: project,
        SNAP_KEYS: SNAP_KEYS
    };
})();
//# sourceMappingURL=snapshot.js.map