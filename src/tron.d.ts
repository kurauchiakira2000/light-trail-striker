// src/tron.d.ts
declare var Tron: any;   // 値としての Tron（最初は any。後で具体化する）

interface Window {
  Tron: any;
  webkitAudioContext?: typeof AudioContext;
}

declare namespace Tron {

  interface Point { x: number; y: number; }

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
    AI_TARGET_RADIUS: number;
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
    DEBUG: { enabled: boolean; AI: boolean; TURN: boolean; TRAIL: boolean; EVAL: boolean; RENDER: boolean };
    dlog(category: string, ...args: any[]): void; // TODO(type): config.dlog の引数型
  }

  // ai.js: CPUアルゴリズム（game.ts で使用するもの）
  interface AI {
    rollPersonality(): string;
    rollKimagureSub(): string;
    decide(p: Player, state: GameState): number;
  }

  // input.js: 操作入力（game.ts で使用するもの）
  interface Input {
    sample(playerId: string, control: string): { dir: number; turn: number };
    isTouch: boolean;
  }

  // ui.js rowData: スロット毎のプレイヤー設定
  interface PlayerRowData {
    name: string;
    isHuman: boolean;
    control: string;
    colorIdx: number;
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
    state: 'ride' | 'spin' | 'explode' | 'fade' | 'gone';
    path: Point[];
    turnDir: number | null;
    turnCorner: Point | null;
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

    // --- game.js が途中で追加（createGame では未初期化）---
    spinAngle?: number;
    spinSoundCount?: number;
    turnEffect?: { frames: number; toDir: number; fromDir: number } | null;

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
    countFrame: number;
    grid: Uint8Array;
    trailSeq: Uint16Array;
    players: Player[];
    settings: any;
    ended: boolean;
    winner: Player | null;
    resultShown: boolean;
    crashLog?: any[];             // game.js logCrash が追加
  }

  // render.js: ビューポート
  interface Viewport {
    id: number;
    el: HTMLDivElement;
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    cssW: number;
    cssH: number;
    dpr: number;
  }

  // render.js: TPSプロジェクタ
  interface TPSProjector {
    s: number;
    proj(wx: number, wy: number, z: number): { x: number; y: number };
    view: { x1: number; x2: number; y1: number; y2: number };
    w: number;
    h: number;
    self: Player;
    dir: { x: number; y: number };
  }

  // render.js: 描画アイテム（collectItems の戻り値）
  interface DrawItem {
    kind: 'prism' | 'bike' | 'boom' | 'grid';
    depth: number;
    quad?: { x: number; y: number }[];
    z0?: number;
    z1?: number;
    color?: string;
    alpha?: number;
    p?: Player;
    p1?: { x: number; y: number };
    p2?: { x: number; y: number };
  }
}