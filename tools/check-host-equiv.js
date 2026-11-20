// tools/check-host-equiv.js — LTS.host の等価性・入力経路・入力検証・ended挙動を検証
// 使い方: node tools/check-host-equiv.js
'use strict';
const fs = require('fs');
const path = require('path');
const OUT_DIR = path.join(__dirname, '..', 'js');
const FILES = ['config.js', 'rules.js', 'rng.js', 'ai.js', 'game.js', 'driver.js', 'protocol.js', 'snapshot.js', 'transport.js', 'extrapolate.js', 'netutil.js', 'validate.js', 'client.js', 'host.js'];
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
  let clock = 0;
  const host = LTS.host.create({
    transport: hub.host,
    settings,
    peers: [{ peerId: 1, yourIds: [0], syncEveryFrame: false, ackRequired: true, remoteControl: true }],
    now: function () { return clock; },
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
    clock += 33;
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
  let clock = 0;
  const host = LTS.host.create({
    transport: hub.host,
    settings,
    peers: [{ peerId: conn.peerId, yourIds: [0], syncEveryFrame: false }],
    now: function () { return clock; },
  });
  hub.host.send(conn.peerId, { type: 'init', version: '0.0.0', players: staticPlayersOf(host.state), yourIds: [0], showPersonality: false });
  hub.pump();
  const inputRng = mulberry32(seed * 7 + 1);
  while (!host.state.ended && host.state.playFrame <= 30 && host.state.frame < MAX_FRAMES) {
    hub.pump();
    host.tick();
    clock += 33;
    hub.pump();
    const r = inputRng();
    client.setInput(r < 1 / 3 ? -1 : (r < 2 / 3 ? 0 : 1));
    client.tick();
    hub.pump();
  }
  const cycle = host.state.cycle;
  const acceptedBefore = host.stats.syncOkAccepted;
  const rejectedBefore = host.stats.syncOkRejected;
  const rejectedMsgsBefore = host.stats.rejectedMsgs;
  // 不正な syncOk をホスト宛てトランスポートから直接送信
  conn.transport.send({ type: 'syncOk', input: 5, cycle: cycle });
  conn.transport.send({ type: 'syncOk', input: 'left', cycle: cycle });
  conn.transport.send({ type: 'syncOk', input: 1, cycle: cycle + 1000 });
  conn.transport.send({ type: 'syncOk', input: 1, cycle: 'notanumber' });
  hub.pump();
  check(host.stats.rejectedMsgs - rejectedMsgsBefore === 3, '(C) rejectedMsgs 増分===3 (rejectedMsgs=' + host.stats.rejectedMsgs + ' before=' + rejectedMsgsBefore + ')');
  check(host.stats.syncOkRejected - rejectedBefore === 1, '(C) syncOkRejected 増分===1 (syncOkRejected=' + host.stats.syncOkRejected + ' before=' + rejectedBefore + ')');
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
  let clock = 0;
  const host = LTS.host.create({
    transport: hub.host,
    settings,
    peers: [{ peerId: conn.peerId, yourIds: [0], syncEveryFrame: false }],
    now: function () { return clock; },
  });
  hub.host.send(conn.peerId, { type: 'init', version: '0.0.0', players: staticPlayersOf(host.state), yourIds: [0], showPersonality: false });
  hub.pump();
  const inputRng = mulberry32(seed * 7 + 1);
  while (!host.state.ended && host.state.frame < MAX_FRAMES) {
    hub.pump();
    host.tick();
    clock += 33;
    hub.pump();
    const r = inputRng();
    client.setInput(r < 1 / 3 ? -1 : (r < 2 / 3 ? 0 : 1));
    client.tick();
    hub.pump();
  }
  check(host.state.ended === true, '(D) 試合が終了すること');
  const syncSentAtEnd = host.stats.syncSent;
for (let i = 0; i < 5; i++) { host.tick(); clock += 33; }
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
  let clk = 0;
  const host = LTS.host.create({
    transport: hub.host,
    settings,
    syncMode: 'strict',
    peers: [{ peerId: conn.peerId, yourIds: [], syncEveryFrame: false, ackRequired: true }],
    now: function () { return clk; }
  });
  hub.host.send(conn.peerId, { type: 'init', version: '0.0.0', players: staticPlayersOf(host.state), yourIds: [], showPersonality: false });
  hub.pump();

  let waited = false;
  let cycleBeforeRestart = 0;
  for (let f = 0; f < 300 && !host.state.ended; f++) {
    hub.pump();
    host.tick();
    clk += 33;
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
  for (let i = 0; i < 30; i++) { host.tick(); clk += 33; }
  check(host.state.frame === frameBeforeExtra, '(F) strict 停止後 frame が変化しないこと');
  check(host.state.cycle === cycleBeforeExtra, '(F) strict 停止後 cycle が変化しないこと');
  check(host.stats.waitFrames > 0, '(F) waitFrames > 0 thing waitFrames=' + host.stats.waitFrames);

  conn.transport.send({ type: 'syncOk', cycle: host.state.cycle, input: 0 });
  hub.pump();
  host.tick();
  clk += 33;
  check(host.state.cycle === cycleBeforeRestart + 1, '(F) syncOk 送信後 cycle が +1 すること cycle=' + host.state.cycle + ' before=' + cycleBeforeRestart);

  const cycleAfterRestart = host.state.cycle;
  let waitedAgain = false;
  for (let i = 0; i < 60 && !host.state.ended; i++) {
    hub.pump();
    host.tick();
    clk += 33;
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
  let clk = 0;
  const host = LTS.host.create({
    transport: hub.host,
    settings,
    syncMode: 'grace',
    graceCycles: 1,
    peers: [{ peerId: conn.peerId, yourIds: [], syncEveryFrame: false, ackRequired: true }],
    now: function () { return clk; }
  });
  hub.host.send(conn.peerId, { type: 'init', version: '0.0.0', players: staticPlayersOf(host.state), yourIds: [], showPersonality: false });
  hub.pump();

  let waited = false;
  for (let f = 0; f < 300 && !host.state.ended; f++) {
    hub.pump();
    host.tick();
    clk += 33;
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
  // レートリミッタ用の時計。ヘッドレスは壁時計(Date.now)より高速に進行するため、
  // 同一ミリ秒に syncOk が集中しレート制限で待機 (waitFrames) するのを避けるため、
  // 1tick 毎に時計を進める偽時計を注入する。（実ブラウザでは Date.now で約30fpsのため制限に達しない）
  let hClock = 0;
  const host = LTS.host.create({
    transport: hub.host,
    settings,
    syncMode: 'strict',
    peers: [{ peerId: conn.peerId, yourIds: [], syncEveryFrame: false, ackRequired: true }],
    now: function () { return hClock; }
  });
  hub.host.send(conn.peerId, { type: 'init', version: '0.0.0', players: staticPlayersOf(host.state), yourIds: [], showPersonality: false });
  hub.pump();

  while (!host.state.ended && host.state.frame < MAX_FRAMES) {
    hub.pump();
    host.tick();
    hub.pump();
    client.tick();
    hub.pump();
    hClock += 33;  // 約30fps で時計を進める（1秒あたり30件未満の syncOk なのでレート制限に到達しない）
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

  // ---------- (J) lens 検証 ----------
  console.log('=== (J) lens 検証 ===');
  runLensValidation();

  // ---------- (K) resync→full ----------
  console.log('=== (K) resync→full ===');
  runResyncToFull();

  // ---------- (L) confirmedLens 経路 ----------
  console.log('=== (L) confirmedLens 経路 ===');
  runConfirmedLensPath();

  // ---------- (M) host validate + レート制限 ----------
  console.log('=== (M) host validate + レート制限 ===');
  runRateLimitAndValidate();

  // ---------- (N) checkDown でホスト実際出力の sync 全件検証 ----------
  console.log('=== (N) checkDown でホスト実際出力の sync 全件検証 ===');
  runCheckDownValidation();

  // 最終判定
  if (checks === 0) {
    check(false, '検証が1件も行われなかった');
  }
  console.log('検証項目数=' + checks + ' 違反=' + violations);
  console.log(violations === 0 ? '✔ ホストOK' : '✘ 違反あり');
  process.exit(violations === 0 ? 0 : 1);
}

// ---------- (J) lens 検証 ----------
function runLensValidation() {
  const { hub, conn, host, syncRecords, advanceClock } = makeHostWithGuest();
  const client = makeGuestClient(hub, conn);
  // 1 frame ずつ進めて ackLens が非0になるまで（空振り防止）
  for (let ti = 0; ti < 100 && client.ackLens().every(l => l.pathLen === 0) && !host.state.ended; ti++) {
    host.tick();
    advanceClock();
    hub.pump();
    client.tick();
    hub.pump();
  }
  check(client.ackLens().some(l => l.pathLen > 0), '(J) ackLens が非0');

  const ackCycleBefore = host.peerAckCycle(1);
  const rejectedBefore = host.stats.syncOkRejected;
  const rejectedMsgsBefore = host.stats.rejectedMsgs;
  const acceptedBefore = host.stats.syncOkAccepted;

  // 不正な lens を送る（各ケースで rejected +1、ackCycle 変化なし）
  const p0len = host.state.players[0].path.length;
  const p1len = host.state.players[1].path.length;
  const p0spin = host.state.players[0].spinCells ? host.state.players[0].spinCells.length : 0;
  const p1spin = host.state.players[1].spinCells ? host.state.players[1].spinCells.length : 0;

  const badLenses = [
    'x',           // 配列でない
    [],            // 長さ不一致
    [{ pathLen: -1, spinLen: 0 }], // pathLen 負
    [{ pathLen: 1.5, spinLen: 0 }], // pathLen 小数
    [{ pathLen: p0len + 1, spinLen: 0 }], // pathLen がホスト現在長+1（要素数1）
    [{ pathLen: 9999, spinLen: 0 }], // pathLen が大きすぎる（要素数1）
    [{ pathLen: 0, spinLen: 'x' }], // spinLen 文字列
    [null]        // 要素が null
  ];
  for (let bi = 0; bi < badLenses.length; bi++) {
    conn.transport.send({ type: 'syncOk', cycle: host.state.cycle, input: 0, lens: badLenses[bi] });
    hub.pump();
  }
  check((host.stats.syncOkRejected - rejectedBefore) + (host.stats.rejectedMsgs - rejectedMsgsBefore) === badLenses.length,
    '(J) 不正 lens で (syncOkRejected+rejectedMsgs) が ' + badLenses.length + ' 増えること (rejected=' + host.stats.syncOkRejected + ' rejectedMsgs=' + host.stats.rejectedMsgs + ')');
  check(host.peerAckCycle(1) === ackCycleBefore,
    '(J) 不正 lens 後も lastAckCycle 変化なし (cycle=' + host.peerAckCycle(1) + ')');

  // 境界ケース: 要素数=プレイヤー数(2)。validate は通過しホストの validateLens で拒否 → syncOkRejected のみ +1
  const boundaryLenses = [
    [{ pathLen: p0len + 1, spinLen: p0spin }, { pathLen: p1len, spinLen: p1spin }], // pathLen 境界超過
    [{ pathLen: p0len, spinLen: p0spin + 1 }, { pathLen: p1len, spinLen: p1spin }] // spinLen 境界超過
  ];
  for (let bi = 0; bi < boundaryLenses.length; bi++) {
    const rejBefore = host.stats.syncOkRejected;
    const msgsBefore = host.stats.rejectedMsgs;
    conn.transport.send({ type: 'syncOk', cycle: host.state.cycle, input: 0, lens: boundaryLenses[bi] });
    hub.pump();
    check(host.stats.syncOkRejected === rejBefore + 1, '(J) 境界ケース ' + (bi + 1) + ' syncOkRejected +1 (syncOkRejected=' + host.stats.syncOkRejected + ' before=' + rejBefore + ')');
    check(host.stats.rejectedMsgs === msgsBefore, '(J) 境界ケース ' + (bi + 1) + ' rejectedMsgs 変化なし (rejectedMsgs=' + host.stats.rejectedMsgs + ' before=' + msgsBefore + ')');
  }

  // 正しい lens 付き syncOk は accepted +1
  const correctLens = [
    { pathLen: p0len, spinLen: p0spin },
    { pathLen: p1len, spinLen: p1spin }
  ];
  conn.transport.send({ type: 'syncOk', cycle: host.state.cycle, input: 0, lens: correctLens });
  hub.pump();
  check(host.stats.syncOkAccepted === acceptedBefore + 1,
    '(J) 正しい lens 付き syncOk で accepted +1 (accepted=' + host.stats.syncOkAccepted + ')');

  // lens 無しの正しい syncOk も accepted +1 (従来互換)
  conn.transport.send({ type: 'syncOk', cycle: host.state.cycle, input: 0 });
  hub.pump();
  check(host.stats.syncOkAccepted === acceptedBefore + 2,
    '(J) lens 無し syncOk も accepted +1 (accepted=' + host.stats.syncOkAccepted + ')');

  // 正しい lens を送る前に client を tick しない（自動 syncOk を止める）
  // 正しい lens(host.state の現在長)を送った後、host.tick(); hub.pump() だけを回す
  const syncCountBeforeLens = syncRecords.length;
  let foundSyncAfterLens = false;
  for (let ti = 0; ti < 50 && !host.state.ended && !foundSyncAfterLens; ti++) {
    host.tick();
    advanceClock();
    hub.pump();
    // syncRecords の件数が増えた最初の sync(full:false) を取る（件数増加を条件にする）
    if (syncRecords.length > syncCountBeforeLens) {
      const lastSync = syncRecords[syncRecords.length - 1];
      if (lastSync.full === false && lastSync.players) {
        foundSyncAfterLens = true;
        for (let pi = 0; pi < lastSync.players.length; pi++) {
          check(lastSync.players[pi].pathFrom === correctLens[pi].pathLen,
            '(J) 最初の sync(full:false) の players[' + pi + '].pathFrom=' + lastSync.players[pi].pathFrom +
            ' が lens pathLen=' + correctLens[pi].pathLen + ' と一致');
        }
      }
    }
  }
  check(foundSyncAfterLens, '(J) 正しい lens 適用後の sync(full:false) が届くこと');
}

// ---------- (K) resync→full ----------
function runResyncToFull() {
  const { hub, conn, host, syncRecords, advanceClock } = makeHostWithGuest();
  const client = makeGuestClient(hub, conn);

  // 通常運用で十分 tick 回して pathFrom>0 の sync(full:false) が記録されるまで待つ
  for (let ti = 0; ti < 500 && !host.state.ended; ti++) {
    host.tick();
    advanceClock();
    hub.pump();
    client.tick();
    hub.pump();
    const latest = syncRecords[syncRecords.length - 1];
    if (latest && latest.players && latest.players.some(p => p.pathFrom > 0)) break;
  }
  const syncsBeforeResync = syncRecords.filter(s => s.full === false);
  check(syncsBeforeResync.length >= 1, '(K) 通常運用で sync(full:false) が1件以上 (件数=' + syncsBeforeResync.length + ')');
  // resync を送る前の記録済み sync の中に、players のどれかの pathFrom>0 のものが存在する
  let somePathFromGt0 = false;
  for (let si = 0; si < syncsBeforeResync.length; si++) {
    const players = syncsBeforeResync[si].players;
    if (players) {
      for (let pi = 0; pi < players.length; pi++) {
        if (players[pi].pathFrom > 0) { somePathFromGt0 = true; break; }
      }
    }
    if (somePathFromGt0) break;
  }
  check(somePathFromGt0, '(K) resync 前の sync の中に pathFrom>0 のプレイヤーが存在すること');

  // ゲストが resync を送る
  conn.transport.send({ type: 'resync' });
  hub.pump();

  // 次に記録される sync が full===true で、全プレイヤーの pathFrom===0
  const syncCountAfterResync = syncRecords.length;
  for (let ti = 0; ti < 50 && !host.state.ended; ti++) {
    host.tick();
    advanceClock();
    hub.pump();
    client.tick();
    hub.pump();
    if (syncRecords.length > syncCountAfterResync) break;
  }
  const syncsAfterResync = syncRecords.slice(syncCountAfterResync);
  check(syncsAfterResync.length >= 1, '(K) resync 後 sync が1件以上届く (件数=' + syncsAfterResync.length + ')');
  if (syncsAfterResync.length >= 1) {
    const fullSync = syncsAfterResync[syncsAfterResync.length - 1];
    check(fullSync.full === true, '(K) resync 後の sync が full:true であること (full=' + fullSync.full + ')');
    if (fullSync.players) {
      let allZero = true;
      for (let pi = 0; pi < fullSync.players.length; pi++) {
        if (fullSync.players[pi].pathFrom !== 0) allZero = false;
      }
      check(allZero, '(K) resync 後の sync 全プレイヤー pathFrom===0 であること');
    }

    // 次に記録される sync は full===false に戻る
    const syncCountAfterFull = syncRecords.length;
    for (let ti = 0; ti < 30 && !host.state.ended; ti++) {
      host.tick();
      advanceClock();
      hub.pump();
      client.tick();
      hub.pump();
      if (syncRecords.length > syncCountAfterFull) break;
    }
    const syncsAfterFull = syncRecords.slice(syncCountAfterFull);
    if (syncsAfterFull.length >= 1) {
      const nextSync = syncsAfterFull[syncsAfterFull.length - 1];
      check(nextSync.full === false, '(K) full:true 後の sync が full:false に戻ること (full=' + nextSync.full + ')');
    }
  }

  // ackRequired:false のピアが resync を送っても full にならない
  const hub2 = LTS.transport.createLoopbackHub();
  const conn2 = hub2.connect(); // peerId 1
  const syncRecords2 = [];
  const origHostSend2 = hub2.host.send;
  hub2.host.send = function(peerId, msg) {
    if (msg.type === 'sync') syncRecords2.push(JSON.parse(JSON.stringify(msg)));
    return origHostSend2.call(hub2.host, peerId, msg);
  };
  const players2 = [
    { name: 'P0', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-1', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  const settings2 = { count: 2, showPersonality: false, players: players2 };
  let clock2 = 0;
  const host2 = LTS.host.create({
    transport: hub2.host,
    settings: settings2,
    peers: [{ peerId: 1, yourIds: [0], syncEveryFrame: true, ackRequired: false, remoteControl: true }],
    now: function () { return clock2; },
  });
  // 5 frame 進める
  for (let i = 0; i < 5 && !host2.state.ended; i++) {
    hub2.pump();
    host2.tick();
    clock2 += 33;
    hub2.pump();
  }
  // ackRequired:false のピアが resync を送る
  conn2.transport.send({ type: 'resync' });
  hub2.pump();
  check(host2.stats.resyncReceived === 0, '(K) ackRequired:false ピアの resync は無視されること (resyncReceived=' + host2.stats.resyncReceived + ')');
  for (let ti = 0; ti < 30 && !host2.state.ended; ti++) {
    hub2.pump();
    host2.tick();
    clock2 += 33;
    hub2.pump();
  }
  check(host2.stats.fullSent === 0, '(K) ackRequired:false ピアでは full sync が送信されないこと (fullSent=' + host2.stats.fullSent + ')');
}

// ---------- (L) confirmedLens 経路 ----------
function runConfirmedLensPath() {
  const { hub, conn, host, syncRecords, advanceClock } = makeHostWithGuest();
  const client = makeGuestClient(hub, conn);
  let compared = 0;
  let mismatched = 0;
  let lastSyncApplied = client.syncApplied;
  for (let ti = 0; ti < 300 && !host.state.ended; ti++) {
    const before = client.syncApplied;
    host.tick();
    advanceClock();
    hub.pump();
    client.tick();
    hub.pump();
    if (client.syncApplied > before) {
      lastSyncApplied = client.syncApplied;
      compared++;
        for (let pi = 0; pi < host.state.players.length; pi++) {
          const p = host.state.players[pi];
          const proj = LTS.snapshot.project(p);
          const vp = client.view.players[pi];
          if (vp) {
            if (JSON.stringify(vp) !== JSON.stringify(proj)) mismatched++;
          }
        }
      }
    }
  check(compared >= 20, "(L) 比較件数 >= 20 (compared=" + compared + ")");
  check(mismatched === 0, "(L) view と project が不一致なし (mismatched=" + mismatched + ")");
}

// ---------- ヘルパー: 1ゲスト(ackRequired:true)付きホストを作成 ----------
function makeHostWithGuest() {
  const hub = LTS.transport.createLoopbackHub();
  const conn = hub.connect(); // peerId 1
  const syncRecords = []; // sync メッセージ全体の記録
  // hub.host.send をラップして sync を記録（client.create 後に conn.transport.onMessage が上書きされるのを避ける）
  const origHostSend = hub.host.send;
  hub.host.send = function(peerId, msg) {
    if (msg.type === 'sync') syncRecords.push(JSON.parse(JSON.stringify(msg)));
    return origHostSend.call(hub.host, peerId, msg);
  };
  const players = [
    { name: 'P0', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-1', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  const settings = { count: 2, showPersonality: false, players };
  let clock = 0;
  const host = LTS.host.create({
    transport: hub.host,
    settings,
    peers: [{ peerId: 1, yourIds: [0], syncEveryFrame: false, ackRequired: true, remoteControl: true }],
    now: function () { return clock; },
  });
  return { hub, conn, host, syncRecords, advanceClock: function () { clock += 33; } };
}

function makeGuestClient(hub, conn) {
  const client = LTS.client.create({
    transport: conn.transport,
    sendAck: true,
    extrapolate: false,
    onEvent: function (ev, frame) { /* スキップ */ }
  });
  client.yourIds = [0];
  return client;
}

function advanceHost(host, hub, nFrames) {
  for (let i = 0; i < nFrames; i++) {
    host.tick();
    hub.pump();
  }
}
// ---------- (N) checkDown でクライアント実際受信の sync 全件検証 ----------
// 旧実装(hub.host.send の記録)では、クライアントが onMessage で受信する直前の msg を検証できなかった。
// hub.pump 後の配送済みメッセージ(conn.transport.onMessage 経由で client が受け取る msg)を検証対象とする。
function runCheckDownValidation() {
  const COUNTS_N = [2, 4, 6];
  const SEEDS_N = 2;
  let totalRecords = 0;
  let totalInits = 0;
  let hasFull = false;
  let hasEvents = false;
  let hasEnded = false;
  let hasStateSpin = false;
  let hasStateExplode = false;
  let hasStateFade = false;
  let hasPathAddNonEmpty = false;
  let hasSpinCellsAddNonEmpty = false;
  const syncCountByConfig = {}; // (count, ackRequired, syncEveryFrame) ごとの有効 sync 件数

  function validateRecords(syncRecords, label, isNormalMatch, configKey) {
    for (let r = 0; r < syncRecords.length; r++) {
      const bytes = JSON.stringify(syncRecords[r]).length;
      const res = LTS.validate.checkDown(syncRecords[r], bytes);
      check(res.ok === true, '(N) ' + label + ' checkDown ok=true rec=' + r + ' reason=' + res.reason);
      if (res.ok) {
        totalRecords++;
        if (isNormalMatch && configKey) {
          syncCountByConfig[configKey] = (syncCountByConfig[configKey] || 0) + 1;
        }
        if (syncRecords[r].full === true) hasFull = true;
        if (syncRecords[r].events && syncRecords[r].events.length > 0) hasEvents = true;
        if (syncRecords[r].ended === true) hasEnded = true;
        if (isNormalMatch) {
          for (let i = 0; i < syncRecords[r].players.length; i++) {
            const p = syncRecords[r].players[i];
            if (p.state === 'spin') hasStateSpin = true;
            if (p.state === 'explode' && p.expl !== null) hasStateExplode = true;
            if (p.state === 'fade') hasStateFade = true;
            if (Array.isArray(p.pathAdd) && p.pathAdd.length > 0) hasPathAddNonEmpty = true;
            if (Array.isArray(p.spinCellsAdd) && p.spinCellsAdd.length > 0) hasSpinCellsAddNonEmpty = true;
          }
        }
      }
    }
  }

  function runMatchWithRecord(count, seed, kickPlayerId, kickFrame, ackRequired, syncEveryFrame) {
    LTS.rng.setSource(mulberry32(seed * 100 + count));
    const players = newPlayers(count);
    const settings = { count, showPersonality: false, players };
    const hub = LTS.transport.createLoopbackHub();
    const conn = hub.connect();
    const receivedSyncs = [];
    const receivedInits = [];
    // client.create の前に onMessage をラップし、hub 配送後に client が受け取る msg を記録
    const origOnMessage = conn.transport.onMessage;
    conn.transport.onMessage = function (handler) {
      const wrapped = function (msg) {
        if (msg.type === 'sync') receivedSyncs.push(JSON.parse(JSON.stringify(msg)));
        if (msg.type === 'init') receivedInits.push(JSON.parse(JSON.stringify(msg)));
        return handler.call(this, msg);
      };
      return origOnMessage.call(conn.transport, wrapped);
    };
    const client = LTS.client.create({
      transport: conn.transport,
      sendAck: true,
      extrapolate: false,
      onEvent: function () { /* skip */ }
    });
    client.yourIds = [0];
    let nClock = 0;
    const host = LTS.host.create({
      transport: hub.host,
      settings,
      peers: [{ peerId: conn.peerId, yourIds: [0], syncEveryFrame: syncEveryFrame, ackRequired: ackRequired }],
      now: function () { return nClock; },
    });
    hub.host.send(conn.peerId, { type: 'init', version: '0.0.0', players: staticPlayersOf(host.state), yourIds: [0], showPersonality: false });
    hub.pump();

    let frames = 0;
    let kicked = false;
    let resynced = false;
    while (!host.state.ended && frames < MAX_FRAMES) {
      if (!resynced && frames > 10 && ackRequired) {
        conn.transport.send({ type: 'resync' });
        hub.pump();
        resynced = true;
      }
      if (!kicked && kickPlayerId !== undefined && host.state.frame > kickFrame) {
        LTS.game.kickPlayer(host.state, kickPlayerId);
        kicked = true;
      }
      host.tick();
      nClock += 33;
      hub.pump();
      client.tick();
      hub.pump();
      frames++;
    }
    const isNormalMatch = (kickPlayerId === undefined);
    const matchEnded = host.state.ended;
    check(!isNormalMatch || matchEnded, '(N) ' + labelMatch(count, seed, ackRequired, syncEveryFrame) + ' 通常試合が自然終了したか (ended=' + matchEnded + ' frames=' + frames + ')');
    const configKey = 'count=' + count + ' ackRequired=' + ackRequired + ' syncEveryFrame=' + syncEveryFrame;
    validateRecords(receivedSyncs, 'count=' + count + ' seed=' + seed + ' ackRequired=' + ackRequired + ' syncEveryFrame=' + syncEveryFrame, isNormalMatch, configKey);

    // (N) ホスト送信の init 全件を checkDown（緩い規則・strictNames の両方）で検証
    let initOkAll = true;
    for (let ii = 0; ii < receivedInits.length; ii++) {
      const initMsg = receivedInits[ii];
      const bytes = JSON.stringify(initMsg).length;
      const resLoose = LTS.validate.checkDown(initMsg, bytes);
      const resStrict = LTS.validate.checkDown(initMsg, bytes, { strictNames: true });
      if (!resLoose.ok || !resStrict.ok) {
        initOkAll = false;
        check(false, '(N) ' + labelMatch(count, seed, ackRequired, syncEveryFrame) + ' init checkDown 失敗 rec=' + ii + ' loose=' + resLoose.ok + '/' + resLoose.reason + ' strict=' + resStrict.ok + '/' + resStrict.reason);
      } else {
        totalInits++;
      }
    }
    check(initOkAll, '(N) ' + labelMatch(count, seed, ackRequired, syncEveryFrame) + ' init 全件 checkDown ok (loose + strictNames) (records=' + receivedInits.length + ')');

    if (kickPlayerId !== undefined) {
      let fadeSeen = false;
      for (let i = 0; i < receivedSyncs.length; i++) {
        const ps = receivedSyncs[i].players;
        for (let j = 0; j < ps.length; j++) {
          if (ps[j].id === kickPlayerId && ps[j].state === 'fade') { fadeSeen = true; break; }
        }
        if (fadeSeen) break;
      }
      check(fadeSeen, '(N) ' + labelMatch(count, seed, ackRequired, syncEveryFrame) + ' kick 後に state=fade の sync が1件以上');
    }
  }

  function labelMatch(count, seed, ackRequired, syncEveryFrame) {
    return 'count=' + count + ' seed=' + seed + ' ackRequired=' + ackRequired + ' syncEveryFrame=' + syncEveryFrame;
  }

  // 通常試合 count=2/4/6（ackRequired/syncEveryFrame の両組み合わせ）
  for (const count of COUNTS_N) {
    for (let seed = 1; seed <= SEEDS_N; seed++) {
      runMatchWithRecord(count, seed, undefined, 0, true, false);
      runMatchWithRecord(count, seed, undefined, 0, true, true);
      runMatchWithRecord(count, seed, undefined, 0, false, false);
      runMatchWithRecord(count, seed, undefined, 0, false, true);
    }
  }

  // count=3: kickPlayer(state, 1) mid-match（試合継続）
  runMatchWithRecord(3, 99, 1, 20, true, false);
  runMatchWithRecord(3, 100, 1, 20, false, true);

  // count=2: kickPlayer で aborted ended sync
  runMatchWithRecord(2, 100, 1, 20, true, false);

  // 通常試合各構成の sync 件数ガード (count=2/4/6 × ackRequired=true/false × syncEveryFrame=true/false)
  for (const count of COUNTS_N) {
    for (const ackRequired of [true, false]) {
      for (const syncEveryFrame of [true, false]) {
        const configKey = 'count=' + count + ' ackRequired=' + ackRequired + ' syncEveryFrame=' + syncEveryFrame;
        const cnt = syncCountByConfig[configKey] || 0;
        const threshold = syncEveryFrame ? 300 : 100;
        check(cnt >= threshold, '(N) ' + configKey + ' sync 件数>=' + threshold + ' (records=' + cnt + ')');
      }
    }
  }

  // 構成別 sync 件数（参照用）
  console.log('(N) sync 件数(構成別) = ' + JSON.stringify(syncCountByConfig));

  // 空振り防止ガード
  check(totalRecords > 0, '(N) 記録件数>0 (records=' + totalRecords + ')');
  check(hasFull, '(N) full:true の sync が少なくとも1件');
  check(hasEvents, '(N) events 付き sync が少なくとも1件');
  check(hasEnded, '(N) ended 付き sync が少なくとも1件');
  check(hasStateSpin, '(N) state=spin の players 要素を含む sync が少なくとも1件');
  check(hasStateExplode, '(N) state=explode かつ expl 非 null の要素を含む sync が少なくとも1件');
  check(hasStateFade, '(N) state=fade の要素を含む sync が少なくとも1件');
  check(hasPathAddNonEmpty, '(N) pathAdd が非空の要素を含む sync が少なくとも1件');
  check(hasSpinCellsAddNonEmpty, '(N) spinCellsAdd が非空の要素を含む sync が少なくとも1件');
  check(totalInits > 0, '(N) init 記録件数>0 (records=' + totalInits + ')');
}

// ---------- (M) host validate + レート制限 ----------
function runRateLimitAndValidate() {
  const hub = LTS.transport.createLoopbackHub();
  const conn = hub.connect(); // peerId 1
  const players = [
    { name: 'P0', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-1', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  const settings = { count: 2, showPersonality: false, players };
  let clock = 0;
  const host = LTS.host.create({
    transport: hub.host,
    settings,
    peers: [{ peerId: conn.peerId, yourIds: [0], syncEveryFrame: false, ackRequired: true }],
    now: function () { return clock; }
  });
  hub.host.send(conn.peerId, { type: 'init', version: '0.0.0', players: staticPlayersOf(host.state), yourIds: [0], showPersonality: false });
  hub.pump();
  const frameBefore = host.state.frame;
  const rejectedMsgsBefore = host.stats.rejectedMsgs;

  // 不正メッセージ: null / 数値 / 未知type / サイズ超過の syncOk / lens 長超過の syncOk
  const invalid = [
    null,
    42,
    { type: 'bogus' },
    { type: 'syncOk', cycle: 0, input: 0, pad: 'x'.repeat(5000) }, // JSON 文字列長 4096 超 → checkUp too_large
    { type: 'syncOk', cycle: 0, input: 0, lens: Array.from({ length: 100 }, function () { return { pathLen: 0, spinLen: 0 }; }) } // lens 長超過
  ];
  for (let i = 0; i < invalid.length; i++) {
    conn.transport.send(invalid[i]);
    hub.pump();
  }
  check(host.stats.rejectedMsgs === rejectedMsgsBefore + invalid.length, '(M) 不正メッセージ ' + invalid.length + ' 件で rejectedMsgs 増 (rejectedMsgs=' + host.stats.rejectedMsgs + ')');
  // host.tick() を 3 回回し、host が壊れておらず frame が通常どおり進むことを確認
  hub.pump(); host.tick(); hub.pump();
  hub.pump(); host.tick(); hub.pump();
  hub.pump(); host.tick(); hub.pump();
  check(host.state.frame > frameBefore, '(M) 不正メッセージ後も host.frame が通常どおり進む (before=' + frameBefore + ' after=' + host.state.frame + ')');

  // レート制限: 同一 clock に syncOk を 41 件 -> 受理 40 まで、rateLimited 増
  const acceptedBefore = host.stats.syncOkAccepted;
  const rateLimitedBefore = host.stats.rateLimited;
  let acceptedCount = 0;
  for (let i = 0; i < 41; i++) {
    conn.transport.send({ type: 'syncOk', cycle: host.state.cycle, input: 0 });
    hub.pump();
    if (host.stats.syncOkAccepted > acceptedBefore + acceptedCount) acceptedCount++;
  }
  check(acceptedCount === 40, '(M) 同一 clock 40件まで受理 (acceptedCount=' + acceptedCount + ')');
  check(host.stats.rateLimited > rateLimitedBefore, '(M) 41件目で rateLimited 増 (rateLimited=' + host.stats.rateLimited + ')');

  // 時計を 1001ms 進めると再び受理
  clock += 1001;
  conn.transport.send({ type: 'syncOk', cycle: host.state.cycle, input: 0 });
  hub.pump();
  check(host.stats.syncOkAccepted === acceptedBefore + 41, '(M) 1001ms後 再受理 (accepted=' + host.stats.syncOkAccepted + ')');

  // 正常運用: 短い試合で rejectedMsgs === 0, rateLimited === 0
  clock = 0;
  const hub2 = LTS.transport.createLoopbackHub();
  const conn2 = hub2.connect();
  const host2 = LTS.host.create({
    transport: hub2.host,
    settings,
    peers: [{ peerId: conn2.peerId, yourIds: [0], syncEveryFrame: false, ackRequired: true }],
    now: function () { return clock; }
  });
  hub2.host.send(conn2.peerId, { type: 'init', version: '0.0.0', players: staticPlayersOf(host2.state), yourIds: [0], showPersonality: false });
  hub2.pump();
  const client2 = LTS.client.create({ transport: conn2.transport, sendAck: true, extrapolate: false });
  client2.yourIds = [0];
  let frames = 0;
  while (!host2.state.ended && frames < 500) {
    host2.tick();
    hub2.pump();
    client2.tick();
    hub2.pump();
    clock += 1000;
    frames++;
  }
  check(host2.stats.rejectedMsgs === 0, '(M) 正常運用 rejectedMsgs===0 (rejectedMsgs=' + host2.stats.rejectedMsgs + ')');
  check(host2.stats.rateLimited === 0, '(M) 正常運用 rateLimited===0 (rateLimited=' + host2.stats.rateLimited + ')');
}

main();


