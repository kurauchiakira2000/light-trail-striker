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
  var ARENA = C.ARENA;

  // 判定分岐の統計（検証用）
  var STAT = { turn: 0, emerg: 0, hold: 0, margin: 0 };

  /* ---------------- 個性の抽選 ---------------- */
  // ゲームスタート時 / リトライ時に各CPU独立の一様乱数で25%同確率抽選（重複可・前回不引き継）
  function rollPersonality() {
    var r = Math.random();
    if (r < 0.25) return '標準型';
    if (r < 0.50) return '執拗型';
    if (r < 0.75) return '逃避型';
    return 'きまぐれ型';
  }

  // きまぐれ型: 10秒ごとに 標準/執拗/逃避 から等確率で再抽選
  function rollKimagureSub() {
    var r = Math.random();
    if (r < 1 / 3) return '標準型';
    if (r < 2 / 3) return '執拗型';
    return '逃避型';
  }

  // 表示用の現在の個性文字列
  function personalityLabel(p) {
    if (p.personality === 'きまぐれ型') return 'きまぐれ型(' + p.kimagureSub + ')';
    return p.personality;
  }

  /* ---------------- ユーティリティ ---------------- */
  function cellIdx(x, y) { return y * ARENA + x; }
  function cellOf(v) { return Math.floor(v + 0.5); }   // セル中心＝整数グリッド座標

  // 位置座標は後端基準: ボックス中心 = pos + 進行方向×6px
  function bikeBox(pos, dir) {
    var horiz = (dir === 1 || dir === 3);
    var hl = horiz ? C.BIKE_LEN / 2 : C.BIKE_WID / 2;
    var hw = horiz ? C.BIKE_WID / 2 : C.BIKE_LEN / 2;
    var cx = pos.x + C.DIRS[dir].x * (C.BIKE_LEN / 2);
    var cy = pos.y + C.DIRS[dir].y * (C.BIKE_LEN / 2);
    return { x1: cx - hl, x2: cx + hl, y1: cy - hw, y2: cy + hw };
  }

  // pos から dir に1px進んだ位置（直進）
  function step(pos, dir) {
    var d = C.DIRS[dir];
    return { x: pos.x + d.x, y: pos.y + d.y };
  }

  // 旋回フレームの後端位置: 新後端 = 後端 + 旧進行方向×6 - 新進行方向×5
  //（＝旋回瞬間の中心（屈曲点）を経由して新後端へジャンプする）
  function turnStep(pos, fromDir, toDir) {
    var a = C.DIRS[fromDir], b = C.DIRS[toDir];
    var h = C.BIKE_LEN / 2;
    return { x: pos.x + a.x * h - b.x * (h - 1), y: pos.y + a.y * h - b.y * (h - 1) };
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
    if (b.x1 <= 0 || b.x2 >= ARENA || b.y1 <= 0 || b.y2 >= ARENA) return true;
    var cx1 = cellOf(b.x1), cx2 = cellOf(b.x2);
    var cy1 = cellOf(b.y1), cy2 = cellOf(b.y2);
    var hitWall = false;
    for (var cy = cy1; cy <= cy2 && !hitWall; cy++) {
      if (cy < 0 || cy >= ARENA) return true;
      for (var cx = cx1; cx <= cx2; cx++) {
        if (cx < 0 || cx >= ARENA) return true;
        var idx = cellIdx(cx, cy);
        var owner = state.grid[idx];
        if (owner === 0) continue;
        if (self && owner === self.id + 1) {
          // strictSelf: テールウィンドウ例外を適用せず、自機軌跡を常に障害物とみなす
          if (!strictSelf &&
              ((((state.playFrame + (frameOffset || 0)) - state.trailSeq[idx]) & 0xFFFF) <= C.TAIL_WINDOW)) continue;
        }
        hitWall = true;
        break;
      }
    }
    if (hitWall) return true;
    // 他プレイヤーのバイク本体との衝突チェック（5.2: 衝突を可能な限り回避）
    // 先読みステップ数分だけ他機の移動を予測する（対向衝突の回避）
    var fo = frameOffset || 0;
    for (var i = 0; i < state.players.length; i++) {
      var o = state.players[i];
      if (o === self) continue;
      if (o.state !== 'ride' && o.state !== 'spin') continue;
      var ox = o.x, oy = o.y;
      if (o.state === 'ride') {
        var od = C.DIRS[o.dir];
        ox += od.x * fo; oy += od.y * fo;
      }
      var ob = bikeBox({ x: ox, y: oy }, o.dir);
      if (!(b.x2 < ob.x1 || b.x1 > ob.x2 || b.y2 < ob.y1 || b.y1 > ob.y2)) return true;
    }
    // 爆発範囲の回避（5.2: 爆発範囲を可能な限り回避）
    // 爆発は毎サイクル1px拡大するため先読み分の拡大も織り込む
    for (var i = 0; i < state.players.length; i++) {
      var o = state.players[i];
      if (o === self) continue;
      if (o.state !== 'explode') continue;
      var er = o.expl.r + (o.expl.growing ? fo : 0);
      if (er > o.expl.max) er = o.expl.max;
      var dx = b.x1 + (b.x2 - b.x1) / 2 - o.expl.x;
      var dy = b.y1 + (b.y2 - b.y1) / 2 - o.expl.y;
      if (Math.sqrt(dx * dx + dy * dy) < er + 4) return true;
    }
    return false;
  }

  // 進める安全なステップ数（0 = 直後衝突）。逆方向は呼び出し側で除外する。
  // checkStart: true の場合、開始位置そのもの（旋回後のジャンプ位置等）の
  //  当たり判定も行い、そこが既に塞がっていれば 0 を返す。
  // limit: 先読み上限。AI_LOOKAHEAD(24)では「24以上安全」が飽和して
  //   自機軌跡の袋路（デッドエンド）を見抜けないため、
  //   詳細評価では AI_SAFE_LOOKAHEAD(48) まで先読みする。
  function safeSteps(fromPos, dir, self, state, checkStart, limit) {
    var lim = limit || C.AI_LOOKAHEAD;
    var pos = fromPos;
    if (checkStart && hits(pos, dir, self, state, 0)) return 0;
    for (var i = 1; i <= lim; i++) {
      pos = step(pos, dir);
      if (hits(pos, dir, self, state, i)) return i - 1;
    }
    return lim;
  }

  // 静的障害物（外壁・軌跡グリッド）のみを見る当たり判定。
  //   他機バイク・爆発は含めない（遠方では挙動が予測できず外挿が誤判定になるため）。
  function hitsStatic(pos, dir, self, state, frameOffset) {
    var b = bikeBox(pos, dir);
    if (b.x1 <= 0 || b.x2 >= ARENA || b.y1 <= 0 || b.y2 >= ARENA) return true;
    var cx1 = cellOf(b.x1), cx2 = cellOf(b.x2);
    var cy1 = cellOf(b.y1), cy2 = cellOf(b.y2);
    for (var cy = cy1; cy <= cy2; cy++) {
      if (cy < 0 || cy >= ARENA) return true;
      for (var cx = cx1; cx <= cx2; cx++) {
        if (cx < 0 || cx >= ARENA) return true;
        var idx = cellIdx(cx, cy);
        var owner = state.grid[idx];
        if (owner === 0) continue;
        if (self && owner === self.id + 1) {
          // 深い先読み（デッドエンド予測）用: テールウィンドウ内も「将来の衝突点」として扱う
          //   （現実の衝突判定は shallow の hits() で行うため、ここは安全距離の推定のみを対象にする）
          return true;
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
    if (checkStart && hitsStatic(pos, dir, self, state, 0)) return 0;
    for (var i = 1; i <= lim; i++) {
      pos = step(pos, dir);
      if (hitsStatic(pos, dir, self, state, i)) return i - 1;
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
  var visitGen = new Int32Array(ARENA * ARENA);
  var depthBuf = new Int32Array(ARENA * ARENA);
  var queueBuf = new Int32Array(ARENA * ARENA);
  var curGen = 0;

  /* 生存空間の評価用シード位置.
   *   候補の「後端位置」は自機軌跡（中心線）上にあるため、そのままフラッドフィルの
   *   起点にすると「埋まっているセル」判定で面積が常に0になり、
   *   直進候補と旋回候補の面積比較が成立しなくなる。
   *   そこでバイク箱の先端（後端＋進行方向×BIKE_LEN）からさらに前方へ走査し、
   *   最初に空きセルとなった位置を起点とする。
   *   これにより「進行方向の前方にある開放空間」を正しく評価できる。
   *   注意: 後方へ走査すると自機の体（後端〜中心の軌跡セル）に当たり
   *         起点が進行方向の背後になり、面積の向きが反転するため不可。 */
  function floodSeed(nxt, dir, state) {
    var d = C.DIRS[dir];
    // 先端から前方へ最大 AI_FAR_LOOKAHEAD まで走査して最初の空きセルを探す
    for (var k = 0; k <= C.AI_FAR_LOOKAHEAD; k++) {
      var px = nxt.x + d.x * (C.BIKE_LEN + k);
      var py = nxt.y + d.y * (C.BIKE_LEN + k);
      var cx = cellOf(px), cy = cellOf(py);
      if (cx < 0 || cx >= ARENA || cy < 0 || cy >= ARENA) return null;
      if (state.grid[cellIdx(cx, cy)] === 0) return { x: px, y: py };
    }
    return null;
  }

  // seed: floodSeed の戻り値（空きセル）
  // 戻り値: 半径 AI_FLOOD_RADIUS 以内の自由セル数（= 前方の広さ）
  // 自分自身の直近軌跡（テールウィンドウ内）はゲーム上は障害物ではないので通過可とする。
  function floodArea(seed, state, self) {
    if (!seed) return 0;
    var sx = cellOf(seed.x), sy = cellOf(seed.y);
    if (sx < 0 || sx >= ARENA || sy < 0 || sy >= ARENA) return 0;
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
      if (d >= maxDepth) continue;      // 深さ上限: これ以上は数えない
      count++;
      if (count >= C.AI_FLOOD_CAP) return C.AI_FLOOD_CAP;   // 十分広いとみなして打ち切り
      var x = idx % ARENA, y = (idx - x) / ARENA;
      if (x > 0) pushCell(idx - 1, d + 1);
      if (x < ARENA - 1) pushCell(idx + 1, d + 1);
      if (y > 0) pushCell(idx - ARENA, d + 1);
      if (y < ARENA - 1) pushCell(idx + ARENA, d + 1);
    }
    function pushCell(n, nd) {
      if (visitGen[n] === gen) return;
      var owner = state.grid[n];
      if (owner !== 0) {
        // 自機のテールウィンドウ内の軌跡はゲーム上は衝突しないので通過可
        if (!self || owner !== self.id + 1) return;
        var age = ((state.playFrame) - state.trailSeq[n]) & 0xFFFF;
        if (age > C.TAIL_WINDOW) return;
      }
      visitGen[n] = gen;
      depthBuf[n] = nd;
      queueBuf[tail++] = n;
    }
    return count;
  }

  // 自機軌跡の近接リスク（自作の袋小路防止・5.2-6）:
  //   旋回先の周囲。自機軌跡が近い（＝視界が塞がれている）ほどリスクが高い。
  //   単位は「周囲何セルが自機軌跡で埋まっているか」。
  function selfTrailRisk(pos, self, state) {
    var cx = cellOf(pos.x), cy = cellOf(pos.y);
    var r = 4;   // 半径4セル（≒12px）圏内
    var n = 0;
    for (var y = cy - r; y <= cy + r; y++) {
      if (y < 0 || y >= ARENA) continue;
      for (var x = cx - r; x <= cx + r; x++) {
        if (x < 0 || x >= ARENA) continue;
        if (state.grid[cellIdx(x, y)] === self.id + 1) n++;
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
        if (cy < 0 || cy >= ARENA) continue;
        for (var cx = cx1; cx <= cx2; cx++) {
          if (cx < 0 || cx >= ARENA) continue;
          var idx = cellIdx(cx, cy);
          if (state.grid[idx] !== self.id + 1) continue;
          // テールウィンドウ内は実際に衝突しない（ゲームと同一ルール）ので除外
          var age = ((state.playFrame + i) - state.trailSeq[idx]) & 0xFFFF;
          if (age <= C.TAIL_WINDOW) continue;
          return i - 1;   // この位置で自機軌跡に当たる
        }
      }
    }
    return -1;
  }

  /* ---------------- ターゲット認識 ---------------- */
  // 自機から半径20px以内の他プレイヤーのうち最も近い者
  function findTarget(self, state) {
    var best = null, bestD = C.AI_TARGET_RADIUS;
    for (var i = 0; i < state.players.length; i++) {
      var o = state.players[i];
      if (o === self) continue;
      if (o.state !== 'ride') continue;
      var dx = o.x - self.x, dy = o.y - self.y;
      var d = Math.sqrt(dx * dx + dy * dy);
      if (d <= C.AI_TARGET_RADIUS && d < bestD) { bestD = d; best = o; }
    }
    return best;
  }

  /* ---------------- 主思考 ---------------- */
  // 戻り値: 移動先の方向 (0..3)。180度反転は絶対に返さない。
  function decide(self, state) {
    var dir = self.dir;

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
    // 直進安全度の記録（検証用）: 最後に評価した時点の直進の安全ステップ数を保持
    self.lastEvalFrame = state.frame;
    self.lastEvalStraightSafe = sNow;
    self.lastEvalTurnSafe = -1;

    // (0) 進路再評価のタイミング制御（5.2-6）:
    //   再評価は「クールダウン中かつ直進安全度が AI_TURN_EMERGENCY 以下」の場合のみ。
    //   安定した直進（安全度高）はクールダウンを維持し、毎フレーム再評価しない。
    //   「緊急」（直進が数ステップ以内に衝突する真の危険）は AI_EMERG_CRITICAL 以下に限定する。
    //   実測では緊急フラグがほぼ常時立っていたため、旋回判断が毎フレーム Berserk に
    //   再検討され、方向の振動（ジグザグ）が発生していた。
    var reval = false;
    if (inCooldown && sNow <= C.AI_TURN_EMERGENCY) {
      reval = true;
    }
    var emergency = reval && sNow <= C.AI_EMERG_CRITICAL;
    self.lastEvalInCd = inCooldown;
    self.lastEvalEmergency = emergency;
    // 緊急時の最小決定間隔（AI_EMERG_COOLDOWN）:
    //   真の緊急（直進が AI_EMERG_CRITICAL ステップ以内に衝突）のみ対象とし、
    //   間隔 waited ずに即再評価する（安全優先）。
    if (emergency) self.lastEmergencyFrame = state.frame;   // 緊急評価の実施時刻を記録
    // クールダウン中かつ再評価条件を満たさない場合は、直進を維持して終了する。
    //   （ここで評価へ進むとクールダウンを無視した旋回が発生し、方向が振動する）
    if (inCooldown && !reval) {
      STAT.hold++;
      self.lastDecisionDir = dir;
      self.lastDecisionFrame = state.frame;
      return dir;
    }

    // 候補は「直進 / 左折 / 右折」のみ（逆方向＝180度反転は絶対入力禁止）
    var cands = [dir, (dir + 3) % 4, (dir + 1) % 4];

    // ---- ターゲット認識: 半径20px以内の最接近者 ----
    var target = findTarget(self, state);
    self.aiTarget = target;   // 表示・デバッグ用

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
      safes.push(safeSteps(np, cd0, self, state, true));
      // 深い先読み（AI_SAFE_LOOKAHEAD）: 24で飽和する shallow 値の空白を埋め、
      // 「前方が袋路で塞がっている」ケースを視認できるようにする。
      //   静的障害物（外壁・軌跡）のみを見る: 他機・爆発の遠方外挿は誤判定になるため。
      deepSafes.push(safeStepsStatic(np, cd0, self, state, true, C.AI_SAFE_LOOKAHEAD));
    }
    var bestS = Math.max(safes[0], safes[1], safes[2]);
    // 評価結果の記録（検証用）: 直進/旋回それぞれの安全ステップ数
    self.lastEvalStraightSafe = safes[0];
    self.lastEvalTurnSafe = Math.max(safes[1], safes[2]);
    self.lastEvalSafes = [safes[0], safes[1], safes[2]];
    self.lastEvalAreas = [0, 0, 0];
    self.lastEvalSelfAhead = [-1, -1, -1];
    if (bestS <= 0) return dir;   // 回避不能なら現方向を維持（逆走は絶対禁止）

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
    //   stage3（ターゲット接近）で使う。ターゲット不在時は0。
    var closings = [0, 0, 0];
    if (target) {
      var lead = {
        // 後端基準: 先回り点はターゲットの先端（座標 + 進行方向×12px）
        x: target.x + C.DIRS[target.dir].x * C.BIKE_LEN,
        y: target.y + C.DIRS[target.dir].y * C.BIKE_LEN
      };
      var dNow = dist(curPos, lead);
      for (var ic = 0; ic < 3; ic++) {
        closings[ic] = dNow - dist(nxts[ic], lead);   // 大きいほど接近している
        // 個性の評価軸（5.2-3）:
        //   執拗型＝ターゲット本体への接近 / 逃避型＝ターゲットからの距離 / 標準型＝先回り
        var dTgtNow = dist(curPos, target);
        var dTgt = [0, 0, 0];
        for (var itg = 0; itg < 3; itg++) {
          dTgt[itg] = dist(nxts[itg], target);
        }
      }
    }

    // (3) 第二段階: 広域面積（生存空間）を候補ごとに算出（5.2-4）
    //   起点は自機軌跡上のセルを避けるため floodSeed で決定する
    var areas = [0, 0, 0];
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
    var bestDir = dir;
    var chosenTurn = false;

    // 直進側の指標
    //   安全性比較には deep 安全度を使う（shallow は 24 で飽和し、
    //   「袋路へ突き進む直進」と「完全に開けた直進」を区別できないため）。
    var sStraight = deepSafes[0];
    var aStraight = areas[0];
    // 旋回候補のうち評価可能な最良候補を、段階ごとに評価する
    var turnIdx = -1;
    for (var it = 1; it < 3; it++) {
      if (turnIdx < 0) { turnIdx = it; continue; }
      // 段階1（安全性）を優先して候補を選ぶ
      if (deepSafes[it] > deepSafes[turnIdx]) turnIdx = it;
      else if (deepSafes[it] === deepSafes[turnIdx]) {
        // 安全ステップ数が同点なら、面積と自機軌跡の近さで決める
        if (areas[it] > areas[turnIdx]) turnIdx = it;
        else if (areas[it] === areas[turnIdx] && selfAhead[it] > selfAhead[turnIdx]) turnIdx = it;
      }
    }

    if (turnIdx >= 0) {
      var sTurn = deepSafes[turnIdx];
      var aTurn = areas[turnIdx];
      // 段階1: 衝突回避（安全に進める距離）
      //   直進との安全ステップ差が AI_SAFETY_TOL 以内なら「同格」として段階2へ進む
      //   差が AI_SAFETY_TOL を超えるなら、安全な側を最優先で採用（5.1・5.2-5）
      var safeDiff = sTurn - sStraight;
      if (emergency) {
        // 緊急時は「直進より AI_EMERG_IMPROVE 以上安全」の場合のみ旋回
        if (safeDiff >= C.AI_EMERG_IMPROVE) {
          bestDir = cands[turnIdx];
          chosenTurn = true;
        } else {
          STAT.margin++;
        }
      } else if (safeDiff > C.AI_SAFETY_TOL) {
        // 段階1で有意差: 安全側へ切り替える
        bestDir = cands[turnIdx];
        chosenTurn = true;
      } else if (safeDiff >= -C.AI_SAFETY_TOL) {
        // 段階1同格 → 段階2: 広域面積
        var areaDiff = aTurn - aStraight;
        if (areaDiff >= C.AI_AREA_DIFF) {
          bestDir = cands[turnIdx];
          chosenTurn = true;
        } else if (areaDiff <= -C.AI_AREA_DIFF) {
          // 直進のほうが明らかに広い → 旋回しない
          STAT.margin++;
        } else {
          // 段階2も同格 → 段階3: ターゲット接近（5.2-3 個性別の評価軸）
          //   執拗型＝ターゲット本体への接近 / 逃避型＝ターゲットからの距離
          //   標準型・きまぐれ型＝先回り（Boxing）
          var evalTurn = 0, evalStraight = 0;
          if (target) {
            if (behav === '執拗型') {
              evalTurn = -dTgt[turnIdx] * 3.0;
              evalStraight = -dTgt[0] * 3.0;
            } else if (behav === '逃避型') {
              evalTurn = dTgt[turnIdx] * 2.0;
              evalStraight = dTgt[0] * 2.0;
            } else {
              evalTurn = closings[turnIdx] * 1.2;
              evalStraight = closings[0] * 1.2;
            }
          } else if (behav === '標準型') {
            // ターゲット不在時は中央寄せを優先（広域確保とのバランス）
            evalTurn = (distCenter(curPos) - distCenter(nxts[turnIdx])) * 1.5;
            evalStraight = (distCenter(curPos) - distCenter(nxts[0])) * 1.5;
          }
          var turnMargin = target ? C.AI_CHASE_MARGIN : C.AI_TURN_MARGIN;
          // 評価差がマージン以上なら旋回（僅差では直進維持）
          if (evalTurn - evalStraight >= turnMargin) {
            bestDir = cands[turnIdx];
            chosenTurn = true;
          } else {
            // 僅差では直進維持（無駄な旋回・ジグザグ防止）
            STAT.margin++;
          }
        }
      } else {
        // 直進の方が明らかに安全 → 旋回しない
        STAT.margin++;
      }
    }

    // 旋回確定時の記録
    if (chosenTurn && bestDir !== dir) {
      self.lastTurnType = emergency ? 'emerg' : 'normal';
      if (emergency) STAT.emerg++; else STAT.turn++;
    }

    // 進路決定は最短でも次回再評価まで12サイクル（直進維持の決定も含め、決定は12サイクル毎以下）
    self.nextTurnFrame = state.frame + C.AI_TURN_COOLDOWN;
    self.lastDecisionDir = bestDir;   // 検証用: 最終判断の方向
    self.lastDecisionFrame = state.frame;

    return bestDir;
  }

  function dist(a, b) { var dx = a.x - b.x, dy = a.y - b.y; return Math.sqrt(dx * dx + dy * dy); }
  function distCenter(p) {
    var dx = p.x - ARENA / 2, dy = p.y - ARENA / 2;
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
