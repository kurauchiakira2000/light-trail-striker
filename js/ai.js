"use strict";
/* ============================================================
 * ai.js - CPU（コンピュータ）アルゴリズム
 *  5.1 衝突を可能な限り回避。180度反転（逆走自爆）は絶対入力禁止。
 *      逃げ場がない場合は現在の進行方向を維持。
 *  5.2 ターゲット認識（半径20px）/ Boxing / 広域走行（Flood Fill）
 *  5.3 個性システム（標準型・執拗型・逃避型・きまぐれ型 各25%）
 * ============================================================ */
window.Tron = window.Tron || {};
Tron.ai = (function () {
    'use strict';
    var C = Tron.config;
    var ARENA_CELL = C.ARENA; // グリッドサイズ（70 cell）
    var ARENA_PX = ARENA_CELL * 3; // アリーナの物理サイズ（210 px）
    // 判定分岐の統計（検証用）
    var STAT = { turn: 0, emerg: 0, hold: 0, margin: 0, seedBlocked: 0, spiralBlock: 0 };
    /* ---------------- 個性の抽選 ---------------- */
    // ゲームスタート時 / リトライ時に各CPU独立の一様乱数で25%同確率抽選（重複可・前回不引き継）
    function rollPersonality() {
        var r = Math.random();
        if (r < 0.25)
            return '標準型';
        if (r < 0.50)
            return '執拗型';
        if (r < 0.75)
            return '逃避型';
        return 'きまぐれ型';
    }
    // きまぐれ型: 10秒ごとに 標準/執拗/逃避 から等確率で再抽選
    function rollKimagureSub() {
        var r = Math.random();
        if (r < 1 / 3)
            return '標準型';
        if (r < 2 / 3)
            return '執拗型';
        return '逃避型';
    }
    // 表示用の現在の個性文字列
    function personalityLabel(p) {
        if (p.personality === 'きまぐれ型')
            return 'きまぐれ型(' + p.kimagureSub + ')';
        return p.personality; // personality は startSpin/decide で必ず設定済み
    }
    /* ---------------- ユーティリティ ---------------- */
    function cellIdx(x, y) { return y * ARENA_CELL + x; }
    function cellOf(v) { return Math.floor(v / 3 + 0.5); } // ピクセル→セルインデックス（1cell=3px）
    // 基準座標 (pos.x, pos.y) は軌跡生成点 (= 軌跡の出力点 / 後端から1px後ろ) とする。
    // バイク形状: 3px幅 × 6px長。向きに応じて以下のオフセットでボックスを計算。
    //   - 前端 = 基準座標 + 進行方向×7px
    //   - 後端 = 基準座標 + 進行方向×1px
    //   - 左右 = 基準座標 ± 1px (横幅3px)
    function bikeBox(pos, dir) {
        var x1, x2, y1, y2;
        if (dir === 0) { // 上向き: 前端=上(pos.y-7), 後端=下(pos.y-1)
            x1 = pos.x - 1;
            x2 = pos.x + 1;
            y1 = pos.y - 7;
            y2 = pos.y - 1;
        }
        else if (dir === 1) { // 右向き: 前端=右(pos.x+7), 後端=左(pos.x+1)
            x1 = pos.x + 1;
            x2 = pos.x + 7;
            y1 = pos.y - 1;
            y2 = pos.y + 1;
        }
        else if (dir === 2) { // 下向き: 前端=下(pos.y+7), 後端=上(pos.y+1)
            x1 = pos.x - 1;
            x2 = pos.x + 1;
            y1 = pos.y + 1;
            y2 = pos.y + 7;
        }
        else { // 左向き (dir === 3): 前端=左(pos.x-7), 後端=右(pos.x-1)
            x1 = pos.x - 7;
            x2 = pos.x - 1;
            y1 = pos.y - 1;
            y2 = pos.y + 1;
        }
        return { x1: x1, x2: x2, y1: y1, y2: y2 };
    }
    // pos から dir に1px進んだ位置（直進）
    function step(pos, dir) {
        var d = C.DIRS[dir];
        return { x: pos.x + d.x, y: pos.y + d.y };
    }
    // 旋回フレームの新しい基準座標: 新進行方向に1px移動した位置
    // 基準座標(軌跡生成点)から新しい進行方向に1px進んだ点が新しい基準座標となる
    // 直進中に蓄積しうる ±1px 以内のずれを、旋回時点で 1grid(3px) のセルセンターに
    // スナップしてリセットする（game.js turnJump と同一計算）。
    function turnStep(pos, fromDir, toDir) {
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
    // 指定位置のバイクが衝突するか（外壁 + 軌跡グリッド）。
    // 自機の軌跡は実ゲームと同一のルール: 本体ボックス全面で判定し、テールウィンドウ
    //（出力セル＝経路距離0＝現在の後端セルのみ）を衝突対象から除外する。
    // frameOffset: 先読みステップ数（未来時点ではセルの経路年齢が同数だけ進むため加算）。
    // strictSelf: true の場合、自機軌跡を「テールウィンドウ例外なし」で障害物扱いする
    //              （＝AIが自機の軌跡に looping して自滅するのを防ぐ）。
    //              ゲーム本体の判定には strictSelf を渡さない（描画・判定の同一性を保つ）。
    function hits(pos, dir, self, state, frameOffset, strictSelf) {
        var b = bikeBox(pos, dir);
        if (b.x1 <= 0 || b.x2 >= ARENA_PX || b.y1 <= 0 || b.y2 >= ARENA_PX)
            return true;
        var cx1 = cellOf(b.x1), cx2 = cellOf(b.x2);
        var cy1 = cellOf(b.y1), cy2 = cellOf(b.y2);
        var hitWall = false;
        for (var cy = cy1; cy <= cy2 && !hitWall; cy++) {
            if (cy < 0 || cy >= ARENA_CELL)
                return true;
            for (var cx = cx1; cx <= cx2; cx++) {
                if (cx < 0 || cx >= ARENA_CELL)
                    return true;
                var idx = cellIdx(cx, cy);
                var owner = state.grid[idx];
                if (owner === 0)
                    continue;
                if (self && owner === self.id + 1) {
                    // 軌跡は本体から1px後ろに出力されるため本体と重ならず、
                    // strictSelf が false のときは自機軌跡を衝突対象外とする（テールウィンドウ不要）。
                    if (!strictSelf)
                        continue;
                    // 【ジグザグ対策A】自機が現在いる出力セル（＝直進で毎フレーム再出力され age=0 になるセル）は
                    //   ゲーム本体のテールウィンドウ（age<=0 は非衝突）では衝突しない。
                    //   旋回直後は屈曲点セルがこのセルに当たり、新しい向きの箱の後端が重なるため、
                    //   そのまま衝突扱いにすると「直進が即死」と誤判定して逆回転を誘発する。
                    if (self && cx === cellOf(self.x) && cy === cellOf(self.y))
                        continue;
                }
                hitWall = true;
                break;
            }
        }
        if (hitWall)
            return true;
        // 他プレイヤーのバイク本体との衝突チェック（5.2: 衝突を可能な限り回避）。
        // frameOffset が 0 以外の場合、他機の未来位置（直線外描：現在方向に1px/フレーム移動と仮定）
        // との衝突も検出する。これにより safeSteps() の先読みで他機との接触を未然に防ぐ。
        for (var k = 0; k < state.players.length; k++) {
            var q = state.players[k];
            if (q === self)
                continue;
            if (q.state !== 'ride' && q.state !== 'spin')
                continue;
            var fo = frameOffset || 0;
            var qx = q.x + C.DIRS[q.dir].x * fo;
            var qy = q.y + C.DIRS[q.dir].y * fo;
            var qb = bikeBox({ x: qx, y: qy }, q.dir);
            // ボックス重なり判定（game.js と同等）
            if (b.x1 < qb.x2 && b.x2 > qb.x1 && b.y1 < qb.y2 && b.y2 > qb.y1)
                return true;
        }
        return false;
    }
    // 他プレイヤーとの近接ペナルティ（0 = ペナルティなし、正の値 = 安全ステップを減らすステップ数）
    // 他プレイヤーのバイク本体が近すぎると、すれ違い衝突のリスクが高まるため、
    // 安全ステップ数を過大評価しないようペナルティを課す。
    function nearOpponentPenalty(pos, self, state) {
        var minDist = Infinity;
        for (var k = 0; k < state.players.length; k++) {
            var q = state.players[k];
            if (q === self)
                continue;
            if (q.state !== 'ride' && q.state !== 'spin')
                continue;
            var qb = bikeBox({ x: q.x, y: q.y }, q.dir);
            var cx1 = (qb.x1 + qb.x2) / 2, cy1 = (qb.y1 + qb.y2) / 2;
            var cx2 = pos.x, cy2 = pos.y; // pos は後端基準なので、ボックス中心に近似
            var d = Math.sqrt((cx1 - cx2) * (cx1 - cx2) + (cy1 - cy2) * (cy1 - cy2));
            if (d < minDist)
                minDist = d;
        }
        if (minDist === Infinity)
            return 0;
        var threshold = 15; // 15px 以内でペナルティ発動
        if (minDist < threshold) {
            return Math.min(5, Math.floor(threshold - minDist)); // 最大 5 ステップ減らす
        }
        return 0;
    }
    // 袋路検出: 指定位置からの3方向（直進・左折・右折）すべてが衝突するかチェック
    // 3方向すべて衝突する場合、その位置は袋路（デッドエンド）とみなす。
    function isDeadEnd(pos, dir, self, state, frameOffset) {
        var cands = [dir, (dir + 3) % 4, (dir + 1) % 4];
        for (var c = 0; c < cands.length; c++) {
            var cd = cands[c];
            var np = cd === dir ? step(pos, cd) : turnStep(pos, dir, cd);
            if (!hits(np, cd, self, state, frameOffset, true)) {
                return false; // 1つでも安全な方向があれば袋路ではない
            }
        }
        return true; // 3方向すべて衝突＝袋路
    }
    // 前方袋路検出: 指定位置から前方（直進方向）に maxAhead ステップ以内に
    // 袋路（3方向すべて衝突する位置）があるかチェックする。
    // 袋路の入り口では前方が安全なので isDeadEnd だけでは検出できず、
    // 袋路に入り込んでから検出するでは手遅れになるため、
    // 袋路の手前で打ち切るために使用する。
    function isAheadDeadEnd(pos, dir, self, state, frameOffset, maxAhead) {
        var checkPos = { x: pos.x, y: pos.y };
        for (var j = 1; j <= maxAhead; j++) {
            checkPos = step(checkPos, dir);
            if (hits(checkPos, dir, self, state, frameOffset + j, true)) {
                return false; // その前に壁に衝突するので袋路ではない
            }
            if (isDeadEnd(checkPos, dir, self, state, frameOffset + j)) {
                return true; // 前方に袋路がある
            }
        }
        return false;
    }
    // 進める安全なステップ数（0 = 直後衝突）。逆方向は呼び出し側で除外する。
    // checkStart: true の場合、開始位置そのもの（旋回後のジャンプ位置等）の
    //  当たり判定も行い、そこが既に塞がっていれば 0 を返す。
    // limit: 先読み上限。AI_LOOKAHEAD(24)では「24以上安全」が飽和して
    //   自機軌跡の袋路（デッドエンド）を見抜けないため、
    //   詳細評価では AI_SAFE_LOOKAHEAD(48) まで先読みする。
    // strictSelf: true で自機軌跡も衝突対象とする（shallow でも古い軌跡への突入を防ぐ）。
    function safeSteps(fromPos, dir, self, state, checkStart, limit) {
        var lim = limit || C.AI_LOOKAHEAD;
        var pos = fromPos;
        // 3pxステップ（セル境界）でのみ当たり判定を行う（ゲーム側と同じ仕組み）。
        // 1px移動は描画用で、判定は3の倍数座標でのみ行う。
        var prevCellX = cellOf(fromPos.x), prevCellY = cellOf(fromPos.y);
        if (checkStart && hits(pos, dir, self, state, 0, false))
            return 0;
        for (var i = 1; i <= lim; i++) {
            pos = step(pos, dir);
            // セルが変わった時（3pxステップ）のみ判定
            // 【修正】参照点が同じセルに留まってもバイクボックス（3×6px）は隣接セルに
            // はみ出すため、毎ステップで判定を行う。セル変化スキップすると、
            // 旋回直後にバイクボックスが自機軌跡に重なる衝突を見落とす（P=2自滅の原因）。
            var cx = cellOf(pos.x), cy = cellOf(pos.y);
            prevCellX = cx;
            prevCellY = cy;
            if (hits(pos, dir, self, state, i, true))
                return i - 1;
            // 袋路検出: 3方向すべて衝突する位置に到達したら、その手前で打ち切る
            if (isDeadEnd(pos, dir, self, state, i)) {
                return i - 1;
            }
            // 前方袋路検出: 前方に袋路がある場合、その手前で打ち切る
            // 袋路の手前で左右に曲がれるなら途中で回避可能だが、
            // 袋路方向への進路は過大評価されないよう、袋路手前のステップ数を返す
            if (isAheadDeadEnd(pos, dir, self, state, i, C.AI_SELF_BLOCK)) {
                var canTurnLeft = !hits(turnStep(pos, dir, (dir + 3) % 4), (dir + 3) % 4, self, state, i, true);
                var canTurnRight = !hits(turnStep(pos, dir, (dir + 1) % 4), (dir + 1) % 4, self, state, i, true);
                if (canTurnLeft || canTurnRight) {
                    return i; // 曲がれるので袋路手前まで安全（袋路方向への直進は評価しない）
                }
                return i - 1;
            }
            // 他プレイヤー近接ペナルティ: 他プレイヤーが近いと安全距離を短く見積もる
            var pen = nearOpponentPenalty(pos, self, state);
            if (pen > 0) {
                var adjusted = i - 1 - pen;
                return adjusted > 0 ? adjusted : 0;
            }
        }
        // 【修正】デッドエンドコリドー検出:
        // limステップすべて安全だが、両サイドターンが塞がれていて
        // lim+1ステップ目で壁に衝突する場合、袋路コリドーとして扱う。
        // これにより直前の判断でコリドー進入を回避できる。
        var leftBlocked = hits(turnStep(pos, dir, (dir + 3) % 4), (dir + 3) % 4, self, state, lim, true);
        var rightBlocked = hits(turnStep(pos, dir, (dir + 1) % 4), (dir + 1) % 4, self, state, lim, true);
        var beyondPos = step(pos, dir);
        var wallAhead = hits(beyondPos, dir, self, state, lim + 1, true);
        if (leftBlocked && rightBlocked && wallAhead) {
            return lim - 1; // 袋路コリドー: 両サイド塞がれ、直進先に壁
        }
        return lim;
    }
    // 静的障害物（外壁・軌跡グリッド）のみを見る当たり判定。
    //   他機バイク・爆発は含めない（遠方では挙動が予測できず外挿が誤判定になるため）。
    function hitsStatic(pos, dir, self, state, frameOffset, strictSelf) {
        var b = bikeBox(pos, dir);
        if (b.x1 <= 0 || b.x2 >= ARENA_PX || b.y1 <= 0 || b.y2 >= ARENA_PX)
            return true;
        var cx1 = cellOf(b.x1), cx2 = cellOf(b.x2);
        var cy1 = cellOf(b.y1), cy2 = cellOf(b.y2);
        for (var cy = cy1; cy <= cy2; cy++) {
            if (cy < 0 || cy >= ARENA_CELL)
                return true;
            for (var cx = cx1; cx <= cx2; cx++) {
                if (cx < 0 || cx >= ARENA_CELL)
                    return true;
                var idx = cellIdx(cx, cy);
                var owner = state.grid[idx];
                if (owner === 0)
                    continue;
                if (self && owner === self.id + 1) {
                    if (!strictSelf)
                        continue; // 開始位置の自機軌跡はテールウィンドウで保護
                    // 軌跡は本体から1px後ろに出力されるため本体と重ならず、
                    // テールウィンドウ不要：自機軌跡セルはすべて衝突対象とする。
                }
                return true;
            }
        }
        return false;
    }
    // 静的障害物だけを見る「深い先読み」安全ステップ数。
    //   袋路（デッドエンド）を視認するために AI_SAFE_LOOKAHEAD まで先読みする。
    function safeStepsStatic(fromPos, dir, self, state, checkStart, limit) {
        var lim = limit || C.AI_SAFE_LOOKAHEAD;
        var pos = fromPos;
        // 3pxステップ（セル境界）でのみ当たり判定を行う（ゲーム側と同じ仕組み）。
        var prevCellX = cellOf(fromPos.x), prevCellY = cellOf(fromPos.y);
        if (checkStart && hitsStatic(pos, dir, self, state, 0, false))
            return 0; // strictSelf=false: 開始位置の自機軌跡は保護
        for (var i = 1; i <= lim; i++) {
            pos = step(pos, dir);
            // セルが変わった時（3pxステップ）のみ判定
            // 【修正】safeSteps と同様に、毎ステップで判定を行う。
            var cx = cellOf(pos.x), cy = cellOf(pos.y);
            prevCellX = cx;
            prevCellY = cy;
            if (hitsStatic(pos, dir, self, state, i, true))
                return i - 1; // strictSelf=true: 移動中の自機軌跡は衝突
            // 袋路検出: 3方向すべて衝突する位置なら袋路として打ち切る
            if (isDeadEnd(pos, dir, self, state, i)) {
                return i - 1;
            }
            // 前方袋路検出: 前方に袋路がある場合、その手前で打ち切る
            if (isAheadDeadEnd(pos, dir, self, state, i, C.AI_SELF_BLOCK)) {
                return i - 1;
            }
        }
        return lim;
    }
    /* フラッドフィル: 選択可能な生存空間（Free Space）の広さを評価
     * （毎フレーム大量に呼ぶため、静的バッファ + 世代番号でGCを回避する）
     *
     * 重要: 探索は「深さ制限付きBFS」にする。
     *   アリーナは200x200=40000セルだが AI_FLOOD_CAP(2200) まで全探索すると
     *   ほぼ全候補が上限に達し（実測99.6%）、面積指標が完全に機能しなくなる。
     *   半径 AI_FLOOD_RADIUS 以内の自由セル数を数えることで、
     *   「袋小路（少数）か開放空間（多数）か」を上限に飽和せず区別できる。 */
    var visitGen = new Int32Array(ARENA_CELL * ARENA_CELL);
    var depthBuf = new Int32Array(ARENA_CELL * ARENA_CELL);
    var queueBuf = new Int32Array(ARENA_CELL * ARENA_CELL);
    var curGen = 0;
    /* 生存空間の評価用シード位置.
     *   候補の「後端位置」は自機軌跡（中心線）上にあるため、そのままフラッドフィルの
     *   起点にすると「埋まっているセル」判定で面積が常に0になり、
     *   直進候補と旋回候補の面積比較が成立しなくなる。
     *   そこでバイク箱の先端（後端＋進行方向×BIKE_LEN）からさらに前方へ走査し、
     *   最初に空きセルとなった位置を起点とする。
     *   これにより「進行方向の前方にある開放空間」を正しく評価できる。
     *   注意: 後方へ走査すると自機の体（後端〜中心の軌跡セル）に当たり
     *         起点が進行方向の背後になり、面積の向きが反転するため不可。
     *
     *   ★走査は「空きセルを見つけるまで」で終わらせてはいけない。
     *     空きセルまで走査を続けると、軌跡の壁（他人の軌跡や自機軌跡）を
     *     飛び越えてその向こう側の空きセルを返してくる。
     *     その場合 floodArea が「到達不可能な領域の広さ」を測り、
     *     実際は塞がれている方向を「広い」と誤判定 →
     *     CPUが同じ方向へ旋回し続けて螺旋状に袋小路へ嵌まる（3回右折→軌跡衝突）。
     *     したがって壁に当たった時点で null（開放空間なし）を返す。 */
    function floodSeed(nxt, dir, state) {
        var d = C.DIRS[dir];
        // 先端から前方へ最大 AI_FAR_LOOKAHEAD まで走査して最初の空きセルを探す
        for (var k = 0; k <= C.AI_FAR_LOOKAHEAD; k++) {
            var px = nxt.x + d.x * (C.BIKE_LEN + k);
            var py = nxt.y + d.y * (C.BIKE_LEN + k);
            var cx = cellOf(px), cy = cellOf(py);
            if (cx < 0 || cx >= ARENA_CELL || cy < 0 || cy >= ARENA_CELL)
                return null;
            var owner = state.grid[cellIdx(cx, cy)];
            if (owner === 0)
                return { x: px, y: py }; // 最初の空きセル = 到達可能な開放空間
            // ★壁（軌跡セル）に到達した → この方向は塞がれている。壁を飛び越えない。
            STAT.seedBlocked++;
            return null;
        }
        return null;
    }
    // seed: floodSeed の戻り値（空きセル）
    // 戻り値: 半径 AI_FLOOD_RADIUS 以内の自由セル数（= 前方の広さ）
    // 自分自身の直近軌跡（テールウィンドウ内）はゲーム上は障害物ではないので通過可とする。
    function floodArea(seed, state, self) {
        if (!seed)
            return 0;
        var sx = cellOf(seed.x), sy = cellOf(seed.y);
        if (sx < 0 || sx >= ARENA_CELL || sy < 0 || sy >= ARENA_CELL)
            return 0;
        curGen++;
        var gen = curGen;
        var head = 0, tail = 0, count = 0;
        var maxDepth = C.AI_FLOOD_RADIUS;
        var startIdx = cellIdx(sx, sy);
        queueBuf[tail++] = startIdx;
        visitGen[startIdx] = gen;
        depthBuf[startIdx] = 0;
        while (head < tail) {
            var idx = queueBuf[head++];
            var d = depthBuf[idx];
            if (d >= maxDepth)
                continue; // 深さ上限: これ以上は数えない
            count++;
            if (count >= C.AI_FLOOD_CAP)
                return C.AI_FLOOD_CAP; // 十分広いとみなして打ち切り
            var x = idx % ARENA_CELL, y = (idx - x) / ARENA_CELL;
            if (x > 0)
                pushCell(idx - 1, d + 1);
            if (x < ARENA_CELL - 1)
                pushCell(idx + 1, d + 1);
            if (y > 0)
                pushCell(idx - ARENA_CELL, d + 1);
            if (y < ARENA_CELL - 1)
                pushCell(idx + ARENA_CELL, d + 1);
        }
        function pushCell(n, nd) {
            if (visitGen[n] === gen)
                return;
            var owner = state.grid[n];
            if (owner !== 0) {
                // 軌跡は本体から1px後ろに出力されるため本体と重ならず、
                // テールウィンドウ不要：自機軌跡セルも通過不可（壁として扱う）。
                if (!self || owner !== self.id + 1)
                    return;
            }
            visitGen[n] = gen;
            depthBuf[n] = nd;
            queueBuf[tail++] = n;
        }
        return count;
    }
    /* 袋小路（閉じた領域）の広さ: 前方 seed から到達できる空きセル数（上限 cap）。
     *   floodArea との違い:
     *     - 深さ制限なし（通路の先まで数える）。
     *     - 自機の軌跡も壁として扱う（囲いを越えて数えない）。
     *     - 仮想壁: 現在位置 pos を通り進行方向 dir に垂直なラインを閉鎖する。
     *       「入った後は自機の軌跡が後方を塞ぐ」ことの近似で、入る前に袋小路を判定できる。
     *       ラインは両側へ AI_POCKET_BLOCK_HALF セルまで、障害物に当たるまで伸ばす。
     *   戻り値が小さい＝入ると閉じ込められる領域。 */
    function pocketSize(seed, pos, dir, state, self, cap) {
        if (!seed)
            return 0;
        var sx = cellOf(seed.x), sy = cellOf(seed.y);
        if (sx < 0 || sx >= ARENA_CELL || sy < 0 || sy >= ARENA_CELL)
            return 0;
        curGen++;
        var gen = curGen;
        var bx = cellOf(pos.x), by = cellOf(pos.y);
        var horiz = (dir === 1 || dir === 3);
        var half = C.AI_POCKET_BLOCK_HALF;
        for (var sg = -1; sg <= 1; sg += 2) {
            for (var k = 0; k <= half; k++) {
                var wx = horiz ? bx : bx + sg * k;
                var wy = horiz ? by + sg * k : by;
                if (wx < 0 || wx >= ARENA_CELL || wy < 0 || wy >= ARENA_CELL)
                    break;
                var widx = cellIdx(wx, wy);
                if (k > 0 && state.grid[widx] !== 0)
                    break; // 障害物に当たったらそこで止める
                visitGen[widx] = gen;
            }
        }
        var startIdx = cellIdx(sx, sy);
        if (visitGen[startIdx] === gen || state.grid[startIdx] !== 0)
            return 0;
        var head = 0, tail = 0, count = 0;
        queueBuf[tail++] = startIdx;
        visitGen[startIdx] = gen;
        while (head < tail) {
            var idx = queueBuf[head++];
            count++;
            if (count >= cap)
                return cap;
            var x = idx % ARENA_CELL, y = (idx - x) / ARENA_CELL;
            var nb;
            if (x > 0) {
                nb = idx - 1;
                if (visitGen[nb] !== gen && state.grid[nb] === 0) {
                    visitGen[nb] = gen;
                    queueBuf[tail++] = nb;
                }
            }
            if (x < ARENA_CELL - 1) {
                nb = idx + 1;
                if (visitGen[nb] !== gen && state.grid[nb] === 0) {
                    visitGen[nb] = gen;
                    queueBuf[tail++] = nb;
                }
            }
            if (y > 0) {
                nb = idx - ARENA_CELL;
                if (visitGen[nb] !== gen && state.grid[nb] === 0) {
                    visitGen[nb] = gen;
                    queueBuf[tail++] = nb;
                }
            }
            if (y < ARENA_CELL - 1) {
                nb = idx + ARENA_CELL;
                if (visitGen[nb] !== gen && state.grid[nb] === 0) {
                    visitGen[nb] = gen;
                    queueBuf[tail++] = nb;
                }
            }
        }
        return count;
    }
    // 自機軌跡の近接リスク（自作の袋小路防止・5.2-6）:
    //   旋回先の周囲。自機軌跡が近い（＝視界が塞がれている）ほどリスクが高い。
    //   単位は「周囲何セルが自機軌跡で埋まっているか」。
    function selfTrailRisk(pos, self, state) {
        var cx = cellOf(pos.x), cy = cellOf(pos.y);
        var r = 4; // 半径4セル（≒12px）圏内
        var n = 0;
        for (var y = cy - r; y <= cy + r; y++) {
            if (y < 0 || y >= ARENA_CELL)
                continue;
            for (var x = cx - r; x <= cx + r; x++) {
                if (x < 0 || x >= ARENA_CELL)
                    continue;
                if (state.grid[cellIdx(x, y)] === self.id + 1)
                    n++;
            }
        }
        return n;
    }
    /* 自機軌跡が進行方向の前方何ステップ先に現れるか（5.2-5 第一段階「安全に進める距離」）。
     *   自機の古い軌跡（テールウィンドウ外）は衝突対象なので、
     *   候補方向の真正面にある自機軌跡までの距離を安全距離の追加考慮に入れる。
     *   これにより「自分で袋小路を作ってから閉じる」事態を事前に回避できる。
     *   戻り値: ステップ数（0=直後衝突、-1=AI_FAR_LOOKAHEAD内に存在しない）。 */
    function selfTrailAhead(pos, dir, self, state) {
        var p = pos;
        for (var i = 1; i <= C.AI_FAR_LOOKAHEAD; i++) {
            p = step(p, dir);
            var b = bikeBox(p, dir);
            var cx1 = cellOf(b.x1), cx2 = cellOf(b.x2);
            var cy1 = cellOf(b.y1), cy2 = cellOf(b.y2);
            for (var cy = cy1; cy <= cy2; cy++) {
                if (cy < 0 || cy >= ARENA_CELL)
                    continue;
                for (var cx = cx1; cx <= cx2; cx++) {
                    if (cx < 0 || cx >= ARENA_CELL)
                        continue;
                    var idx = cellIdx(cx, cy);
                    if (state.grid[idx] !== self.id + 1)
                        continue;
                    // 軌跡は本体から1px後ろに出力されるため本体と重ならず、
                    // テールウィンドウ不要：自機軌跡セルはすべて衝突対象とする。
                    return i - 1; // この位置で自機軌跡に当たる
                }
            }
        }
        return -1;
    }
    /* ---------------- ターゲット認識 ---------------- */
    // アリーナ全体の他プレイヤーのうち、距離が最も近い者をターゲットとする
    function findTarget(self, state) {
        var best = null, bestD = Infinity;
        for (var i = 0; i < state.players.length; i++) {
            var o = state.players[i];
            if (o === self)
                continue;
            if (o.state !== 'ride')
                continue;
            var dx = o.x - self.x, dy = o.y - self.y;
            var d = Math.sqrt(dx * dx + dy * dy);
            if (d < bestD) {
                bestD = d;
                best = o;
            }
        }
        return best;
    }
    /* ---------------- 主思考 ---------------- */
    // 戻り値: 移動先の方向 (0..3)。180度反転は絶対に返さない。
    // decide のラッパー: 旋回が確定した時点で履歴（旋回前の向き・フレーム）を記録する。
    //   game.js の prevDir は生成時にしか設定されず旋回履歴として使えないため、AI側で保持する。
    function decide(self, state) {
        var before = self.dir;
        var d = decideCore(self, state);
        if (d !== before && d !== (before + 2) % 4) {
            self.aiLastTurnFrom = before;
            self.aiLastTurnFrame = state.frame;
        }
        return d;
    }
    // 直前の旋回で来た元の向きへ戻る旋回か（逆回転＝ジグザグ）。猶予フレーム内のみ true。
    function isRevertTurn(self, state, toDir) {
        return self.aiLastTurnFrom !== undefined && self.aiLastTurnFrom !== null &&
            toDir === self.aiLastTurnFrom &&
            (state.frame - self.aiLastTurnFrame) < C.AI_REVERSE_BLOCK; // aiLastTurnFrom が入っていれば aiLastTurnFrame も同時に入る
    }
    // 自由走行の次回発火フレーム: 現在フレーム + 5〜20秒（AI_FREERIDE_MIN_SEC〜MAX_SEC）のランダム間隔。
    function nextFreeRideAt(frame) {
        var minF = C.AI_FREERIDE_MIN_SEC * C.FPS, maxF = C.AI_FREERIDE_MAX_SEC * C.FPS;
        return frame + minF + Math.floor(Math.random() * (maxF - minF + 1));
    }
    // 早期 return する旋回（emerg-force / s0-dead）用の [AI_TURN] ログ。
    //   通常経路の [AI_TURN]（関数末尾）と同じ書式に、逆回転かどうかを示す revert=0/1 を付加する。
    //   出力は C.DEBUG（config.js）の enabled と AI の両方が true のときのみ。
    function logEarlyTurn(self, state, fromDir, toDir, stage, emergency, safes, deepSafes, areas) {
        if (!(C.DEBUG.enabled && C.DEBUG.AI))
            return;
        C.dlog('AI', '[AI_TURN] p=' + self.id + ' @f' + state.frame + ' from=' + fromDir + ' to=' + toDir +
            ' stage=' + stage + ' emergency=' + emergency +
            ' revert=' + (isRevertTurn(self, state, toDir) ? 1 : 0) +
            ' safes=[S:' + safes[0] + ',L:' + safes[1] + ',R:' + safes[2] + ']' +
            ' deepSafes=[S:' + deepSafes[0] + ',L:' + deepSafes[1] + ',R:' + deepSafes[2] + ']' +
            ' areas=[S:' + areas[0] + ',L:' + areas[1] + ',R:' + areas[2] + ']');
    }
    function decideCore(self, state) {
        var dir = self.dir;
        var bestDir = dir;
        var chosenTurn = false;
        var stage = 'none'; // 検証用: どの段階で旋回が決まったか
        // 自由走行評価用: 次回発火フレームの初期化（game.js で -1 に設定されているため）
        if (self.nextFreeRideFrame === -1)
            self.nextFreeRideFrame = nextFreeRideAt(state.frame);
        // 検証用: このフレームに実際の評価（候補計算）が行われたか
        self.lastEvalEvaluated = false;
        // 180度反転（逆走自爆）を明示的に禁止（5.1）
        if ((dir + 2) % 4 === self.prevDir) {
            return dir; // 直進を維持（逆走自爆を防ぐ）
        }
        // きまぐれ型: 10秒ごとに挙動を動的に変更
        if (self.personality === 'きまぐれ型' &&
            state.frame - self.kimagureAt >= C.KIMAGURE_INTERVAL) {
            self.kimagureAt = state.frame;
            self.kimagureSub = rollKimagureSub();
        }
        var behav = self.personality === 'きまぐれ型' ? self.kimagureSub : self.personality;
        // (0) 進路再評価のタイミング制御（5.2-6）:
        //   再評価は「旋回クールダウンの満了時」または「直進がまもなく衝突する危険時」
        //   のみ行う。それ以外のフレームでは直進を維持し、毎フレームの再評価による
        //   方向の振動（ジグザグ）を起こさない。
        var inCooldown = state.frame < self.nextTurnFrame;
        var sNow = safeSteps(self, dir, self, state);
        // deepSafes 用の直進深い先読み（emergency 判定に使用。古い軌跡への突入防止）
        // deepSafes 用の直進深い先読み。checkStart=false：現在位置は自機軌跡と重なるのが正常
        // （軌跡は基準座標セルに出力されるため）。前方1px先から古い軌跡への突入をチェック。
        var deepSNow = safeStepsStatic(self, dir, self, state, false, C.AI_DEEP_SAFE_LOOKAHEAD);
        // 直進安全度の記録（検証用）: 最後に評価した時点の直進の安全ステップ数を保持
        self.lastEvalFrame = state.frame;
        self.lastEvalStraightSafe = sNow;
        self.lastEvalTurnSafe = -1;
        // (0) 進路再評価のタイミング制御（5.2-6）:
        //   再評価は「クールダウン満了時」または「直進が即死寸前（深層評価で即死）」の時のみ。
        //   クールダウン中に sNow <= AI_TURN_EMERGENCY だけで再評価すると、毎フレーム旋回判断が
        //   行われ、方向の振動（ジグザグ・コロコロ進行）が発生する。
        //   直進がまだ十分安全な間はクールダウンを維持し、直進を維持する。
        //   緊急再評価には最小間隔（AI_EMERG_COOLDOWN）を設ける。ただし衝突が目前（sNow <= 3）の場合は
        //   間隔を待たず即評価する（安全優先）。
        var reval = false;
        var emergGap = state.frame - (self.lastEmergencyFrame || 0);
        if (inCooldown && deepSNow <= C.AI_EMERG_CRITICAL &&
            (emergGap >= C.AI_EMERG_COOLDOWN || sNow <= 3)) {
            reval = true;
        }
        // 【緊急フラグの定義】進行方向の距離のみで決める:
        //   正面（直進方向）の安全距離が AI_EMERG_CRITICAL 以内なら緊急ON、それ以外はOFF。
        //   クールダウン中かどうかには依存しない（クールダウンは「緊急でない再評価の抑制」にのみ使う）。
        //   壁と並行に走行中で正面が空いていれば OFF。回避旋回後も、新しい進行方向の正面が
        //   空いていれば OFF、塞がっていれば ON が継続し、再度緊急として評価される。
        var emergency = (sNow <= C.AI_EMERG_CRITICAL || deepSNow <= C.AI_EMERG_CRITICAL);
        self.lastEvalInCd = inCooldown;
        self.lastEvalEmergency = emergency;
        // 緊急時の最小決定間隔（AI_EMERG_COOLDOWN）の基準時刻 lastEmergencyFrame は、
        //   実際に評価へ進む時点（下の保持判定を通過した後）で更新する。
        //   ここで更新すると、直進維持で見送るフレームでも更新されて間隔判定が常に不成立になる。
        // クールダウン中かつ再評価条件を満たさない場合は、直進を維持して終了する。
        //   （ここで評価へ進むとクールダウンを無視した旋回が発生し、方向が振動する）
        var pocketReval = false; // 袋小路監視のためだけに評価へ進んだ場合 true
        if (inCooldown && !reval) {
            // 【修正3】袋小路前方評価の強化：クールダウン中でも直進先に袋小路があれば再評価
            //   deepSafes は静的障害物のみを見るため、他機軌跡による袋小路を見逃す。
            //   isAheadDeadEnd で直進先の数ステップ先をチェックし、袋小路なら再評価対象とする。
            if (sNow > C.AI_TURN_EMERGENCY) {
                var aheadCheck = { x: self.x, y: self.y };
                var aheadDeadEnd = false;
                for (var ae = 1; ae <= Math.min(sNow, 10); ae++) {
                    aheadCheck = step(aheadCheck, dir);
                    if (hits(aheadCheck, dir, self, state, ae, true))
                        break;
                    if (isDeadEnd(aheadCheck, dir, self, state, ae)) {
                        aheadDeadEnd = true;
                        break;
                    }
                }
                if (aheadDeadEnd) {
                    reval = true;
                    emergency = (sNow <= C.AI_EMERG_CRITICAL || deepSNow <= C.AI_EMERG_CRITICAL);
                }
            }
            // 【案6】袋小路の監視: クールダウン中でも、一定間隔（AI_POCKET_INTERVAL）で
            //   直進の袋小路判定のために評価へ進む。袋小路でなければ下の判定で直進維持して終了する。
            if (!reval && !emergency && (state.frame % C.AI_POCKET_INTERVAL) === (self.id % C.AI_POCKET_INTERVAL)) {
                pocketReval = true;
            }
            if (!reval && !pocketReval) {
                STAT.hold++;
                self.lastDecisionDir = dir;
                self.lastDecisionFrame = state.frame;
                return dir;
            }
        }
        // ここまで来た＝実際に候補評価へ進む。緊急なら実施時刻を記録（最小間隔判定の基準）。
        if (emergency)
            self.lastEmergencyFrame = state.frame;
        // 候補は「直進 / 左折 / 右折」のみ（逆方向＝180度反転は絶対入力禁止）
        //   cands[1] = 左折（旋回符号 -1）、cands[2] = 右折（旋回符号 +1）
        var cands = [dir, (dir + 3) % 4, (dir + 1) % 4];
        // ---- ターゲット認識: 半径20px以内の最接近者 ----
        var target = findTarget(self, state);
        self.aiTarget = target; // 表示・デバッグ用
        var curPos = { x: self.x, y: self.y };
        //（自滅目的の直進強制・袋小路判定は撤廃: 衝突回避を第一基準とし、最安全候補間でのみ選抜する）
        // (1) 第一段階: 衝突安全性（安全に進めると予測できる距離）を算出
        var nxts = [], safes = [], deepSafes = [];
        for (var i0 = 0; i0 < cands.length; i0++) {
            var cd0 = cands[i0];
            var np = cd0 === dir ? step(curPos, cd0) : turnStep(curPos, dir, cd0);
            nxts.push(np);
            // 判定位置そのものを必ず検証する:
            //   直進  = 1px進んだ位置（そのフレームのゲーム側判定位置）
            //   旋回  = 旋回直後の位置（ゲームは旋回フレームで移動せずこの位置を判定する）
            // ここを検証しないと「旋回した瞬間に自分の軌跡へ乗る」自爆が発生する。
            // 【修理2】turnJump後位置と現在位置の両方で安全度を評価:
            //   旋回によってbike位置が移動するため、現在位置では空いていても
            //   turnJump後の位置でblockedになるケース（P=3の事象など）を防止する。
            //   Math.max を使用し、どちらかが安全ならその値を採用する（両方 0 の場合は 0）。
            var safeNow = safeSteps(curPos, cd0, self, state, true); // 現在位置からの安全度
            var safeAfterTurn = safeSteps(np, cd0, self, state, true); // turnJump後位置の安全度
            // どちらかがblocked（0）ならblocked、どちらも安全なら安全な方の大きい値を採用
            if (safeNow > 0 && safeAfterTurn > 0) {
                safes.push(Math.max(safeNow, safeAfterTurn));
            }
            else {
                safes.push(0);
            }
            // 深い先読み（AI_SAFE_LOOKAHEAD）: 24で飽和する shallow 値の空白を埋め、
            // 「前方が袋路で塞がっている」ケースを視認できるようにする。
            //   静的障害物（外壁・軌跡）のみを見る: 他機・爆発の遠方外挿は誤判定になるため。
            deepSafes.push(safeStepsStatic(np, cd0, self, state, true, C.AI_DEEP_SAFE_LOOKAHEAD));
        }
        var bestS = Math.max(safes[0], safes[1], safes[2]);
        // (1b) 袋小路（閉じた領域）の判定（案6）: 各候補の前方から到達できる空きセル数。
        //   仮想壁（旋回点を通る、候補の進行方向に垂直なライン）で後方を塞ぐため、
        //   入る前に「入ると閉じ込められる領域」を検出できる。
        //   pockets[i] < AI_POCKET_MIN なら、その進路は袋小路。即死候補（safes<=0）は 0 とする。
        var pockets = [0, 0, 0];
        for (var ip = 0; ip < 3; ip++) {
            if (safes[ip] <= 0)
                continue;
            pockets[ip] = pocketSize(floodSeed(nxts[ip], cands[ip], state), curPos, cands[ip], state, self, C.AI_POCKET_CAP);
        }
        self.lastEvalPockets = pockets;
        var straightPocket = safes[0] > 0 && pockets[0] < C.AI_POCKET_MIN; // 直進が袋小路
        // (1c) 袋小路回避旋回（案6）: 緊急でなく、直進が袋小路で、袋小路でない安全な旋回先があれば旋回する。
        //   クールダウン中の監視（pocketReval）で来た場合は、旋回しなければ直進維持で終了し、
        //   クールダウンは延長しない（通常の再評価タイミングを遅らせない）。
        if (!emergency && straightPocket) {
            var pkIdx = -1, pkScore = -Infinity;
            for (var ik = 1; ik < 3; ik++) {
                if (safes[ik] < C.AI_SAFETY_TOL)
                    continue; // 旋回先の安全距離が足りない
                if (pockets[ik] < C.AI_POCKET_MIN)
                    continue; // 旋回先も袋小路
                if (isRevertTurn(self, state, cands[ik]))
                    continue; // 逆回転（ジグザグ）は禁止
                var pkSc = pockets[ik] * 10 + safes[ik];
                if (pkSc > pkScore) {
                    pkScore = pkSc;
                    pkIdx = ik;
                }
            }
            if (pkIdx >= 0) {
                var pkDir = cands[pkIdx];
                self.nextTurnFrame = state.frame + C.AI_TURN_COOLDOWN;
                self.lastDecisionDir = pkDir;
                self.lastDecisionFrame = state.frame;
                self.lastEvalStage = 's0-pocket';
                STAT.turn++;
                logEarlyTurn(self, state, dir, pkDir, 's0-pocket', emergency, safes, deepSafes, [pockets[0], pockets[1], pockets[2]]);
                return pkDir;
            }
        }
        if (pocketReval) {
            // 監視による評価で回避先が無かった: 直進維持（クールダウンは延長しない）
            STAT.hold++;
            self.lastDecisionDir = dir;
            self.lastDecisionFrame = state.frame;
            return dir;
        }
        self.lastEvalEvaluated = true; // 検証用: 候補評価を実施したフレーム
        // 評価結果の記録（検証用）: 直進/旋回それぞれの安全ステップ数
        self.lastEvalStraightSafe = safes[0];
        self.lastEvalTurnSafe = Math.max(safes[1], safes[2]);
        self.lastEvalSafes = [safes[0], safes[1], safes[2]];
        // CPU思考デバッグログ: 候補の安全ステップ数と現在方向
        if (C.DEBUG.enabled && C.DEBUG.EVAL)
            C.dlog('EVAL', '[DEBUG] AI decide: p=' + self.id + ' pos=(' + self.x + ',' + self.y + ') dir=' + dir + ' behav=' + behav + ' safes=[s:' + safes[0] + ',L:' + safes[1] + ',R:' + safes[2] + '] emergency=' + emergency + ' reval=' + reval);
        self.lastEvalDeepSafes = [deepSafes[0], deepSafes[1], deepSafes[2]];
        self.lastEvalAreas = [0, 0, 0];
        self.lastEvalSelfAhead = [-1, -1, -1];
        // areas は緊急時強制ターンより前も参照するため、
        // ここで先に宣言しておく。実際の面積値は 後で再計算される。
        var areas = [0, 0, 0];
        if (bestS <= 0)
            return dir; // 回避不能なら現方向を維持（逆走は絶対禁止）
        // 【修正1】緊急クールダウン中でも即座に最安全方向へ強制旋回
        //   safes.s が AI_TURN_EMERGENCY 未満で deepSafes も浅い場合、
        //   クールダウン中でも即座に最も安全な方向へ旋回する。
        if (emergency && deepSNow <= C.AI_EMERG_CRITICAL) {
            var forcedIdx = -1, forcedScore = -Infinity;
            var revertIdx = -1, revertScore = -Infinity; // 逆回転候補（他に手がない場合のみ使用）
            for (var fi = 0; fi < 3; fi++) {
                if (safes[fi] <= 0)
                    continue;
                // safes（他機軌跡込み）を主軸にし、deepSafesは同点時のタイブレーク程度に使用
                // deepSafesだけを見ると静的障害物のみで他機軌跡を無視し、袋路方向を選ぶリスクがある
                var sc = safes[fi] * 1000 + deepSafes[fi] * 10 + areas[fi];
                // 【ジグザグ防止1】直前の旋回の元の向きへ戻る逆回転は候補から外す
                if (fi !== 0 && isRevertTurn(self, state, cands[fi])) {
                    if (sc > revertScore) {
                        revertScore = sc;
                        revertIdx = fi;
                    }
                    continue;
                }
                if (sc > forcedScore) {
                    forcedScore = sc;
                    forcedIdx = fi;
                }
            }
            // 直進が即死で他に生存手段が無い場合のみ、逆回転を許可する
            //   【ジグザグ対策B】即死判定は safes だけでなく deepSafes（静的障害物のみ・誤判定が少ない）も
            //   0 のときに限る。safes の一時的な誤判定で例外が発動して往復するのを防ぐ。
            if (forcedIdx < 0 && safes[0] <= 0 && deepSafes[0] <= 0 && revertIdx >= 0) {
                forcedIdx = revertIdx;
            }
            // 【ジグザグ防止2・3】直進が生存可能な場合は、旋回先が有意に（AI_EMERG_IMPROVE 超）改善しない限り
            //   直進を維持する。全候補が危険圏内（<= AI_TURN_EMERGENCY）で深い先読みでも改善が無い場合も同様。
            if (forcedIdx > 0 && safes[0] > 0) {
                var fImprove = safes[forcedIdx] - safes[0];
                var fDeepImprove = deepSafes[forcedIdx] - deepSafes[0];
                if (fImprove <= C.AI_EMERG_IMPROVE) {
                    forcedIdx = -1;
                }
                else if (safes[forcedIdx] <= C.AI_TURN_EMERGENCY && fDeepImprove <= C.AI_EMERG_IMPROVE) {
                    forcedIdx = -1;
                }
            }
            if (forcedIdx >= 0 && forcedIdx !== 0) {
                bestDir = cands[forcedIdx];
                chosenTurn = true;
                stage = 'emerg-force';
                self.nextTurnFrame = state.frame + C.AI_TURN_COOLDOWN_EMERG;
                self.lastDecisionDir = bestDir;
                self.lastDecisionFrame = state.frame;
                logEarlyTurn(self, state, dir, bestDir, stage, emergency, safes, deepSafes, areas);
                return bestDir;
            }
        }
        // ---- 螺旋防止ガード（実測ベース）----
        //   同じ方向へ既に AI_SPIRAL_RUN 回以上連続して旋回した状態で、さらに
        //   同方向へ旋回すると自機の軌跡で自分自身を囲む「螺旋」になり、ほぼ確実に
        //   自滅する（実測: 同方向2回連続後の同方向旋回は生存率 0/136 = 必ず死亡。
        //   逆方向旋回なら 25/136、直進なら 24/124 が生存した）。
        //   よって他候補（直進・逆方向）が生存可能なら同方向旋回を候補から除外し、
        //   既存の段階評価（安全度→面積→接近度）に委ねる。
        //   安全優先のため、他候補が全て即死する場合は同方向旋回を許容する。
        //   緊急時（直進が数サイクルで衝突）は「同方向が明確に安全」のみ同方向を許容し、
        //   螺旋回避よりも即時生存を優先する。
        var spiralForbidden = -1;
        var runLen = self.turnRun || 0;
        if (runLen >= C.AI_SPIRAL_RUN && self.turnSign) {
            // cands[1] = 左折（符号 -1）、cands[2] = 右折（符号 +1）
            var sameIdx = (self.turnSign > 0) ? 2 : 1;
            var altViable = false, altBest = 0;
            for (var ia2 = 0; ia2 < 3; ia2++) {
                if (ia2 === sameIdx)
                    continue;
                // deepSafes を使って「本当に生き延びられるか」を正確に判定
                // safes は 24 で飽和し、袋路の場合も "生存可能" と誤判定する
                if (deepSafes[ia2] > 0) {
                    altViable = true;
                    if (deepSafes[ia2] > altBest)
                        altBest = deepSafes[ia2];
                }
            }
            var sameIsSignificantlySafer = deepSafes[sameIdx] > altBest + C.AI_SAFETY_TOL;
            // 同方向旋回を禁止するのは、安全度が同程度の代替候補が存在する場合のみ
            // （AI_SAFETY_TOL 以内で安全度差が小さい場合に限る）
            // これにより、袋路突入の危険がある場合に圧倒的に安全な旋回を許可する
            var shouldBlockSpiral = !sameIsSignificantlySafer && altViable;
            // 緊急時は、同方向が全代替候補より AI_EMERG_IMPROVE 以上安全なら
            // 螺旋回避より即時生存を優先して同方向を許容する
            if (emergency && deepSafes[sameIdx] > altBest + C.AI_EMERG_IMPROVE) {
                shouldBlockSpiral = false; // 緊急時: 圧倒的に安全なら必ず許可
            }
            if (shouldBlockSpiral) {
                spiralForbidden = sameIdx;
                STAT.spiralBlock++;
            }
        }
        // 候補ごとの自機軌跡先読み距離（前方何ステップで自機の古い軌跡に当たるか）
        //   -1 = AI_FAR_LOOKAHEAD 以内に自機軌跡は無い
        // 自機軌跡が前方に近い候補は「安全な進路」とみなさない（自作の袋路口回避）。
        // ただし safes[] は自機軌跡（テールウィンドウ外）を既に障害物として数えているため、
        //   ここで候補を除外すると最も安全な進路まで失い、
        //   「もっと安全な旋回があるのに直進して自滅する」事態を生む。
        //   よって除外はせず、selfAhead は同点タイブレークの判断材料にのみ用いる。
        var selfAhead = [];
        for (var isa = 0; isa < cands.length; isa++) {
            selfAhead.push(selfTrailAhead(nxts[isa], cands[isa], self, state));
        }
        // 自機軌跡が前方 AI_SELF_BLOCK 以内で、かつ安全ステップ数も同程度以下の候補は
        //   「袋路口寸前」なので、同点タイブレークでは直進を優先する。
        var selfRisky = function (i) {
            return selfAhead[i] >= 0 && selfAhead[i] < C.AI_SELF_BLOCK &&
                safes[i] <= C.AI_SELF_BLOCK;
        };
        // (2) 各候補の「接近度」を算出（ターゲットへの寄り・距離 depending 個性）
        //   stage3（ターゲット接近/逃避）で使う。ターゲット不在時は0。
        //   個性の評価軸（5.2-3）:
        //     執拗型＝ターゲット本体への接近 / 逃避型＝ターゲットからの距離 /
        //     標準型＝先回り点への接近 / きまぐれ型＝サブ個性に従う
        var closings = [0, 0, 0];
        if (target) {
            var lead = {
                // 後端基準: 先回り点はターゲットの先端（座標 + 進行方向×12px）
                x: target.x + C.DIRS[target.dir].x * C.BIKE_LEN,
                y: target.y + C.DIRS[target.dir].y * C.BIKE_LEN
            };
            var dNow = dist(curPos, lead);
            var dTgtNow = dist(curPos, target);
            dTgt = [0, 0, 0];
            for (var itg = 0; itg < 3; itg++) {
                dTgt[itg] = dist(nxts[itg], target);
            }
            for (var ic = 0; ic < 3; ic++) {
                if (self.personality === '執拗型') {
                    // 執拗型: ターゲット本体への接近度（大きいほど接近）
                    closings[ic] = dTgtNow - dTgt[ic];
                }
                else if (self.personality === '逃避型') {
                    // 逃避型: ターゲットからの距離（大きいほど離れる）
                    closings[ic] = dTgt[ic] - dTgtNow;
                }
                else if (self.personality === 'きまぐれ型' && self.kimagureSub) {
                    // きまぐれ型: サブ個性に従う
                    if (self.kimagureSub === '執拗型') {
                        closings[ic] = dTgtNow - dTgt[ic];
                    }
                    else if (self.kimagureSub === '逃避型') {
                        closings[ic] = dTgt[ic] - dTgtNow;
                    }
                    else {
                        closings[ic] = dNow - dist(nxts[ic], lead);
                    }
                }
                else {
                    // 標準型: 先回り点への接近度（大きいほど接近）
                    closings[ic] = dNow - dist(nxts[ic], lead);
                }
            }
        }
        // (3) 第二段階: 広域面積（生存空間）を候補ごとに算出（5.2-4）
        //   起点は自機軌跡上のセルを避けるため floodSeed で決定する
        areas = [0, 0, 0];
        for (var ia = 0; ia < 3; ia++) {
            areas[ia] = floodArea(floodSeed(nxts[ia], cands[ia], state), state, self);
        }
        self.lastEvalAreas = areas;
        self.lastEvalSelfAhead = selfAhead;
        // (4) 旋回判定: 段階評価・辞書式優先順位（5.2-5 / 5.2-6）
        //   段階1 衝突回避（安全に進める距離）: 直進より明確に安全な場合のみ
        //   段階2 広域面積（生存空間）: 同格安全内で AI_AREA_DIFF 以上広い場合のみ
        //   段階3 ターゲット接近: 同格安全・同格面積で明確な接近優位がある場合のみ
        //   どの段階でも有意差が付かない場合は直進を維持（無駄な旋回・ジグザグ防止）
        //   乱数は完全同点時のタイブレークのみに使用（5.2-6）
        // 直進側の指標
        //   安全性比較には safes（他機・爆発・自機軌跡込み）を使う。
        //   deepSafes は自機軌跡をスキップするため、旋回直後の自機軌跡衝突を
        //   検知できず「回避可能」と誤判定する。
        var sStraight = safes[0];
        var aStraight = areas[0];
        // 旋回候補のうち評価可能な最良候補を、段階ごとに評価する
        //   【重要】直進が安全なのに「旋回した瞬間に衝突する」候補へ切り替えるのは
        //   事故的直接（5.1 衝突回避が最優先）。
        //   段階2（広域面積）・段階3（ターゲット接近）は「安全度が同格の候補」の
        //   タイブレークとしてのみ機能する。直進が生存中なら即死候補は除外し、
        //   安全度が低い候補を面積・接近度で勝たせない。
        //   実ルールの判定（safes: 他機・爆発・軌跡込み）で 0 = 直ちに衝突。
        var turnIdx = -1;
        var revertFallback = -1; // 逆回転候補（直進が即死で他に手がない場合のみ採用）
        for (var it = 1; it < 3; it++) {
            // 直進が生存可能なのにこの旋回が即死する → 候補から除外
            //   safes（他機・爆発・自機軌跡込み）で 0 は即死なので除外する。
            if (safes[it] <= 0) {
                continue;
            }
            // Safety guard: do not turn into a much more dangerous direction when straight is safe
            if (safes[0] > C.AI_TURN_EMERGENCY && safes[it] <= C.AI_TURN_EMERGENCY && safes[it] < safes[0]) {
                continue;
            }
            // コロコロ防止: 直進と同じくらい危険な方向への旋回は禁止
            //   直進と旋回先の両方が危険圏内（<= AI_TURN_EMERGENCY）なら、旋回しても別の壁にすぐ当たるだけ
            if (safes[0] <= C.AI_TURN_EMERGENCY && safes[it] <= safes[0]) {
                continue;
            }
            // コロコロ防止2: 旋回先が直進より危険（または同等）なら旋回しない
            //   直進が安全でも、旋回先が同等以下なら無駄な旋回を避ける
            if (safes[it] <= safes[0]) {
                continue;
            }
            // 【ジグザグ防止】直前の旋回と反対方向への即座旋回を禁止
            //   右旋回（prevDir→dir が +1）の直後に左旋回（dir→turnIdx が -1）など、
            //   元の方向に戻るだけの無駄な旋回を防止する。
            //   （game.js の prevDir は更新されないため、AI側で記録した直前旋回の元の向きと比較する）
            //   直進が即死（safes[0] <= 0）の場合のみ、他に手がなければ逆回転を許可する。
            if (isRevertTurn(self, state, cands[it])) {
                if (safes[0] > 0 || deepSafes[0] > 0) {
                    continue; // 直進が（deepSafes でも）生存可能なら逆回転は許可しない
                }
                if (revertFallback < 0 || safes[it] > safes[revertFallback])
                    revertFallback = it;
                continue;
            }
            // Spiral prevention guardで禁止された同方向旋回 → 候補から除外
            //   （直進または逆方向旋回が viable な場合のみ禁止するため、
            //    ここへ到達する時点で他候補の生存手段は確保されている）
            if (it === spiralForbidden) {
                continue;
            }
            if (turnIdx < 0) {
                turnIdx = it;
                continue;
            }
            // 段階1（安全性）を優先して候補を選ぶ
            if (safes[it] > safes[turnIdx]) {
                turnIdx = it;
            }
            else if (safes[it] === safes[turnIdx]) {
                // safesが同点なら、deepSafes（袋路検出用）でより安全な候補を優先
                if (deepSafes[it] > deepSafes[turnIdx]) {
                    turnIdx = it;
                }
                else if (deepSafes[it] === deepSafes[turnIdx]) {
                    // safesも同点なら、面積と個性別接近度で決める
                    if (areas[it] > areas[turnIdx]) {
                        turnIdx = it;
                    }
                    else if (areas[it] === areas[turnIdx]) {
                        // 面積も同点なら、個性別の接近度/逃避度で決める（段階3）
                        if (closings[it] > closings[turnIdx]) {
                            turnIdx = it;
                        }
                        else if (closings[it] === closings[turnIdx] && selfAhead[it] > selfAhead[turnIdx]) {
                            turnIdx = it;
                        }
                    }
                }
            }
        }
        // 直進が即死で、逆回転以外に生存手段が無い場合のみ逆回転を採用する
        if (turnIdx < 0 && revertFallback >= 0 && safes[0] <= 0 && deepSafes[0] <= 0) {
            turnIdx = revertFallback;
        }
        if (turnIdx >= 0) {
            // 【緊急回避】直進が即死（safes[0] <= 0）なら、段階2/3の評価をスキップして
            // 即座に最安全の代替進路へ旋回する。
            var sTurn = safes[turnIdx];
            var aTurn = areas[turnIdx];
            if (safes[0] <= 0 && sTurn > 0) {
                bestDir = cands[turnIdx];
                chosenTurn = true;
                stage = 's0-dead';
                self.nextTurnFrame = state.frame + C.AI_TURN_COOLDOWN_EMERG;
                self.lastDecisionDir = bestDir;
                self.lastDecisionFrame = state.frame;
                logEarlyTurn(self, state, dir, bestDir, stage, emergency, safes, deepSafes, areas);
                return bestDir;
            }
            // 段階1: 衝突回避（安全に進める距離）
            //   直進との安全ステップ差が AI_SAFETY_TOL 以内なら「同格」として段階2へ進む
            //   差が AI_SAFETY_TOL を超えるなら、安全な側を最優先で採用（5.1・5.2-5）
            var safeDiff = sTurn - sStraight;
            // 【安全ガード】ターゲット追尾時でも、直進より明らかに危険な方向への旋回は禁止
            //   直進が安全（safes[0] > AI_TURN_EMERGENCY）なのに、旋回先が危険（safes[turnIdx] <= AI_TURN_EMERGENCY）なら
            //   ターゲット追尾を無視して直進を維持する（P=3 自滅防止：safes=[S:24,L:6,R:24] の左折 L:6 を回避）
            // 緊急モードのフレーム数を追跡し、ループ防止のために長期化時は再評価を強制
            var emergencyFrames = self.emergencyFrames || 0;
            if (emergency) {
                emergencyFrames++;
                self.emergencyFrames = emergencyFrames;
            }
            else {
                self.emergencyFrames = 0;
            }
            if (emergency) {
                // 緊急モード長期化（AI_EMERG_COOLDOWN フレーム以上）の場合、
                // 安全性が改善しない旋回を抑制し、直進維持を優先
                var emergencyLong = emergencyFrames >= C.AI_EMERG_COOLDOWN;
                // 緊急時は「直進より AI_EMERG_IMPROVE 以上安全」の場合のみ旋回
                // しかし「直進が即死（sStraight <= AI_EMERG_CRITICAL）」で、
                // 旋回が生存可能（sTurn > 0）なら、安全差に関わらず旋回する。
                // これにより「両者とも直進維持して正面衝突」を防止。
                var turnIsSafe = safes[turnIdx] > 0;
                var straightIsCritical = safes[0] <= C.AI_EMERG_CRITICAL;
                if (straightIsCritical && turnIsSafe && safes[turnIdx] > safes[0] + C.AI_EMERG_IMPROVE) {
                    // 直進が危険（safes[0] <= AI_EMERG_CRITICAL）かつ旋回先が直進より有意に安全なら旋回
                    // emergencyFrames に関わらず即座に旋回を許可（逃げ道を無視しない）
                    // 【コロコロ防止】直進と旋回先の両方が危険（<= AI_TURN_EMERGENCY）なら、
                    // 旋回しても別の壁にすぐ当たるだけなので直進を維持する。
                    if (safes[turnIdx] <= C.AI_TURN_EMERGENCY) {
                        // 両方危険：直進を維持（コロコロ旋回防止）
                        STAT.margin++;
                        stage = emergencyLong ? 'emerg-stay-long' : 'emerg-stay';
                    }
                    else {
                        bestDir = cands[turnIdx];
                        chosenTurn = true;
                        stage = 'emerg';
                    }
                }
                else if (turnIsSafe && safes[turnIdx] > safes[0] + C.AI_EMERG_IMPROVE) {
                    // 直進が即死でないが、旋回先が直進より有意に安全ならターン許可
                    bestDir = cands[turnIdx];
                    chosenTurn = true;
                    stage = 'emerg-stay-turn';
                }
                else {
                    // 直進維持（逃げ道なし、または旋回先が危険）
                    STAT.margin++;
                    stage = emergencyLong ? 'emerg-stay-long' : 'emerg-stay';
                }
            }
            else if (safeDiff > C.AI_SAFETY_TOL) {
                // 段階1で有意差: 安全側へ切り替える
                bestDir = cands[turnIdx];
                chosenTurn = true;
                stage = 's1';
            }
            else if (safeDiff >= 0) {
                // 段階1同格 → 段階3: ターゲット接近（5.2-3 個性別の評価軸）を先に評価
                //   【修正3】安全性 > ターゲット接近: deepSafes が直進以下の場合は
                //   ターゲット接近度に関わらず直進を維持し、安全性を最優先する。
                //   執拗型＝ターゲット本体への接近 / 逃避型＝ターゲットからの距離
                //   標準型・きまぐれ型＝先回り（Boxing）
                var evalTurn = 0, evalStraight = 0;
                var dTgt = [0, 0, 0];
                if (target) {
                    if (behav === '執拗型') {
                        // 【修正2】敵接近評価より自壁・他軌跡回避を優先
                        //   安全度が低い候補では追跡重みを大幅に下げ、衝突回避を優先する
                        var chaseWeight = 3.0;
                        if (safes[turnIdx] <= C.AI_SELF_BLOCK || deepSafes[turnIdx] <= C.AI_TURN_EMERGENCY / 2) {
                            chaseWeight = 0.5;
                        }
                        evalTurn = -dTgt[turnIdx] * chaseWeight;
                        evalStraight = -dTgt[0] * chaseWeight;
                    }
                    else if (behav === '逃避型') {
                        evalTurn = dTgt[turnIdx] * 2.0;
                        evalStraight = dTgt[0] * 2.0;
                    }
                    else {
                        evalTurn = closings[turnIdx] * 1.2;
                        evalStraight = closings[0] * 1.2;
                    }
                }
                else if (behav === '標準型') {
                    // ターゲット不在時は中央寄せを優先（広域確保とのバランス）
                    evalTurn = (distCenter(curPos) - distCenter(nxts[turnIdx])) * 1.5;
                    evalStraight = (distCenter(curPos) - distCenter(nxts[0])) * 1.5;
                }
                var turnMargin = target ? C.AI_CHASE_MARGIN : C.AI_TURN_MARGIN;
                // 評価差がマージン以上なら旋回（僅差では直進維持）
                if (evalTurn - evalStraight >= turnMargin) {
                    bestDir = cands[turnIdx];
                    chosenTurn = true;
                    stage = 's3-target';
                }
                else {
                    // 段階3で決まらなかった → 段階2: 広域面積
                    STAT.margin++;
                    var areaDiff = aTurn - aStraight;
                    if (areaDiff >= C.AI_AREA_DIFF) {
                        bestDir = cands[turnIdx];
                        chosenTurn = true;
                        stage = 's2-area';
                    }
                    else if (areaDiff <= -C.AI_AREA_DIFF) {
                        // 直進のほうが明らかに広い → 旋回しない
                        stage = 's2-stay';
                    }
                    else {
                        // 段階2も同格 → 直進維持
                        stage = 's1-stay';
                    }
                }
            }
            else {
                // 直進の方が明らかに安全 → 旋回しない
                STAT.margin++;
                stage = 's1-stay';
            }
        }
        // 段階5: 自由走行 (5-20秒ランダムに方向転換) - 直進が安全（緊急でない）の場合に評価
        // 評価の優先順位の最下位（仕様: 安全→面積→ターゲット→自由走行）。
        //   段階1〜3で旋回が確定済み（chosenTurn）の場合は上書きしない。
        //   発火条件は「直進が安全（sStraight >= AI_SAFETY_TOL）」のみ。旋回候補（turnIdx）の有無には依存しない
        //   （直進が安全なほど旋回候補は除外されて turnIdx=-1 になり、sTurn が未定義になるため）。
        if (!emergency && !chosenTurn && sStraight >= C.AI_SAFETY_TOL) {
            // 直進が安全であれば、自由走行の機会を与える
            // 個人の次回発火フレームに達した場合に評価（間隔は5-20秒ランダム）
            if (state.frame >= self.nextFreeRideFrame) {
                // 独立した安全旋回候補を生成し、深さ優先で評価を実施
                var safeIndices = []; // 安全な方向（左・右）のみを保持
                // cands[1] = 左折, cands[2] = 右折
                if (safes[1] > 2 && deepSafes[1] > 10)
                    safeIndices.push(1);
                if (safes[2] > 2 && deepSafes[2] > 10)
                    safeIndices.push(2);
                if (safeIndices.length > 0) {
                    var frIdx;
                    // 個性に応じた方向選択（執拗型＝ターゲット接近、逃避型＝ターゲットからの遠ざかり）
                    // closings[] は執拗型なら接近度、逃避型なら距離（大きいほどその個性に合致）
                    if (target && (behav === '執拗型' || behav === '逃避型')) {
                        var bestClosing = -Infinity;
                        frIdx = safeIndices[0];
                        for (var fsi = 0; fsi < safeIndices.length; fsi++) {
                            var si = safeIndices[fsi];
                            if (closings[si] > bestClosing) {
                                bestClosing = closings[si];
                                frIdx = si;
                            }
                        }
                    }
                    else if (target && behav === 'きまぐれ型' && self.kimagureSub &&
                        (self.kimagureSub === '執拗型' || self.kimagureSub === '逃避型')) {
                        var bestClosing = -Infinity;
                        frIdx = safeIndices[0];
                        for (var fsi2 = 0; fsi2 < safeIndices.length; fsi2++) {
                            var si2 = safeIndices[fsi2];
                            if (closings[si2] > bestClosing) {
                                bestClosing = closings[si2];
                                frIdx = si2;
                            }
                        }
                    }
                    else {
                        // 標準型（またはターゲット不在）：安全な候補からランダムに選択（単調な動作を防ぐ）
                        frIdx = safeIndices[Math.floor(Math.random() * safeIndices.length)];
                    }
                    var frNxt = cands[frIdx];
                    var frSafe = safeSteps(frNxt, frNxt, self, state, false); // TODO(type): frNxt is direction number, not Point; original JS passes number as fromPos
                    var frDeep = safeStepsStatic(frNxt, frNxt, self, state, false, C.AI_DEEP_SAFE_LOOKAHEAD); // TODO(type): same as above
                    // 安全な自由走行方向のみ評価（3ステップ以内の衝突を回避）
                    if (frSafe > 2 && frDeep > 10) {
                        bestDir = frNxt;
                        chosenTurn = true;
                        stage = 's5-free';
                        self.lastFreeRideTime = state.frame;
                        // 次回発火間隔を5-20秒ランダムに設定（仕様書どおり）
                        self.nextFreeRideFrame = nextFreeRideAt(state.frame);
                        if (C.DEBUG.enabled && C.DEBUG.EVAL)
                            C.dlog('EVAL', '[DEBUG] AI free ride: p=' + self.id + ' freeTurn=' + frNxt + ' safes=' + frSafe + ' deepSafes=' + frDeep);
                    }
                }
                // 発火しなくても次回の間隔を設定（安全な候補がなかった場合も次回はランダムに評価）
                if (!chosenTurn) {
                    self.nextFreeRideFrame = nextFreeRideAt(state.frame);
                }
            }
        }
        // 旋回確定時の記録
        if (chosenTurn && bestDir !== dir) {
            self.lastTurnType = emergency ? 'emerg' : 'normal';
            if (emergency)
                STAT.emerg++;
            else
                STAT.turn++;
            if (C.DEBUG.enabled && C.DEBUG.AI) {
                C.dlog('AI', '[AI_TURN] p=' + self.id + ' @f' + state.frame + ' from=' + dir + ' to=' + bestDir + ' stage=' + stage + ' emergency=' + emergency + ' safes=[S:' + safes[0] + ',L:' + safes[1] + ',R:' + safes[2] + '] deepSafes=[S:' + deepSafes[0] + ',L:' + deepSafes[1] + ',R:' + deepSafes[2] + '] areas=[S:' + areas[0] + ',L:' + areas[1] + ',R:' + areas[2] + ']');
            }
        }
        else if (!chosenTurn) {
            if (C.DEBUG.enabled && C.DEBUG.AI) {
                C.dlog('AI', '[AI_STRAIGHT] p=' + self.id + ' @f' + state.frame + ' dir=' + dir + ' stage=' + stage + ' emergency=' + emergency + ' safes=[S:' + safes[0] + ',L:' + safes[1] + ',R:' + safes[2] + '] deepSafes=[S:' + deepSafes[0] + ',L:' + deepSafes[1] + ',R:' + deepSafes[2] + '] areas=[S:' + areas[0] + ',L:' + areas[1] + ',R:' + areas[2] + ']');
            }
        }
        self.lastEvalStage = stage; // 検証用: 決定した段階
        // 進路決定は最短でも次回再評価までクールダウン。
        // クールダウン中は直進を維持し、毎フレームの再評価によるコロコロ旋回を防止する。
        // 直進が即死（safes[0] <= 0）の場合のみ短縮クールダウンを適用。
        var useEmergencyCooldown = emergency && safes[0] <= 0;
        self.nextTurnFrame = state.frame + (useEmergencyCooldown ? C.AI_TURN_COOLDOWN_EMERG : C.AI_TURN_COOLDOWN);
        self.lastDecisionDir = bestDir; // 検証用: 最終判断の方向
        self.lastDecisionFrame = state.frame;
        return bestDir;
    }
    function dist(a, b) { var dx = a.x - b.x, dy = a.y - b.y; return Math.sqrt(dx * dx + dy * dy); }
    function distCenter(p) {
        var dx = p.x - ARENA_CELL / 2, dy = p.y - ARENA_CELL / 2;
        return Math.sqrt(dx * dx + dy * dy);
    }
    return {
        rollPersonality: rollPersonality,
        rollKimagureSub: rollKimagureSub,
        personalityLabel: personalityLabel,
        stats: STAT,
        decide: decide
    };
})();
//# sourceMappingURL=ai.js.map