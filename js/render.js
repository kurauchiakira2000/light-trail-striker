"use strict";
/* ============================================================
 * render.js - 描画（TPSビュー / プレイヤー後方上空から見下ろす）
 *  7.3 カメラ・画面分割（マルチビュー）仕様
 *   - 各ビューポートのカメラは自機を常に画面中央にロック
 *   - 自機は画面中央固定、グリッドアリーナをプレイヤー後方上空から見下ろすTPSビュー
 *   - 進行方向＝画面上方、自機の左右＝画面左右、背後＝画面下方
 *   - screenX = lateral_offset * Scale + w/2, screenY = -forward_offset * Scale - z*Scale*TPS_Z_SCALE + h/2
 *   - 外壁 / 軌跡の壁 / バイク本体 を前方距離ベースでZソート描画
 *  7.4 脱落時: ビューポートは全体拡大ミニマップへ切替（矢印は消去）
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.render = (function () {
    'use strict';
    var C = LTS.config;
    var ARENA_CELL = C.ARENA; // グリッドサイズ（70 cell）
    var ARENA_PX = ARENA_CELL * 3; // アリーナの物理サイズ（210 px）
    // プレイヤーIDごとの表示状態（方向転換エフェクト用）。
    // game.ts から 'turn' イベント経由で onTurnEvent() が呼ばれて設定される。
    var viewTurn = {};
    function cellIdx(x, y) { return y * ARENA_CELL + x; }
    function cellOf(v) { return Math.floor(v / 3 + 0.5); } // ピクセル→セルインデックス（1cell=3px）
    /* ---------------- ビューポート管理 ---------------- */
    function createViewports(count, container, playerIds) {
        var list = [];
        for (var i = 0; i < count; i++) {
            var el = document.createElement('div');
            el.className = 'viewport';
            var canvas = document.createElement('canvas');
            el.appendChild(canvas);
            container.appendChild(el);
            list.push({
                id: i, playerId: playerIds ? playerIds[i] : i, el: el, canvas: canvas,
                ctx: canvas.getContext('2d'), // canvas 要素から 2D コンテキストを取得
                cssW: 0, cssH: 0, dpr: 1
            });
        }
        return list;
    }
    // 画面分割: 1=全面 / 2=2列 / 3=上1+下2 / 4=2x2 / 5・6=3列x2段
    function viewportRects(n) {
        var r = [];
        var i;
        if (n === 1)
            return [{ x: 0, y: 0, w: 1, h: 1 }];
        if (n === 2) {
            return [{ x: 0, y: 0, w: 0.5, h: 1 }, { x: 0.5, y: 0, w: 0.5, h: 1 }];
        }
        if (n === 3) {
            return [
                { x: 0, y: 0, w: 1, h: 0.5 },
                { x: 0, y: 0.5, w: 0.5, h: 0.5 },
                { x: 0.5, y: 0.5, w: 0.5, h: 0.5 }
            ];
        }
        if (n === 4) {
            return [
                { x: 0, y: 0, w: 0.5, h: 0.5 }, { x: 0.5, y: 0, w: 0.5, h: 0.5 },
                { x: 0, y: 0.5, w: 0.5, h: 0.5 }, { x: 0.5, y: 0.5, w: 0.5, h: 0.5 }
            ];
        }
        // 5〜6人: 3列 x 2段（5人の場合は下段2つを中央寄せ）
        var cols = 3, rows = 2;
        var idx = 0;
        for (var row = 0; row < rows; row++) {
            var inRow = Math.min(cols, n - idx);
            var offset = (cols - inRow) / 2 / cols; // 最終行の中央寄せ
            for (var col = 0; col < inRow; col++) {
                r.push({
                    x: (offset + col / cols),
                    y: row / rows,
                    w: 1 / cols,
                    h: 1 / rows
                });
                idx++;
            }
        }
        return r;
    }
    function layout(viewports, totalW, totalH) {
        var rects = viewportRects(viewports.length);
        var dpr = window.devicePixelRatio || 1;
        for (var i = 0; i < viewports.length; i++) {
            var vp = viewports[i], rc = rects[i];
            var x = Math.round(rc.x * totalW), y = Math.round(rc.y * totalH);
            var w = Math.round(rc.w * totalW), h = Math.round(rc.h * totalH);
            vp.el.style.left = x + 'px';
            vp.el.style.top = y + 'px';
            vp.el.style.width = w + 'px';
            vp.el.style.height = h + 'px';
            vp.cssW = w;
            vp.cssH = h;
            vp.dpr = dpr;
            vp.canvas.width = Math.max(1, Math.round(w * dpr));
            vp.canvas.height = Math.max(1, Math.round(h * dpr));
        }
    }
    /* ---------------- TPSプロジェクタ ---------------- */
    // 自機を画面中央(w/2, h/2)に固定。
    // 進行方向(dir)を画面上方へマッピングし、自機左右を画面左右、背後を画面下方へ。
    // z高度は画面上方へシフト（後方上空から見下ろす立体感）。
    function makeTPSProjector(vp, self, w, h) {
        var s = Math.sqrt((w * h) / (C.VIEW_RATIO * C.ARENA_PX * C.ARENA_PX));
        var dir = C.DIRS[self.dir];
        var dx = dir.x, dy = dir.y;
        // 右ベクトル = 進行方向を時計回り90度回転（スクリーン座標系）
        var rx = -dy, ry = dx;
        function proj(wx, wy, z) {
            var X = wx - self.x, Y = wy - self.y;
            return {
                x: (X * rx + Y * ry) * s + w / 2,
                y: -(X * dx + Y * dy) * s - (z || 0) * s * C.TPS_Z_SCALE + h / 2
            };
        }
        // 画面4隅をワールド座標に逆変換 → カリング用のビュー境界
        var hw = w / (2 * s), hh = h / (2 * s);
        var corners = [
            { x: self.x - hw * rx + hh * dx, y: self.y - hw * ry + hh * dy },
            { x: self.x + hw * rx + hh * dx, y: self.y + hw * ry + hh * dy },
            { x: self.x - hw * rx - hh * dx, y: self.y - hw * ry - hh * dy },
            { x: self.x + hw * rx - hh * dx, y: self.y + hw * ry - hh * dy }
        ];
        var view = {
            x1: Math.min(corners[0].x, corners[1].x, corners[2].x, corners[3].x),
            x2: Math.max(corners[0].x, corners[1].x, corners[2].x, corners[3].x),
            y1: Math.min(corners[0].y, corners[1].y, corners[2].y, corners[3].y),
            y2: Math.max(corners[0].y, corners[1].y, corners[2].y, corners[3].y)
        };
        return { s: s, proj: proj, view: view, w: w, h: h, self: self, dir: dir };
    }
    /* ---------------- 色ユーティリティ ---------------- */
    function hexToRgb(hex) {
        return {
            r: parseInt(hex.slice(1, 3), 16),
            g: parseInt(hex.slice(3, 5), 16),
            b: parseInt(hex.slice(5, 7), 16)
        };
    }
    function shade(hex, f) {
        var c = hexToRgb(hex);
        var r = Math.min(255, Math.round(c.r * f));
        var g = Math.min(255, Math.round(c.g * f));
        var b = Math.min(255, Math.round(c.b * f));
        return 'rgb(' + r + ',' + g + ',' + b + ')';
    }
    function rgba(hex, a) {
        var c = hexToRgb(hex);
        return 'rgba(' + c.r + ',' + c.g + ',' + c.b + ',' + a + ')';
    }
    function lighten(hex, f) {
        var c = hexToRgb(hex);
        function mix(v) { return Math.min(255, Math.round(v + (255 - v) * f)); }
        return 'rgb(' + mix(c.r) + ',' + mix(c.g) + ',' + mix(c.b) + ')';
    }
    /* ---------------- 星空背景 ---------------- */
    var STARS = (function () {
        var arr = [];
        for (var i = 0; i < 110; i++) {
            arr.push({ x: Math.random(), y: Math.random(), s: Math.random() < 0.2 ? 2 : 1, a: 0.3 + Math.random() * 0.7 });
        }
        return arr;
    })();
    function drawBackground(ctx, P, w, h) {
        var self = P.self, s = P.s, v = P.view;
        // 1) 星空背景（背景エフェクト）: キャンバス全域を埋める
        ctx.fillStyle = '#02030a';
        ctx.fillRect(0, 0, w, h);
        var ox = (self.x + self.y) * 0.05, oy = (self.x - self.y) * 0.03;
        ctx.fillStyle = '#9fd8ff';
        for (var i = 0; i < STARS.length; i++) {
            var st = STARS[i];
            var sx = (((st.x * w * 2 - ox) % w) + w) % w;
            var sy = (((st.y * h * 2 - oy) % h) + h) % h;
            ctx.globalAlpha = st.a * 0.8;
            ctx.fillRect(sx, sy, st.s, st.s);
        }
        ctx.globalAlpha = 1;
        // 2) アリーナ床の延長描画（外側領域の黒空白を残さない）
        var ap = 26;
        var apron = [
            P.proj(-ap, -ap, 0), P.proj(ARENA_PX + ap, -ap, 0),
            P.proj(ARENA_PX + ap, ARENA_PX + ap, 0), P.proj(-ap, ARENA_PX + ap, 0)
        ];
        ctx.beginPath();
        ctx.moveTo(apron[0].x, apron[0].y);
        for (var a = 1; a < 4; a++)
            ctx.lineTo(apron[a].x, apron[a].y);
        ctx.closePath();
        ctx.fillStyle = '#070b12';
        ctx.fill();
        // 3) アリーナ床（黒）+ 20x20グリッド（1セル = 10px、軸平行）
        var f = [P.proj(0, 0, 0), P.proj(ARENA_PX, 0, 0), P.proj(ARENA_PX, ARENA_PX, 0), P.proj(0, ARENA_PX, 0)];
        ctx.beginPath();
        ctx.moveTo(f[0].x, f[0].y);
        for (var b = 1; b < 4; b++)
            ctx.lineTo(f[b].x, f[b].y);
        ctx.closePath();
        ctx.fillStyle = '#000000';
        ctx.fill();
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(f[0].x, f[0].y);
        for (var b2 = 1; b2 < 4; b2++)
            ctx.lineTo(f[b2].x, f[b2].y);
        ctx.closePath();
        ctx.clip();
        ctx.strokeStyle = '#333333';
        ctx.lineWidth = Math.max(1, s * 0.12);
        ctx.beginPath();
        var g;
        for (g = 0; g <= ARENA_PX; g += 10) {
            var p1 = P.proj(g, 0, 0), p2 = P.proj(g, ARENA_PX, 0);
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(p2.x, p2.y);
        }
        for (g = 0; g <= ARENA_PX; g += 10) {
            var p3 = P.proj(0, g, 0), p4 = P.proj(ARENA_PX, g, 0);
            ctx.moveTo(p3.x, p3.y);
            ctx.lineTo(p4.x, p4.y);
        }
        ctx.stroke();
        ctx.restore();
        // 4) 外周グロー（発光効果）
        ctx.save();
        ctx.strokeStyle = '#00E0FF';
        ctx.lineWidth = Math.max(1.5, s * 0.3);
        ctx.shadowColor = 'rgba(0,224,255,0.95)';
        ctx.shadowBlur = Math.max(8, s * 3);
        ctx.beginPath();
        ctx.moveTo(f[0].x, f[0].y);
        for (var b3 = 1; b3 < 4; b3++)
            ctx.lineTo(f[b3].x, f[b3].y);
        ctx.closePath();
        ctx.stroke();
        ctx.restore();
    }
    /* ---------------- 立体（2.5D）プリズム描画（TPS） ---------------- */
    // 底面 quad（ワールド座標）を z0→z1 で立体化。天面＋側面を描画。
    // TPSビューでは視線が後方上方固定なので面の裏表判定は行わず全面描画。
    function drawPrism(ctx, P, quad, z0, z1, color, alpha, glow) {
        var cx = (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4;
        var cy = (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4;
        ctx.globalAlpha = alpha;
        // 側面4枚（底面から天面への垂直面）
        for (var i = 0; i < 4; i++) {
            var a = quad[i], b = quad[(i + 1) % 4];
            var f = 0.55; // 側面は少し暗く
            var q1 = { x: Math.round(P.proj(a.x, a.y, z0).x), y: Math.round(P.proj(a.x, a.y, z0).y) };
            var q2 = { x: Math.round(P.proj(b.x, b.y, z0).x), y: Math.round(P.proj(b.x, b.y, z0).y) };
            var q3 = { x: Math.round(P.proj(b.x, b.y, z1).x), y: Math.round(P.proj(b.x, b.y, z1).y) };
            var q4 = { x: Math.round(P.proj(a.x, a.y, z1).x), y: Math.round(P.proj(a.x, a.y, z1).y) };
            ctx.beginPath();
            ctx.moveTo(q1.x, q1.y);
            ctx.lineTo(q2.x, q2.y);
            ctx.lineTo(q3.x, q3.y);
            ctx.lineTo(q4.x, q4.y);
            ctx.closePath();
            ctx.fillStyle = shade(color, f);
            ctx.fill();
            ctx.strokeStyle = shade(color, 0.35);
            ctx.lineWidth = 0.5;
            ctx.stroke();
        }
        // 天面
        ctx.beginPath();
        for (var t = 0; t < 4; t++) {
            var pt = { x: Math.round(P.proj(quad[t].x, quad[t].y, z1).x), y: Math.round(P.proj(quad[t].x, quad[t].y, z1).y) };
            if (t === 0)
                ctx.moveTo(pt.x, pt.y);
            else
                ctx.lineTo(pt.x, pt.y);
        }
        ctx.closePath();
        if (glow) {
            ctx.shadowColor = rgba(color, 0.9);
            ctx.shadowBlur = Math.max(6, P.s * 2);
        }
        ctx.fillStyle = color;
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.strokeStyle = lighten(color, 0.4);
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.globalAlpha = 1;
    }
    /* ---------------- 描画アイテム収集 & Zソート ---------------- */
    function bikeFrame(p) {
        var ux, uy; // spin 状態では startSpin で p.spinCX/spinCY とも設定済み
        if (p.state === 'spin' && p.spinCX != null) {
            ux = p.spinCX;
            uy = p.spinCY;
        } // startSpin で必ず設定
        else {
            ux = C.DIRS[p.dir].x;
            uy = C.DIRS[p.dir].y;
        }
        // 基準座標(軌跡生成点)を原点とする。
        // 前端 = 基準座標 + 進行方向×7px、後端 = 基準座標 + 進行方向×1px
        // 描画中心は基準座標 + 進行方向×4px（前後中点）。
        // 横幅3px（奇数）のため、横方向（短軸）に0.5pxオフセットを加え、四頂点を整数ピxelに整列。
        // 基準座標は1px単位でスムーズに移動するため、グリッドスナップは行わず、p.x/p.y をそのまま使用する。
        return {
            ux: ux, uy: uy, px: -uy, py: ux,
            cx: p.x + ux * 4 + (ux === 0 ? 0.5 : 0),
            cy: p.y + uy * 4 + (uy === 0 ? 0.5 : 0)
        };
    }
    // バイクの接地輪郭（進行方向に回転した 5×12px）
    // 四頂点を Math.round で整数ピxelに整列し、drawPrism 内の丸め誤差による左右ずれを防止
    function bikeQuad(p) {
        var fr = bikeFrame(p);
        var hl = C.BIKE_LEN / 2, hw = C.BIKE_WID / 2;
        return [
            { x: Math.round(fr.cx - fr.ux * hl - fr.px * hw), y: Math.round(fr.cy - fr.uy * hl - fr.py * hw) },
            { x: Math.round(fr.cx + fr.ux * hl - fr.px * hw), y: Math.round(fr.cy + fr.uy * hl - fr.py * hw) },
            { x: Math.round(fr.cx + fr.ux * hl + fr.px * hw), y: Math.round(fr.cy + fr.uy * hl + fr.py * hw) },
            { x: Math.round(fr.cx - fr.ux * hl + fr.px * hw), y: Math.round(fr.cy - fr.uy * hl + fr.py * hw) }
        ];
    }
    // TPS用奥行き：プレイヤーからの前方距離（大きいほど遠方＝先に描画）
    function tpsDepth(P, x, y) {
        var dir = P.dir;
        var X = x - P.self.x, Y = y - P.self.y;
        return -(X * dir.x + Y * dir.y); // 前方距離の負値（昇順ソートで遠方が先）
    }
    function segQuad(a, b) {
        // a, b: セル座標（隣接セル）。戻り値はピクセル座標（×3）。軌跡幅は1px。
        // セグメント全体（開始セル〜終了セル）をカバーする。コーナーで隣接壁と1px重複し、
        // 角の欠けを防ぐ。0.5セルのオーバーハングはなし。
        if (a.y === b.y) {
            // 水平壁: セル中心yで1px幅、開始セル〜終了セルを完全カバー
            var x1 = Math.min(a.x, b.x);
            var x2 = Math.max(a.x, b.x) + 1; // 終了セル含むため +1
            var y = a.y;
            return [{ x: x1, y: y }, { x: x2, y: y }, { x: x2, y: y + 1 }, { x: x1, y: y + 1 }];
        }
        // 垂直壁: セル中心xで1px幅、開始セル〜終了セルを完全カバー
        var y1 = Math.min(a.y, b.y);
        var y2 = Math.max(a.y, b.y) + 1; // 終了セル含むため +1
        var x = a.x;
        return [{ x: x, y: y1 }, { x: x + 1, y: y1 }, { x: x + 1, y: y2 }, { x: x, y: y2 }];
    }
    function collectItems(state, P) {
        var items = [];
        if (state.ended)
            return items;
        var v = P.view, MG = 30;
        function vis(minx, miny, maxx, maxy) {
            return !(maxx < v.x1 - MG || minx > v.x2 + MG || maxy < v.y1 - MG || miny > v.y2 + MG);
        }
        // --- 外壁（高さWALL_H）: 4辺 × 10チャンク（7cell間隔） ---
        var CH = ARENA_PX / 10;
        function wallChunk(x1, y1, x2, y2) {
            if (!vis(x1, y1, x2, y2))
                return;
            var midx = (x1 + x2) / 2, midy = (y1 + y2) / 2;
            items.push({
                kind: 'prism', depth: tpsDepth(P, midx, midy),
                quad: [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }],
                z0: 0, z1: C.WALL_H, color: '#46586b', alpha: 1
            });
        }
        for (var i = 0; i < 10; i++) {
            var a = i * CH, b = (i + 1) * CH;
            wallChunk(a, 0, b, 6);
            wallChunk(a, ARENA_PX - 6, b, ARENA_PX);
            wallChunk(0, a, 6, b);
            wallChunk(ARENA_PX - 6, a, ARENA_PX, b);
        }
        // --- 内部グリッド線（7cell間隔：9×9＋外周） ---
        function gridLine(x1, y1, x2, y2) {
            if (!vis(x1, y1, x2, y2))
                return;
            items.push({
                kind: 'grid', depth: tpsDepth(P, (x1 + x2) / 2, (y1 + y2) / 2),
                p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 },
                color: '#222222', alpha: 0.6
            });
        }
        for (var i = 1; i < 10; i++) {
            var g = i * CH;
            gridLine(g, 0, g, ARENA_PX); // 垂直線
            gridLine(0, g, ARENA_PX, g); // 水平線
        }
        // --- 軌跡の壁（高さWALL_H）とスピンの斜め軌跡 ---
        for (var pi = 0; pi < state.players.length; pi++) {
            var p = state.players[pi];
            var alpha = LTS.game.trailAlpha(p);
            if (alpha <= 0.02 || !p.path.length)
                continue;
            var pts = p.path;
            for (var k = 0; k < pts.length - 1; k++) {
                var s = pts[k];
                var e = pts[k + 1];
                addSeg(s, e);
            }
            // 終端セグメント（基準座標＝軌跡出力点まで）
            var last = pts[pts.length - 1];
            var trailOut = { x: p.x - C.DIRS[p.dir].x * 1, y: p.y - C.DIRS[p.dir].y * 1 };
            var lastCell = last;
            if (lastCell.x !== trailOut.x || lastCell.y !== trailOut.y) {
                addSeg(lastCell, trailOut);
            }
            // スピン中の斜め軌跡（セル単位 = 衝突セルと完全同期）
            if (p.spinCells) {
                for (var si = 0; si < p.spinCells.length; si++) {
                    var idx = p.spinCells[si];
                    var cx = idx % ARENA_CELL, cy = (idx - cx) / ARENA_CELL;
                    addPrism(cx - 0.5, cy - 0.5, cx + 0.5, cy + 0.5, p.color, alpha);
                }
            }
            function addSeg(s, e) {
                s = { x: cellOf(s.x) * 3, y: cellOf(s.y) * 3 };
                e = { x: cellOf(e.x) * 3, y: cellOf(e.y) * 3 };
                // 同一セル同士のセグメントはスキップ（重複軌跡防止）
                if (s.x === e.x && s.y === e.y)
                    return;
                // 斜めセグメントは X 方向 → Y 方向の L 字に分割
                if (s.x !== e.x && s.y !== e.y) {
                    if (C.DEBUG.enabled && C.DEBUG.EVAL)
                        C.dlog('EVAL', '[TRAIL-SEG] p=' + p.id + ' L-split (' + s.x + ',' + s.y + ')->(' + e.x + ',' + e.y + ') via (' + e.x + ',' + s.y + ')');
                    addSeg(s, { x: e.x, y: s.y });
                    addSeg({ x: e.x, y: s.y }, e);
                    return;
                }
                var q = segQuad(s, e);
                var minx = Math.min(q[0].x, q[2].x), maxx = Math.max(q[0].x, q[2].x);
                var miny = Math.min(q[0].y, q[2].y), maxy = Math.max(q[0].y, q[2].y);
                if (!vis(minx, miny, maxx, maxy))
                    return;
                var midx = (q[0].x + q[2].x) / 2, midy = (q[0].y + q[2].y) / 2;
                items.push({
                    kind: 'prism', depth: tpsDepth(P, midx, midy), quad: q,
                    z0: 0, z1: C.WALL_H, color: p.color, alpha: alpha
                });
            }
            function addPrism(x1, y1, x2, y2, color, al) {
                // x1, y1, x2, y2: セル座標 → ピクセル座標に変換
                x1 *= 3;
                y1 *= 3;
                x2 *= 3;
                y2 *= 3;
                if (!vis(x1, y1, x2, y2))
                    return;
                var midx = (x1 + x2) / 2, midy = (y1 + y2) / 2;
                items.push({
                    kind: 'prism', depth: tpsDepth(P, midx, midy),
                    quad: [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }],
                    z0: 0, z1: C.WALL_H, color: color, alpha: al
                });
            }
        }
        // --- バイク本体 ---
        for (var bj = 0; bj < state.players.length; bj++) {
            var bp = state.players[bj];
            if (bp.state !== 'ride' && bp.state !== 'spin')
                continue;
            var bq = bikeQuad(bp);
            var bminx = Math.min(bq[0].x, bq[2].x), bmaxx = Math.max(bq[0].x, bq[2].x);
            var bminy = Math.min(bq[0].y, bq[2].y), bmaxy = Math.max(bq[0].y, bq[2].y);
            if (!vis(bminx, bminy, bmaxx, bmaxy))
                continue;
            var fr = bikeFrame(bp);
            items.push({ kind: 'bike', depth: tpsDepth(P, fr.cx, fr.cy), p: bp, quad: bq });
        }
        // --- 爆発円 ---
        for (var ej = 0; ej < state.players.length; ej++) {
            var ep = state.players[ej];
            if (ep.state !== 'explode')
                continue;
            if (!vis(ep.expl.x - ep.expl.r, ep.expl.y - ep.expl.r, ep.expl.x + ep.expl.r, ep.expl.y + ep.expl.r))
                continue;
            items.push({ kind: 'boom', depth: tpsDepth(P, ep.expl.x, ep.expl.y), p: ep });
        }
        items.sort(function (m, n) { return m.depth - n.depth; }); // 遠方から手前へ
        return items;
    }
    /* ---------------- 個別描画 ---------------- */
    /* ---------------- Movie LTS 風バイク（サイドプロファイル：前後2車輪＋低車体＋キャノピー） ---------------- */
    // ローカル(u=前方, w=右方向)座標で4点の四角形を世界座標で返す
    // 四頂点を Math.round で整数ピxelに整列し、drawPrism 内の丸め誤差による左右ずれを防止
    function ltsPanel(cx, cy, ux, uy, px, py, l1, w1, l2, w2) {
        return [
            { x: Math.round(cx + ux * l1 + px * (-w1)), y: Math.round(cy + uy * l1 + py * (-w1)) },
            { x: Math.round(cx + ux * l2 + px * (-w2)), y: Math.round(cy + uy * l2 + py * (-w2)) },
            { x: Math.round(cx + ux * l2 + px * (w2)), y: Math.round(cy + uy * l2 + py * (w2)) },
            { x: Math.round(cx + ux * l1 + px * (w1)), y: Math.round(cy + uy * l1 + py * (w1)) }
        ];
    }
    // 車輪1本（スクリーン上で縦方向に立つ楕円：タイヤ＋ネオンリム＋ハブ＋スポーク）
    function drawLtsWheelEllipse(ctx, P, wx, wy, ux, uy, px, py, r, flatten, color) {
        var ws = P.proj(wx, wy, 2.5);
        var sx = r * P.s;
        var sy = r * P.s * flatten;
        ctx.save();
        // タイヤ本体（濃灰色）
        ctx.beginPath();
        ctx.ellipse(ws.x, ws.y, sx, sy, 0, 0, Math.PI * 2);
        ctx.fillStyle = '#0a0a0a';
        ctx.shadowColor = '#000000';
        ctx.shadowBlur = Math.max(8, P.s * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
        // ネオンリム（プレイヤーカラー）
        ctx.beginPath();
        ctx.ellipse(ws.x, ws.y, sx * 0.85, sy * 0.85, 0, 0, Math.PI * 2);
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(3, P.s * 0.5);
        ctx.shadowColor = color;
        ctx.shadowBlur = Math.max(12, P.s * 4);
        ctx.stroke();
        ctx.shadowBlur = 0;
        // ハブ
        ctx.beginPath();
        ctx.ellipse(ws.x, ws.y, sx * 0.25, sy * 0.25, 0, 0, Math.PI * 2);
        ctx.fillStyle = '#666666';
        ctx.fill();
        // スポーク（3本）
        ctx.strokeStyle = rgba(color, 0.5);
        ctx.lineWidth = Math.max(1.5, P.s * 0.25);
        for (var k = 0; k < 3; k++) {
            var ang = (k / 3) * Math.PI * 2;
            var ex = ws.x + Math.cos(ang) * sx * 0.75;
            var ey = ws.y + Math.sin(ang) * sy * 0.75;
            ctx.beginPath();
            ctx.moveTo(ws.x, ws.y);
            ctx.lineTo(ex, ey);
            ctx.stroke();
        }
        ctx.restore();
    }
    // バイク本体を Movie LTS 風に描画（サイドプロファイル + スピン時の画面回転）
    function drawLtsBike(ctx, P, state, p, item) {
        var fr = bikeFrame(p);
        var center = P.proj(fr.cx, fr.cy, C.BIKE_HEIGHT / 2);
        var ux = fr.ux, uy = fr.uy;
        if (C.DEBUG.enabled && C.DEBUG.RENDER) {
            console.log('[BIKE-DEBUG] p=' + p.id + ' dir=' + p.dir +
                ' base=(' + p.x + ',' + p.y + ')' +
                ' frameCX=' + fr.cx.toFixed(2) + ' frameCY=' + fr.cy.toFixed(2) +
                ' screenX=' + center.x.toFixed(1) + ' screenY=' + center.y.toFixed(1) +
                ' ux=' + ux + ' uy=' + uy);
        }
        var col = p.color;
        var grey = '#555555'; // シャーシ色
        var dark = '#111111'; // キャノピー色
        // スピン中のみ: バイク全体をスクリーン上の中心点周りに360度回転
        // spinAngle は game.ts 側で削除済みのため、(state.frame - spinStartFrame) * 0.5 で再現
        if (p.state === 'spin' && p.spinStartFrame != null) {
            var spinAngle = (state.frame - p.spinStartFrame) * 0.5;
            ctx.save();
            ctx.translate(center.x, center.y);
            ctx.rotate(spinAngle);
            ctx.translate(-center.x, -center.y);
        }
        var px = fr.px, py = fr.py;
        var cx = fr.cx, cy = fr.cy;
        var wheelOffset = C.BIKE_LEN * (4.0 / 9); // 車輪の中心を前後へずらす距離
        var wheelR = C.BIKE_LEN * (5.0 / 9); // 車輪半径（論理ピクセル）
        var flatten = 0.3; // 車輪の縦方向圧縮率
        // ---- 前後2車輪（車体を挟んで前後に配置）----
        drawLtsWheelEllipse(ctx, P, cx + ux * (-wheelOffset), cy + uy * (-wheelOffset), ux, uy, px, py, wheelR, flatten, col);
        drawLtsWheelEllipse(ctx, P, cx + ux * (wheelOffset), cy + uy * (wheelOffset), ux, uy, px, py, wheelR, flatten, col);
        // ---- シャーシ（下部フレーム、z=0〜1.5）----
        drawPrism(ctx, P, ltsPanel(cx, cy, ux, uy, px, py, -C.BIKE_LEN * (3.5 / 9), C.BIKE_WID * (1.6 / 3), C.BIKE_LEN * (3.5 / 9), C.BIKE_WID * (1.6 / 3)), 0, 1.5, grey, 1, false);
        // ---- 車体ボディ（プレイヤーカラー、z=1.5〜3.5）----
        drawPrism(ctx, P, ltsPanel(cx, cy, ux, uy, px, py, -C.BIKE_LEN * (3.0 / 9), C.BIKE_WID * (2.2 / 3), C.BIKE_LEN * (3.0 / 9), C.BIKE_WID * (2.2 / 3)), 1.5, 3.5, col, 1, true);
        // ---- キャノピー（ウィンドシールド、暗色、z=3.5〜6.0）----
        drawPrism(ctx, P, ltsPanel(cx, cy, ux, uy, px, py, -C.BIKE_LEN * (2.2 / 9), C.BIKE_WID * (1.4 / 3), C.BIKE_LEN * (2.2 / 9), C.BIKE_WID * (1.4 / 3)), 3.5, 6.0, dark, 1, true);
        // ---- ノーズ先端ライト（ヘッドライト風、z=3.5〜4.5）----
        drawPrism(ctx, P, ltsPanel(cx, cy, ux, uy, px, py, C.BIKE_LEN * (3.2 / 9), C.BIKE_WID * (0.6 / 3), C.BIKE_LEN * (4.2 / 9), C.BIKE_WID * (0.3 / 3)), 3.5, 4.5, lighten(col, 0.8), 1, true);
        if (p.state === 'spin' && p.spinStartFrame != null) {
            ctx.restore();
        }
    }
    function drawBoom(ctx, P, state, p) {
        var e = p.expl;
        // フレーム毎に 白 → 黄色 → 赤 → 白 と高速切替
        var col = ['#FFFFFF', '#FFE600', '#FF2020'][state.frame % 3];
        ctx.save();
        ctx.beginPath();
        for (var i = 0; i <= 28; i++) {
            var ang = (i / 28) * Math.PI * 2;
            var pt = P.proj(e.x + Math.cos(ang) * e.r, e.y + Math.sin(ang) * e.r, 4);
            if (i === 0)
                ctx.moveTo(pt.x, pt.y);
            else
                ctx.lineTo(pt.x, pt.y);
        }
        ctx.closePath();
        ctx.shadowColor = col;
        ctx.shadowBlur = Math.max(8, P.s * e.r * 0.5);
        ctx.fillStyle = col;
        ctx.globalAlpha = 0.85;
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.lineWidth = Math.max(1.5, P.s * 0.3);
        ctx.strokeStyle = '#FFFFFF';
        ctx.stroke();
        ctx.restore();
    }
    /* ---------------- ラベル（CPU名横に個性をリアルタイム表示） ---------------- */
    function drawLabels(ctx, P, state, opts) {
        for (var i = 0; i < state.players.length; i++) {
            var p = state.players[i];
            if (p.state !== 'ride' && p.state !== 'spin')
                continue;
            var text = p.name;
            if (opts.showPersonality && !p.isHuman && p.personality) { // draw() で opts || {} を必ず渡す
                // LTS.ai が存在しない場合のフォールバック
                if (typeof LTS.ai === 'undefined' || typeof LTS.ai.personalityLabel === 'undefined') {
                    text += ' 性格: ' + p.personality;
                }
                else {
                    text += ' ' + LTS.ai.personalityLabel(p);
                }
            }
            var fr = bikeFrame(p);
            var sp = P.proj(fr.cx, fr.cy, C.BIKE_HEIGHT + 4);
            if (sp.x < -60 || sp.x > P.w + 60 || sp.y < -20 || sp.y > P.h + 20)
                continue;
            var size = Math.max(9, P.s * 1.5);
            var ty = sp.y - Math.max(9, P.s * 2.2);
            ctx.save();
            ctx.font = 'bold ' + size.toFixed(1) + 'px "Segoe UI", sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'alphabetic';
            ctx.lineWidth = 3;
            ctx.strokeStyle = 'rgba(0,0,0,0.85)';
            ctx.strokeText(text, sp.x, ty);
            ctx.fillStyle = p.color;
            ctx.fillText(text, sp.x, ty);
            ctx.restore();
        }
    }
    /* ---------------- カウントダウン演出（画面中央 + 方向ベクトル） ---------------- */
    function drawCountdown(ctx, P, state, self, w, h) {
        var cf = state.countFrame;
        if (cf >= C.COUNT_STEPS * C.COUNT_STEP)
            return;
        var idx = Math.min(3, Math.floor(cf / C.COUNT_STEP));
        var t = cf % C.COUNT_STEP;
        var labels = ['３', '２', '１', 'ＧＯ！'];
        var pop = 1 + 0.35 * Math.max(0, 1 - t / 8);
        var size = Math.min(w, h) * 0.2 * pop;
        ctx.save();
        ctx.font = 'bold ' + size.toFixed(1) + 'px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.shadowColor = idx === 3 ? '#00FF66' : '#00E5FF';
        ctx.shadowBlur = 26;
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(labels[idx], w / 2, h * 0.34);
        ctx.restore();
        // 方向ベクトル（矢印）: 自機（バイク中心）の進行方向を表示
        var d = C.DIRS[self.dir];
        var fr = bikeFrame(self);
        var o = P.proj(fr.cx, fr.cy, C.BIKE_HEIGHT + 3);
        var tipW = P.proj(fr.cx + d.x * 7, fr.cy + d.y * 7, C.BIKE_HEIGHT + 3);
        var ang = Math.atan2(tipW.y - o.y, tipW.x - o.x);
        var sz = Math.max(7, P.s * 1.7);
        ctx.save();
        ctx.translate(o.x, o.y);
        ctx.rotate(ang);
        ctx.shadowColor = self.color;
        ctx.shadowBlur = 10;
        ctx.beginPath();
        ctx.moveTo(sz, 0);
        ctx.lineTo(-sz * 0.6, sz * 0.62);
        ctx.lineTo(-sz * 0.25, 0);
        ctx.lineTo(-sz * 0.6, -sz * 0.62);
        ctx.closePath();
        ctx.fillStyle = '#FFFFFF';
        ctx.fill();
        ctx.restore();
    }
    /* ---------------- ミニマップ / 全体拡大ミニマップ ---------------- */
    // トップダウンでアリーナ全体の状況を描画（detail=最高解像度）
    function drawMap(ctx, state, x, y, size, detail) {
        var k = size / ARENA_PX;
        ctx.save();
        ctx.translate(x, y);
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, size, size);
        // グリッド
        ctx.strokeStyle = detail ? '#333333' : '#222a33';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (var g = 10; g < ARENA_PX; g += 10) {
            ctx.moveTo(g * k, 0);
            ctx.lineTo(g * k, size);
            ctx.moveTo(0, g * k);
            ctx.lineTo(size, g * k);
        }
        ctx.stroke();
        // 軌跡（プレイヤーカラー）+ スピン中の斜め軌跡
        for (var i = 0; i < state.players.length; i++) {
            var p = state.players[i];
            var alpha = LTS.game.trailAlpha(p);
            if (alpha <= 0.02)
                continue;
            ctx.globalAlpha = alpha;
            ctx.strokeStyle = p.color;
            ctx.lineWidth = detail ? Math.max(1.5, size / 160) : 1;
            ctx.beginPath();
            for (var j = 0; j < p.path.length; j++) {
                var pt = p.path[j];
                // パスの点がアリーナ範囲外の場合はスキップ（startSpin などで -1 などが混入するのを防止）
                if (pt.x < 0 || pt.x >= ARENA_PX || pt.y < 0 || pt.y >= ARENA_PX)
                    continue;
                if (j === 0)
                    ctx.moveTo((pt.x + 0.5) * k, (pt.y + 0.5) * k);
                else
                    ctx.lineTo((pt.x + 0.5) * k, (pt.y + 0.5) * k);
            }
            if (p.state === 'ride')
                ctx.lineTo((p.x + 0.5) * k, (p.y + 0.5) * k);
            ctx.stroke();
            if (p.spinCells && p.spinCells.length) {
                ctx.fillStyle = p.color;
                for (var s2 = 0; s2 < p.spinCells.length; s2++) {
                    var idx = p.spinCells[s2];
                    // spinCells はセルインデックス（0〜ARENA_CELL*ARENA_CELL-1）。
                    // 1cell=3px なので、ピクセル座標に変換してからミニマップスケール k を掛ける。
                    var cidxX = idx % ARENA_CELL, cidxY = (idx - cidxX) / ARENA_CELL;
                    var px = cidxX * 3, py = cidxY * 3;
                    // デバッグ: スピンセルの座標をログ出力（左上への異常描画調査用）
                    if (C.DEBUG.enabled && C.DEBUG.RENDER && px < 140) {
                        console.log('[SPIN-CELL] p=' + p.id + ' state=' + p.state + ' idx=' + idx + ' cx=' + cidxX + ' cy=' + cidxY + ' px=' + px + ' py=' + py + ' k=' + k.toFixed(2));
                    }
                    ctx.fillRect((px - 0.5) * k, (py - 0.5) * k, Math.max(1, k), Math.max(1, k));
                }
            }
            // デバッグ: パスの点が範囲外の場合にログ出力（ミニマップ左上への異常線調査用）
            if (C.DEBUG.enabled && C.DEBUG.RENDER && p.state === 'spin') {
                for (var j2 = 0; j2 < p.path.length; j2++) {
                    var pt = p.path[j2];
                    if (pt.x < 0 || pt.x >= ARENA_PX || pt.y < 0 || pt.y >= ARENA_PX) {
                        console.log('[SPIN-PATH-OUT] p=' + p.id + ' j=' + j2 + ' x=' + pt.x + ' y=' + pt.y);
                    }
                }
            }
            ctx.globalAlpha = 1;
        }
        // 爆発円
        for (var e2 = 0; e2 < state.players.length; e2++) {
            var ep = state.players[e2];
            if (ep.state !== 'explode')
                continue;
            ctx.beginPath();
            ctx.arc((ep.expl.x + 0.5) * k, (ep.expl.y + 0.5) * k, Math.max(2, ep.expl.r * k), 0, Math.PI * 2);
            ctx.fillStyle = rgba(ep.color, 0.4);
            ctx.fill();
            ctx.strokeStyle = '#FFFFFF';
            ctx.lineWidth = 1;
            ctx.stroke();
        }
        // バイク本体と進行方向
        for (var b2 = 0; b2 < state.players.length; b2++) {
            var bp = state.players[b2];
            if (bp.state !== 'ride' && bp.state !== 'spin')
                continue;
            var bx = (bp.x + C.DIRS[bp.dir].x * (C.BIKE_LEN / 2) + 0.5) * k, by = (bp.y + C.DIRS[bp.dir].y * (C.BIKE_LEN / 2) + 0.5) * k;
            var br = detail ? Math.max(2.5, size * 0.012) : 2.5;
            ctx.beginPath();
            ctx.arc(bx, by, br, 0, Math.PI * 2);
            ctx.fillStyle = bp.color;
            if (detail) {
                ctx.shadowColor = bp.color;
                ctx.shadowBlur = 6;
            }
            ctx.fill();
            ctx.shadowBlur = 0;
            var d = C.DIRS[bp.dir];
            ctx.strokeStyle = '#FFFFFF';
            ctx.lineWidth = Math.max(1, br * 0.6);
            ctx.beginPath();
            ctx.moveTo(bx, by);
            ctx.lineTo(bx + d.x * br * 1.8, by + d.y * br * 1.8);
            ctx.stroke();
        }
        // アリーナ外周
        ctx.strokeStyle = '#00E0FF';
        ctx.lineWidth = detail ? 2 : 1;
        if (detail) {
            ctx.shadowColor = 'rgba(0,224,255,0.9)';
            ctx.shadowBlur = 10;
        }
        ctx.strokeRect(0, 0, size, size);
        ctx.shadowBlur = 0;
        ctx.restore();
    }
    function drawMiniMap(ctx, state, w, h) {
        var size = Math.round(Math.min(w, h) * 0.24);
        var x = w - size - 8, y = 8;
        ctx.save();
        ctx.fillStyle = 'rgba(0,10,18,0.75)';
        ctx.fillRect(x - 3, y - 3, size + 6, size + 6);
        drawMap(ctx, state, x, y, size, false);
        ctx.restore();
    }
    // 7.4 脱落時: 全体拡大ミニマップ（最高解像度でアリーナ全体を描画）
    function drawBigMap(ctx, state, w, h) {
        ctx.fillStyle = '#02040a';
        ctx.fillRect(0, 0, w, h);
        var size = Math.floor(Math.min(w, h) * 0.94);
        var x = Math.floor((w - size) / 2), y = Math.floor((h - size) / 2);
        drawMap(ctx, state, x, y, size, true);
    }
    /* ---------------- 接近警告インジケーター ---------------- */
    // 壁の接近: 白色の矢印 / 他プレイヤーの接近: そのプレイヤーのネオンカラーの矢印
    function edgePoint(cx, cy, tx, ty, w, h, m) {
        var dx = tx - cx, dy = ty - cy;
        if (dx === 0 && dy === 0)
            return null;
        var t = Infinity;
        if (dx > 0)
            t = Math.min(t, (w - m - cx) / dx);
        else if (dx < 0)
            t = Math.min(t, (m - cx) / dx);
        if (dy > 0)
            t = Math.min(t, (h - m - cy) / dy);
        else if (dy < 0)
            t = Math.min(t, (m - cy) / dy);
        if (!isFinite(t) || t < 0)
            return null;
        return { x: cx + dx * t, y: cy + dy * t };
    }
    function drawArrowAt(ctx, pos, fromX, fromY, color, size) {
        var ang = Math.atan2(pos.y - fromY, pos.x - fromX);
        ctx.save();
        ctx.translate(pos.x, pos.y);
        ctx.rotate(ang);
        ctx.shadowColor = color;
        ctx.shadowBlur = 8;
        ctx.beginPath();
        ctx.moveTo(size, 0);
        ctx.lineTo(-size * 0.7, size * 0.6);
        ctx.lineTo(-size * 0.7, -size * 0.6);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.6)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
    }
    // 距離に基づく索敵インジケータ矢印サイズの決定
    // アリーナサイズ(200)の3分の1未満=大、3分の1〜3分の2未満=中、3分の2以上=小
    function searchIndicatorSize(dist, scale) {
        var third = ARENA_PX / 3; // ≈70
        var twoThirds = ARENA_PX * 2 / 3; // ≈140
        if (dist < third)
            return Math.max(14, scale * 2.5); // 大
        if (dist < twoThirds)
            return Math.max(10, scale * 1.6); // 中
        return Math.max(7, scale * 1.0); // 小（3分の2以上でも必ず表示）
    }
    function drawIndicators(ctx, P, state, self, w, h) {
        var M = 24; // 画面端マージン
        var cx = w / 2, cy = h / 2;
        var box = LTS.game.bikeBox(self);
        // (a) 壁の索敵 → 白色の矢印（画面外に見える外壁のみ警告表示）
        var walls = [
            { dist: box.x1, tx: 0, ty: self.y },
            { dist: ARENA_PX - box.x2, tx: ARENA_PX, ty: self.y },
            { dist: box.y1, tx: self.x, ty: 0 },
            { dist: ARENA_PX - box.y2, tx: self.x, ty: ARENA_PX }
        ];
        for (var i = 0; i < 4; i++) {
            var sp = P.proj(walls[i].tx, walls[i].ty, 6);
            // 画面内に表示されている場合は矢印を消す（索敵不要）
            if (sp.x >= 0 && sp.x <= w && sp.y >= 0 && sp.y <= h)
                continue;
            var pos = edgePoint(cx, cy, sp.x, sp.y, w, h, M);
            if (pos)
                drawArrowAt(ctx, pos, cx, cy, '#FFFFFF', searchIndicatorSize(walls[i].dist, P.s));
        }
        // (b) 他プレイヤーの索敵 → ネオンカラーの矢印（画面外に見えるプレイヤーのみ表示）
        for (var j = 0; j < state.players.length; j++) {
            var q = state.players[j];
            if (q === self || (q.state !== 'ride' && q.state !== 'spin'))
                continue;
            var dx = q.x - self.x, dy = q.y - self.y;
            var d = Math.sqrt(dx * dx + dy * dy);
            var qp = P.proj(q.x, q.y, 6);
            // 画面内に表示されている場合は矢印を消す（索敵不要）
            if (qp.x >= 0 && qp.x <= w && qp.y >= 0 && qp.y <= h)
                continue;
            var pos2 = edgePoint(cx, cy, qp.x, qp.y, w, h, M);
            if (pos2)
                drawArrowAt(ctx, pos2, cx, cy, q.color, searchIndicatorSize(d, P.s));
        }
    }
    /* ---------------- ping バー表示（ゲスト試合中、左下、4段・数字なし） ---------------- */
    // 各ビューポートの左下に描く。幅4px・間隔2px・高さ4/7/10/13px・下揃え、左端・下端から8px余白。
    // 点灯色 #4CAF50、消灯色は背景(#02030a)の上で見える薄白半透明。ctx の状態は save/restore で守る。
    function drawPingBars(ctx, w, h, bars) {
        var lit = '#4CAF50';
        var unlit = 'rgba(255,255,255,0.35)';
        var bw = 4;
        var gap = 2;
        var heights = [4, 7, 10, 13];
        var x0 = 8;
        var y0 = h - 8;
        ctx.save();
        for (var i = 0; i < 4; i++) {
            ctx.fillStyle = i < bars ? lit : unlit;
            ctx.fillRect(x0 + i * (bw + gap), y0 - heights[i], bw, heights[i]);
        }
        ctx.restore();
    }
    /* ---------------- ビューポート描画 ---------------- */
    // ViewState を読む。ゲストは自プレイヤーのビューポートのみを持つ(vp.playerId)。
    function drawViewport(state, vp, opts) {
        var w = vp.cssW, h = vp.cssH, ctx = vp.ctx;
        if (w <= 0 || h <= 0)
            return;
        ctx.setTransform(vp.dpr, 0, 0, vp.dpr, 0, 0);
        var self = state.players[vp.playerId];
        // 爆発後に消滅した時: ビューポートは全体拡大ミニマップへシームレスに切替（警告矢印はすべて消去）
        // 軌跡衝突後～爆発中～フェードアウト中は TPS ビューを維持し、爆発が終わって消滅した後にのみミニマップへ切替
        if (self.state === 'gone') {
            drawBigMap(ctx, state, w, h);
            return;
        }
        // 方向転換エフェクト: 画面全体が曲がる方向に一時的に回転（TURN_EFFECT_FRAMESフレーム）
        var vt = viewTurn[self.id];
        var rotAngle = 0;
        if (vt) {
            var frames = C.TURN_EFFECT_FRAMES - (state.frame - vt.frame);
            if (frames > 0) {
                var t = frames / C.TURN_EFFECT_FRAMES; // 1.0 → 0（TURN_EFFECT_FRAMESフレーム）
                var rotDir = (vt.toDir - vt.fromDir + 4) % 4;
                var sign = (rotDir === 1) ? 1 : ((rotDir === 3) ? -1 : 0);
                // 方向転換の瞬間に最大約14度（0.25ラジアン）回転し、
                // TURN_EFFECT_FRAMESフレームかけて一定速度で0に戻る
                rotAngle = sign * t * 0.25;
                ctx.save();
                ctx.translate(w / 2, h / 2);
                ctx.rotate(rotAngle);
                ctx.translate(-w / 2, -h / 2);
            }
        }
        // カメラ: 自機を画面中央に固定したTPSビュー（後方上空から見下ろす）
        var P = makeTPSProjector(vp, self, w, h);
        drawBackground(ctx, P, w, h);
        // 立体（2.5D）: 奥から手前（Y座標順）へZソート描画
        var items = collectItems(state, P);
        for (var i = 0; i < items.length; i++) {
            var it = items[i];
            if (it.kind === 'prism')
                drawPrism(ctx, P, it.quad, it.z0, it.z1, it.color, it.alpha, false); // kind ごとに必ず設定済み
            else if (it.kind === 'bike')
                drawLtsBike(ctx, P, state, it.p, it); // kind ごとに必ず設定済み
            else if (it.kind === 'boom')
                drawBoom(ctx, P, state, it.p); // kind ごとに必ず設定済み
            else if (it.kind === 'grid') {
                // 内部グリッド線を描画
                ctx.beginPath();
                var p1 = P.proj(it.p1.x, it.p1.y, 0); // kind === 'grid' では p1/p2 必ず設定済み
                var p2 = P.proj(it.p2.x, it.p2.y, 0); // kind === 'grid' では p1/p2 必ず設定済み
                ctx.strokeStyle = '#222222';
                ctx.lineWidth = 0.5;
                ctx.globalAlpha = it.alpha; // kind === 'grid' では alpha 必ず設定済み
                ctx.moveTo(p1.x, p1.y);
                ctx.lineTo(p2.x, p2.y);
                ctx.stroke();
                ctx.globalAlpha = 1;
            }
        }
        drawLabels(ctx, P, state, opts);
        drawCountdown(ctx, P, state, self, w, h);
        // 回転を解除（ミニマップ・インジケーターは回転させない）
        if (vt) {
            var _frames = C.TURN_EFFECT_FRAMES - (state.frame - vt.frame);
            if (_frames > 0)
                ctx.restore();
        }
        drawMiniMap(ctx, state, w, h);
        drawIndicators(ctx, P, state, self, w, h);
        // ping バー：opts.pingBars が number のときだけ描く（null / undefined は描かない）。
        // HUD の最後。接近警告の矢印（drawIndicators、画面端マージン 24）と左下隅のごく小さい領域で重なりうる（許容）。
        // 自機が脱落して drawBigMap に切替済みのときはこの関数が早期リターンするため、バーは描かれない。
        var pb = (opts || {}).pingBars;
        if (typeof pb === 'number') {
            drawPingBars(ctx, w, h, pb);
        }
    }
    // プレイヤーの方向転換イベントを受け取り、表示用の回転エフェクト状態を設定する。
    // dispatchEvents() から呼ばれる。
    function onTurnEvent(id, fromDir, toDir, frame) {
        viewTurn[id] = { toDir: toDir, fromDir: fromDir, frame: frame };
    }
    // 表示状態をクリアする（ゲーム開始時などに呼ばれる）。
    function resetView() {
        viewTurn = {};
    }
    function draw(state, viewports, opts) {
        for (var i = 0; i < viewports.length; i++) {
            drawViewport(state, viewports[i], opts || {});
        }
    }
    return {
        createViewports: createViewports,
        layout: layout,
        viewportRects: viewportRects,
        draw: draw,
        onTurnEvent: onTurnEvent,
        resetView: resetView
    };
})();
//# sourceMappingURL=render.js.map