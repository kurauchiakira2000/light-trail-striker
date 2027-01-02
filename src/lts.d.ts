// src/lts.d.ts

interface Window {
  LTS: {
    config?: LTS.Config;
    rules?: LTS.Rules;
    rng?: LTS.Rng;
    driver?: LTS.Driver;
    audio?: LTS.Audio;
    input?: LTS.Input;
    ai?: LTS.AI;
    game?: LTS.Game;
    render?: LTS.Render;
    ui?: LTS.UI;
    main?: LTS.Main;
    protocol?: LTS.Protocol;
    snapshot?: LTS.Snapshot;
    transport?: LTS.Transport;
    client?: LTS.ClientModule;
    host?: LTS.HostModule;
    session?: LTS.SessionModule;
    extrapolate?: LTS.Extrapolate;
    roomlink?: LTS.RoomLinkModule;
    roomui?: LTS.RoomUiModule;
    validate?: LTS.ValidateModule;
    netutil?: LTS.Netutil;
    peertransport?: LTS.PeerTransportModule;
    peerlink?: LTS.PeerLinkModule;
    ice?: LTS.IceModule;
    api?: LTS.ApiModule;
    users?: LTS.UsersModule;
    usersui?: LTS.UsersUiModule;
    netjoin?: LTS.NetjoinModule;
    netlobby?: LTS.NetLobbyModule;
    netmux?: LTS.NetmuxModule;
    netsession?: LTS.NetsessionModule;
    match?: LTS.MatchModule;
  };
  webkitAudioContext?: typeof AudioContext;
}

declare namespace LTS {

  interface Point { x: number; y: number; }

// 通信リンク状態：ok=正常 / lost=メッセージ途切れ / kicked=キック判定 / hostDead=ホスト停止判定（状態は後戻りしない）
type LinkState = 'ok' | 'lost' | 'kicked' | 'hostDead';

  // rules.js: 旋回・セル位置計算の共通ルール
  interface Rules {
    cellOf(v: number): number;
    atCellBoundary(p: Point): boolean;
    turnPos(pos: Point, toDir: number): Point;
    // スピン軌跡の Bresenham 線分ラスタライズ（セル座標の始点→終点を順に訪問する配列を返す）
    spinSegmentCells(x0: number, y0: number, x1: number, y1: number): Point[];
  }

  // config.js: 定数・仕様値（game.ts で使用するもの）
  interface Config {
    ARENA: number;
    ARENA_PX: number;
    BIKE_LEN: number;
    BIKE_WID: number;
    BIKE_HEIGHT: number;
    SPAWNS: { x: number; y: number; dir: number }[];
    NEON: string[];
    NEON_NAMES: string[];
    DIRS: { x: number; y: number }[];
    SPIN_MIN: number;
    SPIN_MAX: number;
    SPIN_SPEED: number;
    TURN_EFFECT_FRAMES: number;
    BOOM_MIN: number;
    BOOM_MAX: number;
    FADE_CYCLES: number;
    FADE_COLLISION_ALPHA: number;
    COUNT_STEP: number;
    COUNT_STEPS: number;
    COUNT_START_PLAY: number;
    FPS: number;
    DT: number;
    GRID: number;
    WALL_H: number;
    TRAIL_HALF: number;
    EMIT_SHIFT: number;
    DIR_LABELS: string[];
    CONTROLS: { id: string; label: string }[];
    PERSONALITIES: string[];
    KIMAGURE_SUBS: string[];
    KIMAGURE_INTERVAL: number;
    AI_LOOKAHEAD: number;
    AI_SAFE_LOOKAHEAD: number;
    AI_DEEP_SAFE_LOOKAHEAD: number;
    AI_FLOOD_CAP: number;
    AI_FLOOD_RADIUS: number;
    AI_TURN_COOLDOWN: number;
    AI_TURN_COOLDOWN_EMERG: number;
    AI_TURN_MARGIN: number;
    AI_CHASE_MARGIN: number;
    AI_TURN_EMERGENCY: number;
    AI_EMERG_COOLDOWN: number;
    AI_EMERG_CRITICAL: number;
    AI_AREA_DIFF: number;
    AI_EMERG_IMPROVE: number;
    AI_REVERSE_BLOCK: number;
    AI_SAFETY_TOL: number;
    AI_SELF_BLOCK: number;
    AI_FAR_LOOKAHEAD: number;
    AI_POCKET_MIN: number;
    AI_POCKET_CAP: number;
    AI_POCKET_BLOCK_HALF: number;
    AI_POCKET_INTERVAL: number;
    AI_FREERIDE_MIN_SEC: number;
    AI_FREERIDE_MAX_SEC: number;
    AI_SPIRAL_RUN: number;
    VIEW_RATIO: number;
    TPS_Z_SCALE: number;
    CYCLE_FRAMES: number;
    CYCLE_MAX: number;
    SYNC_ACK_FRAME: number;
    // 通信同期設定
    SYNC_MODE: 'strict' | 'grace';
    SYNC_GRACE_CYCLES: number;
    LOCAL_CLIENT_SYNC_EVERY_FRAME: boolean;
    AI_BOUNDARY_ONLY: boolean;
    SYNC_CYCLE_TOLERANCE: number;
    CLIENT_MAX_EXTRAPOLATE: number;
    // 通信同期設定
    KICK_SEC: number;                        // ホスト: ゲストの同期OKが無音でこの秒数続いたらキック(秒)
    CLIENT_LOST_MSG_SEC: number;             // ゲスト: ホストの sync/hold が無音でこの秒数続いたら「通信が途切れました」表示(秒)
    CLIENT_KICKED_SEC: number;               // ゲスト: 同上の無音がこの秒数続いたらキックされたと判断(秒)
    CLIENT_HOST_DEAD_SEC: number;            // ゲスト: ホストからの何らかの信号が無音でこの秒数続いたらホスト停止と判断(秒)
    LOBBY_HOST_DEAD_SEC: number;             // ゲスト: 控室・結果画面（試合中ではない状態）で、ホストからの信号（keepAlive）が無音でこの秒数続いたらホスト停止と判断(秒)
    WAIT_HOLD_INTERVAL_FRAMES: number;       // ホスト待機中に健全なピアへ hold を送る間隔(frame)
    KEEPALIVE_INTERVAL_SEC: number;          // 部屋およびキック後ピアへの生存確認の周期(秒)
    ROOM_KICK_SEC: number;                   // 部屋: 生存確認の応答が滞ったゲストをキックする秒数(秒)
    LOBBY_PING_STALE_SEC: number;            // 段階5-12e-1a: 控室での直近 ack からこの秒数を超えると keepAlive に rtt を載せない(秒)
    SIGNALING_RETRY_DELAYS_SEC: number[];    // 5-12d-2: シグナリング切断後の再接続試行間隔(秒)。n 回目は delays[n-1]、最大 delays.length 回
    SIGNALING_ATTEMPT_TIMEOUT_SEC: number;   // 5-12d-2: 再接続試行のタイムアウト(秒)
    VANISH_NOTICE_SEC: number;               // 「{名前}消失」の表示時間(秒)
    MAX_MSG_BYTES_UP: number;                // ゲスト→ホストのメッセージ最大サイズ(JSON文字列長)
    MAX_MSG_BYTES_DOWN: number;              // ホスト→ゲストのメッセージ最大サイズ
    INPUT_RATE_MAX_PER_SEC: number;          // ゲストからの syncOk の最大受理頻度(回/秒)
    JOIN_HELLO_TIMEOUT_SEC: number;          // ホスト: 接続後 hello が来ない接続を切るまでの秒数
    JOIN_WELCOME_TIMEOUT_SEC: number;        // ゲスト: hello 送信後 welcome/reject が来ないとみなす秒数
    JOIN_REJECT_LINGER_MS: number;           // ホスト: reject 送信後、接続を切るまでの猶予(ms)
    // ルームコード・バージョン照合・ping・名前検証（段階5-1）
    GAME_VERSION: string;
    PING_WINDOW: number;
    PING_BAR_THRESHOLDS_MS: number[];
    PING_NO_RESPONSE_MS: number;
    PING_UPDATE_SEC: number;
    ROOM_CODE_PREFIX: string;
    ROOM_CODE_LEN: number;
    ROOM_CODE_CHARS: string;
    NAME_MAX_WEIGHT: number;
    NAME_MAX_RAW_LEN: number;
    ROOM_READY_TIMEOUT_SEC: number;                 // 部屋: 準備完了確認の期限(秒)
    ROOM_CODE_FAIL_MAX: number;                     // ゲスト: ルームコード連続失敗の待機開始回数
    ROOM_CODE_LOCK_SEC: number;                     // ゲスト: ルームコード入力待機時間(秒)
    ROOM_SWAPPED_NOTICE_SEC: number;                // 部屋: 色強制入れ替え通知の表示時間(秒)
    ROOM_KICKED_NOTICE_SEC: number;                 // ゲスト: キックされたゲストが部屋画面で通知を見てから控室へ戻るまでの秒数(秒)。起点は kicked を最初に検出した時刻
    ROUTE_UPDATE_SEC: number;                       // ホスト: ゲスト経路(direct/relay)の取得間隔(秒)
    ROOM_MAX_PLAYERS: number;                       // 部屋: 最大参加人数
    ROOM_COLOR_COUNT: number;                       // ネオンカラーの数
    MATCH_ID_LEN: number;                           // 試合IDの長さ(英数小文字)
    RESULT_AUTOCLOSE_SEC: number;                   // ゲストの結果画面を、ホストの準備確認を受けてから自動で閉じるまでの秒数(秒)
    DEBUG: { enabled: boolean; AI: boolean; TURN: boolean; TRAIL: boolean; EVAL: boolean; RENDER: boolean };
    dlog(category: string, ...args: any[]): void; // TODO(type): config.dlog の引数型
    // 段階7-3b: ICE / TURN 認証情報（GAS から取得）
    GAS_URL: string;
    GAS_SHARED_KEY: string;
    ICE_FETCH_TIMEOUT_SEC: number;
    STUN_URL: string;
    // 段階7-B2: API 呼び出し層
    API_TOTAL_TIMEOUT_SEC: number;      // 呼び出し開始からの全体タイムアウト(秒)。addResult は適用しない
    API_ATTEMPT_TIMEOUT_SEC: number;    // 1回の試行のタイムアウト(秒)。全体の残り時間とminをとる
    API_RETRY_INTERVAL_SEC: number;     // 再試行前の待機間隔(秒)
    API_ADD_RESULT_MAX_RETRIES: number; // addResult の再試行最大回数（初回＋この回数まで送信）
  }

