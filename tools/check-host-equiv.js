// tools/check-host-equiv.js — LTS.host の等価性・入力経路・入力検証・ended挙動を検証
// 使い方: node tools/check-host-equiv.js
'use strict';
const fs = require('fs');
const path = require('path');
const OUT_DIR = path.join(__dirname, '..', 'js');
const FILES = ['config.js', 'rules.js', 'rng.js', 'ai.js', 'game.js', 'driver.js', 'protocol.js', 'snapshot.js', 'transport.js', 'extrapolate.js', 'client.js', 'host.js'];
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
const SEEDS_A = 5;   // (A) seed 1..5
const SEEDS_B = 3;   // (B) seed 1..3

function newPlayers(count) {
  const players = [];
  for (let i = 0; i < count; i++) players.push({ name: 'CPU-' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
  return players;
}

function staticPlayersOf(state) {
  return state.players.map(p => ({ id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman }));
}

function summaryOf(state) {
  return {
    frame: state.frame, ended: state.ended,
    winner: state.winner ? state.winner.id : null,
    personalities: state.players.map(p => p.personality),
    crashes: (state.crashLog || []).map(c => [c.frame, c.id, c.cause])
  };
}

// ---------- (A) 等価性: 生の手順 vs LTS.host ----------
function runRaw(count, seed) {
  LTS.rng.setSource(mulberry32(seed * 100 + count));
  const players = newPlayers(count);
  const state = LTS.game.createGame({ count, showPersonality: false, players });
  while (!state.ended && state.frame < MAX_FRAMES) {
    if (LTS.game.beginFrame(state)) LTS.game.advance(state, LTS.driver.collectCommands(state));
    state.events.length = 0;
  }
  return { count, seed, ...summaryOf(state) };
}

function runHostOnly(count, seed) {
  LTS.rng.setSource(mulberry32(seed * 100 + count));
  const players = newPlayers(count);
  const settings = { count, showPersonality: false, players };
  const hub = LTS.transport.createLoopbackHub();
  const host = LTS.host.create({ transport: hub.host, settings, peers: [] });
  while (!host.state.ended && host.state.frame < MAX_FRAMES) {
    host.tick();
  }
  return { count, seed, ...summaryOf(host.state) };
}
// ---------- (B) リモート入力の経路 ----------
function runRemote(seed) {
  const hub = LTS.transport.createLoopbackHub();
  const conn = hub.connect(); // peerId 1
  const turns = [];
  const client = LTS.client.create({
    transport: conn.transport,
    sendAck: true,
    extrapolate: false,
    onEvent: function (ev, frame) {
      if (ev.type === 'turn' && client.yourIds.indexOf(ev.id) >= 0) turns.push({ frame, ev });
    }
  });
  const players = [
    { name: 'P0', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-1', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  const settings = { count: 2, showPersonality: false, players };
  const host = LTS.host.create({
    transport: hub.host,
    settings,
    peers: [{ peerId: conn.peerId, yourIds: [0], syncEveryFrame: false }]
  });
  hub.host.send(conn.peerId, { type: 'init', version: '0.0.0', players: staticPlayersOf(host.state), yourIds: [0], showPersonality: false });
  hub.pump();

  const inputRng = mulberry32(seed * 7 + 1);
  let frames = 0;
  let compared = 0;
  let lastViewFrame = -1;
  while (!host.state.ended && host.state.frame < MAX_FRAMES) {
    const sentBefore = host.stats.syncSent;
    hub.pump();
    host.tick();
    hub.pump();
    const sent = host.stats.syncSent - sentBefore;
    const r = inputRng();
    client.setInput(r < 1 / 3 ? -1 : (r < 2 / 3 ? 0 : 1));
    client.tick();
    hub.pump();
    frames++;
    if (sent > 0 && client.view.frame !== lastViewFrame) {
      lastViewFrame = client.view.frame;
      for (let pi = 0; pi < host.state.players.length; pi++) {
        compared++;
        check(JSON.stringify(client.view.players[pi]) === JSON.stringify(LTS.snapshot.project(host.state.players[pi])),
          '(B) view 不一致 seed=' + seed + ' pi=' + pi + ' f=' + host.state.frame);
      }
    }
  }
  return { host, client, frames, turns, compared };
}

// ---------- (C) 入力の検証 ----------
function runValidation(seed) {
  const hub = LTS.transport.createLoopbackHub();
  const conn = hub.connect();
  const client = LTS.client.create({ transport: conn.transport, sendAck: true, extrapolate: false });
  const players = [
    { name: 'P0', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-1', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  const settings = { count: 2, showPersonality: false, players };
  const host = LTS.host.create({
    transport: hub.host,
    settings,
    peers: [{ peerId: conn.peerId, yourIds: [0], syncEveryFrame: false }]
  });
  hub.host.send(conn.peerId, { type: 'init', version: '0.0.0', players: staticPlayersOf(host.state), yourIds: [0], showPersonality: false });
  hub.pump();
  const inputRng = mulberry32(seed * 7 + 1);
  while (!host.state.ended && host.state.playFrame <= 30 && host.state.frame < MAX_FRAMES) {
    hub.pump();
    host.tick();
    hub.pump();
    const r = inputRng();
    client.setInput(r < 1 / 3 ? -1 : (r < 2 / 3 ? 0 : 1));
    client.tick();
    hub.pump();
  }
  const cycle = host.state.cycle;
  const acceptedBefore = host.stats.syncOkAccepted;
  const rejectedBefore = host.stats.syncOkRejected;
  // 不正な syncOk をホスト宛てトランスポートから直接送信
  conn.transport.send({ type: 'syncOk', input: 5, cycle: cycle });
  conn.transport.send({ type: 'syncOk', input: 'left', cycle: cycle });
  conn.transport.send({ type: 'syncOk', input: 1, cycle: cycle + 1000 });
  conn.transport.send({ type: 'syncOk', input: 1, cycle: 'notanumber' });
  hub.pump();
  check(host.stats.syncOkRejected === rejectedBefore + 4, '(C) 不正 syncOk がすべて破棄されること rejected=' + host.stats.syncOkRejected + ' before=' + rejectedBefore);
  check(host.stats.syncOkAccepted === acceptedBefore, '(C) 不正 syncOk で accepted が増えないこと accepted=' + host.stats.syncOkAccepted + ' before=' + acceptedBefore);
  // なりすまし: playerId のような余分な項目は無視され peerId の担当(0)としてだけ扱われる
  conn.transport.send({ type: 'syncOk', input: 1, cycle: cycle, playerId: 999 });
  hub.pump();
  check(host.stats.syncOkAccepted === acceptedBefore + 1, '(C) なりすまし項目付きでも peerId 担当として受理 accepted=' + host.stats.syncOkAccepted + ' before=' + acceptedBefore);
  check(host.remote.has(0) === true, '(C) remote.has(0)===true');
  check(host.remote.has(1) === false, '(C) remote.has(1)===false');
  return host;
}

// ---------- (D) ended 後の sync ----------
function runEndedSync(seed) {
  const hub = LTS.transport.createLoopbackHub();
  const conn = hub.connect();
  const client = LTS.client.create({ transport: conn.transport, sendAck: true, extrapolate: false });
  const players = [
    { name: 'P0', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-1', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  const settings = { count: 2, showPersonality: false, players };
  const host = LTS.host.create({
    transport: hub.host,
    settings,
    peers: [{ peerId: conn.peerId, yourIds: [0], syncEveryFrame: false }]
  });
  hub.host.send(conn.peerId, { type: 'init', version: '0.0.0', players: staticPlayersOf(host.state), yourIds: [0], showPersonality: false });
  hub.pump();
  const inputRng = mulberry32(seed * 7 + 1);
  while (!host.state.ended && host.state.frame < MAX_FRAMES) {
    hub.pump();
    host.tick();
    hub.pump();
    const r = inputRng();
    client.setInput(r < 1 / 3 ? -1 : (r < 2 / 3 ? 0 : 1));
    client.tick();
    hub.pump();
  }
  check(host.state.ended === true, '(D) 試合が終了すること');
  const syncSentAtEnd = host.stats.syncSent;
  for (let i = 0; i < 5; i++) host.tick();
  check(host.stats.syncSent === syncSentAtEnd, '(D) ended 後 5tick でも syncSent が増えない sent=' + host.stats.syncSent + ' atEnd=' + syncSentAtEnd);
  return host;
}

// ---------- (E) 位相の確認 ----------
function runPhaseCheck(count, seed) {
  LTS.rng.setSource(mulberry32(seed * 100 + count));
  const players = newPlayers(count);
  const state = LTS.game.createGame({ count, showPersonality: false, players });
  let checkCount = 0;
  while (!state.ended && state.frame < MAX_FRAMES) {
    const beginOk = LTS.game.beginFrame(state);
    if (beginOk) {
      if ((state.playFrame - 1) % LTS.config.CYCLE_FRAMES === 0) {
        for (let pi = 0; pi < state.players.length; pi++) {
          const p = state.players[pi];
          if (p.state === 'ride') {
            checkCount++;
            check(p.x % 3 === 0 && p.y % 3 === 0,
              '(E) 非セル境界位置 count=' + count + ' seed=' + seed + ' pi=' + pi + ' x=' + p.x + ' y=' + p.y + ' playFrame=' + state.playFrame);
          }
        }
      }
      LTS.game.advance(state, LTS.driver.collectCommands(state));
      if (state.events.length > 0) {
        for (let ei = 0; ei < state.events.length; ei++) {
          if (state.events[ei].type === 'turn') {
            checkCount++;
            check((state.playFrame - 1) % LTS.config.CYCLE_FRAMES === 0,
              '(E) turn 非セル境界frame count=' + count + ' seed=' + seed + ' playFrame=' + state.playFrame);
          }
        }
      }
    }
    state.events.length = 0;
  }
  check(checkCount > 0, '(E) 確認回数が0（検証が空振り） count=' + count + ' seed=' + seed);
  return { count, seed, checkCount };
}

// ---------- (F) strict の停止と再開 ----------
function runStrictStop(seed) {
  const hub = LTS.transport.createLoopbackHub();
  const conn = hub.connect();
  const client = LTS.client.create({ transport: conn.transport, sendAck: false, extrapolate: false });
  const players = [
    { name: 'P0', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-1', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  const settings = { count: 2, showPersonality: false, players };
  const host = LTS.host.create({
    transport: hub.host,
    settings,
    syncMode: 'strict',
    peers: [{ peerId: conn.peerId, yourIds: [], syncEveryFrame: false, ackRequired: true }]
  });
  hub.host.send(conn.peerId, { type: 'init', version: '0.0.0', players: staticPlayersOf(host.state), yourIds: [], showPersonality: false });
  hub.pump();

  let waited = false;
  let cycleBeforeRestart = 0;
  for (let f = 0; f < 300 && !host.state.ended; f++) {
    hub.pump();
    host.tick();
    hub.pump();
    client.tick();
    hub.pump();
    if (host.waiting() && !waited) {
      waited = true;
      cycleBeforeRestart = host.state.cycle;
    }
    if (waited) break;
  }
  check(waited, '(F) strict で waiting()===true になること seed=' + seed);
  check(host.state.cycle === 1, '(F) strict 停止後 cycle が 1 であること cycle=' + host.state.cycle);

  const frameBeforeExtra = host.state.frame;
  const cycleBeforeExtra = host.state.cycle;
  for (let i = 0; i < 30; i++) host.tick();
  check(host.state.frame === frameBeforeExtra, '(F) strict 停止後 frame が変化しないこと');
  check(host.state.cycle === cycleBeforeExtra, '(F) strict 停止後 cycle が変化しないこと');
  check(host.stats.waitFrames > 0, '(F) waitFrames > 0 thing waitFrames=' + host.stats.waitFrames);

  conn.transport.send({ type: 'syncOk', cycle: host.state.cycle, input: 0 });
  hub.pump();
  host.tick();
  check(host.state.cycle === cycleBeforeRestart + 1, '(F) syncOk 送信後 cycle が +1 すること cycle=' + host.state.cycle + ' before=' + cycleBeforeRestart);

  const cycleAfterRestart = host.state.cycle;
  let waitedAgain = false;
  for (let i = 0; i < 60 && !host.state.ended; i++) {
    hub.pump();
    host.tick();
    hub.pump();
    client.tick();
    hub.pump();
    if (host.waiting()) { waitedAgain = true; break; }
  }
  check(waitedAgain, '(F) 再開後また停止すること seed=' + seed);
  return host;
}

// ---------- (G) grace の先行 ----------
function runGraceAhead(seed) {
  const hub = LTS.transport.createLoopbackHub();
  const conn = hub.connect();
  const client = LTS.client.create({ transport: conn.transport, sendAck: false, extrapolate: false });
  const players = [
    { name: 'P0', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-1', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  const settings = { count: 2, showPersonality: false, players };
  const host = LTS.host.create({
    transport: hub.host,
    settings,
    syncMode: 'grace',
    graceCycles: 1,
    peers: [{ peerId: conn.peerId, yourIds: [], syncEveryFrame: false, ackRequired: true }]
  });
  hub.host.send(conn.peerId, { type: 'init', version: '0.0.0', players: staticPlayersOf(host.state), yourIds: [], showPersonality: false });
  hub.pump();

  let waited = false;
  for (let f = 0; f < 300 && !host.state.ended; f++) {
    hub.pump();
    host.tick();
    hub.pump();
    client.tick();
    hub.pump();
    if (host.waiting()) { waited = true; break; }
  }
  check(waited, '(G) grace で waiting()===true になること seed=' + seed);
  check(host.state.cycle === 2, '(G) grace 停止後 cycle が 2 であること cycle=' + host.state.cycle);
  check(host.stats.waitFrames > 0, '(G) waitFrames > 0 thing waitFrames=' + host.stats.waitFrames);
  return host;
}

// ---------- (H) 通常運用で停止しないこと ----------
function runNormalOperation(count, seed) {
  LTS.rng.setSource(mulberry32(seed * 100 + count));
  const hub = LTS.transport.createLoopbackHub();
  const conn = hub.connect();
  const client = LTS.client.create({ transport: conn.transport, sendAck: true, extrapolate: false });
  const players = [];
  for (let i = 0; i < count; i++) {
    players.push({ name: 'CPU-' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
  }
  const settings = { count, showPersonality: false, players };
  const host = LTS.host.create({
    transport: hub.host,
    settings,
    syncMode: 'strict',
    peers: [{ peerId: conn.peerId, yourIds: [], syncEveryFrame: false, ackRequired: true }]
  });
  hub.host.send(conn.peerId, { type: 'init', version: '0.0.0', players: staticPlayersOf(host.state), yourIds: [], showPersonality: false });
  hub.pump();

  while (!host.state.ended && host.state.frame < MAX_FRAMES) {
    hub.pump();
    host.tick();
    hub.pump();
    client.tick();
    hub.pump();
  }
  return host;
}

// ---------- (I) ホスト端末クライアント ----------
function runHostTerminal(count, seed) {
  LTS.rng.setSource(mulberry32(seed * 100 + count));
  const hub = LTS.transport.createLoopbackHub();
  const conn = hub.connect();
  const turnEvents = [];
  const client = LTS.client.create({
    transport: conn.transport,
    sendAck: false,
    extrapolate: false,
    onEvent: function (ev, frame) {
      if (ev.type === 'turn') turnEvents.push({ frame, ev });
    }
  });
  client.yourIds = [];
  for (let i = 0; i < count; i++) client.yourIds.push(i);

  const players = [];
  for (let i = 0; i < count; i++) {
    players.push({ name: 'CPU-' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
  }
  const settings = { count, showPersonality: false, players };
  const host = LTS.host.create({
    transport: hub.host,
    settings,
    peers: [{ peerId: conn.peerId, yourIds: client.yourIds, syncEveryFrame: true, ackRequired: false, remoteControl: false }]
  });
  hub.host.send(conn.peerId, { type: 'init', version: '0.0.0', players: staticPlayersOf(host.state), yourIds: client.yourIds, showPersonality: false });
  hub.pump();

  let compareCount = 0;
  while (!host.state.ended && host.state.frame < MAX_FRAMES) {
    hub.pump();
    host.tick();
    hub.pump();
    client.tick();
    hub.pump();

    compareCount++;
    for (let pi = 0; pi < host.state.players.length; pi++) {
      check(JSON.stringify(client.view.players[pi]) === JSON.stringify(LTS.snapshot.project(host.state.players[pi])),
        '(I) view.players[' + pi + '] 不一致 count=' + count + ' seed=' + seed + ' f=' + host.state.frame);
    }
    check(client.view.frame === host.state.frame, '(I) view.frame 不一致 count=' + count + ' seed=' + seed);
    check(client.view.countFrame === host.state.countFrame, '(I) view.countFrame 不一致 count=' + count + ' seed=' + seed);
    check(client.view.ended === host.state.ended, '(I) view.ended 不一致 count=' + count + ' seed=' + seed);
  }

  check(compareCount > 0, '(I) 比較回数が0 count=' + count + ' seed=' + seed);

  const raw = runRaw(count, seed);
  check(host.state.frame === raw.frame, '(I) frame 一致 count=' + count + ' seed=' + seed + ' host=' + host.state.frame + ' raw=' + raw.frame);
  check(host.state.ended === raw.ended, '(I) ended 一致 count=' + count + ' seed=' + seed);
  check((host.state.winner ? host.state.winner.id : null) === raw.winner, '(I) winner 一致 count=' + count + ' seed=' + seed);
  check(JSON.stringify((host.state.crashLog || []).map(c => [c.frame, c.id, c.cause])) === JSON.stringify(raw.crashes), '(I) crashes 一致 count=' + count + ' seed=' + seed);
  check(host.stats.takeCalls === 0, '(I) takeCalls===0 count=' + count + ' seed=' + seed + ' count=' + host.stats.takeCalls);
  check(host.stats.waitFrames === 0, '(I) waitFrames===0 count=' + count + ' seed=' + seed + ' count=' + host.stats.waitFrames);

  const nonZeroTurns = turnEvents.filter(function (t) { return t.ev.id !== 0; }).length;
  check(nonZeroTurns >= 1, '(I) id!==0 の turn が1件以上 count=' + count + ' seed=' + seed + ' count=' + nonZeroTurns);

  return { count, seed, compareCount };
}

// ---------- main ----------
function main() {
  // (A) 等価性
  console.log('=== (A) ホスト等価性: 生の手順 vs LTS.host ===');
  let aCount = 0;
  for (const count of COUNTS) {
    for (let seed = 1; seed <= SEEDS_A; seed++) {
      const raw = runRaw(count, seed);
      const hos = runHostOnly(count, seed);
      aCount++;
      const same =
        raw.frame === hos.frame &&
        raw.ended === hos.ended &&
        raw.winner === hos.winner &&
        JSON.stringify(raw.personalities) === JSON.stringify(hos.personalities) &&
        JSON.stringify(raw.crashes) === JSON.stringify(hos.crashes);
      check(same, '(A) 不一致 count=' + count + ' seed=' + seed +
        ' raw=' + JSON.stringify({ frame: raw.frame, ended: raw.ended, winner: raw.winner }) +
        ' host=' + JSON.stringify({ frame: hos.frame, ended: hos.ended, winner: hos.winner }));
    }
  }
  console.log('(A) 試合数=' + aCount);

  // (B) リモート入力の経路
  console.log('=== (B) リモート入力の経路 ===');
  let bTurnsTotal = 0, bComparedTotal = 0;
  for (let seed = 1; seed <= SEEDS_B; seed++) {
    const r = runRemote(seed);
    bTurnsTotal += r.turns.length;
    bComparedTotal += r.compared;
    check(r.host.state.ended === true, '(B) 試合が終了すること seed=' + seed + ' frames=' + r.frames);
    check(r.host.stats.syncOkAccepted > 0, '(B) syncOkAccepted>0 seed=' + seed + ' accepted=' + r.host.stats.syncOkAccepted);
    check(r.host.stats.syncOkRejected === 0, '(B) syncOkRejected===0 seed=' + seed + ' rejected=' + r.host.stats.syncOkRejected);
    check(r.host.stats.takeOnNonRide === 0, '(B) takeOnNonRide===0 seed=' + seed + ' count=' + r.host.stats.takeOnNonRide);
    check(r.turns.length >= 1, '(B) プレイヤー0 の turn が実際に起きたこと seed=' + seed + ' turns=' + r.turns.length);
    check(r.compared > 0, '(B) sync が少なくとも1回適用され view 比較が行われたこと seed=' + seed + ' compared=' + r.compared);
  }
  console.log('(B) 試合数=' + SEEDS_B + ' turn総数=' + bTurnsTotal + ' view比較件数=' + bComparedTotal);

  // (C) 入力の検証
  console.log('=== (C) 入力の検証 ===');
  const cHost = runValidation(1);
  console.log('(C) 試合数=1 (count=2 seed=1)');

  // (D) ended 後の sync
  console.log('=== (D) ended 後の sync ===');
  const dHost = runEndedSync(1);
  console.log('(D) 試合数=1 (count=2 seed=1)');

  // (E) 位相の確認
  console.log('=== (E) 位相の確認 ===');
  let eCount = 0;
  const E_COUNTS = [2, 4, 6];
  const E_SEEDS = 5;
  for (const count of E_COUNTS) {
    for (let seed = 1; seed <= E_SEEDS; seed++) {
      runPhaseCheck(count, seed);
      eCount++;
    }
  }
  console.log('(E) 試合数=' + eCount);

  // (F) strict の停止と再開
  console.log('=== (F) strict の停止と再開 ===');
  runStrictStop(1);
  console.log('(F) 試合数=1 (count=2 seed=1)');

  // (G) grace の先行
  console.log('=== (G) grace の先行 ===');
  runGraceAhead(1);
  console.log('(G) 試合数=1 (count=2 seed=1)');

  // (H) 通常運用で停止しないこと
  console.log('=== (H) 通常運用で停止しないこと ===');
  const H_COUNTS = [2, 4];
  const H_SEEDS = 3;
  let hCount = 0;
  for (const count of H_COUNTS) {
    for (let seed = 1; seed <= H_SEEDS; seed++) {
      const raw = runRaw(count, seed);
      const hos = runNormalOperation(count, seed);
      hCount++;
      check(hos.stats.waitFrames === 0, '(H) waitFrames===0 count=' + count + ' seed=' + seed + ' waitFrames=' + hos.stats.waitFrames);
      check(hos.state.ended === raw.ended, '(H) ended 一致 count=' + count + ' seed=' + seed);
      check((hos.state.winner ? hos.state.winner.id : null) === raw.winner, '(H) winner 一致 count=' + count + ' seed=' + seed);
      check(hos.state.frame === raw.frame, '(H) frame 一致 count=' + count + ' seed=' + seed + ' host=' + hos.state.frame + ' raw=' + raw.frame);
    }
  }
  console.log('(H) 試合数=' + hCount);

  // (I) ホスト端末クライアント
  console.log('=== (I) ホスト端末クライアント ===');
  const I_COUNTS = [2, 4, 6];
  const I_SEEDS = 3;
  let iCount = 0;
  for (const count of I_COUNTS) {
    for (let seed = 1; seed <= I_SEEDS; seed++) {
      runHostTerminal(count, seed);
      iCount++;
    }
  }
  console.log('(I) 試合数=' + iCount);

  // 最終判定
  if (checks === 0) {
    check(false, '検証が1件も行われなかった');
  }
  console.log('検証項目数=' + checks + ' 違反=' + violations);
  console.log(violations === 0 ? '✔ ホストOK' : '✘ 違反あり');
  process.exit(violations === 0 ? 0 : 1);
}

main();

