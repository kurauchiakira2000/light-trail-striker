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
    SPAWNS: { x: number; y: number; dir: number }[];
    NEON: string[];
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
}