  // rng.js: 擬似乱数ソース（game.ts / ai.ts で使用）
  interface Rng {
    next(): number;
    setSource(fn: () => number): void;
    seed(s: number): void;
  }

  // driver.js: 入力・AI からコマンドを収集
  interface Driver {
    collectCommands(state: GameState, remote?: RemoteInput): number[];
  }

  // game.js: ゲーム内イベント（音声等の副作用は dispatch 側で処理）
  type GameEvent =
    | { type: 'beep'; isGo: boolean }
    | { type: 'engineStart'; id: number }
    | { type: 'engineStop'; id: number }
    | { type: 'spin' }
    | { type: 'explosion' }
    | { type: 'stopAll' }
    | { type: 'turn'; id: number; fromDir: number; toDir: number }
    | { type: 'kick'; id: number };

  // 相対入力: -1=左, 0=入力なし, 1=右
  type RelInput = -1 | 0 | 1;

  // ネットワークから受信した入力の取り出し口(ホスト側が実装する)
  interface RemoteInput {
    has(id: number): boolean;        // このプレイヤーをネットワーク入力で操作するか
    take(id: number): RelInput;      // 相対入力を取り出して消費する(-1=左, 0=なし, 1=右)
  }

  // スナップショットの爆発エフェクト（1人分）
  interface SnapExpl { x: number; y: number; r: number; max: number; growing: boolean; }

  // スナップショットのプレイヤー1人分（ホワイトリスト。AI用デバッグ項目は含めない）
  interface SnapPlayer {
    id: number; x: number; y: number; dir: number;
    state: 'ride' | 'spin' | 'explode' | 'fade' | 'gone';
    spinCX: number | null; spinCY: number | null;
    spinMoved: number; spinDist: number;
    spinStartFrame: number | null;
    expl: SnapExpl | null;
    fadeT: number;
    personality: string | null; kimagureSub: string | null;
    pathFrom: number; pathAdd: Point[];            // path の追記差分(pathFrom=クライアントが保持している確認済み長)
    spinCellsFrom: number; spinCellsAdd: number[]; // spinCells の追記差分
  }

  // プレイヤー静的情報(init で1回だけ送る)
  interface StaticPlayer { id: number; name: string; colorIdx: number; color: string; isHuman: boolean; }

  // 部屋スロット（段階6-1b。netlobby/netjoin で使用予定。ここでは型のみ追加し、受信側の validate のみ検証する）
  type RoomSlotKind = 'host' | 'guest' | 'cpu';
  interface RoomSlot { name: string; kind: RoomSlotKind; control: string; colorIdx: number; ready: boolean; route?: RouteKind; }
  interface RoomPending { name: string; }

  // 部屋の状態（段階6-4a）。confirmed は確定フラグ、slots はホスト行＋ゲスト行のコピー。
  interface RoomState { confirmed: boolean; slots: RoomSlot[]; }
  // ゲスト側が最後に受信した room の内容（段階6-7b）。host からの room メッセージをコピーして保持する。
  interface NetGuestRoom { confirmed: boolean; you: number; slots: RoomSlot[]; pending: RoomPending[]; swapped?: boolean }

  // 部屋画面の表示内容（段階6-9a。roomui.ts の buildView が返す純粋な表示モデル。DOM・時計・乱数に依存しない）
  interface RoomViewInput {
    role: 'host' | 'guest';
    roomCode: string | null;
    confirmed: boolean;
    slots: RoomSlot[];                    // ホスト行が先頭、ゲストは参加順
    you: number;                          // 自分のスロット添字(ホストは 0)。不明・保留中は -1
    pending: RoomPending[];               // 参加要求中のゲスト(ホストにのみ表示)
    pingMs: (number | null)[];            // slots と同じ並び。ホスト行・不明は null
    pendingJoin: boolean;                 // 自分が参加要求中(ゲスト)
    kicked: boolean;                      // roomKick を受けた(ゲスト)
    swapped: boolean;                     // 色を強制変更された(ゲスト)
    busy: boolean;                        // 準備確認中・試合中(操作を止める)
    readyRemainingSec: number | null;     // 準備確認の残り秒(なければ null)
    statsTexts?: string[];                // 段階7-B6c: slots と同じ並びの戦績の文言（未指定・範囲外・文字列以外は ''）
  }
  interface RoomViewRow {
    slotIndex: number; label: string; name: string; colorHex: string;
    control: string; ready: boolean; isSelf: boolean;
    pingBars: 0 | 1 | 2 | 3 | 4 | null;   // null = 「—」表示(ホスト行)
    pingText: string;                     // 例 '—' または describePing の label
    routeText: string;                    // ゲスト行の経路表示（'直接' / '中継' / '—' / ''）。host・cpu 行は ''
    statsText: string;                    // 段階7-B6c: 行に出す戦績の文言（'' なら表示しない）
    showKick: boolean;
  }
  interface RoomView {
    rows: RoomViewRow[];
    // 段階7-B8b: ホストで kind==='host' の行が2つ以上のときだけ、その各行（label は「プレイヤーN 名前」）。それ以外は空配列
    ownOptions: { slotIndex: number; label: string }[];
    pendingTexts: string[];               // 「{名前}が、ルーム参加を希望しています。」(ホストのみ)
    notice: string | null;                // pendingJoin→「ルームへの参加を要求しています...」、kicked→「ホストにより退出させられました」、swapped→「あなたのカラーが変更されました」(優先順は kicked > pendingJoin > swapped)
    buttons: { confirm: boolean; unconfirm: boolean; start: boolean; leave: boolean; cancelRequest: boolean;
               startEnabled: boolean; confirmEnabled: boolean; controlEnabled: boolean };
  }
  interface RoomUiOptions {
    role: 'host' | 'guest';
    onConfirm: () => void; onUnconfirm: () => void; onStart: () => void;
    onKick: (slotIndex: number) => void; onLeave: () => void;
    // 段階7-B8b: slotIndex は対象のホスト行の添字（省略時 0）
    onSetOwn: (msg: { control?: string; colorIdx?: number }, slotIndex?: number) => void;
    onCancelRequest: () => void;
  }
  interface RoomUi { show(): void; hide(): void; render(input: RoomViewInput): void; destroy(): void; }
  interface RoomUiModule { buildView(input: RoomViewInput): RoomView; create(opts: RoomUiOptions): RoomUi; }

  // メッセージ(判別共用体)
  type Msg =
    | { type: 'hello'; version: string; name: string }
    | { type: 'welcome'; name?: string; pending?: boolean }
    | { type: 'reject'; reason: 'version' | 'full' | 'started' | 'duplicate' }
    | { type: 'init'; version: string; players: StaticPlayer[]; yourIds: number[]; showPersonality: boolean }
    | { type: 'sync'; cycle: number; frame: number; playFrame: number; countFrame: number;
        phase: 'countdown' | 'playing' | 'ended'; ended: boolean; winnerId: number | null;
        full: boolean; players: SnapPlayer[]; events: GameEvent[]; pings?: number[]; aborted?: boolean }
    | { type: 'syncOk'; cycle: number; input: RelInput; lens?: { pathLen: number; spinLen: number }[] }
    | { type: 'readyCheck'; matchId: string }
    | { type: 'ready'; matchId: string }
    | { type: 'keepAlive'; seq: number; rtt?: number; pings?: number[] }
    | { type: 'keepAliveAck'; seq: number }
    | { type: 'hold'; cycle: number }
    | { type: 'resync' }
    | { type: 'startNotice'; sec: number }
    | { type: 'roster'; names: string[] }
    | { type: 'inRoom' }
    | { type: 'roomSet'; control?: string; colorIdx?: number }
    | { type: 'room'; confirmed: boolean; you: number; slots: RoomSlot[]; pending: RoomPending[]; swapped?: boolean }
    | { type: 'roomKick' };  // ホストがゲストを部屋から外すときに送る(ホスト→ゲスト)

  // ロビーメッセージ（startNotice / roster / room / readyCheck / roomKick / reject）。onLobbyMessage の引数型（段階6-3、段階7-B7 で reject を追加）。
  type LobbyMessage =
    | { type: 'startNotice'; sec: number }
    | { type: 'roster'; names: string[] }
    | { type: 'room'; confirmed: boolean; you: number; slots: RoomSlot[]; pending: RoomPending[]; swapped?: boolean }
    | { type: 'readyCheck'; matchId: string }
    | { type: 'roomKick' }
    | { type: 'reject'; reason: JoinRejectReason };

  // audio.js: Web Audio API によるサウンド生成
  interface Audio {
    init(): void;
    ready(): boolean | null;
    beep(isGo: boolean): void;
    startEngine(id: number): void;
    stopEngine(id: number): void;
    spin(): void;
    explosion(): void;
    stopAll(): void;
    resume(): void;
  }

