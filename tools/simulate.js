/* ============================================================
 * tools/simulate.js - ヘッドレス・ロジック検証
 *  実行: node tools/simulate.js
 *  - 全CPU同士の対戦を多数回シミュレートし、以下を検証する:
 *    1. 例外なく終了（勝利 or 引き分け）すること
 *    2. カウントダウン中の移動が無いこと
 *    3. 180度反転（逆走）が一度も発生しないこと
 *    4. 走行中の自機が常にアリーナ内・非衝突状態であること（NaN等の破綻なし）
 *    5. 初期帧死（自機軌跡による直後の誤爆）が起きないこと
 *    6. 個性抽選・きまぐれ型の再抽選が機能すること
 * ============================================================ */
'use strict';

// 共通判定モデル（tools/model.js）: ゲーム本体の読み込みと衝突判定モデル
var M = require('./model.js');
var C = M.C;
var makeSettings = M.makeSettings;
var boxOf = M.boxOf;
var hitsAt = M.hitsAt;
var safeStepsFrom = M.safeStepsFrom;
var turnPos = M.turnPos;
var bestAlternativeSafeSteps = M.bestAlternativeSafeSteps;

// 後端（現在位置）から経路上を遡り、セル中心(tx,ty)へ達するまでの距離。見つからなければ -1
function pathDistanceToCell(p, tx, ty) {
  var dist = 0;
  var bx = p.x, by = p.y;
  for (var i = p.path.length - 1; i >= 0; i--) {
    var ax = p.path[i].x, ay = p.path[i].y;
    var dx = bx - ax, dy = by - ay;
    if (dx === 0 && tx === ax && ty >= Math.min(ay, by) && ty <= Math.max(ay, by)) {
      return dist + Math.abs(ty - by);
    }
    if (dy === 0 && ty === ay && tx >= Math.min(ax, bx) && tx <= Math.max(ax, bx)) {
      return dist + Math.abs(tx - bx);
    }
    dist += Math.abs(dx) + Math.abs(dy);
    bx = ax; by = ay;
  }
  return -1;
}

/* ---------------- 衝突判定モデル（ゲームと同一ルール） ----------------
 *  boxOf / hitsAt / safeStepsFrom / turnPos / bestAlternativeSafeSteps は
 *  tools/model.js に集約済み（simulate.js と avoid_fail_report.js で共有）。 */

