// tools/headless.js  — 使い方: node tools/headless.js --save | --check
'use strict';
const fs = require('fs');
const path = require('path');

const OUT_DIR = path.join(__dirname, '..', 'js');
const FILES = ['config.js', 'rules.js', 'rng.js', 'ai.js', 'game.js', 'driver.js'];
//const BASELINE = path.join(__dirname, 'baseline.json');
const QUICK = process.argv.includes('--quick');
const COUNTS = QUICK ? [2, 4] : [2, 3, 4, 6];
const SEEDS  = QUICK ? 3 : 10;
const STATS_SEEDS = 100;
const STATS_COUNT = 4;
const BASELINE = path.join(__dirname, QUICK ? 'baseline-quick.json' : 'baseline.json');

// ブラウザ環境の最小限の代用(ソースは `window.LTS = window.LTS || {}` で始まるため)
globalThis.window = globalThis;
globalThis.LTS = {};
for (const f of FILES) require(path.join(OUT_DIR, f));

// シード付き乱数 (mulberry32)
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MAX_FRAMES = 30 * 60 * 10;   // 10分で打ち切り(タイムアウト扱い)

function runMatch(count, seed) {
  LTS.rng.setSource(mulberry32(seed * 100 + count));
  const players = [];
  for (let i = 0; i < count; i++) {
    players.push({ name: 'CPU-' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
  }
  const state = LTS.game.createGame({ count, showPersonality: false, players });
  const personalities = state.players.map(p => p.personality);
  while (!state.ended && state.frame < MAX_FRAMES) {
    if (LTS.game.beginFrame(state)) LTS.game.advance(state, LTS.driver.collectCommands(state));
    state.events.length = 0;
  }
  // 各プレイヤーの最初の脱落frameを求める（脱落しなかった者は試合最終frame）
  const deathFrames = new Array(count).fill(state.frame);
  for (const c of state.crashLog || []) {
    if (deathFrames[c.id] === state.frame) {
      deathFrames[c.id] = c.frame;
    }
  }
  return {
    count, seed,
    frame: state.frame,
    ended: state.ended,
    winner: state.winner ? state.winner.id : null,
    personalities,
    crashes: (state.crashLog || []).map(c => [c.frame, c.id, c.cause]),
    deathFrames
  };
}

function runAll() {
  const results = [];
  for (const count of COUNTS) {
    for (let seed = 1; seed <= SEEDS; seed++) results.push(runMatch(count, seed));
  }
  return results;
}

function summarize(results) {
  const total = results.length;
  const timeout = results.filter(r => !r.ended).length;
  const draw = results.filter(r => r.ended && r.winner === null).length;
  const selfTrail = results.reduce((n, r) => n + r.crashes.filter(c => c[2] === 'self-trail').length, 0);
  console.log(`試合数=${total} タイムアウト=${timeout} 引き分け=${draw} 自軌跡衝突(のべ)=${selfTrail}`);
}

function summarizeDetail(results) {
  const personalitiesList = ['標準型', '執拗型', '逃避型', 'きまぐれ型'];
  const stats = {};
  for (const pers of personalitiesList) {
    stats[pers] = { games: 0, wins: 0, totalFrames: 0 };
  }
  let totalFrameSum = 0;
  const causeCounts = { wall: 0, 'self-trail': 0, 'other-trail': 0, 'other-bike': 0, explosion: 0 };

  for (const r of results) {
    totalFrameSum += r.frame;
    const count = r.count;
    for (let i = 0; i < count; i++) {
      const pers = r.personalities[i];
      if (!stats[pers]) continue;
      stats[pers].games++;
      stats[pers].totalFrames += r.deathFrames[i];
      if (r.winner === i) stats[pers].wins++;
    }
    for (const c of r.crashes) {
      const cause = String(c[2]).split(':')[0];
      if (causeCounts[cause] !== undefined) causeCounts[cause]++;
    }
  }

  console.log('--- 個性別集計 ---');
  for (const pers of personalitiesList) {
    const s = stats[pers];
    const winRate = s.games > 0 ? (s.wins / s.games * 100).toFixed(1) : 0;
    const avgFrame = s.games > 0 ? (s.totalFrames / s.games).toFixed(1) : '-';
    console.log(`${pers}: 出場=${s.games} 勝=${s.wins} 勝率=${winRate}% 平均生存frame=${avgFrame}`);
  }

  console.log('--- 脱落原因別 ---');
  console.log(`wall=${causeCounts.wall} self-trail=${causeCounts['self-trail']} other-trail=${causeCounts['other-trail']} other-bike=${causeCounts['other-bike']} explosion=${causeCounts.explosion}`);

  const avgMatchFrame = results.length > 0 ? (totalFrameSum / results.length).toFixed(1) : 0;
  console.log(`平均試合frame=${avgMatchFrame}`);
}

const mode = process.argv.includes('--save') ? '--save'
           : process.argv.includes('--check') ? '--check'
           : process.argv.includes('--stats') ? '--stats'
           : null;
const t0 = Date.now();
let results = null;
if (mode !== '--stats') {
  results = runAll();
  console.log(`実行時間 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  summarize(results);
  summarizeDetail(results);
}

if (mode === '--save') {
  fs.writeFileSync(BASELINE, JSON.stringify(results));
  console.log('baseline.json を保存しました');
} else if (mode === '--check') {
  const base = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
  // 比較は従来の項目のみ（deathFrames は比較対象外）
  const baseKeys = ['count', 'seed', 'frame', 'ended', 'winner', 'personalities', 'crashes'];
  const pick = (r) => Object.fromEntries(baseKeys.map(k => [k, r[k]]));
  let diff = 0;
  for (let i = 0; i < base.length; i++) {
    if (JSON.stringify(pick(base[i])) !== JSON.stringify(pick(results[i]))) {
      if (diff === 0) console.log('最初の不一致:', JSON.stringify(base[i]), '\n  →', JSON.stringify(results[i]));
      diff++;
    }
  }
  console.log(diff === 0 ? '✔ 完全一致' : `✘ 不一致 ${diff}/${base.length} 試合`);
  process.exit(diff === 0 ? 0 : 1);
} else if (mode === '--stats') {
  const t0Stats = Date.now();
  const statsResults = [];
  for (let seed = 1; seed <= STATS_SEEDS; seed++) {
    statsResults.push(runMatch(STATS_COUNT, seed));
    if (seed % 10 === 0) {
      console.log(`${seed}/${STATS_SEEDS}`);
    }
  }
  console.log(`実行時間 ${((Date.now() - t0Stats) / 1000).toFixed(1)}s`);

  // 結果要約をコンソールとファイルに出力
  const logLines = [];
  const origLog = console.log;
  console.log = (...args) => {
    origLog.apply(console, args);
    logLines.push(args.map(String).join(' '));
  };
  summarize(statsResults);
  summarizeDetail(statsResults);
  console.log = origLog;

  const statsPath = path.join(__dirname, 'stats-latest.txt');
  fs.writeFileSync(statsPath, logLines.join('\n') + '\n');
  console.log(`結果を ${statsPath} に書き出しました`);
}