  // ai.js: CPUアルゴリズム（game.ts で使用するもの）
  interface AI {
    rollPersonality(): string;
    rollKimagureSub(): string;
    personalityLabel(p: Pick<Player, 'personality' | 'kimagureSub'>): string;
    stats: { turn: number; emerg: number; hold: number; margin: number; seedBlocked: number; spiralBlock: number };
    decide(p: Player, state: GameState): number;
  }

  // input.js: 操作入力（game.ts で使用するもの）
  interface Input {
    init(): void;
    reset(): void;
    sample(playerId: number, control: string): { dir: number; turn: number };
    samplePause(): boolean;
    attachTouch(playerId: number, el: HTMLElement): void;
    isTouch: boolean;
  }

  // game.js: ゲーム状態とロジック
  interface Game {
    createGame(settings: any): GameState;
    step(state: GameState, commands?: number[]): void;
    beginFrame(state: GameState): boolean;
    advance(state: GameState, commands: number[]): void;
    kickPlayer(state: GameState, id: number): void;
    bikeBox(p: ViewPlayer): { x1: number; x2: number; y1: number; y2: number };
    trailAlpha(p: { fadeT: number }): number;
    cellIdx(x: number, y: number): number;
    cellOf(v: number): number;
  }

  // render.js: 描画（TPSビュー）
  interface Render {
    createViewports(count: number, container: HTMLElement, playerIds?: number[]): Viewport[];
    layout(viewports: Viewport[], totalW: number, totalH: number): void;
    viewportRects(n: number): { x: number; y: number; w: number; h: number }[];
    draw(state: ViewState, viewports: Viewport[], opts?: { showPersonality?: boolean; pingBars?: 0 | 1 | 2 | 3 | 4 | null }): void;
    onTurnEvent(id: number, fromDir: number, toDir: number, frame: number): void;
    resetView(): void;
  }

  // ui.js: 控室（ロビー）/ 結果画面 / 戦績管理
  interface UI {
    init(opts: { onStart: (settings: any) => void; onHostOpen?: () => void; onHostStart?: (settings: any) => void; onHostClose?: () => void; onGuestOpen?: () => void; onGuestJoin?: (roomCode: string, control: string) => void; onGuestClose?: () => void }): void;
    getSettings(): { count: number; showPersonality: boolean; players: PlayerRowData[] };
    showLobby(): void;
    showStage(): void;
    setResult(text: string): void;
    showResult(): void;
    hideResult(): void;
    setRetryVisible(visible: boolean): void;
    // 段階7-B6b: 戦績（stats API の結果）を保持し、各行の .row-wins に表示する
    setStats(stats: StatsEntry[]): void;
    showVanishNotice(name: string): void;
    showLinkNotice(state: 'lost' | 'kicked' | 'hostDead'): void;
    hideLinkNotice(): void;
    clearNotices(): void;
    showMessage(text: string): void;
    hideMessage(): void;
    // 段階7-B5: 参加者の名前一覧を受け取り、プレイヤー行を作り直す。初期値は空。
    setJoined(names: string[]): void;
    // ホスト控室パネル（段階5-10b-3-3c：UI 表示のみ。ロジックは持たない）
    showHostPanel(): void;
    hideHostPanel(): void;
    updateHostPanel(state: LTS.NetHostLobbyState): void;
    setHostCountdown(sec: number | null): void;
    // ゲスト控室パネル（段階5-10b-3-4b：UI 表示のみ。ロジックは持たない）
    showGuestPanel(): void;
    hideGuestPanel(): void;
    updateGuestPanel(state: LTS.NetGuestLobbyState): void;
    setGuestName(name: string): void;
    // ダイアログ（段階6-9a。汎用のモーダルダイアログ。ロジックは持たない）
    showDialog(opts: { message: string; buttons: { label: string; primary?: boolean }[]; onChoose: (index: number) => void }): void;
    closeDialog(): void;
  }

  // main.js: 起動 / ゲームループ / 画面遷移
  interface Main {
    startGame(s: { count: number; showPersonality: boolean; players: PlayerRowData[] }): void;
    startMatch(handle: MatchHandle, d: { playerIds: number[]; humanControls: { [playerId: number]: string; }; showPersonality: boolean; }): void;
    stop(): void;
    backToLobby(): void;
    getSession(): LTS.GameSession | null;  // デバッグ・手動確認用
    getHostLobby(): LTS.NetHostLobby | null;  // デバッグ・手動確認用
    getGuestLobby(): LTS.NetGuestLobby | null;  // デバッグ・手動確認用。ゲスト側ロビー（未参加時は null）
  }

  // ui.js rowData: スロット毎のプレイヤー設定（段階7-B5: joined は参加ユーザー行かどうか）
  interface PlayerRowData {
    name: string;
    isHuman: boolean;
    control: string;
    colorIdx: number;
    joined: boolean;
  }

  // 段階7-B5: assignSlots の1スロット分
  interface SlotEntry {
    name: string;
    joined: boolean;
  }

  interface Player {
    // --- game.js createGame で初期化 ---
    id: number;
    name: string;
    colorIdx: number;
    color: string;
    isHuman: boolean;
    control: string;
    x: number;
    y: number;
    dir: number;                  // 0=上, 1=右, 2=下, 3=左
    pendingDir: number;           // 保留中の旋回方向。-1=なし。
    state: 'ride' | 'spin' | 'explode' | 'fade' | 'gone';
    path: Point[];
    spinCX: number | null;
    spinCY: number | null;
    spinMoved: number;
    spinDist: number;
    spinCells: number[] | null;
    expl: any | null;             // TODO(type): { x, y, r, max, growing }
    fadeT: number;
    cellsCleared: boolean;
    prevDir: number;
    nextTurnFrame: number;
    nextFreeRideFrame: number;
    lastEmergencyFrame: number;
    lastEvalFrame: number;
    lastEvalStraightSafe: number;
    lastEvalTurnSafe: number;
    lastDecisionDir: number;
    lastDecisionFrame: number;
    turnSign: number;
    turnRun: number;
    aiTarget: Player | null;
    personality: string | null;
    kimagureSub: string | null;
    kimagureAt: number;

    // キックされたプレイヤー（game.ts の kickPlayer が設定する予定）
    kicked?: boolean;

    // --- game.js が途中で追加（createGame では未初期化）---
    spinSoundCount?: number;
    spinStartFrame?: number;

    // --- ai.js が動的に追加 ---
    aiLastTurnFrom?: number | null;
    aiLastTurnFrame?: number;
    emergencyFrames?: number;
    lastFreeRideTime?: number;
    lastTurnType?: string;
    lastEvalEvaluated?: boolean;
    lastEvalInCd?: boolean;
    lastEvalEmergency?: boolean;
    lastEvalStage?: string;
    lastEvalSafes?: number[];
    lastEvalDeepSafes?: number[];
    lastEvalAreas?: number[];
    lastEvalPockets?: number[];
    lastEvalSelfAhead?: number[];
  }

  interface GameState {
    phase: 'countdown' | 'playing' | 'ended';
    frame: number;
    playFrame: number;
    cycle: number;          // 走行中のcycle番号。1〜CYCLE_MAX。ゲーム開始前は0。
    countFrame: number;
    grid: Uint8Array;
    trailSeq: Uint16Array;
    players: Player[];
    settings: any;
    ended: boolean;
    winner: Player | null;
    resultShown: boolean;
    events: GameEvent[];          // 1フレーム分のゲーム内イベント（音声などは dispatch 側で処理）
    crashLog?: any[];             // game.js logCrash が追加
    aborted?: boolean;            // キックで試合中断。戦績に反映しない。
  }

  // render.js: ビューポート
  interface Viewport {
    id: number;                       // ビューポート番号(0-based)。表示順インデックス。
    playerId: number;                 // このビューポートが追従するプレイヤーID。表示位置の id とは別。
    el: HTMLDivElement;
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    cssW: number;
    cssH: number;
    dpr: number;
  }



  // 描画用の読み取り専用状態(GameState は構造的にこれへ代入可能であること)
  interface ViewPlayer {
    id: number; name: string; color: string; isHuman: boolean;
    x: number; y: number; dir: number;
    state: 'ride' | 'spin' | 'explode' | 'fade' | 'gone';
    path: Point[]; spinCells: number[] | null;
    spinCX: number | null; spinCY: number | null; spinStartFrame?: number;
    spinMoved: number; spinDist: number;   // 補間用（spin 進行状況）
    expl: any | null;   // TODO(type): { x, y, r, max, growing }(game.ts と同じ扱い)
    fadeT: number;
    personality: string | null; kimagureSub: string | null;
  }
  interface ViewState {
    frame: number; countFrame: number; ended: boolean;
    players: ViewPlayer[];
  }

  // 通信プロトコル補助関数（循環 cycle 番号の操作）
  interface Protocol {
    cycleDiff(a: number, b: number): number;   // 循環 cycle 番号の符号付き差 a-b(範囲 -CYCLE_MAX/2 .. CYCLE_MAX/2)
    cycleNext(c: number): number;              // 次の cycle 番号(CYCLE_MAX の次は1)
  }

