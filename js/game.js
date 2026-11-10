"use strict";
/* ============================================================
 * game.js - ゲーム状態とロジック（固定1/30秒サイクル・決定論的更新）
 *  4. プレイヤー仕様・物理・当たり判定
 *  4.4 軌跡（壁）の生成ルール / 4.5 衝突・スピン・爆発プロセス
 *  9. 勝利条件（最後まで生存した1人が勝利 / 全滅は引き分け）
 *
 *  軌跡モデル（位置座標＝後端＝軌跡の出力点 / 先端＝座標＋進行方向×12px）:
 *   - 軌跡＝屈曲点（旋回瞬間のバイク中心）と後端（位置座標）を結ぶ折れ線。
 *   - 描画（壁帯 = セル境界 [i-0.5, i+0.5]）と衝突セルは完全同期。
 *   - 自機の軌跡との衝突は本体ボックス全面で判定し、テールウィンドウ
 *     （出力セル＝経路距離0＝現在の後端セルのみ）を衝突対象から
 *     除外して出力直後の自機直下セルとの重複による自爆を防止する。
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.game = (function () {
    'use strict';
    var C = LTS.config;
    var ARENA_CELL = C.ARENA; // グリッドサイズ（70 cell）
    var ARENA_PX = ARENA_CELL * 3; // アリーナの物理サイズ（210 px）
    var SIZE = ARENA_CELL * ARENA_CELL;
    /* ---------------- ユーティリティ ---------------- */
    function cellIdx(x, y) { return y * ARENA_CELL + x; }
    function cellOf(v) { return Math.floor(v / 3 + 0.5); } // ピクセル→セルインデックス（1cell=3px）
    // ゲーム内イベントを記録。音声などの副作用は main.ts / headless.js 側の dispatch で処理する。
    function emit(state, ev) {
        state.events.push(ev);
    }
    function markCell(state, x, y, id) {
        if (x < 0 || x >= ARENA_CELL || y < 0 || y >= ARENA_CELL)
            return;
        var idx = cellIdx(x, y);
        if (state.grid[idx] === 0) {
            state.grid[idx] = id + 1; // 最初の占有者が優先
        }
        // テールウィンドウ: 自分の軌跡セルは常に最新のフレームで更新。
        // これにより age 計算が正しく動作し、旋回後の自爆を防止する。
        if (state.grid[idx] === id + 1) {
            state.trailSeq[idx] = state.playFrame & 0xFFFF;
        }
    }
    // 屈曲点間の軸平行セル列を記録（描画パスと衝突セルを1サイクル内で同期）
    function markSegment(state, a, b, id) {
        var dx = b.x > a.x ? 1 : (b.x < a.x ? -1 : 0);
        var dy = b.y > a.y ? 1 : (b.y < a.y ? -1 : 0);
        var x = a.x, y = a.y;
        markCell(state, cellOf(x), cellOf(y), id);
        // 軸平行移動のみをサポート。対角線の場合はX方向→Y方向のL字で分割する。
        if (dx !== 0 && dy !== 0) {
            markSegment(state, a, { x: b.x, y: a.y }, id);
            markSegment(state, { x: b.x, y: a.y }, b, id);
            return;
        }
        var guard = 0;
        while (cellOf(x) !== cellOf(b.x) || cellOf(y) !== cellOf(b.y)) {
            x += dx;
            y += dy;
            markCell(state, cellOf(x), cellOf(y), id);
            guard++;
            if (guard > 10000) {
                break;
            }
        }
    }
    // バイク本体の論理バウンディングボックス（3×9px）
    // 位置座標は後端（最後尾）基準: ボックス中心 = 座標 + 進行方向×6px
    function bikeBox(p) {
        if (p.state === 'spin' && p.spinCX != null) {
            // スピン中: 回転方向を長軸とした45度回転の外接矩形
            var e = (C.BIKE_LEN + C.BIKE_WID) / (2 * Math.SQRT2);
            var scx = p.x + p.spinCX * (C.BIKE_LEN / 2);
            var scy = p.y + p.spinCY * (C.BIKE_LEN / 2); // spin 状態では startSpin で spinCX/spinCY とも設定済み
            return { x1: scx - e, x2: scx + e, y1: scy - e, y2: scy + e };
        }
        // 基準座標 (p.x, p.y) は軌跡生成点 (= 軌跡の出力点 / 後端から1px後ろ) とする。
        // バイク形状: 3px幅 × 6px長。向きに応じて以下のオフセットでボックスを計算。
        //   - 前端 = 基準座標 + 進行方向×7px
        //   - 後端 = 基準座標 + 進行方向×1px
        //   - 左右 = 基準座標 ± 1px (横幅3px)
        //   (スクリーン座標系: Y増加方向が下)
        var x1, x2, y1, y2;
        if (p.dir === 0) { // 上向き: 前端=上(p.y-7), 後端=下(p.y-1)
            x1 = p.x - 1;
            x2 = p.x + 1;
            y1 = p.y - 7;
            y2 = p.y - 1;
        }
        else if (p.dir === 1) { // 右向き: 前端=右(p.x+7), 後端=左(p.x+1)
            x1 = p.x + 1;
            x2 = p.x + 7;
            y1 = p.y - 1;
            y2 = p.y + 1;
        }
        else if (p.dir === 2) { // 下向き: 前端=下(p.y+7), 後端=上(p.y+1)
            x1 = p.x - 1;
            x2 = p.x + 1;
            y1 = p.y + 1;
            y2 = p.y + 7;
        }
        else { // 左向き (p.dir === 3): 前端=左(p.x-7), 後端=右(p.x-1)
            x1 = p.x - 7;
            x2 = p.x - 1;
            y1 = p.y - 1;
            y2 = p.y + 1;
        }
        return { x1: x1, x2: x2, y1: y1, y2: y2 };
    }
    function boxOverlap(a, b) {
        return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
    }
    function boxCircle(box, cx, cy, r) {
        var nx = cx < box.x1 ? box.x1 : (cx > box.x2 ? box.x2 : cx);
        var ny = cy < box.y1 ? box.y1 : (cy > box.y2 ? box.y2 : cy);
        var dx = cx - nx, dy = cy - ny;
        return dx * dx + dy * dy <= r * r;
    }
    // 旋回フレームの後端ジャンプ: 新後端 = 古い後端(1gridスナップ済み) + 新進行方向×1px
    // 軌跡は後端から1px後ろに出力されるため、後端をほぼ固定して向きだけ変えても
    // 自分の古い軌跡セルを飲み込まない。
    // 直進中に蓄積しうる ±1px 以内のずれを、旋回時点で 1grid(3px) のセルセンターに
    // スナップしてリセットする。これにより turn path が grid 上の L 字に揃い、
    // 方向転換時のでこぼこ(斜めジャンプ)を防ぐ。
    function turnJump(pos, fromDir, toDir, playerId) {
        var sx = Math.round(pos.x / 3) * 3; // セルセンター(3pxの倍数)へスナップ
        var sy = Math.round(pos.y / 3) * 3;
        var b = C.DIRS[toDir];
        var result = { x: sx + b.x * 1, y: sy + b.y * 1 };
        // 3pxグリッドにスナップして軌跡と整合させる（描画位置のずれを防止）。
        // これにより turnJump 後の p.x/p.y は常に 3pxグリッド上となり、
        // render.js の bikeFrame で 0.5pxオフセットと組み合わせて四頂点が整数ピxelに整列する。
        // b.x/b.y は ±1 なので、3pxグリッド上から必ず隣のセルに移動し、
        // 「同じ場所で行ったり来たり」する無限ループは発生しない。
        result.x = Math.round(result.x / 3) * 3;
        result.y = Math.round(result.y / 3) * 3;
        if (C.DEBUG.enabled && C.DEBUG.TURN)
            C.dlog('TURN', '[TURNJUMP] p=' + playerId + ' pos=(' + pos.x + ',' + pos.y + ') snap=(' + sx + ',' + sy + ') fromDir=' + fromDir + ' toDir=' + toDir + ' DIRS[' + toDir + ']=(' + b.x + ',' + b.y + ') result=(' + result.x + ',' + result.y + ')');
        return result;
    }
    /* ---------------- ゲーム生成 ---------------- */
    // settings: { count, showPersonality, players:[{name,colorIdx,control,isHuman}] }
    function createGame(settings) {
        // 初期位置・初期方向: ①〜⑥から重複なしでランダム割り当て
        // 4人以下は①〜④（0〜3）、5〜6人は①〜⑥（0〜5）から重複なく選出
        var spawnCount = settings.count <= 4 ? 4 : settings.count;
        var pool = [];
        for (var i = 0; i < spawnCount; i++)
            pool.push(i);
        for (var i = pool.length - 1; i > 0; i--) {
            var j = Math.floor(LTS.rng.next() * (i + 1));
            var t = pool[i];
            pool[i] = pool[j];
            pool[j] = t;
        }
        var state = {
            phase: 'countdown', // countdown | playing | ended
            frame: 0,
            playFrame: 0, // 走行フレーム（カウントダウンを含まない。テールウィンドウ判定基準）
            cycle: 0, // 走行中のcycle番号。1〜CYCLE_MAX。ゲーム開始前は0。
            countFrame: 0,
            grid: new Uint8Array(SIZE),
            trailSeq: new Uint16Array(SIZE), // セル出力フレーム（テールウィンドウ判定用）
            players: [],
            settings: settings,
            ended: false,
            winner: null, // 勝者プレイヤー or null（引き分け）
            resultShown: false,
            events: []
        };
        for (var k = 0; k < settings.count; k++) {
            var ps = settings.players[k];
            var sp = C.SPAWNS[pool[k]];
            var p = {
                id: k,
                name: ps.name,
                colorIdx: ps.colorIdx,
                color: C.NEON[ps.colorIdx],
                isHuman: !!ps.isHuman,
                control: ps.control,
                x: sp.x * 3, // cell座標からpx座標へ変換 (1cell=3px)
                y: sp.y * 3, // cell座標からpx座標へ変換 (1cell=3px)
                dir: sp.dir,
                pendingDir: -1, // 保留中の旋回方向。-1=なし。
                state: 'ride',
                // 経路の起点はスパーン時の軌跡出力点（基準座標）→px座標系
                path: [{ x: sp.x * 3, y: sp.y * 3 }],
                turnDir: null, turnCorner: null,
                spinCX: null, spinCY: null, spinMoved: 0, spinDist: 0, spinCells: null,
                expl: null,
                fadeT: -1, cellsCleared: false,
                prevDir: sp.dir, // 180度反転禁止のための前方向記録
                nextTurnFrame: 0,
                nextFreeRideFrame: -1, // 自由走行の次回発火フレーム（-1=未設定。ai.js の初回評価で乱数設定する）
                lastEmergencyFrame: 0,
                lastEvalFrame: 0, lastEvalStraightSafe: -1, lastEvalTurnSafe: -1,
                lastDecisionDir: -1, lastDecisionFrame: -1,
                // 螺旋防止用の旋回履歴: 直前の旋回符号(+1=右/-1=左)と連続同方向旋回数
                turnSign: 0, turnRun: 0,
                aiTarget: null,
                personality: null, kimagureSub: null, kimagureAt: 0
            };
            // 5.3 個性システム: CPUは開始時に各25%で抽選（前回結果は引き継がない）
            if (!ps.isHuman) {
                // LTS.ai が存在しない場合のフォールバック（スクリプト読み込み順やキャッシュ不整合時の保険）
                if (typeof LTS.ai === 'undefined') {
                    var r = LTS.rng.next();
                    if (r < 0.25)
                        p.personality = '標準型';
                    else if (r < 0.50)
                        p.personality = '執拗型';
                    else if (r < 0.75)
                        p.personality = '逃避型';
                    else
                        p.personality = 'きまぐれ型';
                    p.kimagureSub = null;
                    p.kimagureAt = 0;
                }
                else {
                    p.personality = LTS.ai.rollPersonality();
                    p.kimagureSub = p.personality === 'きまぐれ型' ? LTS.ai.rollKimagureSub() : null;
                    p.kimagureAt = 0;
                }
            }
            // 軌跡出力点セル（＝後端から1px後ろ）を記録（描画パスと同期）
            markCell(state, cellOf(p.x), cellOf(p.y), p.id); // 基準座標（軌跡生成点）セルを記録
            state.players.push(p);
        }
        return state;
    }
    /* ---------------- カウントダウン ----------------
     * 「３」→「２」→「１」→「ＧＯ！」を1秒ごとに表示。
     * カウントダウン中も描画対象（自機・方向ベクトル）は維持される。
     * GO! の表示と同時に走行開始。カウント音: 3/2/1=C4, GO!=C5。 */
    function updateCountdown(state) {
        var cf = state.countFrame;
        if (cf > 0 && cf % C.COUNT_STEP === 0 && cf < C.COUNT_STEPS * C.COUNT_STEP) {
            emit(state, { type: 'beep', isGo: cf >= C.COUNT_START_PLAY });
        }
        else if (cf === 0) {
            emit(state, { type: 'beep', isGo: false });
        }
        if (cf === C.COUNT_START_PLAY) {
            state.phase = 'playing';
            // 走行音ループを開始
            state.players.forEach(function (p) { emit(state, { type: 'engineStart', id: p.id }); });
        }
        state.countFrame++;
    }
    /* ---------------- 入力適用（人間 / CPU） ---------------- */
    function applyInputs(state, commands) {
        for (var i = 0; i < state.players.length; i++) {
            var p = state.players[i];
            if (p.state !== 'ride')
                continue; // 衝突時は即操作不能（Input Lock）
            var targetDir = commands[p.id];
            if (targetDir < 0 || targetDir === p.dir)
                continue;
            // 180度反転（逆走自爆）は絶対入力禁止
            if (targetDir === (p.dir + 2) % 4)
                continue;
            // 屈曲点の記憶タイミング: 旋回した瞬間のバイク中心位置
            //（＝位置座標＋旋回前の進行方向×6px）を保持し、
            // その1フレーム分の移動が完了した直後に屈曲点として記録する
            var od = C.DIRS[p.dir];
            if (C.DEBUG.enabled && C.DEBUG.TURN)
                C.dlog('TURN', '[APPLY_INPUT] p=' + p.id + ' turnDir change: ' + p.dir + ' -> ' + targetDir + ' at pos=(' + p.x + ',' + p.y + ')');
            p.turnDir = targetDir;
            emit(state, { type: 'turn', id: p.id, fromDir: p.dir, toDir: targetDir });
            p.turnCorner = {
                // 基準座標（軌跡出力点）を屈曲点とする
                x: p.x,
                y: p.y
            };
            // 旋回履歴（螺旋防止用）: 直前の旋回符号と連続同方向旋回回数を記録する。
            //   符号: +1 = 右旋回 / -1 = 左旋回
            //   連続回数は「直進しても維持」され、反対方向へ旋回した時点で 1 に戻る。
            //   これにより「既に而同方向へ2回以上旋回済み」状態と「まだ1回」を区別できる。
            var rot = (targetDir - p.dir + 4) % 4;
            var sgn = (rot === 1) ? 1 : ((rot === 3) ? -1 : 0);
            if (sgn !== 0) {
                if (sgn === p.turnSign)
                    p.turnRun++;
                else {
                    p.turnSign = sgn;
                    p.turnRun = 1;
                }
            }
        }
    }
    /* ---------------- 移動・軌跡生成 ---------------- */
    function moveRiders(state) {
        for (var i = 0; i < state.players.length; i++) {
            var p = state.players[i];
            if (p.state === 'ride') {
                var nd = (p.turnDir != null) ? p.turnDir : p.dir;
                var d = C.DIRS[nd];
                if (p.turnDir != null) {
                    // 旋回時: バイク位置を更新（turnJumpでコーナー位置へジャンプ）
                    var oldDir = p.dir;
                    if (C.DEBUG.enabled && C.DEBUG.TURN)
                        C.dlog('TURN', '[TURN_FRAME] p=' + p.id + ' BEFORE turnJump pos=(' + p.x + ',' + p.y + ') oldDir=' + oldDir + ' newDir=' + p.turnDir + ' nd=' + nd);
                    // --- 追加: 旋回直前の「現在セル」を軌跡に補完（でこぼこ防止） ---
                    // 直進中にセル境界を超えていたのに、そのフレームが旋回になった場合、
                    // 直進ブランチの path.push がスキップされ、前回軌跡点と旋回後点の間に
                    // 「角のセル」が抜ける。その結果、(59,4)->(58,3) のように両軸が変わる
                    // 斜めセグメント（でこぼこ）が生成される。それを防ぐため、現在のセルが
                    // 前回軌跡点と異なる場合は先に角セルを記録し、グリッドの穴も塞ぐ。
                    var lastPath = p.path[p.path.length - 1];
                    var curCellX = cellOf(p.x), curCellY = cellOf(p.y);
                    if (cellOf(lastPath.x) !== curCellX || cellOf(lastPath.y) !== curCellY) {
                        markCell(state, curCellX, curCellY, p.id);
                        p.path.push({ x: curCellX * 3, y: curCellY * 3 });
                        if (C.DEBUG.enabled && C.DEBUG.TRAIL)
                            C.dlog('TRAIL', '[TRAIL] p=' + p.id + ' turn-corner path.push (' + (curCellX * 3) + ',' + (curCellY * 3) + ') dir=' + nd + ' cell=(' + curCellX + ',' + curCellY + ')');
                    }
                    var nj = turnJump(p, p.dir, nd, p.id);
                    p.x = nj.x;
                    p.y = nj.y;
                    // ターン後の新セルを軌跡として記録（直進時と同様に grid/trailSeq を更新）。
                    // これにより Uターンで同じセルに戻ってきたときに正しく衝突判定される。
                    markCell(state, cellOf(p.x), cellOf(p.y), p.id);
                    if (C.DEBUG.enabled && C.DEBUG.TURN)
                        C.dlog('TURN', '[TURN_FRAME] p=' + p.id + ' AFTER turnJump pos=(' + p.x + ',' + p.y + ') oldDir=' + oldDir + ' newDir=' + p.turnDir);
                    // 方向を更新（次のフレームの直進処理で正しい方向で移動・軌跡生成されるようにする）
                    p.prevDir = p.dir;
                    p.dir = p.turnDir;
                    p.turnDir = null;
                    p.turnCorner = null;
                    var lastPath = p.path[p.path.length - 1];
                    var trailX = p.x, trailY = p.y;
                    if (cellOf(lastPath.x) !== cellOf(trailX) || cellOf(lastPath.y) !== cellOf(trailY)) {
                        p.path.push({ x: cellOf(trailX) * 3, y: cellOf(trailY) * 3 });
                        if (C.DEBUG.enabled && C.DEBUG.TRAIL)
                            C.dlog('TRAIL', '[TRAIL] p=' + p.id + ' turn path.push (' + (cellOf(trailX) * 3) + ',' + (cellOf(trailY) * 3) + ') dir=' + nd + ' cell=(' + cellOf(trailX) + ',' + cellOf(trailY) + ')');
                    }
                }
                else {
                    // 軌跡を移動前の位置で記録（バイク本体は移動後の位置に配置）。
                    // これにより、移動後、bikeBoxとtrailセルが同じセルに含まれるのを防止する。
                    var trailX = p.x, trailY = p.y;
                    p.x += d.x;
                    p.y += d.y;
                    markCell(state, cellOf(trailX), cellOf(trailY), p.id);
                    // path に軌跡出力点を記録（セルが変わった場合のみ、重複を防止）。
                    // render.js の collectItems で cellOf() 適用後のセルを基に addSeg するため、
                    // path はピクセル座標で保存し、セル境界を超えた時に新しい点を追加する。
                    var lastPath = p.path[p.path.length - 1];
                    if (cellOf(lastPath.x) !== cellOf(trailX) || cellOf(lastPath.y) !== cellOf(trailY)) {
                        p.path.push({ x: cellOf(trailX) * 3, y: cellOf(trailY) * 3 });
                        if (C.DEBUG.enabled && C.DEBUG.TRAIL)
                            C.dlog('TRAIL', '[TRAIL] p=' + p.id + ' straight path.push (' + (cellOf(trailX) * 3) + ',' + (cellOf(trailY) * 3) + ') dir=' + nd + ' cell=(' + cellOf(trailX) + ',' + cellOf(trailY) + ')');
                    }
                }
            }
            if (p.state === 'spin') {
                advanceSpin(state, p);
            }
        }
    }
    /* ---------------- スピン処理（衝突時） ----------------
     * ランダムな8方向（45度刻み）のいずれかに9〜21pxスピン移動。
     * スピン中のみ斜めの移動経路に沿って斜めの軌跡を描画する。 */
    function startSpin(state, p) {
        if (p.state !== 'ride')
            return;
        p.state = 'spin';
        // スピン開始点がアリーナ範囲外にならないようクランプ（起動直後に -1 などが混入するのを防止）
        var spinX = p.x - C.DIRS[p.dir].x * 1;
        var spinY = p.y - C.DIRS[p.dir].y * 1;
        if (spinX < 0)
            spinX = 0;
        if (spinX >= C.ARENA_PX)
            spinX = C.ARENA_PX - 1;
        if (spinY < 0)
            spinY = 0;
        if (spinY >= C.ARENA_PX)
            spinY = C.ARENA_PX - 1;
        p.path.push({ x: spinX, y: spinY }); // 軌跡出力点を確定（以降は斜めの軌跡）
        p.turnDir = null;
        p.turnCorner = null;
        var ang = Math.floor(LTS.rng.next() * 8) * (Math.PI / 4);
        p.spinCX = Math.cos(ang);
        p.spinCY = Math.sin(ang);
        p.spinMoved = 0;
        p.spinDist = C.SPIN_MIN + LTS.rng.next() * (C.SPIN_MAX - C.SPIN_MIN); // 一様乱数9〜21px
        p.spinCells = [];
        p.spinStartFrame = state.frame;
        p.spinSoundCount = 0; // スピン音の繰り返しカウンタ
        emit(state, { type: 'spin' });
        emit(state, { type: 'engineStop', id: p.id });
    }
    function advanceSpin(state, p) {
        // 軌跡出力点＝後端から1px後ろ（startSpin の p.path.push と同一基準）
        var px = p.x - C.DIRS[p.dir].x * 1, py = p.y - C.DIRS[p.dir].y * 1;
        p.x += p.spinCX * C.SPIN_SPEED; // spin 状態では startSpin で設定済み
        p.y += p.spinCY * C.SPIN_SPEED; // 同上
        p.spinMoved += C.SPIN_SPEED;
        // 衝突点から新しい位置まで Bresenham 線分で斜め軌跡をラスタライズ（縦横方向の不要セルを出さない）
        // また p.path にも軌跡セルを記録して render.js の collectItems で正しく描画されるようにする
        var x0 = cellOf(px), y0 = cellOf(py);
        var x1 = cellOf(p.x - C.DIRS[p.dir].x * 1), y1 = cellOf(p.y - C.DIRS[p.dir].y * 1);
        var dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
        var sx = x0 < x1 ? 1 : -1;
        var sy = y0 < y1 ? 1 : -1;
        var err = dx - dy;
        var cx = x0, cy = y0;
        while (true) {
            var idx = cellIdx(cx, cy);
            if (cx >= 0 && cx < ARENA_CELL && cy >= 0 && cy < ARENA_CELL) {
                if (state.grid[idx] === 0)
                    state.grid[idx] = p.id + 1;
                if (p.spinCells.indexOf(idx) < 0)
                    p.spinCells.push(idx); // spin 状態では startSpin で初期化済み
                // p.path にも軌跡セルを記録（render.js の collectItems で軌跡描画に使用するため）
                // ピクセル座標で保存（render.js で cellOf() 適用済みのため）
                var lastPath = p.path[p.path.length - 1];
                if (cellOf(lastPath.x) !== cx || cellOf(lastPath.y) !== cy) {
                    p.path.push({ x: cx * 3, y: cy * 3 });
                }
            }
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
        // スピン中は毎フレームスピン音を再生する（繰り返し感を出す）
        p.spinSoundCount++; // spin 状態では startSpin で設定済み
        if (p.spinSoundCount % 1 === 0) {
            emit(state, { type: 'spin' });
        }
        if (p.spinMoved >= p.spinDist)
            startExplosion(state, p); // スピン移動完了後、爆発へ
    }
    /* ---------------- 爆発処理 ----------------
     * 半径1pxからランダム最大(15〜30px)へ毎サイクル1px拡大 → 1px縮小 → 消滅。
     * 爆発に巻き込まれた場合はスピン処理をスキップし、その場で直接爆発。 */
    /* ---------------- 衝突診断ログ ----------------
     * 検証ツール（tools/simulate.js 等）が衝突原因を正確に把握できるよう、
     * スピン開始時に原因を記録する。ゲームロジックには影響しない。 */
    function logCrash(state, p, cause, hitIdx) {
        if (!state.crashLog)
            state.crashLog = [];
        var hitAge = (hitIdx != null && hitIdx >= 0)
            ? ((state.playFrame - state.trailSeq[hitIdx]) & 0xFFFF) : -1;
        state.crashLog.push({
            frame: state.frame, playFrame: state.playFrame,
            id: p.id, cause: cause, hitIdx: (hitIdx == null ? -1 : hitIdx), hitAge: hitAge,
            x: p.x, y: p.y, dir: p.dir,
            path: p.path.map(function (q) { return { x: q.x, y: q.y }; })
        });
    }
    function startExplosion(state, p) {
        if (p.state === 'explode' || p.state === 'fade' || p.state === 'gone')
            return;
        p.state = 'explode';
        p.expl = {
            x: p.x, y: p.y, r: 1,
            max: C.BOOM_MIN + Math.floor(LTS.rng.next() * (C.BOOM_MAX - C.BOOM_MIN + 1)),
            growing: true
        };
        p.turnDir = null;
        emit(state, { type: 'explosion' });
        emit(state, { type: 'engineStop', id: p.id });
    }
    function updateExplosions(state) {
        for (var i = 0; i < state.players.length; i++) {
            var p = state.players[i];
            if (p.state !== 'explode')
                continue;
            var e = p.expl;
            if (e.growing) {
                e.r += 1;
                if (e.r >= e.max)
                    e.growing = false;
            }
            else {
                e.r -= 1;
                if (e.r <= 1) {
                    // 爆発終了（消滅）→ 軌跡のフェードアウト開始（1秒間＝30サイクル）
                    p.state = 'fade';
                    p.fadeT = 0;
                    p.expl = null;
                }
            }
        }
        // 誘発判定: 生存プレイヤーのバイク本体が爆発円の範囲内に入ったら直ちに爆発
        //（軌跡（壁）が爆発円に触れた場合は影響なし）
        for (var a = 0; a < state.players.length; a++) {
            var ep = state.players[a];
            if (ep.state !== 'explode')
                continue;
            for (var b = 0; b < state.players.length; b++) {
                var q = state.players[b];
                if (q.state !== 'ride' && q.state !== 'spin')
                    continue;
                if (boxCircle(bikeBox(q), ep.expl.x, ep.expl.y, ep.expl.r)) {
                    startExplosion(state, q); // スピンをスキップしてその場で直接爆発
                    logCrash(state, q, 'explosion:' + ep.id);
                }
            }
        }
    }
    /* ---------------- 衝突判定 ----------------
     * 対象: アリーナ外壁 / 他プレイヤー・自分の軌跡の壁 / 他プレイヤーのバイク本体 */
    function checkCollisions(state) {
        var i, j, p, q;
        for (i = 0; i < state.players.length; i++) {
            p = state.players[i];
            if (p.state !== 'ride')
                continue;
            var box = bikeBox(p);
            // (1) アリーナ外壁
            if (box.x1 <= 0 || box.x2 >= ARENA_PX || box.y1 <= 0 || box.y2 >= ARENA_PX) {
                var wallSide = (box.x1 <= 0 ? 'left' : '') + (box.x2 >= ARENA_PX ? 'right' : '') + (box.y1 <= 0 ? 'top' : '') + (box.y2 >= ARENA_PX ? 'bottom' : '');
                startSpin(state, p);
                logCrash(state, p, 'wall');
                continue;
            }
            // (2) 軌跡の壁（自分 or 他人）
            //   自機の軌跡は本体ボックス全面で判定し、テールウィンドウ（出力から12サイクル
            //   以内＝車体長分の直近セル）のみを衝突対象から除外する。これにより自機本体と
            //   軌跡の直ちな重複で自爆せず、側面・後部を含む除外範囲外の接触はすべて衝突する。
            var cx1 = cellOf(box.x1), cx2 = cellOf(box.x2);
            var cy1 = cellOf(box.y1), cy2 = cellOf(box.y2);
            var hitWall = false, hitOwner = 0, hitIdx = -1;
            for (var cy = cy1; cy <= cy2 && !hitWall; cy++) {
                for (var cx = cx1; cx <= cx2; cx++) {
                    var idx = cellIdx(cx, cy);
                    var owner = state.grid[idx];
                    if (owner === 0)
                        continue;
                    if (owner === p.id + 1) {
                        // テールウィンドウ: 軌跡出力直後の1フレーム（今フレーム出力したセル）のみを衝突対象から除外。
                        // これにより移動直後の自機軌跡セルとの重複による自爆を防ぎつつ、1フレーム以上経過した自機軌跡（Uターン等で踏む古い軌跡）はすべて衝突する。
                        var age = (state.playFrame - state.trailSeq[idx]) & 0xFFFF;
                        if (age <= 0)
                            continue;
                    }
                    hitOwner = owner;
                    hitIdx = idx;
                    hitWall = true;
                    break;
                }
            }
            if (hitWall) {
                startSpin(state, p);
                logCrash(state, p, hitOwner === p.id + 1 ? 'self-trail' : 'other-trail', hitIdx);
                continue;
            }
        }
        // (3) 他プレイヤーのバイク本体との重複（双方が走行中なら双方が衝突）
        for (i = 0; i < state.players.length; i++) {
            p = state.players[i];
            if (p.state !== 'ride' && p.state !== 'spin')
                continue;
            for (j = i + 1; j < state.players.length; j++) {
                q = state.players[j];
                if (q.state !== 'ride' && q.state !== 'spin')
                    continue;
                if (p.state === 'spin' && q.state === 'spin')
                    continue;
                if (boxOverlap(bikeBox(p), bikeBox(q))) {
                    var pBox = bikeBox(p), qBox = bikeBox(q);
                    if (p.state === 'ride') {
                        startSpin(state, p);
                        logCrash(state, p, 'other-bike:' + q.id);
                    }
                    if (q.state === 'ride') {
                        startSpin(state, q);
                        logCrash(state, q, 'other-bike:' + p.id);
                    }
                }
            }
        }
    }
    /* ---------------- 軌跡の消滅（脱落後処理） ----------------
     * 爆発終了の瞬間から1秒間（30サイクル）で Alpha 1.0 → 0.0。
     * Alpha ≦ 0.5 に達した瞬間に当たり判定を抹消。 */
    function clearTrail(state, p) {
        for (var i = 0; i < state.grid.length; i++) {
            if (state.grid[i] === p.id + 1)
                state.grid[i] = 0;
        }
    }
    function updateFade(state) {
        for (var i = 0; i < state.players.length; i++) {
            var p = state.players[i];
            if (p.state !== 'fade')
                continue;
            p.fadeT++;
            var alpha = 1 - p.fadeT / C.FADE_CYCLES;
            if (!p.cellsCleared && alpha <= C.FADE_COLLISION_ALPHA) {
                clearTrail(state, p);
                p.cellsCleared = true;
            }
            if (p.fadeT >= C.FADE_CYCLES)
                p.state = 'gone';
        }
    }
    // 軌跡の描画アルファ（フェードアウト中は1.0→0.0）
    function trailAlpha(p) {
        if (p.fadeT < 0)
            return 1;
        return Math.max(0, 1 - p.fadeT / C.FADE_CYCLES);
    }
    /* ---------------- 勝利条件 ---------------- */
    function endGame(state, winner) {
        state.ended = true;
        state.winner = winner;
        state.phase = 'ended';
        emit(state, { type: 'stopAll' }); // 勝者確定時に全走行音・効果音を停止
    }
    function checkEnd(state) {
        if (state.ended)
            return;
        var alive = [];
        for (var i = 0; i < state.players.length; i++) {
            var s = state.players[i].state;
            if (s === 'ride' || s === 'spin' || s === 'explode')
                alive.push(state.players[i]);
        }
        if (alive.length === 0) {
            endGame(state, null); // 全員が同時に爆発・脱落 → 引き分け（DRAW）
        }
        else if (alive.length === 1 && alive[0].state === 'ride') {
            endGame(state, alive[0]); // 最後まで生存した1人が勝利
        }
    }
    /* ---------------- フレーム開始判定 ---------------- */
    // このフレームでロジックを進めるべきかを返す。ended / 非playing は false。
    // 本当の更新（applyInputs → moveRiders → … → checkEnd）は advance() で行う。
    function beginFrame(state) {
        if (state.ended)
            return false;
        state.frame++;
        if (state.phase === 'countdown') {
            updateCountdown(state);
            return false;
        }
        if (state.phase !== 'playing')
            return false;
        state.playFrame++; // テールウィンドウ判定基準（走行フレーム）
        // CYCLE_FRAMES ごとに cycle を +1（1〜CYCLE_MAX で循環）
        if ((state.playFrame - 1) % C.CYCLE_FRAMES === 0) {
            state.cycle = (state.cycle >= C.CYCLE_MAX) ? 1 : state.cycle + 1;
        }
        // GO! 表示中のカウントダウン表示継続（1秒）
        if (state.countFrame < C.COUNT_STEPS * C.COUNT_STEP)
            state.countFrame++;
        return true;
    }
    /* ---------------- フレーム進行 ---------------- */
    function advance(state, commands) {
        applyInputs(state, commands); // 人間入力 / CPU思考
        moveRiders(state); // 自動走行・軌跡生成
        checkCollisions(state); // 衝突 → スピン
        updateExplosions(state); // 爆発拡大縮小・誘発判定
        updateFade(state); // 軌跡フェードアウト
        checkEnd(state); // 勝敗決定
    }
    /* ---------------- メイン更新（1サイクル = 1/30秒） ----------------
     * 互換用: commands 未指定なら全員 -1（直進維持/操作なし）として advance する。 */
    function step(state, commands) {
        if (!beginFrame(state))
            return;
        if (commands === undefined) {
            commands = [];
            for (var i = 0; i < state.players.length; i++)
                commands.push(-1);
        }
        advance(state, commands);
    }
    return {
        createGame: createGame,
        step: step,
        beginFrame: beginFrame,
        advance: advance,
        bikeBox: bikeBox,
        trailAlpha: trailAlpha,
        cellIdx: cellIdx,
        cellOf: cellOf
    };
})();
//# sourceMappingURL=game.js.map