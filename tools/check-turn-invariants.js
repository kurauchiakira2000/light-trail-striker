// tools/check-turn-invariants.js — 使い方: node tools/check-turn-invariants.js
'use strict';
const path = require('path');
const OUT_DIR = path.join(__dirname, '..', 'js');
const FILES = ['config.js', 'rules.js', 'rng.js', 'ai.js', 'game.js', 'driver.js'];
globalThis.window = globalThis;
globalThis.LTS = {};
for (const f of FILES) require(path.join(OUT_DIR, f));

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MAX_FRAMES = 30 * 60 * 10;
let violations = 0, turns = 0, riderFrames = 0, matches = 0;
function fail(msg) { if (violations < 20) console.log('✘ ' + msg); violations++; }

function runMatch(count, seed) {
  LTS.rng.setSource(mulberry32(seed * 100 + count));
  const players = [];
  for (let i = 0; i < count; i++) players.push({ name: 'CPU-' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
  const state = LTS.game.createGame({ count, showPersonality: false, players });
  const D = LTS.config.DIRS;
  while (!state.ended && state.frame < MAX_FRAMES) {
    const before = state.players.map(p => ({ x: p.x, y: p.y, dir: p.dir, state: p.state }));
    if (LTS.game.beginFrame(state)) {
      LTS.game.advance(state, LTS.driver.collectCommands(state));
      state.players.forEach((p, i) => {
        const b = before[i];
        if (b.state !== 'ride') return;
        riderFrames++;
        const tag = `[count=${count} seed=${seed} f=${state.frame} p=${i}]`;
        if (b.x % 3 !== 0 && b.y % 3 !== 0) fail(`${tag} 位相異常: 両座標が3の倍数でない (${b.x},${b.y})`);
        const dx = p.x - b.x, dy = p.y - b.y;
        if (dx !== D[p.dir].x || dy !== D[p.dir].y) fail(`${tag} 移動が現dirの1pxでない dx=${dx} dy=${dy} dir=${p.dir}`);
      });
      for (const ev of state.events) {
        if (ev.type !== 'turn') continue;
        turns++;
        const b = before[ev.id];
        const tag = `[count=${count} seed=${seed} f=${state.frame} p=${ev.id}]`;
        if (b.x % 3 !== 0 || b.y % 3 !== 0) fail(`${tag} 旋回がセル境界でない (${b.x},${b.y})`);
        if (b.dir !== ev.fromDir) fail(`${tag} fromDirが旋回前dirと不一致`);
        const r = (ev.toDir - ev.fromDir + 4) % 4;
        if (r !== 1 && r !== 3) fail(`${tag} 90度旋回でない`);
      }
    }
    state.events.length = 0;
  }
  matches++;
}

for (const count of [2, 4, 6]) for (let seed = 1; seed <= 5; seed++) runMatch(count, seed);
console.log(`試合=${matches} 旋回=${turns} ride-frame=${riderFrames} 違反=${violations}`);
if (turns === 0) { console.log('✘ 旋回が1回も起きていない(検証不成立)'); process.exit(1); }
console.log(violations === 0 ? '✔ 不変条件OK' : '✘ 違反あり');
process.exit(violations === 0 ? 0 : 1);