  // スナップショット作成・適用（通信用）
  interface Snapshot {
    // ホストの GameState から sync メッセージ用のプレイヤー配列を作る。
    //   ack[i] は players[i] についてクライアントが確認済みの長さ(全体送信なら {pathLen:0, spinLen:0})。
    makePlayers(state: GameState, ack: { pathLen: number; spinLen: number }[]): SnapPlayer[];
    // クライアントの ViewState に SnapPlayer[] を適用する。
    //   戻り値: 成功なら true。pathFrom/spinCellsFrom がクライアントの保持長を超える(取りこぼし)場合は
    //   そのプレイヤーを更新せず false を返す(全体として false。他のプレイヤーは適用してよい)。
    applyPlayers(view: ViewState, snaps: SnapPlayer[]): boolean;
    // ViewPlayer を新規作成する(init の StaticPlayer から)。
    newViewPlayer(sp: StaticPlayer): ViewPlayer;
    // 検証用: GameState のプレイヤーから、スナップショットが運ぶ項目だけを投影した ViewPlayer 相当の値を返す。
    project(p: Player): ViewPlayer;
    // SnapPlayer が持つキー名の一覧(ホワイトリスト。検証用)
    SNAP_KEYS: string[];
  }

  // 障害注入設定（段階4-3a）
  interface FaultSpec {
    delayFrames?: number;   // 送信から配信までの遅延フレーム数
    jitterFrames?: number;  // 遅延に加算するジッタフレーム数（0..jitterFrames のランダム）
    dropRate?: number;      // メッセージ欠落確率 (0..1)
  }

  // トランスポート層（通信用。段階4-3aで障害注入対応）
  interface HostTransport {
    send(peerId: number, msg: Msg): void;      // 指定ピアへ送信(キューに積む)
    broadcast(msg: Msg): void;                 // 接続中の全ピアへ送信
    onMessage(cb: (peerId: number, msg: Msg) => void): void;
    onPeerClose(cb: (peerId: number) => void): void;   // ピア切断時通知（1つだけ）
    peers(): number[];                         // 接続中のピアID一覧(昇順)
  }
  interface ClientTransport {
    send(msg: Msg): void;                      // ホストへ送信(キューに積む)
    onMessage(cb: (msg: Msg) => void): void;
    onClose(cb: () => void): void;             // 切断時通知（1つだけ）
  }
  interface LoopbackHub {
    host: HostTransport;
    connect(): { peerId: number; transport: ClientTransport };  // 新しいクライアントを接続(peerId は 1,2,3...)
    pump(): number;                            // キューにあるメッセージを配信し、配信した件数を返す
    pending(): number;                         // 未配信のメッセージ件数
    frameTick(): void;                         // Hub 内部クロックを 1 進める
    setFault(target: number | 'all', dir: 'up' | 'down' | 'both', f: FaultSpec): void;  // 障害設定を上書き
    stall(peerId: number, dir: 'up' | 'down' | 'both', frames: number): void;   // 指定方向を frames 間配信保留
    disconnect(peerId: number): void;          // ピアを永久に切断
    clearFaults(): void;                       // 障害設定と stall を解除（切断は戻さない）
  }
  interface Transport {
    createLoopbackHub(opts?: { seed?: number }): LoopbackHub;
  }

  // render.js: TPSプロジェクタ
  interface TPSProjector {
    s: number;
    proj(wx: number, wy: number, z: number): { x: number; y: number };
    view: { x1: number; x2: number; y1: number; y2: number };
    w: number;
    h: number;
    self: ViewPlayer;
    dir: { x: number; y: number };
  }

  // render.js: 描画アイテム（collectItems の戻り値）
  interface DrawItem {
    kind: string;
    depth: number;
    quad?: { x: number; y: number }[];
    z0?: number;
    z1?: number;
    color?: string;
    alpha?: number;
    p?: ViewPlayer;
    p1?: { x: number; y: number };
    p2?: { x: number; y: number };
  }

  // ゲームクライアント（通信用。補間は extrapolate.ts で実装済み）
  interface GameClient {
    view: ViewState;                 // 描画用状態(init で作り、sync で更新)
    inited: boolean;                 // init 受信済みか
    yourIds: number[];               // この端末が担当するプレイヤーID
    showPersonality: boolean;
    cycle: number;                   // 最後に受信した sync の cycle(未受信は0)
    phase: 'countdown' | 'playing' | 'ended';
    winnerId: number | null;
    needResync: boolean;             // applyPlayers が false を返した(取りこぼし)ときに true(段階4で使用)
    stalled: boolean;                // 補間上限に達して view を止めている間 true。sync 適用で false。
    syncApplied: number;             // sync を view に適用した累計回数（init でリセットしない）
    rejectedMsgs: number;            // チェックで拒否された受信メッセージ累計
    initCount: number;               // init を受理した累計回数（初期値 0、init ごとに +1）
    linkState: LinkState;            // 通信リンク状態（ok / lost / kicked / hostDead。状態は後戻りしない）
    aborted: boolean;                // 試合中断(sync.aborted を受信したら true。init で false に戻る)
    pings: number[];                 // 最後に受信した sync.pings のコピー(playerId 添字。-1=対象外 / -2=応答なし / 0以上=ms)。init で [] に戻る
    hostRtt: number | null;          // 最後に受信した keepAlive の rtt(ms)。init で null に戻る。不正・無い場合は null

    setInput(rel: RelInput): void;   // 入力を保持。0 は無視、-1/1 は上書き(cycle 内で最後の入力が勝つ)
    tick(): void;                    // 1frameに1回、トランスポートの pump 後に呼ぶ
    // 確認済みの path/spin の長さをクライアントごとに返す（ack 作成用）
    ackLens(): { pathLen: number; spinLen: number }[];
  }
  interface ClientOptions {
    transport: ClientTransport;
    onEvent?: (ev: GameEvent, frame: number) => void;   // 音・旋回エフェクト等の通知先
    sendAck?: boolean;                                   // 既定 true
    extrapolate?: boolean;                               // 補間を有効にするか(既定 true)
    onLinkChange?: (state: LinkState) => void;           // linkState 遷移時通知
    onKickedMatchEnd?: () => void;                       // キック中に ended の sync を受信した際に1回通知
    onHostLost?: () => void;                             // hostDead 遷移時に1回通知
    onLobbyMessage?: (msg: LobbyMessage) => void;  // ロビーメッセージ（startNotice / roster / room / readyCheck）の受信通知
    now?: () => number;                                  // 時計(ms)。省略時は tick 数由来(tickCount*1000/FPS)。ゲスト端末では performance.now を注入する
    lobbyWatch?: boolean;                                // true のとき、init 前と試合終了後も、無音（keepAlive 含む）が LOBBY_HOST_DEAD_SEC 続いたら hostDead にする。ホスト端末自身のクライアントでは false（既定）
  }
  interface ClientModule {
    create(opts: ClientOptions): GameClient;
  }

  // ゲームホスト（通信用）
  interface HostPeer { peerId: number; yourIds: number[]; syncEveryFrame: boolean; ackRequired?: boolean; remoteControl?: boolean; kickedAtStart?: boolean; }  // 既定 true: このピアの ack を待つか / remoteControl: 既定 true。false のピアはネットワーク入力で操作せず、remote.has の対象外になる（ホスト端末自身のクライアント用。人間入力・AI はホスト内の driver が担当する）。kickedAtStart: true なら開始時点でキック済み（準備確認の期限切れなど）。init は送るが sync は送らない
  interface HostOptions {
    transport: HostTransport;
    settings: any;                 // TODO(type): createGame の settings と同じ
    peers: HostPeer[];             // 接続するゲスト(各ピアは担当プレイヤーIDを持つ)
    version?: string;              // 既定 '0.0.0'
    syncMode?: 'strict' | 'grace'; // 既定 LTS.config.SYNC_MODE
    graceCycles?: number;          // 既定 LTS.config.SYNC_GRACE_CYCLES
    now?: () => number;            // 既定 Date.now。レートリミッタ用の時計
    onKick?: (peerId: number, ids: number[]) => void;  // ピアキック時通知 (peerId, キック対象 yourIds のコピー)
    onInRoom?: (peerId: number) => void;                // ゲストの inRoom 受信通知（試合セッション生存中）
  }
  interface GameHost {
    state: GameState;
    tick(): void;                  // 1frame進める(sync の送信を含む)
    remote: RemoteInput;           // 受信入力の取り出し口(driver に渡す)
    stats: { syncSent: number; syncOkAccepted: number; syncOkRejected: number; rejectedMsgs: number; rateLimited: number; takeCalls: number; takeOnNonRide: number; waitFrames: number; kicks: number; holdSent: number; resendSent: number; keepAliveSent: number; pingSamples: number };
    waiting(): boolean;            // 直近の tick が待機だったか
    peerAckCycle(peerId: number): number;  // そのピアの lastAckCycle を返す(テスト用)
    pings(): number[];             // playerId 添字。-1=ack を待たない(ホスト自身・CPU) / -2=未測定・1秒以上応答なし・キック済み / 0以上=RTT(ms, 整数)
  }
  interface HostModule { create(opts: HostOptions): GameHost; }

  // ゲームセッション（通信用）
  interface SessionOptions {
    settings: any;   // TODO(type): createGame の settings と同じ
    onEvent?: (ev: GameEvent, frame: number) => void;   // 音・旋回エフェクト等の通知先
  }
  interface GameSession {
    host: GameHost;
    client: GameClient;
    state: GameState;     // host.state(勝敗記録用。描画には使わない)
    view: ViewState;      // client.view(描画用)
    tick(): void;         // 1frame進める
  }
  interface SessionModule { create(opts: SessionOptions): GameSession; }

  // 補間（通信用）
  interface Extrapolate {
    // view を1frameぶん補間で進める(host の advance と同じ順序。旋回確定・衝突判定・誘発爆発はしない)。
    step(view: ViewState, phase: 'countdown' | 'playing' | 'ended'): void;
  }

