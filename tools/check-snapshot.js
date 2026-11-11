// tools/check-snapshot.js — 使い方: node tools/check-snapshot.js
'use strict';
const path = require('path');
const OUT_DIR = path.join(__dirname, '..', 'js');
const FILES = ['config.js', 'rules.js', 'rng.js', 'ai.js', 'game.js', 'driver.js', 'protocol.js', 'snapshot.js'];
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
let violations = 0, comparisons = 0;
function fail(msg) { if (violations < 20) console.log('✘ ' + msg); violations++; }

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function makeViewState(count, state) {
  const view = { frame: state.frame, countFrame: state.countFrame, ended: state.ended, players: [] };
  for (let i = 0; i < count; i++) {
    view.players.push(LTS.snapshot.newViewPlayer(state.players[i]));
  }
  return view;
}

function runMatch(count, seed) {
  LTS.rng.setSource(mulberry32(seed * 100 + count));
  const players = [];
  for (let i = 0; i < count; i++) {
    players.push({ name: 'CPU-' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
  }
  const state = LTS.game.createGame({ count, showPersonality: false, players });

  // 差分クライアントの ViewState（試合を通して保持）
  const diffView = makeViewState(count, state);

  while (!state.ended && state.frame < MAX_FRAMES) {
    if (LTS.game.beginFrame(state)) {
      LTS.game.advance(state, LTS.driver.collectCommands(state));
      state.events.length = 0;

      // ---- (A) 全体スナップ: ack を全員 {pathLen:0, spinLen:0} ----
      {
        const ack = state.players.map(() => ({ pathLen: 0, spinLen: 0 }));
        const snaps = LTS.snapshot.makePlayers(state, ack);

        // (C) キー集合チェック
        for (let i = 0; i < snaps.length; i++) {
          const keys = Object.keys(snaps[i]).slice().sort();
          const expected = LTS.snapshot.SNAP_KEYS.slice().sort();
          if (JSON.stringify(keys) !== JSON.stringify(expected)) {
            fail(`[count=${count} seed=${seed} f=${state.frame} p=${i}] キー集合不一致: ${JSON.stringify(keys)}`);
          }
          const allKeys = Object.keys(snaps[i]);
          for (const k of allKeys) {
            if (k.startsWith('lastEval') || k.startsWith('ai') || k === 'pendingDir' || k === 'nextTurnFrame') {
              fail(`[count=${count} seed=${seed} f=${state.frame} p=${i}] 禁止キーを含む: ${k}`);
            }
          }
        }

        // JSON往復
        const snapsJson = JSON.parse(JSON.stringify(snaps));

        // 新規 ViewState に applyPlayers
        const viewA = makeViewState(count, state);
        const okA = LTS.snapshot.applyPlayers(viewA, snapsJson);
        if (!okA) {
          fail(`[count=${count} seed=${seed} f=${state.frame}] 全体スナップ applyPlayers が false`);
        }

        // 各プレイヤーが project(p) と deep equal
        for (let i = 0; i < count; i++) {
          const proj = LTS.snapshot.project(state.players[i]);
          comparisons++;
          if (!deepEqual(viewA.players[i], proj)) {
            let diffKey = '';
            const allKeys = new Set([...Object.keys(viewA.players[i]), ...Object.keys(proj)]);
            for (const k of allKeys) {
              if (JSON.stringify(viewA.players[i][k]) !== JSON.stringify(proj[k])) { diffKey = k; break; }
            }
            fail(`[count=${count} seed=${seed} f=${state.frame} p=${i}] 全体スナップ 不一致 (key=${diffKey})`);
          }
        }

        // (D) JSON往復後の参照共有が無いこと（frame=1 のみ確認）
        if (state.frame === 1) {
          const snapsNoJson = LTS.snapshot.makePlayers(state, ack);
          const viewD = makeViewState(count, state);
          LTS.snapshot.applyPlayers(viewD, snapsNoJson);
          for (let i = 0; i < count; i++) {
            if (viewD.players[i].path.length > 0 && state.players[i].path.length > 0) {
              if (viewD.players[i].path[0] === state.players[i].path[0]) {
                fail(`[count=${count} seed=${seed} f=${state.frame} p=${i}] path 要素が同一参照`);
              }
            }
          }
        }
      }

      // ---- (B) 差分スナップ: diffView の path/spinCells の現在長を ack として使う ----
      {
        const ack = diffView.players.map((vp) => ({
          pathLen: vp.path.length,
          spinLen: (vp.spinCells === null) ? 0 : vp.spinCells.length
        }));
        const snaps = LTS.snapshot.makePlayers(state, ack);
        const snapsJson = JSON.parse(JSON.stringify(snaps));
        const okB = LTS.snapshot.applyPlayers(diffView, snapsJson);
        if (!okB) {
          fail(`[count=${count} seed=${seed} f=${state.frame}] 差分スナップ applyPlayers が false`);
        }

        // 各frame後に project(p) と一致
        for (let i = 0; i < count; i++) {
          const proj = LTS.snapshot.project(state.players[i]);
          comparisons++;
          if (!deepEqual(diffView.players[i], proj)) {
            let diffKey = '';
            const allKeys = new Set([...Object.keys(diffView.players[i]), ...Object.keys(proj)]);
            for (const k of allKeys) {
              if (JSON.stringify(diffView.players[i][k]) !== JSON.stringify(proj[k])) { diffKey = k; break; }
            }
            fail(`[count=${count} seed=${seed} f=${state.frame} p=${i}] 差分スナップ 不一致 (key=${diffKey})`);
          }
        }

        diffView.frame = state.frame;
        diffView.countFrame = state.countFrame;
        diffView.ended = state.ended;
      }
    }
  }
  return { count, seed, frame: state.frame, ended: state.ended };
}

for (const count of [2, 4, 6]) for (let seed = 1; seed <= 5; seed++) runMatch(count, seed);

console.log(`比較回数=${comparisons} 違反=${violations}`);
if (comparisons === 0) {
  console.log('✘ 比較が1回も行われていない');
  process.exit(1);
}
console.log(violations === 0 ? '✔ スナップショットOK' : '✘ 違反あり');
process.exit(violations === 0 ? 0 : 1);
