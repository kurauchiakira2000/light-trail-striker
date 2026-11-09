// tools/headless.js  — 使い方: node tools/headless.js --save | --check
'use strict';
const fs = require('fs');
const path = require('path');

const OUT_DIR = path.join(__dirname, '..', 'js');
const FILES = ['config.js', 'rng.js', 'ai.js', 'game.js', 'driver.js'];
//const BASELINE = path.join(__dirname, 'baseline.json');
const QUICK = process.argv.includes('--quick');
const COUNTS = QUICK ? [2, 4] : [2, 3, 4, 6];
const SEEDS  = QUICK ? 3 : 10;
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
  return {
    count, seed,
    frame: state.frame,
    ended: state.ended,
    winner: state.winner ? state.winner.id : null,
    personalities,
    crashes: (state.crashLog || []).map(c => [c.frame, c.id, c.cause])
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

const mode = process.argv.includes('--save') ? '--save'
           : process.argv.includes('--check') ? '--check'
           : null;
const t0 = Date.now();
const results = runAll();
console.log(`実行時間 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
summarize(results);

if (mode === '--save') {
  fs.writeFileSync(BASELINE, JSON.stringify(results));
  console.log('baseline.json を保存しました');
} else if (mode === '--check') {
  const base = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
  let diff = 0;
  for (let i = 0; i < base.length; i++) {
    if (JSON.stringify(base[i]) !== JSON.stringify(results[i])) {
      if (diff === 0) console.log('最初の不一致:', JSON.stringify(base[i]), '\n  →', JSON.stringify(results[i]));
      diff++;
    }
  }
  console.log(diff === 0 ? '✔ 完全一致' : `✘ 不一致 ${diff}/${base.length} 試合`);
  process.exit(diff === 0 ? 0 : 1);
}