  // 部屋の生存確認（段階4-6）
  interface RoomHost { addPeer(peerId: number): void; removePeer(peerId: number): void; tick(): void; peerLastAckAt(peerId: number): number; kickedCount(): number; destroy(): void; }
  interface RoomGuest { tick(): void; hostLost(): boolean; destroy(): void; }
  interface RoomHostOptions { transport: HostTransport; now: () => number; onKick?: (peerId: number) => void; }
  interface RoomGuestOptions { transport: ClientTransport; now: () => number; onHostLost?: () => void; }
  interface RoomLinkModule { createHost(opts: RoomHostOptions): RoomHost; createGuest(opts: RoomGuestOptions): RoomGuest; }

  // 通信メッセージ検証（段階4-7a）
  interface ValidateResult { ok: boolean; reason: string; }
  interface RateLimiter { allow(peerId: number): boolean; }
  interface ValidateModule { checkUp(msg: unknown, bytes: number): ValidateResult; checkDown(msg: unknown, bytes: number, opts?: { strictNames?: boolean }): ValidateResult; createRateLimiter(now: () => number): RateLimiter; }

  // ネットワーク用純関数群（段階5-1）
  interface NameCheck { ok: boolean; reason: string; weight: number; }
  interface RttAverager { add(ms: number): boolean; average(): number | null; count(): number; reset(): void; }
  // describePing の戻り値（バー数 0〜4 とラベル。0 本のときは "測定待ち"）
  interface PingDescription { bars: number; label: string; }

// ゲスト名の重複解決結果（段階6-1a）。ok=true なら name（changed で変更有無）、ok=false なら reason が 'invalid' または 'duplicate'。
type ResolveNameResult = { ok: true; name: string; changed: boolean } | { ok: false; reason: 'invalid' | 'duplicate' };
// 色の入れ替え結果（段階6-1a）。ok=true なら colors/changed/swappedSlot、ok=false なら入力不正。
type SwapColorResult = { ok: true; colors: number[]; changed: boolean; swappedSlot: number } | { ok: false };
// 戦績記録のプレイヤー入力（段階6-1a）
interface MatchRecordPlayerInput { id: number; name: string; isHuman: boolean; isGuestAccount: boolean; kicked: boolean; }
// 戦績記録の入力（段階6-1a）
interface MatchRecordInput { matchId: string; aborted: boolean; winnerId: number | null; players: MatchRecordPlayerInput[]; }
// 戦績記録の1エントリ（段階6-1a）
interface MatchRecordEntry { id: number; name: string; counted: boolean; won: boolean; }
// 戦績記録（段階6-1a）
interface MatchRecord { matchId: string; aborted: boolean; winnerId: number | null; entries: MatchRecordEntry[]; recordable: boolean; }
// 戦績加算(addResult)のパラメータ（段階7-B6a）
interface AddResultParams { matchId: string; players: { name: string; win: boolean }[]; }

  interface Netutil {
    generateRoomCode(rand?: () => number): string;
    isValidRoomCode(code: unknown): boolean;
    normalizeRoomCode(input: unknown): string | null;
    isCompatibleVersion(a: unknown, b: unknown): boolean;
    toRelInput(cmd: { dir: number; turn: number }, curDir: number): RelInput;
    createRttAverager(windowSize?: number): RttAverager;
    pingBars(avgMs: number | null | undefined, silentMs?: number, thresholds?: number[]): 0 | 1 | 2 | 3 | 4;
    matchPingBars(ping: number | null | undefined): 0 | 1 | 2 | 3 | 4 | null;
    // 試合中のゲスト自スロットの ping バー表示判断（描画しない場合は null）。段階5-12e-3b。
    matchPingBarsFor(kind: string, ended: boolean, linkState: string, pings: number[], playerId: number): 0 | 1 | 2 | 3 | 4 | null;
    describePing(ms: number | null): PingDescription;
    checkName(name: unknown): NameCheck;
    nameKey(name: string): string;
    buildHostStatusText(state: LTS.NetHostLobbyState): string;
    // ゲスト名の重複解決（段階6-1a）
    resolveGuestName(name: unknown, used: unknown): ResolveNameResult;
    // 色の入れ替え（段階6-1a）
    swapColor(colors: unknown, slot: unknown, wanted: unknown): SwapColorResult;
    // ゲスト側の受け入れ可能人数（段階6-1a）
    guestCapacity(hostLocalCount: unknown): number;
    // 部屋が満席か（段階6-1a）
    isRoomFull(participants: unknown, pending: unknown, capacity: unknown): boolean;
    // 試合ID生成（段階6-1a）
    makeMatchId(rand?: () => number): string;
    // 操作IDの妥当性（段階6-1a）
    isValidControl(control: unknown, allowedIds: unknown): boolean;
    // 戦績記録の構築（段階6-1a）
    buildMatchRecord(input: unknown): MatchRecord | null;
  }

  // 参加ハンドシェイク（段階5-7a）
  type JoinRejectReason = 'version' | 'full' | 'started' | 'duplicate';
  type JoinResult = { ok: true; name?: string; pending?: boolean } | { ok: false; reason: JoinRejectReason | 'closed' | 'timeout' };
  interface JoinGuestInfo { peerId: number; name: string; }
  interface JoinStats { hello: number; accepted: number; rejectedVersion: number; rejectedFull: number; rejectedStarted: number; rejectedDuplicate: number; invalid: number; ignored: number; timeouts: number; pending: number; }
  interface HostJoinOptions {
    transport: HostTransport;
    version: string;                         // ホストのゲームバージョン
    maxGuests: number;                       // 受け入れ上限（accepted の人数）
    now: () => number;                       // 時計(ms)
    kick: (peerId: number) => void;          // 接続を切る（PeerHostTransport.closePeer 等）
    onAccept?: (info: JoinGuestInfo) => void;
    onLeave?: (info: JoinGuestInfo) => void; // 受理済みのゲストが切断された
    onInRoom?: (peerId: number) => void;    // ゲストの inRoom 受信通知（控室にいる間）
    onKeepAliveAck?: (peerId: number, seq: number) => void;  // 段階5-12e-1a: ゲストからの keepAliveAck 受信通知（受理済みのみ）
    onHeldKeepAliveAck?: (peerId: number, seq: number) => void;  // 段階6-6: 保留中(held)の接続からの keepAliveAck(検証済みの整数 seq)
    onRoomSet?: (peerId: number, msg: { control?: string; colorIdx?: number }) => void;  // 段階6-4b: 受理済みゲストの roomSet(検証済み)
    onReady?: (peerId: number, matchId: string) => void;  // 段階6-5b: 受理済みゲストの ready(検証済み)
    usedNames?: () => string[];              // 部屋内の既存名。指定時は受理前に重複を解決する
    holdWhen?: () => boolean;                // 真の間は、バージョンが合う hello を保留にする
    holdFullWhen?: () => boolean;            // holdWhen が真のとき、これも真なら保留せず 'full' で拒否する
    onPending?: (info: JoinGuestInfo) => void;  // 保留になったときに1回呼ばれる
  }
  interface HostJoin {
    tick(): void;
    accepted(): JoinGuestInfo[];             // 受理順のコピー（held は含めない）
    pendingList(): JoinGuestInfo[];          // 保留中のゲストを到着順に返す
    promote(peerId: number): boolean;        // 保留中のゲストを受理する。成功したら true
    start(): void;                           // 以後の hello は 'started' で拒否
    reopen(): void;                          // 参加受付を再開（destroy 後は無効。table は保持する）
    destroy(): void;                         // 以後の受信は無視（onMessage の占有を手放す）
    stats(): JoinStats;
    // 受信メッセージを手動で処理させる（onMessage を他者に奪われているとき用）
    feed(peerId: number, msg: unknown): void;
  }
  interface GuestJoinOptions {
    transport: ClientTransport;
    version: string;
    name: string;
    now: () => number;
    onResult: (r: JoinResult) => void;       // 1回だけ呼ばれる
  }
  interface GuestJoin { tick(): void; destroy(): void; }
  interface NetjoinModule {
    createHost(opts: HostJoinOptions): HostJoin;
    createGuest(opts: GuestJoinOptions): GuestJoin;
  }

  // 複数 HostTransport の束ね（段階5-8a）。isGame は true ならそのピアは試合に参加している接続、false なら未参加の接続
  interface HostMuxPart { transport: HostTransport; closePeer?: (peerId: number) => void; isGame?: (peerId: number) => boolean; }
  interface HostMux extends HostTransport { closePeer(peerId: number): void; }
  interface NetmuxModule { createHostMux(parts: HostMuxPart[], opts?: { onOther?: (peerId: number, msg: Msg) => void }): HostMux; }

  // ホスト端末用ネットワークセッション（段階5-8b-1）
  // 段階6-4c: autopilot===true ならネットワーク入力で操作せず、ホストの AI が操作する(remoteControl=false)
  interface NetGuestSlot { peerId: number; yourIds: number[]; autopilot?: boolean; kickedAtStart?: boolean; }  // true なら開始時点でキック済み（同上）。init は送るが sync は送らない
  interface NetHostSessionOptions {
    settings: any;                              // session.ts と同じ（count, showPersonality, players）
    peerTransport: PeerHostTransport;           // リモートゲスト用（firstPeerId は 100 以上にすること）
    guests: NetGuestSlot[];                     // 受理済みゲストと担当プレイヤーID
    onEvent?: (ev: GameEvent, frame: number) => void;
    onKick?: (peerId: number, ids: number[]) => void;   // host.create の実際のオプション名・型に合わせる
    onInRoom?: (peerId: number) => void;                // ゲストの inRoom 受信通知（試合セッション生存中）
    syncMode?: 'strict' | 'grace';              // host.create の実際の型に合わせる
    graceCycles?: number;
    now?: () => number;
    keepOpen?: boolean;                         // true なら peerTransport.lock() を呼ばず新規接続を受け続ける
    onOther?: (peerId: number, msg: Msg) => void;  // 試合に参加していない接続のメッセージの通知先
  }
  interface NetHostSession extends GameSession { localIds: number[]; destroy(): void; }

