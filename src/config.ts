/* ============================================================
 * config.js - 定数・仕様値の定義
 * ============================================================ */
window.LTS = window.LTS || {};

LTS.config = (function () {
  'use strict';

  var FPS = 30;                       // 固定ロジックFPS
  var DT = 1 / FPS;                   // 固定デルタタイム 1/30秒
  var ARENA = 70;                     // 論理アリーナ 70cell×70cell（1cell=3px → 210×210px）
  var ARENA_PX = ARENA * 3;          // アリーナのピクセルサイズ（210px）
  var GRID = 7;                       // グリッド単位 7cell（=21px）。10×10のグリッド線を形成

  // バイク本体（論理）
  var BIKE_LEN = 6;                   // 前後（長軸、6px）
  var BIKE_WID = 3;                   // 横幅（短軸、3px）
  var BIKE_HEIGHT = 6;                // 地上からバイク天面までの高さ（底面z=0 / 天面z=6）
  // 基準座標 = 軌跡生成点。バイクは基準座標から後方へ配置される。
  // 後端 = 基準座標 - 進行方向×1px、前端 = 基準座標 - 進行方向×7px
  var WALL_H = 6;                     // 軌跡の壁 / 外壁の高さ（6px）

  // 軌跡（壁）の描画幅（1セル＝1ピクセル幅。セル中心＝整数グリッド座標）
  var TRAIL_HALF = 0.5;

  // 軌跡はバイク本体から1px後ろに出力されるため、本体と軌跡セルは常に1px以上
  // 離れて重ならない。テールウィンドウは不要なため設けない。
  var EMIT_SHIFT = 0.5;   // 仕様の0.5px後ろずらしの定数（未使用・互換性維持のため保持）

  // アリーナピクセルサイズ（70cell × 3px = 210px）
  var ARENA_PX = ARENA * 3;   // 210

  // 初期位置・初期方向（4人以下：①〜④、5〜6人：①〜⑥から重複なしで選出）
  // セル座標で指定（1cell=3px）。アリーナ中心(35,35)からの相対位置。
  var SPAWNS = [
    { x: 32, y: 32, dir: 3 },  // ① 左: 中心から左3, 上3
    { x: 32, y: 38, dir: 2 },  // ② 下: 中心から左3, 下3
    { x: 38, y: 32, dir: 0 },  // ③ 上: 中心から右3, 上3
    { x: 38, y: 38, dir: 1 },  // ④ 右: 中心から右3, 下3
    { x: 10, y: 32, dir: 1 },  // ⑤ 右: 左壁から右10, 上3
    { x: 60, y: 38, dir: 3 }   // ⑥ 左: 右壁から左10, 下3
  ];

  // ネオンカラー（デフォルト順・重複不可）
  var NEON = ['#FF0055', '#0099FF', '#00FF66', '#00FFFF', '#FF00FF', '#FF9900'];
  var NEON_NAMES = ['赤', '青', '緑', '水色', 'マゼンタ', 'オレンジ'];

  // 方向: 0=上, 1=右, 2=下, 3=左
  var DIRS = [ { x: 0, y: -1 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 } ];
  var DIR_LABELS = ['上', '右', '下', '左'];

  // 操作タイプ（重複不可・デフォルト順）
  var CONTROLS = [
    { id: 'arrows',  label: 'カーソルキー [←=左折 / →=右折]' },
    { id: 'wasd',    label: 'A / D [A=左折 / D=右折]' },
    { id: 'numpad',  label: 'テンキー [4=左折 / 6=右折]' },
    { id: 'ijkl',    label: 'J / L [J=左折 / L=右折]' },
    { id: 'gamepad', label: 'ゲームパッド D-Pad [左=左折 / 右=右折]' },
    { id: 'mouse',   label: 'マウス左=左折 / 右=右折' },
    { id: 'touch',   label: 'タッチ操作 [画面左=左折 / 画面右=右折]' }
  ];

  // 個性（各25%で抽選、重複可・前回結果は引き継がない）
  var PERSONALITIES = ['標準型', '執拗型', '逃避型', 'きまぐれ型'];
  var KIMAGURE_SUBS = ['標準型', '執拗型', '逃避型'];
  var KIMAGURE_INTERVAL = 10 * FPS;   // きまぐれ型は10秒ごとに再抽選

  // カウントダウン: 3 → 2 → 1 → GO!（1秒ごと）
  var COUNT_STEP = FPS;               // 1秒 = 30サイクル
  var COUNT_STEPS = 4;                // "3","2","1","GO!"
  var COUNT_START_PLAY = 3 * FPS;     // GO! の表示と同時に走行開始

  // スピン処理
  var SPIN_MIN = 9;                   // 9〜21ピクセル（一様乱数）
  var SPIN_MAX = 21;
  var SPIN_SPEED = 1;                 // 1ピクセル/サイクル

  // 方向転換エフェクト(回転角・長さ)のフレーム数。仕様4.1は3フレーム。旋回確定(セル境界)frameから開始する。
  var TURN_EFFECT_FRAMES = 3;

  // 爆発処理
  var BOOM_MIN = 15;                  // 最大サイズ 15〜30ピクセル
  var BOOM_MAX = 30;

  // 軌跡フェードアウト: 1秒間 = 30サイクル（Alpha 1.0 → 0.0）
  var FADE_CYCLES = FPS;
  var FADE_COLLISION_ALPHA = 0.5;     // Alpha ≦ 0.5 で当たり判定抹消

  // CPU思考
  var AI_LOOKAHEAD = 24;              // 衝突回避の前方確認距離（クールダウン長より長く取る: 待機中に前方リスクを見通せるようにするため）
  var AI_SAFE_LOOKAHEAD = 48;        // 詳細安全評価の前方確認距離: 自機軌跡の袋路（デッドエンド）を見通すために必要。実測の死亡時直線走行長は最大104フレームに達し、24では死の淵に気づけない
  var AI_DEEP_SAFE_LOOKAHEAD = ARENA * 2; // deepSafes 用の深い先読み上限。アリーナ最大直線距離の2倍を上限とし、実質的に「すべての既存軌跡」を対象とする。将来の時限消去仕様（古い軌跡から順に削除）にも対応するため、常に state.grid の最新状態を参照する。
  var AI_FLOOD_CAP = 2200;            // フラッドフィル上限（生存空間の評価）
  var AI_FLOOD_RADIUS = 24;           // フラッドフィル探索半径（セル）: 深さ制限BFSの深さ上限。これを超える自由セルは数えない（面積指標の飽和防止）
  var AI_TURN_COOLDOWN = 60;          // 走行の安定性: 旋回後の最低直進距離（60サイクル。コロコロ旋回防止のため大幅に延長）
  var AI_TURN_COOLDOWN_EMERG = 4;     // 緊急時のクールダウン短縮: 直進が即死寸前でも素早く再評価・回避できるよう短く設定
  var AI_TURN_MARGIN = 4.0;           // 旋回優位性マージン（無目標時）: 直進評価＋これ以上勝つ場合のみ旋回
  var AI_CHASE_MARGIN = 1.5;          // 旋回優位性マージン（追尾時: ターゲット接近評価を弱めに加味）
  var AI_TURN_EMERGENCY = 12;         // 緊急再評価閾値: クールダウン中でも直進の安全ステップがこれ以下なら再評価（旋回 놓し防止に十分な余裕を確保）
  var AI_EMERG_COOLDOWN = 3;           // 緊急時の最小決定間隔: 緊急再評価は前回決定からこのサイクル以上あける（毎フレーム再評価による振動を抑止）
  var AI_EMERG_CRITICAL = 12;           // 緊急時の即時再評価閾値: 直進がこのステップ数以内に衝突する場合は間隔を待たず再評価する（安全優先）
  var AI_AREA_DIFF = 150;             // 広域面積の有意差閾値（セル数）: 最安全群の中でこの差以上なければ面積を理由に旋回しない
  var AI_EMERG_IMPROVE = 3;           // 緊急旋回に必要な安全改善幅（ヒステリシス）: 代替進路が直進よりこのステップ数を超えて安全な場合のみ旋回（僅差の往復旋回＝ジグザグを防止）
var AI_REVERSE_BLOCK = 8;           // 逆回転禁止フレーム数: 直前の旋回から、元の向きへ戻る旋回をこのフレーム数の間は禁止する（直進が即死の場合のみ例外）
  var AI_SAFETY_TOL = 8;             // 安全性の同格判定許容差（歩）: 安全性差がこれ以下なら「同格」とし広域面積で決着（無駄な旋回・階段状の進行の抑制・直進的な進行の促進）
  var AI_SELFTRAIL_RISK = 3.0;       // 自機軌跡近接リスクの重み: 旋回先に自機軌跡が近いと減点（自作の袋小路・自機軌跡衝突の防止・5.2-6）
  var AI_FAR_LOOKAHEAD = 40;          // 自機軌跡の先読み距離: 進行方向に自機の古い軌跡が現れる位置を何ステップ先まで探すか
  var AI_SELF_BLOCK = 12;            // 自機軌跡が前方この距離以内にある候補は「安全な進路」とみなさない（自作の袋路口回避）
  var AI_POCKET_MIN = 90;             // 袋小路判定: 前方から到達できる空きセル数がこれ未満なら「閉じた領域（袋小路）」とみなす
var AI_POCKET_CAP = 400;            // 袋小路判定の面積計算の上限（これ以上は十分広いとして打ち切る）
var AI_POCKET_BLOCK_HALF = 6;       // 仮想壁（入場後に自機軌跡が後方を塞ぐことの近似）の片側長さ（セル）
var AI_POCKET_INTERVAL = 4;         // クールダウン中の袋小路監視間隔（フレーム）
var AI_FREERIDE_MIN_SEC = 5;        // 自由走行の発火間隔（下限・秒）: 仕様書に記載の秒毎(ランダム)」
var AI_FREERIDE_MAX_SEC = 20;       // 自由走行の発火間隔（上限・秒）
var AI_SPIRAL_RUN = 2;             // 螺旋防止: 同じ方向への旋回がこの回数以上連続したら、同方向への追加旋回を禁止する（自己軌跡で自分を囲む螺旋 Tracy 事故の防止）

  // 可視範囲（アリーナ全体の30%）
  var VIEW_RATIO = 0.3;

  // cycle番号（同期単位。パフォーマンス調整用の設定値）
  var CYCLE_FRAMES = 3;        // 1cycle=3frame
  var CYCLE_MAX = 1000000;     // cycle番号は 1〜CYCLE_MAX で循環
  var SYNC_ACK_FRAME = 1;      // sync 受信後、この frame 目の tick で syncOk を返す（1〜CYCLE_FRAMES）

  // 通信同期設定
  // grace: SYNC_GRACE_CYCLES cycle 先行を許容 / strict: 全員の同期OKが揃うまで厳密に停止
  var SYNC_MODE: 'strict' | 'grace' = 'grace';
  var SYNC_GRACE_CYCLES = 1;   // grace モードで許容する先行 cycle 数
  var LOCAL_CLIENT_SYNC_EVERY_FRAME = true; // ホスト端末のクライアントは毎frame同期を受ける（ゲスト用は3frameごと+補間）
  var SYNC_CYCLE_TOLERANCE = 2;             // syncOk の cycle 番号が現在値からこの範囲を超えてずれたら破棄
  var CLIENT_MAX_EXTRAPOLATE = 2;           // sync を受信しないとき、補間で進めてよい最大frame数。
                                            // 仕様2.2「3frame以内に届かなければ一時停止」に対応する設定値。CYCLE_FRAMES-1 を既定とする。
  var KICK_SEC = 2;                         // ホスト: ゲストの同期OKが無音でこの秒数続いたらキック(秒)
  var CLIENT_LOST_MSG_SEC = 1;              // ゲスト: ホストの sync/hold が無音でこの秒数続いたら「通信が途切れました」表示(秒)
  var CLIENT_KICKED_SEC = 2;                // ゲスト: 同上の無音がこの秒数続いたらキックされたと判断(秒)
  var CLIENT_HOST_DEAD_SEC = 5;             // ゲスト: ホストからの何らかの信号が無音でこの秒数続いたらホスト停止と判断(秒)
  var LOBBY_HOST_DEAD_SEC = 10;             // ゲスト: 控室・結果画面（試合中ではない状態）で、ホストからの信号（keepAlive）が無音でこの秒数続いたらホスト停止と判断(秒)
  var WAIT_HOLD_INTERVAL_FRAMES = 10;       // ホスト待機中に健全なピアへ hold を送る間隔(frame)
  var KEEPALIVE_INTERVAL_SEC = 1;           // 部屋およびキック後ピアへの生存確認の周期(秒)
  var ROOM_KICK_SEC = 5;                    // 部屋: 生存確認の応答が滞ったゲストをキックする秒数(秒)
  var ROUTE_UPDATE_SEC = 3;                 // ホスト: ゲスト経路(direct/relay)の取得間隔(秒)。初回は即時。
  var LOBBY_PING_STALE_SEC = 3;             // 段階5-12e-1a: 控室での直近 ack からこの秒数を超えると keepAlive に rtt を載せない(秒)
  // 5-12d-2: シグナリング切断後の再接続（ホストロビー）。n 回目の試行は、前回の失敗から delays[n-1] 秒後。最大 8 回。
  var SIGNALING_RETRY_DELAYS_SEC: number[] = [1, 2, 4, 8, 15, 30, 30, 30];
  var SIGNALING_ATTEMPT_TIMEOUT_SEC = 10;   // 再接続試行のタイムアウト(秒)
  var VANISH_NOTICE_SEC = 3;                // 「{名前}消失」の表示時間(秒)
  var MAX_MSG_BYTES_UP = 4096;              // ゲスト→ホストのメッセージ最大サイズ(JSON文字列長)
  var MAX_MSG_BYTES_DOWN = 262144;          // ホスト→ゲストのメッセージ最大サイズ
  var INPUT_RATE_MAX_PER_SEC = 40;          // ゲストからの syncOk の最大受理頻度(回/秒)

  // 参加ハンドシェイク（段階5-7a）
  var JOIN_HELLO_TIMEOUT_SEC = 5;       // ホスト: 接続後 hello が来ない接続を切るまでの秒数
  var JOIN_WELCOME_TIMEOUT_SEC = 10;    // ゲスト: hello 送信後 welcome/reject が来ないとみなす秒数
  var JOIN_REJECT_LINGER_MS = 1000;     // ホスト: reject 送信後、接続を切るまでの猶予(ms)。送信が消えないため

  // ルームコード・バージョン照合・ping・名前検証（段階5-1）
  var GAME_VERSION = '1.0.0';                       // ゲームバージョン A.B.C
  var PING_WINDOW = 10;                             // RTT 移動平均の個数
  var PING_BAR_THRESHOLDS_MS = [50, 100, 200];      // 4本=50以下 / 3本=51〜100 / 2本=101〜200 / 1本=201以上
  var PING_NO_RESPONSE_MS = 1000;                   // 応答なしとみなす無信号時間(ms)。0本
  var PING_UPDATE_SEC = 1;                          // 表示更新周期(秒)
  var ROOM_CODE_PREFIX = 'LTS-';
  var ROOM_CODE_LEN = 4;
  var ROOM_CODE_CHARS = 'ACDEFGHJKLMNPQRTUVWXY34679';   // 1/I, O/0, 5/S, 2/Z, 8/B を除いた英数大文字（26文字）
  var NAME_MAX_WEIGHT = 12;                         // 名前の最大重み（半角1・全角2）
  var NAME_MAX_RAW_LEN = 64;                        // 名前の生の最大長(UTF-16単位)。検証前の DoS 対策

  // ルーム（段階6-1a）
  var ROOM_READY_TIMEOUT_SEC = 30;                  // 部屋: 準備完了確認の期限(秒)。起点はホストが「ゲームスタート」を押した時点
  var ROOM_CODE_FAIL_MAX = 5;                       // ゲスト: ルームコードの連続失敗がこの回数に達したら入力を待機させる
  var ROOM_CODE_LOCK_SEC = 30;                      // ゲスト: 上記の待機時間(秒)
  var ROOM_SWAPPED_NOTICE_SEC = 3;                  // 部屋: 色を強制的に入れ替えられたときの通知の表示時間(秒)
  var ROOM_KICKED_NOTICE_SEC = 3;                   // ゲスト: キックされたゲストが部屋画面で通知を見てから控室へ戻るまでの秒数(秒)。起点は kicked を最初に検出した時刻
  var ROOM_MAX_PLAYERS = 6;                         // 部屋: ホストのローカルプレイヤーとゲストを合わせた最大人数
  var ROOM_COLOR_COUNT = 6;                         // ネオンカラーの数
  var MATCH_ID_LEN = 16;                            // 試合IDの長さ(英数小文字)
  var RESULT_AUTOCLOSE_SEC = 5;                     // ゲストの結果画面を、ホストの準備確認を受けてから自動で閉じるまでの秒数(秒)

  // ICE / TURN 認証情報（段階7-3b）。GAS から取得し、peerlink の RTCConfiguration に渡す。
  var GAS_URL = 'https://script.google.com/macros/s/AKfycbx6kY_iGx9e555x426IV2MJ8E_9OZWpNdU08DwqsC4C_O8wuxj8p9vmAQlExNiGKRFb/exec';
  var GAS_SHARED_KEY = 'LTS';
  var ICE_FETCH_TIMEOUT_SEC = 5;                    // GAS 取得のタイムアウト(秒)
  var STUN_URL = 'stun:stun.l.google.com:19302';    // STUN サーバー

  // API 呼び出し層（段階7-B2）。GAS(users.gs) の API を呼び出す共通の層。
  var API_TOTAL_TIMEOUT_SEC = 30;                   // 呼び出し開始からの全体タイムアウト(秒)。addResult は適用しない
  var API_ATTEMPT_TIMEOUT_SEC = 10;                 // 1回の試行のタイムアウト(秒)。全体の残り時間とminをとる
  var API_RETRY_INTERVAL_SEC = 2;                   // 再試行前の待機間隔(秒)
  var API_ADD_RESULT_MAX_RETRIES = 3;               // addResult の再試行最大回数（初回＋この回数まで送信）

  // CPU判定をセル境界frameのみで行うか（true: セル境界のみ / false: 毎frame）
  var AI_BOUNDARY_ONLY = true;

  // TPSビュー（プレイヤー後方上空から見下ろす）用定数
  // Z高度1単位あたり、画面上方へシフトするピクセル数（scale掛け後）
  var TPS_Z_SCALE = 0.8;

  /* ---------------- デバッグログ設定 ----------------
   * DEBUG.enabled が false の間は、全カテゴリのログを出力しない（既定: すべて OFF）。
   * 調査時は DEBUG.enabled を true にし、必要なカテゴリだけ true にする。
   *   AI    : CPUの思考ログ（[AI_TURN] 旋回確定 / [AI_STRAIGHT] 直進維持）
   *   TURN  : 旋回の確定ログ（[TURN_CONFIRM]）
   *   TRAIL : 軌跡セルの記録ログ（[TRAIL]。最も大量に出力される）
   *   EVAL  : AI評価の詳細ログ（[DEBUG] AI decide / [DEBUG] AI free ride / [TRAIL-SEG]。毎フレーム出力されうる）
   * 実行時（コンソール）からも切替可能:
   *   LTS.config.DEBUG.enabled = true;  LTS.config.DEBUG.AI = true;
   */
  var DEBUG = {
    enabled: false,   // 総括スイッチ（false なら全カテゴリ出力なし）
    AI: false,
    TURN: false,
    TRAIL: false,
    EVAL: false,
    RENDER: false   // バイク描画位置デバッグログ（基準座標 vs 描画中心 vs スクリーン座標）
  };

  // カテゴリ別ログ出力。引数は console.log と同じ（先頭にカテゴリ名を渡す）。
  //   例: LTS.config.dlog('AI', '[AI_TURN] ...')
  //   OFF のときは文字列連結も行われないよう、呼び出し側で LTS.config.DEBUG を確認することを推奨する。
  function dlog(category: string) {
    if (!DEBUG.enabled || !(DEBUG as any)[category]) return; // TODO(type): category は DEBUG のキー名。DEBUG を添字付き型にして整理する
    var args = Array.prototype.slice.call(arguments, 1);
    console.log.apply(console, args);
  }

  return {
    DEBUG: DEBUG, dlog: dlog,
    FPS: FPS, DT: DT, ARENA: ARENA, ARENA_PX: ARENA_PX, GRID: GRID,
    BIKE_LEN: BIKE_LEN, BIKE_WID: BIKE_WID,
    BIKE_HEIGHT: BIKE_HEIGHT, WALL_H: WALL_H,
    TRAIL_HALF: TRAIL_HALF, EMIT_SHIFT: EMIT_SHIFT,
    SPAWNS: SPAWNS,
    NEON: NEON, NEON_NAMES: NEON_NAMES,
    DIRS: DIRS, DIR_LABELS: DIR_LABELS,
    CONTROLS: CONTROLS,
    PERSONALITIES: PERSONALITIES, KIMAGURE_SUBS: KIMAGURE_SUBS,
    KIMAGURE_INTERVAL: KIMAGURE_INTERVAL,
    COUNT_STEP: COUNT_STEP, COUNT_STEPS: COUNT_STEPS, COUNT_START_PLAY: COUNT_START_PLAY,
    SPIN_MIN: SPIN_MIN, SPIN_MAX: SPIN_MAX, SPIN_SPEED: SPIN_SPEED,
    TURN_EFFECT_FRAMES: TURN_EFFECT_FRAMES,
    BOOM_MIN: BOOM_MIN, BOOM_MAX: BOOM_MAX,
    FADE_CYCLES: FADE_CYCLES, FADE_COLLISION_ALPHA: FADE_COLLISION_ALPHA,
    AI_LOOKAHEAD: AI_LOOKAHEAD, AI_SAFE_LOOKAHEAD: AI_SAFE_LOOKAHEAD, AI_DEEP_SAFE_LOOKAHEAD: AI_DEEP_SAFE_LOOKAHEAD,
    AI_FLOOD_CAP: AI_FLOOD_CAP, AI_FLOOD_RADIUS: AI_FLOOD_RADIUS, AI_TURN_COOLDOWN: AI_TURN_COOLDOWN, AI_TURN_COOLDOWN_EMERG: AI_TURN_COOLDOWN_EMERG, AI_TURN_MARGIN: AI_TURN_MARGIN, AI_CHASE_MARGIN: AI_CHASE_MARGIN, AI_TURN_EMERGENCY: AI_TURN_EMERGENCY, AI_EMERG_COOLDOWN: AI_EMERG_COOLDOWN, AI_EMERG_CRITICAL: AI_EMERG_CRITICAL, AI_AREA_DIFF: AI_AREA_DIFF, AI_EMERG_IMPROVE: AI_EMERG_IMPROVE, AI_REVERSE_BLOCK: AI_REVERSE_BLOCK, AI_SAFETY_TOL: AI_SAFETY_TOL, AI_SELFTRAIL_RISK: AI_SELFTRAIL_RISK, AI_FAR_LOOKAHEAD: AI_FAR_LOOKAHEAD, AI_SELF_BLOCK: AI_SELF_BLOCK, AI_POCKET_MIN: AI_POCKET_MIN, AI_POCKET_CAP: AI_POCKET_CAP, AI_POCKET_BLOCK_HALF: AI_POCKET_BLOCK_HALF, AI_POCKET_INTERVAL: AI_POCKET_INTERVAL, AI_FREERIDE_MIN_SEC: AI_FREERIDE_MIN_SEC, AI_FREERIDE_MAX_SEC: AI_FREERIDE_MAX_SEC, AI_SPIRAL_RUN: AI_SPIRAL_RUN,
    VIEW_RATIO: VIEW_RATIO, TPS_Z_SCALE: TPS_Z_SCALE,
    CYCLE_FRAMES: CYCLE_FRAMES, CYCLE_MAX: CYCLE_MAX,
    SYNC_ACK_FRAME: SYNC_ACK_FRAME,
    SYNC_MODE: SYNC_MODE,
    SYNC_GRACE_CYCLES: SYNC_GRACE_CYCLES,
    LOCAL_CLIENT_SYNC_EVERY_FRAME: LOCAL_CLIENT_SYNC_EVERY_FRAME,
    SYNC_CYCLE_TOLERANCE: SYNC_CYCLE_TOLERANCE,
    CLIENT_MAX_EXTRAPOLATE: CLIENT_MAX_EXTRAPOLATE,
    KICK_SEC: KICK_SEC,
    CLIENT_LOST_MSG_SEC: CLIENT_LOST_MSG_SEC,
    CLIENT_KICKED_SEC: CLIENT_KICKED_SEC,
    CLIENT_HOST_DEAD_SEC: CLIENT_HOST_DEAD_SEC,
    LOBBY_HOST_DEAD_SEC: LOBBY_HOST_DEAD_SEC,
    WAIT_HOLD_INTERVAL_FRAMES: WAIT_HOLD_INTERVAL_FRAMES,
    KEEPALIVE_INTERVAL_SEC: KEEPALIVE_INTERVAL_SEC,
    ROOM_KICK_SEC: ROOM_KICK_SEC,
    ROUTE_UPDATE_SEC: ROUTE_UPDATE_SEC,
    LOBBY_PING_STALE_SEC: LOBBY_PING_STALE_SEC,
    SIGNALING_RETRY_DELAYS_SEC: SIGNALING_RETRY_DELAYS_SEC,
    SIGNALING_ATTEMPT_TIMEOUT_SEC: SIGNALING_ATTEMPT_TIMEOUT_SEC,
    VANISH_NOTICE_SEC: VANISH_NOTICE_SEC,
    MAX_MSG_BYTES_UP: MAX_MSG_BYTES_UP,
    MAX_MSG_BYTES_DOWN: MAX_MSG_BYTES_DOWN,
    INPUT_RATE_MAX_PER_SEC: INPUT_RATE_MAX_PER_SEC,
    JOIN_HELLO_TIMEOUT_SEC: JOIN_HELLO_TIMEOUT_SEC,
    JOIN_WELCOME_TIMEOUT_SEC: JOIN_WELCOME_TIMEOUT_SEC,
    JOIN_REJECT_LINGER_MS: JOIN_REJECT_LINGER_MS,
    GAME_VERSION: GAME_VERSION,
    PING_WINDOW: PING_WINDOW,
    PING_BAR_THRESHOLDS_MS: PING_BAR_THRESHOLDS_MS,
    PING_NO_RESPONSE_MS: PING_NO_RESPONSE_MS,
    PING_UPDATE_SEC: PING_UPDATE_SEC,
    ROOM_CODE_PREFIX: ROOM_CODE_PREFIX,
    ROOM_CODE_LEN: ROOM_CODE_LEN,
    ROOM_CODE_CHARS: ROOM_CODE_CHARS,
    NAME_MAX_WEIGHT: NAME_MAX_WEIGHT,
    NAME_MAX_RAW_LEN: NAME_MAX_RAW_LEN,
    ROOM_READY_TIMEOUT_SEC: ROOM_READY_TIMEOUT_SEC,
    ROOM_CODE_FAIL_MAX: ROOM_CODE_FAIL_MAX,
    ROOM_CODE_LOCK_SEC: ROOM_CODE_LOCK_SEC,
    ROOM_SWAPPED_NOTICE_SEC: ROOM_SWAPPED_NOTICE_SEC,
    ROOM_KICKED_NOTICE_SEC: ROOM_KICKED_NOTICE_SEC,
    ROOM_MAX_PLAYERS: ROOM_MAX_PLAYERS,
    ROOM_COLOR_COUNT: ROOM_COLOR_COUNT,
    MATCH_ID_LEN: MATCH_ID_LEN,
    RESULT_AUTOCLOSE_SEC: RESULT_AUTOCLOSE_SEC,
    AI_BOUNDARY_ONLY: AI_BOUNDARY_ONLY,
    GAS_URL: GAS_URL,
    GAS_SHARED_KEY: GAS_SHARED_KEY,
    ICE_FETCH_TIMEOUT_SEC: ICE_FETCH_TIMEOUT_SEC,
    STUN_URL: STUN_URL,
    API_TOTAL_TIMEOUT_SEC: API_TOTAL_TIMEOUT_SEC,
    API_ATTEMPT_TIMEOUT_SEC: API_ATTEMPT_TIMEOUT_SEC,
    API_RETRY_INTERVAL_SEC: API_RETRY_INTERVAL_SEC,
    API_ADD_RESULT_MAX_RETRIES: API_ADD_RESULT_MAX_RETRIES
  };
})();