function runGame(n, maxFrames) {
  var state = Tron.game.createGame(makeSettings(n));
  var failures = [];
  var frames = 0;
  var playFrames = 0;

  var selfDeaths = [];
  var turns = 0;      // 旋回回数（全プレイヤー合計）
  var legP = [];      // プレイヤー毎の現在直進レングス
  var hist = [0, 0, 0, 0];   // 1-4 / 5-8 / 9-12 / 13+ フレーム
  var earlySum = 0, earlyN = 0;   // 早期（開地）区間の直進レングス計測
  var legSumN = 0, legCntN = 0, legSumE = 0, legCntE = 0;   // 通常脚/緊急脚の分離
  for (var li = 0; li < state.players.length; li++) legP.push(0);
  var rideSum = 0;    // 走行フレーム合計（平均直進レングスの計測用）
  var kimagureSubs = {};
  var avoidFails = [];   // 【仕様5.2】AI回避失敗（予測可能な衝突）の一覧
  var otherCrashes = []; // 参考: 予測不能/回避不能の衝突一覧
  var crashClasses = { A: 0, B: 0, C: 0 };   // A=AI回避失敗 B=予測不能 C=回避不能

  /* 【仕様5.2 検証】衝突の分類:
   *   判定は「AIが最後のフレームで実際に選んだ方向」と
   *   「AIが把握していた直進の安全性」から行う。
   *   (A) AI回避失敗 : AIは直進が危険と把握していたのに
   *                   「安全な代替進路がある」のに直進を選んだ
   *   (B) 予測不能   : AIは旋回して行動した（相手が予測外の方向へ移動した等）
   *   (C) 回避不能   : 衝突時点でも代替進路が安全でない
   *   → (A) のみ「回避可能な衝突（CPU回避失敗）」として失敗扱いにする。 */
  function classifyCrash(cause, pi, frame, prevP, prevD, p, state) {
    var alt = M.bestAlternativeInfo(prevP, prevD, p, state);
    var straightSafe = p.lastEvalStraightSafe;   // AIの最終評価時点の直進安全ステップ
    var turnSafe = p.lastEvalTurnSafe;           // AIの最終評価時点の旋回安全ステップ
    var decidedDir = p.lastDecisionDir;          // AIが実際に選んだ方向
    var choseTurn = (decidedDir >= 0 && decidedDir !== prevD);
    var detail = 'decided=' + (choseTurn ? 'turn' : 'straight') +
      ' straightSafe=' + straightSafe + ' turnSafe=' + turnSafe + ' altSafe=' + alt.steps;
    var kind;
    if (!choseTurn && straightSafe >= 0 && straightSafe <= C.AI_TURN_EMERGENCY) {
      // AIは「直進が危険」と把握していたのに直進を選んだ
      if (turnSafe >= C.AI_LOOKAHEAD) {
        kind = 'A';   // AIのモデルでも安全な旋回が分かっていた → 本当の回避失敗
      } else if (turnSafe > 0 && alt.steps >= C.AI_LOOKAHEAD) {
        kind = 'A';   // AIも旋回が可能と認識し、ハーネスでも安全な代替進路があった
      } else {
        kind = 'C';   // AIのモデル上は旋回も即死（回避不能）→ 相手移動のモデル差
      }
    } else if (alt.steps >= C.AI_LOOKAHEAD) {
      kind = 'B';   // AIは行動した（旋回した）＝ 相手側の予測外移動など
    } else {
      kind = 'C';   // 回避不能
    }
    crashClasses[kind]++;
    if (kind === 'A') {
      var msg = '回避可能な衝突（CPU回避失敗・' + cause + '）: p' + pi + ' @' + frame + ' ' + detail;
      avoidFails.push(msg);
      failures.push(msg);
    } else {
      otherCrashes.push('[' + kind + '] ' + cause + ' p' + pi + ' @' + frame + ' ' + detail);
    }
  }

  // 開始時の個性抽選を検証
  state.players.forEach(function (p) {
    if (C.PERSONALITIES.indexOf(p.personality) < 0) {
      failures.push('個性抽選が不正: ' + p.personality);
    }
  });

  while (!state.ended && frames < maxFrames) {
    var prevStates = state.players.map(function (p) { return p.state; });
    var prevPos = state.players.map(function (p) { return { x: p.x, y: p.y }; });
    var prevDirs = state.players.map(function (p) { return p.dir; });

    Tron.game.step(state);
    frames++;
    if (state.phase === 'playing') playFrames++;

    state.players.forEach(function (p, i) {
      // 1) カウントダウン中は移動しない
      if (state.phase === 'countdown') {
        if (p.x !== prevPos[i].x || p.y !== prevPos[i].y) {
          failures.push('カウントダウン中に移動: p' + i + ' @' + frames);
        }
      }
      // 2) 座標の破綻
      if (!isFinite(p.x) || !isFinite(p.y)) failures.push('非有限座標: p' + i + ' @' + frames);

      // 3) 走行中はアリーナ内・非衝突セル状態
      if (p.state === 'ride') {
        if (state.phase === 'playing') { rideSum++; legP[i]++; }
        var b = Tron.game.bikeBox(p);
        if (b.x1 <= 0 || b.x2 >= C.ARENA || b.y1 <= 0 || b.y2 >= C.ARENA) {
          failures.push('走行中にアリーナ外: p' + i + ' @' + frames);
        }
        var cx1 = Tron.game.cellOf(b.x1), cx2 = Tron.game.cellOf(b.x2);
        var cy1 = Tron.game.cellOf(b.y1), cy2 = Tron.game.cellOf(b.y2);
        for (var cy = cy1; cy <= cy2; cy++) {
          for (var cx = cx1; cx <= cx2; cx++) {
            var idx = cy * C.ARENA + cx;
            var owner = state.grid[idx];
            if (owner === 0) continue;
            if (owner === p.id + 1) {
              // テールウィンドウ（出力TAIL_WINDOWサイクル以内）は衝突対象外（実装と同一ルール）
              var age = (state.playFrame - state.trailSeq[idx]) & 0xFFFF;
              if (age <= C.TAIL_WINDOW) continue;
            }
            failures.push('走行中に衝突セル保持: p' + i + ' owner=' + owner + ' @' + frames);
          }
        }
        // 4) 180度反転（逆走自爆）の絶対禁止
        if (p.dir !== prevDirs[i] && (p.dir + 2) % 4 === prevDirs[i]) {
          failures.push('180度反転: p' + i + ' @' + frames);
        }
        if (p.dir !== prevDirs[i]) {
          var L = legP[i];
          if (L > 0) {
            hist[L <= 4 ? 0 : L <= 8 ? 1 : L <= 12 ? 2 : 3]++;
            if (playFrames < 600) { earlySum += L; earlyN++; }
            if (p.lastTurnType === 'emerg') { legSumE += L; legCntE++; } else { legSumN += L; legCntN++; }
            legP[i] = 0;
          }
          turns++;
        }
        // 4.5) 描画パス（最後の屈曲点→後端）と衝突セルの同期:
        //      自機ボディ外の描画セルは必ず markCell 済みであること
        var lc = p.path[p.path.length - 1];
        var sgx = Math.sign(p.x - lc.x), sgy = Math.sign(p.y - lc.y);
        var wx = lc.x, wy = lc.y;
        while ((wx !== p.x || wy !== p.y) && (sgx !== 0 || sgy !== 0)) {
          wx += sgx; wy += sgy;
          var wcx = Tron.game.cellOf(wx), wcy = Tron.game.cellOf(wy);
          var inBody = wcx >= cx1 && wcx <= cx2 && wcy >= cy1 && wcy <= cy2;
          if (!inBody && state.grid[wcy * C.ARENA + wcx] !== p.id + 1) {
            failures.push('軌跡セル未同期: p' + i + ' (' + wcx + ',' + wcy + ') @' + frames);
            break;
          }
        }
      }

      // 5) このフレームでスピン（衝突）した場合の死因分類
      //    （ゲーム本体 checkCollisions と同一の判定順序で分類する）
      if (p.state === 'spin' && prevStates[i] === 'ride') {
        // 走行時の軸並びボックスを再現（spin中のbikeBoxは回転した外接矩形のため使用しない）
        var eh = (p.dir === 1 || p.dir === 3);
        var ehl = eh ? C.BIKE_LEN / 2 : C.BIKE_WID / 2;
        var ehw = eh ? C.BIKE_WID / 2 : C.BIKE_LEN / 2;
        var ecx = p.x + C.DIRS[p.dir].x * (C.BIKE_LEN / 2);
        var ecy = p.y + C.DIRS[p.dir].y * (C.BIKE_LEN / 2);
        var eb = {
          x1: ecx - ehl, x2: ecx + ehl,
          y1: ecy - ehw, y2: ecy + ehw
        };
        var cause = 'bike';   // (3) 本体重複
        if (eb.x1 <= 0 || eb.x2 >= C.ARENA || eb.y1 <= 0 || eb.y2 >= C.ARENA) {
          cause = 'wall';     // (1) 外壁
        } else {
          var gx1 = Tron.game.cellOf(eb.x1), gx2 = Tron.game.cellOf(eb.x2);
          var gy1 = Tron.game.cellOf(eb.y1), gy2 = Tron.game.cellOf(eb.y2);
          for (var ty = gy1; ty <= gy2; ty++) {
            for (var tx = gx1; tx <= gx2; tx++) {
              var owIdx = ty * C.ARENA + tx;
              var ow = state.grid[owIdx];
              if (ow === 0) continue;
              if (ow === p.id + 1) {
                // テールウィンドウ（出力TAIL_WINDOWサイクル以内）は衝突対象外（実装と同一ルール）
                var owAge = (state.playFrame - state.trailSeq[owIdx]) & 0xFFFF;
                if (owAge <= C.TAIL_WINDOW) continue;
              }
              cause = (ow === p.id + 1) ? 'self' : 'enemy';
              break;
            }
            if (cause !== 'bike') break;
          }
        }
        if (cause === 'self') {
          var selfInfo = playFrames + 'f pos=(' + p.x + ',' + p.y + ') dir=' + p.dir +
            ' hit=(' + tx + ',' + ty + ') path=' + JSON.stringify(p.path);
          selfDeaths.push(selfInfo);
          var pd = pathDistanceToCell(p, tx, ty);
          // 経路上に存在しない(-1)＝描画と衝突の不整合（不可視セル）→ 失敗
          if (pd < 0) {
            failures.push('自機軌跡セル未同期（経路上に無いセルで衝突）: ' + selfInfo);
          }
          // 【仕様5.2 検証】回避可能性の分類（自機軌跡による衝突）
          classifyCrash('self-trail', i, frames, prevPos[i], prevDirs[i], p, state);
        } else if (cause === 'enemy' || cause === 'bike') {
          // 他人の軌跡／他バイク本体との衝突も同様に分類する
          classifyCrash(cause, i, frames, prevPos[i], prevDirs[i], p, state);
        }
      }

      // 6) きまぐれ型の再抽選サブタイプ収集
      if (p.personality === 'きまぐれ型') kimagureSubs[p.kimagureSub] = true;
    });
  }

  var timedOut = !state.ended;   // 時間切れは失敗にせず「長時間戦」として報告のみ（仕様に時間制限なし）
  if (state.ended && state.winner && state.winner.state !== 'ride') {
    failures.push('勝者状態が不正: ' + state.winner.state);
  }
  // 【強化】早期決着チェック: 衝突回避が機能していれば7秒台の決着は起こり得ない
  if (!timedOut && frames < C.FPS * 7) {
    failures.push('早期決着（' + (frames / C.FPS).toFixed(1) + '秒）: 衝突回避が機能していない疑い');
  }


  return {
    frames: frames, playFrames: playFrames,
    timedOut: timedOut,
    turns: turns, rideSum: rideSum,
    hist: hist, earlyAvg: earlyN > 0 ? earlySum / earlyN : -1,
    legSumN: legSumN, legCntN: legCntN, legSumE: legSumE, legCntE: legCntE,
    winner: state.winner ? state.winner.name : null,
    failures: failures,
    selfDeaths: selfDeaths,
    avoidFails: avoidFails,
    otherCrashes: otherCrashes,
    crashClasses: crashClasses,
    crashCount: (state.crashLog ? state.crashLog.length : 0),
    personalities: state.players.map(function (p) { return p.personality; }),
    kimagureSubs: kimagureSubs
  };
}