  // ゲスト端末用ネットワークセッション（段階5-8c-1）
  type GuestSessionStatus = 'joining' | 'waiting' | 'playing' | 'failed' | 'destroyed';
  interface NetGuestSessionOptions {
    transport: ClientTransport;
    name: string;
    version?: string;                            // 省略時 C.GAME_VERSION
    now?: () => number;                          // 省略時 performance.now（無ければ Date.now）
    onJoinResult: (r: JoinResult) => void;       // welcome で {ok:true}、reject/timeout/closed で {ok:false, reason}。1回だけ
    onEvent?: (ev: GameEvent, frame: number) => void;
    onLinkChange?: (state: LinkState) => void;
    onKickedMatchEnd?: () => void;
    onHostLost?: () => void;
    onLobbyMessage?: (msg: LobbyMessage) => void;  // ロビーメッセージ（startNotice / roster / room / readyCheck）の受信通知
  }
  interface NetGuestSession {
    status(): GuestSessionStatus;                // joining: welcome 待ち / waiting: client 作成済みで init 待ち / playing: init 受信済み / failed: join 失敗 / destroyed
    client(): GameClient | null;                 // welcome 前と失敗時は null
    view(): ViewState | null;                    // client が無い間は null
    setInput(rel: RelInput): void;               // client が無い間は何もしない
    tick(): void;
    destroy(): void;
    // 控室に戻ったことをホストへ知らせる。送ったら true（welcome 前・destroyed・failed・hostDead では false）
    notifyInRoom(): boolean;
    // ホストへ ready を送る。送れたら true（destroyed/failed/welcome 前/hostDead/不正な matchId では false）
    notifyReady(matchId: string): boolean;
    // ホストへ roomSet を送る。送れたら true（destroyed/failed/welcome 前/hostDead/不正な msg では false）
    sendRoomSet(msg: { control?: string; colorIdx?: number }): boolean;
  }
  interface NetsessionModule { createHost(opts: NetHostSessionOptions): NetHostSession; createGuest(opts: NetGuestSessionOptions): NetGuestSession; }

  // ホスト側ロビー管理（段階5-10b-2a）
  interface NetHostLobbyOptions {
    maxGuests: number;                  // 1〜5
    version?: string;                   // 既定 LTS.config.GAME_VERSION
    Peer?: any;                         // テスト用（peerlink にそのまま渡す）
    peerOptions?: any;                  // peerlink にそのまま渡す
    random?: () => number;              // 既定 Math.random。部屋 ID 生成用。LTS.rng は使わない
    now?: () => number;                 // 既定 Date.now。netjoin と netsession に渡す
    getHostName?: () => string;         // 5-11d-2: ホスト名の取得。未指定時は常に 'ホスト' を返す
    // 段階6-4a: ホストのローカルプレイヤー行(1人以上)。未指定時は既定の 1 行を使う。
    getHostSlots?: () => { name: string; control: string; colorIdx: number }[];
    noticeSec?: number;                 // 5-11d-3: 開始予告秒数（1〜60 の整数。それ以外は既定の 5）
    pendingMode?: boolean;              // true のとき確定中・試合中の新規参加を保留にする(既定 false)
    onChange?: (s: NetHostLobbyState) => void;
    onEvent?: (ev: GameEvent, frame: number) => void;   // netsession.createHost にそのまま渡す（5-10b-3-3d-1）
    onKick?: (peerId: number, ids: number[]) => void;   // netsession.createHost にそのまま渡す（5-10b-3-3d-1）
  }
  interface NetHostLobbyState {
    status: 'opening' | 'open' | 'starting' | 'playing' | 'failed' | 'closed';
    roomId: string | null;
    guests: { peerId: number; name: string }[];
    error: string | null;
    // 5-12d-2: シグナリング切断中か（再接続試行中も true）。status は open/starting/playing のまま変わらない。
    signalingLost: boolean;
  }
  interface NetHostLobby {
    state(): NetHostLobbyState;
    tick(): void;
    // 5-12g-1: 1秒間隔（C.KEEPALIVE_INTERVAL_SEC）で、全ゲストへ {type:'keepAlive', seq} を送る。
    // 呼び出しは何度でもよく、間隔に満たなければ何もしない。status が open / starting / playing のときだけ有効。
    // 状態の通知（onChange）は行わない
    heartbeat(): void;
    start(settings: any): NetHostSession | null;
    // 5-11d-3: 開始予告付きで試合を開始する。条件を満たすと status='starting' にし true を返す。
    // 予告中も部屋は開いたまま。予告終了後に launch された session は takeSession() で受け取る。
    // opts.skipWhenAllIn === true のとき、全ゲストが控室にいれば予告なしで即開始し、
    // 予告中に全員が控室へ戻ったら予告を打ち切る（段階5-11g-2）。
    requestStart(settings: any, opts?: { skipWhenAllIn?: boolean }): boolean;
    // 段階6-5c: 準備確認つきで開始する（確定中のみ）。成功で true。
    requestReadyStart(settings: any): boolean;
    // 5-11d-3: 予告から launch された session を一度だけ返す（start() で作った session は返さない）。なければ null。
    takeSession(): NetHostSession | null;
    // 5-11d-3: 予告中の残り秒(秒)。予告待ち以外は null。
    startCountdown(): number | null;
    // 段階6-5c: 準備確認の残り秒(ceil、0未満にならない)。準備確認中以外は null。
    readyStartRemaining(): number | null;
    // 試合後も部屋を維持して再開する（status==='playing' のときだけ有効。成功したら true）。
    returnToRoom(): boolean;
    // 段階6-4a: 部屋を確定する。open でゲスト 1 人以上のときだけ成功し true を返す。
    // 既に確定済みなら追加の処理なく true を返す。失敗時は error（'not-open' / 'no-guests'）を設定し false。
    confirm(): boolean;
    // 段階6-4a: 部屋の確定を解除する。確定中のときだけ有効。
    unconfirm(): void;
    // 段階6-4d-1b: 部屋(open、確定中を含む)のゲストを退出させる。成功で true
    kickGuest(peerId: number): boolean;
    // 段階6-5b: 準備確認を始める。成功で matchId を返す。失敗は null（error は変更しない）。
    beginReadyCheck(): string | null;
    // 段階6-5b: 準備確認を取り消す。
    cancelReadyCheck(): void;
    // 段階6-5b: 準備状態を返す。ready はゲスト参加順。毎回新しいオブジェクトで、destroyed でも例外を出さない。
    readyState(): { matchId: string | null; ready: boolean[]; allReady: boolean };
    // 段階6-4a: 部屋の現在の状態（confirmed と slots のコピー）を返す。毎回新しいオブジェクトで、destroyed でも例外を出さない。
    roomState(): RoomState;
    // 段階6-10d: ゲストと同じ並びの RTT 平均(ms)。未測定・古い値は null。毎回新しい配列。destroyed でも例外を出さない。
    pings(): (number | null)[];
    // 段階6-10d-2: ホスト自身の操作タイプ/colorIdx を部屋画面から変更する。
    // 段階7-B8a: slotIndex は対象のホスト行の添字（省略時 0）。整数でない、または 0〜L-1(L=ホスト行数) の外なら false。
    // 変更があれば roomApplied = true としてゲストへ room を再送し true を返す。変更がなくても入力が妥当なら true（何も送らない）。
    // destroyed / status!=='open' / 準備確認中 / 不正な値（範囲外 colorIdx 等）は false で何も変えない（'cpu' は操作タイプとして有効）。
    // control が 'cpu' 以外で他のホスト行と同じなら false で何も変えない。
    setHostOwn(msg: { control?: string; colorIdx?: number }, slotIndex?: number): boolean;
    // 段階6-11b-2a: ゲストの色要求でホスト色が強制交換されたかを1回だけ返す。読み出した後は false に戻す（destroyed でも例外なし）。
    takeSwapped(): boolean;
    // 段階7-1b: ゲスト参加順の経路情報の配列。未取得は { route: null, rttMs: null }。
    // 返した値を書き換えても内部に影響しない。destroyed なら空配列。
    routes(): RouteInfo[];
    // 段階6-13: 直前/現在の試合ID（launch で決定、destroy で null。returnToRoom 後は次の launch まで保持される。destroyed でも例外なし。）
    lastMatchId(): string | null;
    // 段階6-13: 直前/現在の試合の戦績記録を組み立てる（サーバ加算はトラックB4。ここでは組み立てのみ）。
    // returnToRoom 後も次の launch で lastSession が上書きされるまで組み立て可能。
    // 試合中（session.state.ended === true）でない場合は null。毎回新しいオブジェクトを返し、外部書き換えの影響を受けない。
    buildLastMatchRecord(): MatchRecord | null;
    pendingList(): { name: string }[];  // 保留中の名前(到着順)
    // 開始した試合の数（start() が成功して 'playing' に入るたびに +1）。
    roundsPlayed(): number;
    destroy(): void;
  }
  // ゲスト側ロビー管理（段階5-10b-2b-1）
  interface NetGuestLobbyOptions {
    roomCode: string;                  // 利用者が入力した部屋コード。normalizeRoomCode で正規化する
    name: string;                      // checkName で検査する
    version?: string;                  // 既定 LTS.config.GAME_VERSION
    Peer?: any;                        // テスト用（peerlink にそのまま渡す）
    peerOptions?: any;                 // peerlink にそのまま渡す
    now?: () => number;                // 既定 netsession.createGuest と同じ（performance.now があればそれ、無ければ Date.now）
    connectTimeoutSec?: number;        // 既定 20（NET_CONNECT_TIMEOUT_SEC）
    onChange?: (s: NetGuestLobbyState) => void;
    onEvent?: (ev: GameEvent, frame: number) => void;   // netsession.createGuest にそのまま渡す
  }
  interface NetGuestLobbyState {
    status: 'connecting' | 'joining' | 'waiting' | 'playing' | 'failed' | 'closed';
    roomId: string | null;
    error: string | null;
    // 5-11e-1: ゲストが最後に受信した名簿（未受信なら []）
    roster: string[];
    // 5-11e-1: ゲストが最後に受信した startNotice の sec（なければ null）
    startNoticeSec: number | null;
    // 段階5-12e-1b: ホストから受信した keepAlive の rtt(ms)。waiting のときだけ出力、それ以外は null
    pingMs: number | null;
    // 段階6-7b: ゲスト側の部屋・準備確認・キック状態
    // 最後に受信した room(未受信は null)。slots / pending はコピー（外部書き換えに影響されない）。
    room?: NetGuestRoom | null;
    // 最後に受信した readyCheck の matchId。returnToRoom 等で null に戻る。
    readyCheckId?: string | null;
    // roomKick を受信したら true（接続は閉じない。ホストが後続で閉じる）。
    kicked?: boolean;
    // welcome.pending で入り、まだ部屋に追加されていない間 true。you >= 0 の room で false に戻る。
    pendingJoin?: boolean;
    // welcome の name(無ければ opts.name)。welcome 前は null。
    ownName?: string | null;
  }
  interface NetGuestLobby {
    state(): NetGuestLobbyState;
    tick(): void;
    // 試合ハンドルを受け取り、以後のゲストセッション駆動を MatchHandle に委譲する。
    // 取得後は lobby.tick() は guest.tick() を呼ばず、taken が true の間は二重 tick を防ぐ。
    // opts.keepRoom === true のときは guest セッションを破棄せずロビーが保持し続ける（連続試合用）。
    takeMatch(readInput: () => LTS.RelInput, opts?: { keepRoom?: boolean }): MatchHandle | null;
    // 新しい init が届いていて、まだ takeMatch で受け取っていないか。
    // destroyed でなく、guest!==null、guest.client()!==null、client.initCount > consumedInit のとき true。
    // 例外を投げない。
    hasNewMatch(): boolean;
    // 試合後の控室復帰。成功時は taken=false、status = hasNewMatch() ? 'playing' : 'waiting'、
    // startNoticeSec は変更しない（結果画面の間に届いた予告を残す）、refreshState と emitChange を 1 回行い true を返す。
    // 以下のいずれかに該当すると false を返し何も変えない：destroyed / guest===null / taken===false /
    // status==='failed' または 'closed' / client.linkState==='hostDead'。
    returnToRoom(): boolean;
    // ゲストが担当するプレイヤーIDのコピーを返す。
    // destroyed / guest === null / guest.client() === null / !client.inited のときは空配列 [] を返す。
    // takeMatch 後も destroy 前なら同じ値を返す（main.ts の startMatch 用 playerIds/humanControls に使用）。
    yourIds(): number[];
    // control をそのまま LTS.input.sample に渡して相対入力を作る関数を返す。
    // ゲストは 1 人 1 プレイヤー（netlobby.start が yourIds=[k+1] 固定）のため yourIds[0] のみ扱う。
    makeReadInput(control: string): () => LTS.RelInput;
    // 段階6-7b: ホストへ roomSet を送る。以下なら何も送らず false を返す：
    // destroyed / guest===null / status!=='waiting' / pendingJoin / kicked / taken。
    // 形式検査: msg が object で control / colorIdx の少なくとも一方がある。
    //   control があるなら LTS.netutil.isValidControl(control, CONTROLS の id 一覧) が真、
    //   colorIdx があるなら 0 以上 ROOM_COLOR_COUNT 未満の整数(Number.isInteger)。
    //   未知のキーは送らない（control / colorIdx のみ取り出して guest.sendRoomSet に渡す）。
    // 戻り値は guest.sendRoomSet の結果。ローカルの room は書き換えない（ホストからの room を待つ）。
    setOwn(msg: { control?: string; colorIdx?: number }): boolean;
    destroy(): void;
  }
  interface NetLobbyModule {
    createHostLobby(opts: NetHostLobbyOptions): NetHostLobby;
    createGuestLobby(opts: NetGuestLobbyOptions): NetGuestLobby;
  }

