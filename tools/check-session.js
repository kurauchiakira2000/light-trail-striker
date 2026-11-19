// tools/check-session.js — LTS.session の等価性を検証
// 使い方: node tools/check-session.js
'use strict';
const fs = require('fs');
const path = require('path');
const OUT_DIR = path.join(__dirname, '..', 'js');
const FILES = ['config.js', 'rules.js', 'rng.js', 'ai.js', 'game.js', 'driver.js', 'protocol.js', 'snapshot.js', 'transport.js', 'extrapolate.js', 'netutil.js', 'validate.js', 'client.js', 'host.js', 'session.js'];
// ブラウザ環境の最小限の代用(ソースは `window.LTS = window.LTS || {}` で始まるため)
globalThis.window = globalThis;
globalThis.LTS = {};
for (const f of FILES) require(path.join(OUT_DIR, f));

// シード付き乱数 (mulberry32) — headless.js と同じ実装
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MAX_FRAMES = 30 * 60 * 10;   // 10分で打ち切り(タイムアウト扱い)
let violations = 0, checks = 0;
function check(cond, msg) {
  checks++;
  if (!cond) { if (violations < 30) console.log('✘ ' + msg); violations++; }
}

const COUNTS = [2, 3, 4, 6];
const SEEDS = 5;

function newPlayers(count) {
  const players = [];
  for (let i = 0; i < count; i++) players.push({ name: 'CPU-' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
  return players;
}

function summaryOf(state) {
  return {
    frame: state.frame, ended: state.ended,
    winner: state.winner ? state.winner.id : null,
    personalities: state.players.map(p => p.personality),
    crashes: (state.crashLog || []).map(c => [c.frame, c.id, c.cause])
  };
}

// ---------- 素の手順 ----------
function runRaw(count, seed) {
  LTS.rng.setSource(mulberry32(seed * 100 + count));
  const players = newPlayers(count);
  const state = LTS.game.createGame({ count, showPersonality: false, players });
  const recordedEvents = [];  // {frame, ev}
  while (!state.ended && state.frame < MAX_FRAMES) {
    const beginOk = LTS.game.beginFrame(state);
    if (beginOk) {
      LTS.game.advance(state, LTS.driver.collectCommands(state));
    }
    // そのframeで発生した全イベントを記録(beginFrameの戻り値に関係なく)
    for (let ei = 0; ei < state.events.length; ei++) {
      recordedEvents.push({ frame: state.frame, ev: state.events[ei] });
    }
    state.events.length = 0;
  }
  return { count, seed, ...summaryOf(state), recordedEvents };
}

// ---------- Session ----------
function runSession(count, seed) {
  LTS.rng.setSource(mulberry32(seed * 100 + count));
  const players = newPlayers(count);
  const settings = { count, showPersonality: false, players };
  const recordedEvents = [];  // {frame, ev}
  const session = LTS.session.create({
    settings: settings,
    onEvent: function (ev, frame) {
      recordedEvents.push({ frame: frame, ev: ev });
    }
  });
  while (!session.state.ended && session.state.frame < MAX_FRAMES) {
    session.tick();
    // Sessionの各tick後に、view.players[i] が project(state.players[i]) と一致
    for (let pi = 0; pi < session.state.players.length; pi++) {
      check(JSON.stringify(session.view.players[pi]) === JSON.stringify(LTS.snapshot.project(session.state.players[pi])),
        '(session) view.players[' + pi + '] 不一致 count=' + count + ' seed=' + seed + ' f=' + session.state.frame);
    }
    check(session.view.frame === session.state.frame, '(session) view.frame 不一致 count=' + count + ' seed=' + seed);
    check(session.view.countFrame === session.state.countFrame, '(session) view.countFrame 不一致 count=' + count + ' seed=' + seed);
    check(session.view.ended === session.state.ended, '(session) view.ended 不一致 count=' + count + ' seed=' + seed);
  }
  return { count, seed, ...summaryOf(session.state), recordedEvents, session };
}

// ---------- main ----------
function main() {
  let totalGames = 0;
  for (const count of COUNTS) {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const raw = runRaw(count, seed);
      check(raw.recordedEvents.length > 0, '(session) イベントが0件(検証が空振り) count=' + count + ' seed=' + seed);
      const ses = runSession(count, seed);
      totalGames++;

      // frame、ended、winnerのid、personalities、crashLogの(frame,id,cause)列が一致
      check(raw.frame === ses.frame, '(session) frame 不一致 count=' + count + ' seed=' + seed + ' raw=' + raw.frame + ' ses=' + ses.frame);
      check(raw.ended === ses.ended, '(session) ended 不一致 count=' + count + ' seed=' + seed);
      check(raw.winner === ses.winner, '(session) winner 不一致 count=' + count + ' seed=' + seed + ' raw=' + raw.winner + ' ses=' + ses.winner);
      check(JSON.stringify(raw.personalities) === JSON.stringify(ses.personalities), '(session) personalities 不一致 count=' + count + ' seed=' + seed);
      check(JSON.stringify(raw.crashes) === JSON.stringify(ses.crashes), '(session) crashes 不一致 count=' + count + ' seed=' + seed);

      // イベント列(frameとev、順序込み)がJSON.stringifyで完全一致
      check(JSON.stringify(raw.recordedEvents) === JSON.stringify(ses.recordedEvents), '(session) イベント列 不一致 count=' + count + ' seed=' + seed);

      // 試合終了後にtick()を5回追加で呼んでも、viewのJSONが変化しない
      const viewJsonAfterEnd = JSON.stringify(ses.view);
      for (let ti = 0; ti < 5; ti++) {
        ses.session.tick();
      }
      check(JSON.stringify(ses.view) === viewJsonAfterEnd, '(session) 終了後5tickでview変化 count=' + count + ' seed=' + seed);

      // session.host.stats.waitFrames===0
      check(ses.session.host.stats.waitFrames === 0, '(session) waitFrames===0 count=' + count + ' seed=' + seed + ' waitFrames=' + ses.session.host.stats.waitFrames);
    }
  }
  console.log('試合数=' + totalGames);

  // イベント数の合計が0なら違反(検証の空振り防止)
  check(totalGames > 0, '検証が1件も行われなかった');

  console.log('検証項目数=' + checks + ' 違反=' + violations);
  console.log(violations === 0 ? '✔ セッションOK' : '✘ 違反あり');
  process.exit(violations === 0 ? 0 : 1);
}

main();