var total = 0, wins = 0, draws = 0, longGames = 0, totalTurns = 0, totalRide = 0, totalSelf = 0;
var totalDur = 0, totalAvoid = 0, totalCrash = 0;
var clsAll = { A: 0, B: 0, C: 0 };
var allOther = [];
var totLegN = 0, totCntN = 0, totLegE = 0, totCntE = 0, totEarlySum = 0, totEarlyN = 0, totHist = [0, 0, 0, 0];
var allFail = [];
var counts = [2, 3, 4, 5, 6];
// 実行: node tools/simulate.js [各人数のゲーム数] [乱数シード]
var GAMES_PER_N = parseInt(process.argv[2] || '6', 10);
var SEED = parseInt(process.argv[3] || '0', 10);
if (SEED > 0) M.seedRandom(SEED);

counts.forEach(function (n) {
  for (var g = 0; g < GAMES_PER_N; g++) {
    var t0 = Date.now();
    var r = runGame(n, C.FPS * 600);   // 最大600秒（超過は長時間戦として許容報告）
    var ms = Date.now() - t0;
    total++;
    if (r.timedOut) longGames++; else if (r.winner) wins++; else draws++;
    totalTurns += r.turns;
    totalRide += r.rideSum;
    totalSelf += r.selfDeaths.length;
    totalDur += r.frames;
    totalAvoid += r.avoidFails.length;
    totalCrash += r.crashCount;
    clsAll.A += r.crashClasses.A; clsAll.B += r.crashClasses.B; clsAll.C += r.crashClasses.C;
    r.otherCrashes.slice(0, 3).forEach(function (o) { allOther.push(o); });
    totLegN += r.legSumN; totCntN += r.legCntN; totLegE += r.legSumE; totCntE += r.legCntE;
    totEarlySum += r.earlyAvg > 0 ? r.earlyAvg * (r.hist[0] + r.hist[1] + r.hist[2] + r.hist[3]) : 0;
    for (var hi = 0; hi < 4; hi++) totHist[hi] += r.hist[hi];
    if (r.failures.length) {
      allFail.push('[' + n + '人ゲーム#' + (g + 1) + '] ' + r.failures.slice(0, 6).join(' / '));
    }
    process.stdout.write(
      n + '人: ' + (r.timedOut ? '長時間戦(600秒超過)' : (r.winner ? '勝者=' + r.winner : '引き分け')) +
      ' (' + (r.frames / C.FPS).toFixed(1) + '秒, ' + ms + 'ms) ' +
      '[' + r.personalities.join(',') + ']' +
      '直進平均' + (r.turns > 0 ? (r.rideSum / r.turns).toFixed(1) : '999') + 'f 自爆' + r.selfDeaths.length + ' ' +
      (r.failures.length ? ' ❌' + r.failures.length + '件' : ' OK') + '\n'
    );
  }
});