  // マッチハンドル（段階5-9a）
  type MatchKind = 'local' | 'guest' | 'host';
  interface MatchResult { aborted: boolean; winnerName: string | null; }
  interface MatchHandle {
    kind: MatchKind;
    canPause: boolean; canRetry: boolean; recordsStats: boolean;
    session: GameSession | null;
    phase(): GuestSessionStatus;
    tick(): void;
    view(): ViewState | null;
    linkState(): LinkState;
    // 試合中の ping バー表示用。ゲスト試合では client.pings のコピー（毎回新しい配列。呼び出し側の変更は内部に影響しない）。
    // ローカル・ホスト試合では常に [] を返す。
    pings(): number[];
    hasEnded(): boolean;
    result(): MatchResult;
    resultShown(): boolean;
    markResultShown(): void;
    destroy(): void;
  }
  interface GuestMatchOptions { readInput?: () => RelInput; ownsGuest?: boolean; }
  interface MatchModule {
    createLocal(session: GameSession): MatchHandle;
    createGuest(guest: NetGuestSession, opts?: GuestMatchOptions): MatchHandle;
    createHost(session: NetHostSession): MatchHandle;
  }

  // PeerLink 上の Transport 実装（段階5-6a）
  // PeerJS に依存しない接続の抽象。
  // 段階7-1a: 経路種別と通信往復時間（未使用・挙動不変。後段で wiring する）
  type RouteKind = 'direct' | 'relay';
  interface RouteInfo { route: RouteKind | null; rttMs: number | null; }

  interface PeerLinkConn {
    send(data: string): void;                 // 失敗時は例外を投げてよい
    close(): void;
    onData(cb: (data: unknown) => void): void;     // 受信。string 以外が来ることもあるので unknown
    onClose(cb: () => void): void;
    getRoute?(cb: (info: RouteInfo) => void): void;  // 段階7-1a 任意
  }
  interface PeerLinkHost {
    onConnection(cb: (conn: PeerLinkConn) => void): void;   // 着信（1つだけ登録。後から呼ぶと置き換え）
    close(): void;
  }
  interface PeerTransportStats {
    sent: number; received: number; maxSentLen: number; maxRecvLen: number;
    badJson: number; oversize: number; sendErrors: number; callbackErrors: number; rejectedConn: number;
  }
  interface PeerHostTransport extends HostTransport {
    closePeer(peerId: number): void;
    lock(): void;                                   // 以降の新規接続を即 close する
    unlock(): void;                                 // lock を解除し、以降の新規接続を受理する
    onPeerOpen(cb: (peerId: number) => void): void; // 新規接続の受理通知（1つだけ）
    stats(): PeerTransportStats;
    getRoute(peerId: number, cb: (info: RouteInfo) => void): void;  // 段階7-1a
  }
  interface PeerClientTransport extends ClientTransport {
    stats(): PeerTransportStats;
  }
  interface PeerHostOptions { host: PeerLinkHost; firstPeerId?: number; maxRecvLen?: number; }
  interface PeerClientOptions { conn: PeerLinkConn; maxRecvLen?: number; }
  interface PeerTransportModule {
    createHostTransport(opts: PeerHostOptions): PeerHostTransport;
    createClientTransport(opts: PeerClientOptions): PeerClientTransport;
  }

  // PeerLink（段階5-10a。PeerJS によるシグナリング・データチャネルの薄いラッパ。PeerJS 自体は lib/ に同梱され、src/peerlink.ts のみがグローバルの Peer を参照する）
  interface PeerLinkError { type: string; message: string; }
  interface PeerLinkHostOptions {
    id?: string;                                  // PeerJS の peer id（ルームコード）。省略時はサーバーが採番
    Peer?: any;                                   // PeerJS のコンストラクタ（テスト用の注入。省略時はグローバルから探す）
    peerOptions?: { host?: string; port?: number; path?: string; secure?: boolean; key?: string };  // シグナリングサーバー設定のみ
    onOpen?: (id: string) => void;                // シグナリングサーバーに登録できた
    onError?: (e: PeerLinkError) => void;
  }
  // シグナリング切断後に、同じ ID での再登録を試みる。試行を開始できたら true。
  // 破棄済み、または切断状態でないなど開始できないときは false（例外は投げない）。結果は onOpen / onError で届く
  interface PeerLinkHostHandle { host: PeerLinkHost; id(): string | null; destroy(): void; reconnect(): boolean; }
  interface PeerLinkConnectOptions {
    hostId: string;
    Peer?: any;
    peerOptions?: { host?: string; port?: number; path?: string; secure?: boolean; key?: string };
    onOpen: (conn: PeerLinkConn) => void;         // データチャネルが開いた。開いてから渡す
    onError?: (e: PeerLinkError) => void;
  }
  interface PeerLinkClientHandle { destroy(): void; }
  interface PeerLinkModule {
    createHost(opts: PeerLinkHostOptions): PeerLinkHostHandle;
    connect(opts: PeerLinkConnectOptions): PeerLinkClientHandle;
    parseRoute(reports: any[]): RouteInfo;  // 段階7-1a TODO(type): reports は RTCStatsReport[] 相当（PeerJS 型定義を持たないため any）
  }