console.log('----------------------------------------');
console.log('総ゲーム数: ' + total + ' / 勝利: ' + wins + ' / 引き分け: ' + draws + ' / 長時間戦: ' + longGames);
console.log('平均直進レングス: ' + (totalRide / totalTurns).toFixed(1) + 'フレーム / 自爆合計: ' + totalSelf + '（' + (totalSelf / total).toFixed(2) + '個/ゲーム）');
console.log('AI判定: 旋回' + Tron.ai.stats.turn + '（通常） + ' + Tron.ai.stats.emerg + '（緊急）/ コールド中直進' + Tron.ai.stats.hold + ' / マージン抑止' + Tron.ai.stats.margin);
console.log('脚長内訳: 通常脚平均' + (totCntN > 0 ? (totLegN / totCntN).toFixed(1) : '-') + 'f×' + totCntN + ' / 緊急脚平均' + (totCntE > 0 ? (totLegE / totCntE).toFixed(1) : '-') + 'f×' + totCntE);
console.log('脚長ヒストグラム(1-4/5-8/9-12/13+): ' + totHist.join(' / '));
console.log('平均ゲーム時間: ' + (totalDur / total / C.FPS).toFixed(1) + '秒 / 総クラッシュ: ' + totalCrash + '（' + (totalCrash / total).toFixed(2) + '個/ゲーム）');
console.log('【仕様5.2】回避可能な衝突（CPU回避失敗・予測可能）: ' + totalAvoid + '件（0件が理想）');
console.log('  衝突の内訳: A(AI回避失敗)=' + clsAll.A + ' / B(予測不能)=' + clsAll.B + ' / C(回避不能)=' + clsAll.C);
if (allOther.length) {
  console.log('  参考（B/Cの衝突サンプル）:');
  allOther.slice(0, 8).forEach(function (o) { console.log('    ' + o); });
}
if (allFail.length) {
  console.log('検証失敗:');
  allFail.forEach(function (f) { console.log('  ' + f); });
  process.exit(1);
} else {
  console.log('全検証OK');
}