  // 段階7-3b: ICE / TURN 認証情報の取得モジュール
  interface IceServer { urls: string | string[]; username: string; credential: string; }
  interface IceModule {
    // GAS から ICE サーバー情報を取得する。done は成功・失敗・タイムアウトのどれでも必ず1回だけ呼ばれる。
    // opts で fetch / setTimeout / clearTimeout を差し替え可能（テスト用）。
    load(done: (servers: IceServer[] | null) => void, opts?: { fetch?: typeof fetch; setTimeout?: typeof setTimeout; clearTimeout?: typeof clearTimeout }): void;
    // 直近の load 結果（成功時のみ）を STUN_URL 1件 + TURN サーバーとして返す。毎回新しいコピー。
    // 未取得／取得中／失敗時は STUN のみ。前回の成功分は使い回さない。
    servers(): IceServer[];
    // URL のクエリに relay=1 がある場合だけ true。location が無い環境では false。
    forceRelay(search?: string): boolean;
  }

  // 段階7-B2: API 呼び出し層（src/api.ts）
  // done の引数となる結果型
  interface ApiResultOk { ok: true; data: any; }
  interface ApiResultRejected { ok: false; reason: 'rejected'; error: string; }
  interface ApiResultUnavailable { ok: false; reason: 'unavailable'; }
  interface ApiResultCancelled { ok: false; reason: 'cancelled'; }
  type ApiResult = ApiResultOk | ApiResultRejected | ApiResultUnavailable | ApiResultCancelled;
  interface ApiCallHandle { cancel(): void; }
  interface ApiModule {
    // GAS(users.gs) の API を呼び出す。
    // done は成功・失敗・取り消しのどれでも必ず1回だけ呼ばれる。done の例外は握りつぶす。
    // call は例外を投げない。複数の call は互いに独立。
    // opts で fetch / setTimeout / clearTimeout / now を差し替え可能（テスト用）。
    call(action: string, params: any, done: (result: ApiResult) => void, opts?: {
      fetch?: typeof fetch;
      setTimeout?: typeof setTimeout;
      clearTimeout?: typeof clearTimeout;
      now?: () => number;
    }): ApiCallHandle;
  }

  // ユーザー管理画面（段階7-B3b：未使用・挙動不変。src/usersui.ts の buildView が返す純粋な表示モデル）
  interface UsersUiRow { name: string; joined: boolean; selected: boolean; }
  interface UsersUiJoinedRow { name: string; guest: boolean; }
  interface UsersUiEnabled {
    list: boolean; filter: boolean; newUser: boolean; join: boolean;
    changePassword: boolean; remove: boolean; guest: boolean; goLobby: boolean; submit: boolean;
  }
  interface UsersUiViewInput {
    state: UsersState;
    filtered: string[];
    selected: string | null;
    screen: 'main' | 'register' | 'password';
  }
  interface UsersUiView {
    rows: UsersUiRow[];
    joinedRows: UsersUiJoinedRow[];   // 参加順のコピー
    selected: string | null;          // state.names にない場合は null
    screen: 'main' | 'register' | 'password';  // password で selected が null なら main に置換
    message: string;                  // mode/busy による文言（優先順: offline > loading > busy）
    enabled: UsersUiEnabled;
  }
  interface UsersUiOptions {
    store: UsersStore;
    showDialog(opts: { message: string; buttons: { label: string; primary?: boolean }[]; onChoose: (index: number) => void }): void;
    onGoLobby(): void;
    onQuit(): void;
    onModeChange?(mode: 'loading' | 'online' | 'offline'): void;
  }
  interface UsersUi { show(): void; hide(): void; destroy(): void; }
  interface UsersUiModule { buildView(input: UsersUiViewInput): UsersUiView; create(opts: UsersUiOptions): UsersUi; }

  // 段階7-B3a: ユーザー管理（src/users.ts、未使用・挙動不変）
  interface UserEntry { name: string; guest: boolean; games: number; wins: number; }
  interface UsersState {
    mode: 'loading' | 'online' | 'offline';
    names: string[];
    joined: UserEntry[];
    busy: boolean;
    maxJoined: number;
  }
  interface UsersResultOk { ok: true; }
  interface UsersResultErr { ok: false; code: string; }
  type UsersResult = UsersResultOk | UsersResultErr;
  interface UsersCreateOptions {
    maxJoined: number;
    api?: ApiModule;
    random?: () => number;
  }
  interface UsersStore {
    state(): UsersState;
    filterNames(text: string): string[];
    loadList(done: (result: UsersResult) => void): void;
    login(name: string, password: string, done: (result: UsersResult) => void): void;
    register(name: string, password: string, confirm: string, done: (result: UsersResult) => void): void;
    changePassword(name: string, password: string, newPassword: string, confirm: string, done: (result: UsersResult) => void): void;
    remove(name: string, password: string, done: (result: UsersResult) => void): void;
    addGuest(): UsersResult;
    leave(name: string): UsersResult;
    cancel(): void;
    destroy(): void;
  }
  interface UsersDetectEnv { userAgent: string; finePointer: boolean; }
  // 段階7-B8b: ホストのローカルプレイヤー行（users.hostSlots の入力と出力）
  interface HostSlotInput { name: string; control: string | null; colorIdx: number; }
  interface HostSlot { name: string; control: string; colorIdx: number; }
  // 段階7-B8b: ホストの試合表示（users.hostDisplay の戻り値）
  interface HostDisplay { playerIds: number[]; humanControls: { [id: number]: string }; }
  // 段階7-B6b: 戦績（stats API の1人分）
  interface StatsEntry { name: string; games: number; wins: number; }
  interface UsersModule {
    detectMaxJoined(env?: UsersDetectEnv): number;
    errorText(code: string): string;
    create(opts: UsersCreateOptions): UsersStore;
    // 段階7-B5: 参加人数の下限（2 と joinedCount の大きい方。ROOM_MAX_PLAYERS を超えない）
    minCount(joinedCount: number): number;
    // 段階7-B5: 参加者名からスロット配列を作る（入力は書き換えない）
    assignSlots(joinedNames: string[], count: number): SlotEntry[];
    // 段階7-B5: 操作タイプの重複を避けて割り当てる(純関数)。preferred は参加順の記憶(なければ null)、
    // isTouch で端末判定する。同じ長さの配列を返し、入力は書き換えない。
    resolveControls(preferred: (string | null)[], isTouch: boolean): string[];
    // 段階7-B7: ゲスト参加に使う名前（joinedNames がちょうど1人のときだけその名前、それ以外は null）
    guestJoinName(joinedNames: string[]): string | null;
    // 段階7-B8b: ホストのローカルプレイヤー行を作る（行数は joinedCount から1〜ROOM_MAX_PLAYERS-1 に丸める。
    // control は resolveControls、colorIdx は重複を避ける。入力は書き換えない）
    hostSlots(players: HostSlotInput[], joinedCount: number, isTouch: boolean): HostSlot[];
    // 段階7-B8b: ホストの操作タイプ配列から試合表示の { playerIds, humanControls } を作る
    // （'cpu' 以外の添字だけを対象にする。全員 'cpu' なら playerIds=[0]、humanControls={}）
    hostDisplay(controls: string[]): HostDisplay;
    // 段階7-B6a: ローカル試合の GameState から戦績記録の入力を作る（ended でなければ null。入力は書き換えない）
    localRecordInput(matchId: string, state: GameState): MatchRecordInput | null;
    // 段階7-B6a: 戦績記録から addResult のパラメータを作る
    // （record が null / recordable が false / matchId が空 / 対象 0 人は null。入力は書き換えない）
    resultParams(record: MatchRecord | null): AddResultParams | null;
    // 段階7-B6b: 戦績取得の対象にする名前（「ゲストN」「CPU-N」を除く。最大6件。入力は書き換えない）
    statsNames(joinedNames: string[]): string[];
    // 段階7-B6b: 控室のプレイヤー行に出す戦績の文言（joined が false や「ゲストN」は空文字。
    // 一致する stats がなければ「—」。games/wins が 0 以上の整数でない要素は無視する）
    statsText(name: string, joined: boolean, stats: StatsEntry[]): string;
  }
}

// LTS 全体の値としての型（window.LTS への代入およびプロパティアクセス用）
// 各モジュールは存在しない場合があるため省略可能（?）とする
declare var LTS: {
  config: LTS.Config;
  rules: LTS.Rules;
  rng: LTS.Rng;
  driver: LTS.Driver;
  audio: LTS.Audio;
  input: LTS.Input;
  ai: LTS.AI;
  game: LTS.Game;
  render: LTS.Render;
  ui: LTS.UI;
  main: LTS.Main;
  protocol: LTS.Protocol;
  snapshot: LTS.Snapshot;
  transport: LTS.Transport;
  client: LTS.ClientModule;
  host: LTS.HostModule;
  session: LTS.SessionModule;
  extrapolate: LTS.Extrapolate;
  roomlink: LTS.RoomLinkModule;
  roomui: LTS.RoomUiModule;
  validate: LTS.ValidateModule;
  netutil: LTS.Netutil;
  peertransport: LTS.PeerTransportModule;
  peerlink: LTS.PeerLinkModule;
  netjoin: LTS.NetjoinModule;
  netlobby: LTS.NetLobbyModule;
  netmux: LTS.NetmuxModule;
  netsession: LTS.NetsessionModule;
  match: LTS.MatchModule;
  ice: LTS.IceModule;
  api: LTS.ApiModule;
  users: LTS.UsersModule;
  usersui: LTS.UsersUiModule;
};