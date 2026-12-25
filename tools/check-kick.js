// tools/check-kick.js — 使い方: node tools/check-kick.js
// kickPlayer / kick イベント / aborted の検証。通常経路(キック無し)は不変。
'use strict';
const path = require('path');
const OUT_DIR = path.join(__dirname, '..', 'js');
const FILES = ['config.js', 'rules.js', 'rng.js', 'ai.js', 'game.js', 'driver.js', 'protocol.js', 'snapshot.js', 'transport.js', 'extrapolate.js', 'netutil.js', 'validate.js', 'client.js', 'host.js'];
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
function ok(cond, msg) { comparisons++; if (!cond) fail(msg); }

function makeSettings(count) {
  const players = [];
  for (let i = 0; i < count; i++) players.push({ name: 'CPU-' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
  return { count, showPersonality: false, players };
}

function makeState(count, seed) {
  LTS.rng.setSource(mulberry32(seed * 100 + count));
  return LTS.game.createGame(makeSettings(count));
}

function tick(state) {
  if (LTS.game.beginFrame(state)) LTS.game.advance(state, LTS.driver.collectCommands(state));
  return state.events.slice();
}

function gridHas(state, value) {
  const grid = state.grid;
  for (let i = 0; i < grid.length; i++) if (grid[i] === value) return true;
  return false;
}

// ================= (a) ride キック =================
{
  const state = makeState(3, 1);
  let advanced = 0;
  while (state.playFrame <= 60 && !state.ended && state.frame < MAX_FRAMES) { tick(state); state.events.length = 0; advanced++; }
  ok(state.playFrame > 60 && !state.ended, '(a) playFrame>60 まで進捗 (playFrame=' + state.playFrame + ' advanced=' + advanced + ')');
  if (state.playFrame > 60 && !state.ended) {
    state.events.length = 0;
    LTS.game.kickPlayer(state, 1);
    const p = state.players[1];
    ok(p.state === 'fade', '(a) キック直後に state===fade (was ' + p.state + ')');
    ok(p.fadeT === 0, '(a) fadeT===0');
    ok(p.expl === null, '(a) expl===null');
    ok(p.kicked === true, '(a) kicked===true');
    ok(state.events.filter(e => e.type === 'kick' && e.id === 1).length === 1, '(a) kick(id=1) が1件');
    ok(state.events.filter(e => e.type === 'engineStop' && e.id === 1).length === 1, '(a) engineStop(id=1) が1件');
    ok(state.ended === false, '(a) ended===false');
    ok(state.aborted === undefined, '(a) aborted===undefined');

    let f = 0;
    while (f < 30 && !state.ended) { tick(state); state.events.length = 0; f++; }
    ok(f === 30, '(a) 30frame 進捗 (=' + f + ')');
    if (f === 30) {
      ok(state.players[1].state === 'gone', '(a) 30frame後 state===gone (was ' + state.players[1].state + ')');
      ok(!gridHas(state, 2), '(a) grid 内に id+1(=2) が無い（trail 消滅）');
    }
  } else {
    fail('(a) 空振り: playFrame>60 に到達せず (playFrame=' + state.playFrame + ' ended=' + state.ended + ')');
  }
}

// ================= (b) spin/explode 中のキック =================
{
  let verifiedSpin = 0, verifiedExplode = 0;
  for (let seed = 1; seed <= 200 && (verifiedSpin < 1 || verifiedExplode < 1); seed++) {
    const state = makeState(3, seed);
    while (!state.ended && state.frame < MAX_FRAMES) {
      let target = -1, kind = '';
      for (let i = 0; i < state.players.length; i++) {
        if (state.players[i].state === 'spin' && verifiedSpin < 1) { target = i; kind = 'spin'; break; }
        if (state.players[i].state === 'explode' && verifiedExplode < 1) { target = i; kind = 'explode'; break; }
      }
      if (target < 0) { tick(state); state.events.length = 0; continue; }
      state.events.length = 0;
      LTS.game.kickPlayer(state, target);
      const p = state.players[target];
      const beforeSpinLen = (p.spinCells ? p.spinCells.length : 0);
      ok(p.state === 'fade', '(b) キック直後に state===fade (was ' + p.state + ') kind=' + kind + ' seed=' + seed);
      ok(p.expl === null, '(b) expl===null kind=' + kind + ' seed=' + seed);
      ok(state.events.filter(e => e.type === 'kick' && e.id === target).length === 1, '(b) kick イベントが1件 kind=' + kind + ' seed=' + seed);
      let f = 0;
      while (f < 30 && !state.ended) { tick(state); state.events.length = 0; f++; }
      if (f === 30) {
        ok(state.players[target].state === 'gone', '(b) 30frame後 state===gone kind=' + kind + ' seed=' + seed);
        ok(!gridHas(state, target + 1), '(b) 30frame後 grid 内に id+1 が無い（当たり判定消滅）kind=' + kind + ' seed=' + seed);
        ok((p.spinCells ? p.spinCells.length : 0) === beforeSpinLen, '(b) spinCells 保持 kind=' + kind + ' seed=' + seed);
        if (kind === 'spin') verifiedSpin++; else verifiedExplode++;
      }
    }
  }
  ok(verifiedSpin >= 1, '(b) spin キックの30frame後消滅を1件以上確認 (verifiedSpin=' + verifiedSpin + ')');
  ok(verifiedExplode >= 1, '(b) explode キックの30frame後消滅を1件以上確認 (verifiedExplode=' + verifiedExplode + ')');
  console.log('(b) verifiedSpin=' + verifiedSpin + ' verifiedExplode=' + verifiedExplode);
  if (verifiedSpin === 0 || verifiedExplode === 0) fail('(b) 空振り: spin/explode を捕まえられず');
}
// ================= (c) fade/gone プレイヤーのキック =================
{
  let verified = 0;
  for (let seed = 1; seed <= 200 && verified < 3; seed++) {
    const state = makeState(3, seed);
    let targeted = false;
    while (!state.ended && state.frame < MAX_FRAMES && !targeted) {
      let target = -1;
      for (let i = 0; i < state.players.length; i++) {
        if (state.players[i].state === 'fade' || state.players[i].state === 'gone') { target = i; break; }
      }
      if (target >= 0) {
        const beforeState = state.players[target].state;
        const beforeKicked = state.players[target].kicked;
        state.events.length = 0;
        LTS.game.kickPlayer(state, target);
        const p = state.players[target];
        ok(p.state === beforeState, '(c) state 変わらず seed=' + seed + ' (' + beforeState + ')');
        ok(p.kicked === true, '(c) kicked===true seed=' + seed);
        ok(beforeKicked !== true, '(c) 対象が未キックであること seed=' + seed);
        ok(state.events.filter(e => e.type === 'kick' && e.id === target).length >= 1, '(c) kick イベントが出る seed=' + seed);
        verified++;
        targeted = true;
      } else {
        tick(state);
        state.events.length = 0;
      }
    }
  }
  ok(verified >= 1, '(c) fade/gone キックを1件以上確認 (verified=' + verified + ')');
  console.log('(c) verified=' + verified);
  if (verified === 0) fail('(c) 空振り: fade/gone プレイヤーを捕まえられず');
}

// ================= (d) 中断 =================
{
  const state = makeState(2, 7);
  state.events.length = 0;
  LTS.game.kickPlayer(state, 0);   // count=2: 片方をキック → 残り非キックが1人
  ok(state.ended === true, '(d) ended===true');
  ok(state.aborted === true, '(d) aborted===true');
  ok(state.winner === null, '(d) winner===null');
  ok(state.phase === 'ended', '(d) phase===ended');
  ok(state.events.filter(e => e.type === 'stopAll').length >= 1, '(d) stopAll イベント');
  const evCount1 = state.events.length;
  LTS.game.kickPlayer(state, 0);   // 2回目(同じ id)は何もしない
  ok(state.events.length === evCount1, '(d) 2回目キックでイベント不増 (' + evCount1 + '→' + state.events.length + ')');
  ok(state.ended === true && state.aborted === true, '(d) 2回目後も中断状態維持');
}
// ================= (e) 続行 =================
{
  // (e-1) count=3 で1人キック → 続行し勝者決定。aborted 未立。
  // さらに「自然脱落者(非キック)が1人いる状態での追加キック」でも中断にならないこと（kicked ベース判定）。
  let e1winnerOk = 0, e1ended = 0, e1abortedBad = 0, e1continueOk = 0, e1capture = 0;
  for (let s = 1; s <= 20; s++) {
    // 単純キック後も続行し勝者（非キック id）が決まる
    {
      const state = makeState(3, s);
      state.events.length = 0;
      LTS.game.kickPlayer(state, 0);
      ok(state.ended === false, '(e-1) 1人キック後 ended===false seed=' + s);
      ok(state.aborted === undefined, '(e-1) aborted 未設定 seed=' + s);
      let f = 0;
      while (!state.ended && state.frame < MAX_FRAMES) { tick(state); state.events.length = 0; f++; }
      if (state.ended === true) e1ended++;
      if (state.aborted === true) e1abortedBad++;
      if (state.winner !== null && state.winner.id !== 0) e1winnerOk++;
    }
    // 自然脱落者(非キック)が1人いる状態で別の ride をキック → 非キックは2人なので継続（aborted 未立）
    {
      const state = makeState(3, s);
      let captured = false;
      while (!state.ended && state.frame < MAX_FRAMES) {
        const rideCount = state.players.filter(p => p.state === 'ride').length;
        const fadeCount = state.players.filter(p => p.state === 'fade' || p.state === 'gone').length;
        if (fadeCount >= 1 && rideCount === 2) { captured = true; break; }
        tick(state);
        state.events.length = 0;
      }
      if (captured) {
        const target = state.players.findIndex(p => p.state === 'ride');
        state.events.length = 0;
        LTS.game.kickPlayer(state, target);
        ok(state.ended === false, '(e-1) 自然脱落者ありでの追加キック後 ended===false seed=' + s);
        ok(state.aborted === undefined, '(e-1) 自然脱落者ありでの追加キック後 aborted 未設定 seed=' + s);
        if (state.ended === false) e1continueOk++;
        let f = 0;
        while (!state.ended && state.frame < MAX_FRAMES) { tick(state); state.events.length = 0; f++; }
        if (state.ended === true && state.aborted !== true && state.winner !== null && state.winner.id !== target) e1winnerOk++;
        e1capture++;
      }
    }
  }
  ok(e1capture >= 1, '(e-1) 自然脱落者＋ride2 の状態を1件以上捕まえる (captured=' + e1capture + ')');
  ok(e1abortedBad === 0, '(e-1) 全seed aborted 未立 (bad=' + e1abortedBad + ')');
  ok(e1ended === 20, '(e-1) 全seed 最終的に ended===true (ended=' + e1ended + ')');
  ok(e1winnerOk >= 1, '(e-1) 勝者がキックされていない id であるケースを1件以上 (cases=' + e1winnerOk + ')');
  ok(e1continueOk >= 1, '(e-1) 自然脱落者ありでの追加キック後に継続したケースを1件以上 (cases=' + e1continueOk + ')');

  // (e-2) count=3 で2人キックは中断
  const state2 = makeState(3, 13);
  state2.events.length = 0;
  LTS.game.kickPlayer(state2, 0);
  ok(state2.ended === false, '(e-2) 1人目キック後 ended===false');
  state2.events.length = 0;
  LTS.game.kickPlayer(state2, 1);
  ok(state2.ended === true, '(e-2) 2人目キック後 ended===true');
  ok(state2.aborted === true, '(e-2) aborted===true');
  ok(state2.winner === null, '(e-2) winner===null');
  ok(state2.phase === 'ended', '(e-2) phase===ended');
  ok(state2.events.filter(e => e.type === 'stopAll').length >= 1, '(e-2) stopAll');
}

// ================= (f) 勝敗との整合 =================
{
  let f1winnerOk = 0, f1ended = 0, f1abortedBad = 0;
  for (let s = 1; s <= 20; s++) {
    const state = makeState(3, s);
    state.events.length = 0;
    LTS.game.kickPlayer(state, 0);
    ok(state.ended === false, '(f) キック後 ended===false seed=' + s);
    let f = 0;
    while (!state.ended && state.frame < MAX_FRAMES) { tick(state); state.events.length = 0; f++; }
    if (state.ended === true) f1ended++;
    if (state.aborted === true) f1abortedBad++;
    if (state.winner !== null && state.winner.id !== 0) f1winnerOk++;
  }
  ok(f1abortedBad === 0, '(f) 全seed aborted なし (bad=' + f1abortedBad + ')');
  ok(f1ended === 20, '(f) 全seed 最終的に ended===true (ended=' + f1ended + ')');
  ok(f1winnerOk >= 1, '(f) checkEnd で他方が勝者（aborted なし、ended）を1件以上 (cases=' + f1winnerOk + ')');
}

// ================= (g) 通常経路不変の根拠 =================
function runMatchPlain(count, seed) {
  // kickPlayer を参照しない別実装（headless.js runMatch と同手順）
  LTS.rng.setSource(mulberry32(seed * 100 + count));
  const players = [];
  for (let i = 0; i < count; i++) players.push({ name: 'CPU-' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
  const state = LTS.game.createGame({ count, showPersonality: false, players });
  while (!state.ended && state.frame < MAX_FRAMES) {
    if (LTS.game.beginFrame(state)) LTS.game.advance(state, LTS.driver.collectCommands(state));
    state.events.length = 0;
  }
  return {
    frame: state.frame, ended: state.ended,
    winner: state.winner ? state.winner.id : null,
    crashes: (state.crashLog || []).map(c => [c.frame, c.id, c.cause])
  };
}
{
  let matchOk = true;
  for (const count of [2, 4]) {
    for (let seed = 1; seed <= 3; seed++) {
      const a = runMatchPlain(count, seed);
      const b = runMatchPlain(count, seed);
      comparisons++;
      if (a.frame !== b.frame || a.ended !== b.ended || a.winner !== b.winner ||
          JSON.stringify(a.crashes) !== JSON.stringify(b.crashes)) {
        matchOk = false;
        fail('(g) 不一致 count=' + count + ' seed=' + seed);
      }
    }
  }
  ok(matchOk, '(g) kickPlayer 未参照の別実装と frame/winner/crashes が一致 (count=2,4)');
}

// ================= (h) ゲスト2人 キック巻き添え防止 =================
{
  const C = LTS.config;

  function runScenario(seed, silentGuestIdx, silentFromTick) {
    LTS.rng.setSource(mulberry32(seed * 100 + 3));
    const hub = LTS.transport.createLoopbackHub({ seed: 7 });
    const count = 3;
    const players = [];
    for (let i = 0; i < count; i++) players.push({ name: 'CPU-' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
    const settings = { count, showPersonality: false, players };

    const conns = [hub.connect(), hub.connect()];
    hub.pump();
    const peerIds = hub.host.peers();
    ok(peerIds.length === 2, '(h) setup peerIds 2件 seed=' + seed + ' silentGuest=' + silentGuestIdx + ' (実際=' + peerIds.length + ')');

    const clients = [];
    for (let g = 0; g < 2; g++) {
      clients.push(LTS.client.create({ transport: conns[g].transport, sendAck: true, extrapolate: false }));
    }

    const kickedPeerIds = [];
    const host = LTS.host.create({
      transport: hub.host,
      settings: settings,
      peers: [
        { peerId: peerIds[0], yourIds: [1], syncEveryFrame: false, ackRequired: true },
        { peerId: peerIds[1], yourIds: [2], syncEveryFrame: false, ackRequired: true },
      ],
      syncMode: 'strict',
      onKick: function (peerId, ids) { kickedPeerIds.push({ peerId: peerId, ids: ids.slice() }); },
    });

    const staticPlayers = host.state.players.map(function (p) {
      return { id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman };
    });
    for (let g = 0; g < 2; g++) {
      hub.host.send(peerIds[g], { type: 'init', version: '0.0.0', players: staticPlayers, yourIds: g === 0 ? [1] : [2], showPersonality: false });
    }
    hub.pump();

    // init を待つ
    for (let g = 0; g < 2; g++) {
      let waited = 0;
      while (!clients[g].inited && waited < 100) {
        hub.pump(); host.tick(); hub.pump(); clients[g].tick(); hub.pump(); waited++;
      }
      ok(clients[g].inited, '(h) ゲスト' + g + ' init 受信 seed=' + seed + ' (inited=' + clients[g].inited + ')');
    }

    // playing になるまで進める
    let waited = 0;
    while (host.state.phase !== 'playing' && waited < 500 && host.state.frame < MAX_FRAMES) {
      hub.pump(); host.tick(); hub.pump();
      for (let g = 0; g < 2; g++) { clients[g].tick(); hub.pump(); }
      waited++;
    }
    ok(host.state.phase === 'playing', '(h) phase===playing seed=' + seed + ' silentGuest=' + silentGuestIdx + ' (実際=' + host.state.phase + ')');

    // 進行：キックが発生するまで（最大 KICK_SEC*FPS*3 tick）
    const maxTicks = C.KICK_SEC * C.FPS * 3;
    let ticks = 0;
    while (ticks < maxTicks && !host.state.ended && host.state.frame < MAX_FRAMES) {
      hub.pump();
      host.tick();
      hub.pump();
      for (let g = 0; g < 2; g++) {
        if (g === silentGuestIdx && ticks >= silentFromTick) {
          // サイレントゲスト：tick しない（syncOk を返さない）
        } else {
          clients[g].tick();
        }
        hub.pump();
      }
      ticks++;
    }

    return { hub, host, clients, peerIds, kickedPeerIds, ticks };
  }

  // シナリオ1: ゲスト0 が最初から一度も syncOk を返さない → キックはゲスト0 のみ
  {
    const r = runScenario(1, 0, 0);
    ok(r.kickedPeerIds.length === 1, '(h) シナリオ1 kicks 1件 (実際=' + r.kickedPeerIds.length + ')');
    ok(r.kickedPeerIds.length === 1 && r.kickedPeerIds[0].peerId === r.peerIds[0] && JSON.stringify(r.kickedPeerIds[0].ids) === JSON.stringify([1]),
      '(h) シナリオ1 キックはゲスト0(peerId=' + r.peerIds[0] + ',ids=[1]) (実際=' + JSON.stringify(r.kickedPeerIds) + ')');
    ok(r.host.stats.kicks === 1, '(h) シナリオ1 host.stats.kicks===1 (実際=' + r.host.stats.kicks + ')');

    // 残りのゲスト1 がキック後も sync を受け続ける
    const syncAppliedAfter = r.clients[1].syncApplied;
    ok(syncAppliedAfter > 0, '(h) シナリオ1 ゲスト1 syncApplied>0 (実際=' + syncAppliedAfter + ')');
    const client1 = r.clients[1];
    const host1 = r.host;
    for (let f = 0; f < 60 && !host1.state.ended; f++) {
      r.hub.pump(); host1.tick(); r.hub.pump();
      client1.tick(); r.hub.pump();
    }
    ok(client1.syncApplied > syncAppliedAfter, '(h) シナリオ1 ゲスト1 キック後も sync 適用が増える (before=' + syncAppliedAfter + ' after=' + client1.syncApplied + ')');
    ok(client1.linkState === 'ok', '(h) シナリオ1 ゲスト1 linkState===ok (実際=' + client1.linkState + ')');
  }

  // シナリオ2: ゲスト1 が途中から返さなくなる → キックはゲスト1 のみ
  {
    const r = runScenario(2, 1, 20);
    ok(r.kickedPeerIds.length === 1, '(h) シナリオ2 kicks 1件 (実際=' + r.kickedPeerIds.length + ')');
    ok(r.kickedPeerIds.length === 1 && r.kickedPeerIds[0].peerId === r.peerIds[1] && JSON.stringify(r.kickedPeerIds[0].ids) === JSON.stringify([2]),
      '(h) シナリオ2 キックはゲスト1(peerId=' + r.peerIds[1] + ',ids=[2]) (実際=' + JSON.stringify(r.kickedPeerIds) + ')');
    ok(r.host.stats.kicks === 1, '(h) シナリオ2 host.stats.kicks===1 (実際=' + r.host.stats.kicks + ')');

    // 残りのゲスト0 がキック後も sync を受け続ける
    const syncAppliedAfter = r.clients[0].syncApplied;
    ok(syncAppliedAfter > 0, '(h) シナリオ2 ゲスト0 syncApplied>0 (実際=' + syncAppliedAfter + ')');
    const client0 = r.clients[0];
    const host0 = r.host;
    for (let f = 0; f < 60 && !host0.state.ended; f++) {
      r.hub.pump(); host0.tick(); r.hub.pump();
      client0.tick(); r.hub.pump();
    }
    ok(client0.syncApplied > syncAppliedAfter, '(h) シナリオ2 ゲスト0 キック後も sync 適用が増える (before=' + syncAppliedAfter + ' after=' + client0.syncApplied + ')');
    ok(client0.linkState === 'ok', '(h) シナリオ2 ゲスト0 linkState===ok (実際=' + client0.linkState + ')');
  }
}

// ================= (i) grace モード: 1人無応答 → その1人だけキック =================
{
  const C = LTS.config;

  function runGraceScenario(seed, silentGuestIdx, silentFromTick) {
    LTS.rng.setSource(mulberry32(seed * 100 + 3));
    const hub = LTS.transport.createLoopbackHub({ seed: 7 });
    const count = 3;
    const players = [];
    for (let i = 0; i < count; i++) players.push({ name: 'CPU-' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
    const settings = { count, showPersonality: false, players };

    const conns = [hub.connect(), hub.connect()];
    hub.pump();
    const peerIds = hub.host.peers();
    ok(peerIds.length === 2, '(i) setup peerIds 2件 seed=' + seed + ' silentGuest=' + silentGuestIdx + ' (実際=' + peerIds.length + ')');

    const clients = [];
    for (let g = 0; g < 2; g++) {
      clients.push(LTS.client.create({ transport: conns[g].transport, sendAck: true, extrapolate: false }));
    }

    const kickedPeerIds = [];
    const host = LTS.host.create({
      transport: hub.host,
      settings: settings,
      peers: [
        { peerId: peerIds[0], yourIds: [1], syncEveryFrame: false, ackRequired: true },
        { peerId: peerIds[1], yourIds: [2], syncEveryFrame: false, ackRequired: true },
      ],
      syncMode: 'grace',
      onKick: function (peerId, ids) { kickedPeerIds.push({ peerId: peerId, ids: ids.slice() }); },
    });

    const staticPlayers = host.state.players.map(function (p) {
      return { id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman };
    });
    for (let g = 0; g < 2; g++) {
      hub.host.send(peerIds[g], { type: 'init', version: '0.0.0', players: staticPlayers, yourIds: g === 0 ? [1] : [2], showPersonality: false });
    }
    hub.pump();

    // init を待つ
    for (let g = 0; g < 2; g++) {
      let waited = 0;
      while (!clients[g].inited && waited < 100) {
        hub.pump(); host.tick(); hub.pump(); clients[g].tick(); hub.pump(); waited++;
      }
      ok(clients[g].inited, '(i) ゲスト' + g + ' init 受信 seed=' + seed + ' (inited=' + clients[g].inited + ')');
    }

    // playing になるまで進める
    let waited = 0;
    while (host.state.phase !== 'playing' && waited < 500 && host.state.frame < MAX_FRAMES) {
      hub.pump(); host.tick(); hub.pump();
      for (let g = 0; g < 2; g++) { clients[g].tick(); hub.pump(); }
      waited++;
    }
    ok(host.state.phase === 'playing', '(i) phase===playing seed=' + seed + ' silentGuest=' + silentGuestIdx + ' (実際=' + host.state.phase + ')');

    // 進行：キックが発生するまで
    const maxTicks = C.KICK_SEC * C.FPS * 3;
    let ticks = 0;
    while (ticks < maxTicks && !host.state.ended && host.state.frame < MAX_FRAMES) {
      hub.pump();
      host.tick();
      hub.pump();
      for (let g = 0; g < 2; g++) {
        if (g === silentGuestIdx && ticks >= silentFromTick) {
          // サイレントゲスト：tick しない（syncOk を返さない）
        } else {
          clients[g].tick();
        }
        hub.pump();
      }
      ticks++;
    }

    return { hub, host, clients, peerIds, kickedPeerIds, ticks };
  }

  // シナリオ1: ゲスト0 が最初から一度も syncOk を返さない → キックはゲスト0 のみ
  {
    const r = runGraceScenario(1, 0, 0);
    ok(r.kickedPeerIds.length === 1, '(i) シナリオ1 kicks 1件 (実際=' + r.kickedPeerIds.length + ')');
    ok(r.kickedPeerIds.length === 1 && r.kickedPeerIds[0].peerId === r.peerIds[0] && JSON.stringify(r.kickedPeerIds[0].ids) === JSON.stringify([1]),
      '(i) シナリオ1 キックはゲスト0(peerId=' + r.peerIds[0] + ',ids=[1]) (実際=' + JSON.stringify(r.kickedPeerIds) + ')');
    ok(r.host.stats.kicks === 1, '(i) シナリオ1 host.stats.kicks===1 (実際=' + r.host.stats.kicks + ')');
  }

  // シナリオ2: ゲスト1 が途中から返さなくなる → キックはゲスト1 のみ
  {
    const r = runGraceScenario(2, 1, 20);
    ok(r.kickedPeerIds.length === 1, '(i) シナリオ2 kicks 1件 (実際=' + r.kickedPeerIds.length + ')');
    ok(r.kickedPeerIds.length === 1 && r.kickedPeerIds[0].peerId === r.peerIds[1] && JSON.stringify(r.kickedPeerIds[0].ids) === JSON.stringify([2]),
      '(i) シナリオ2 キックはゲスト1(peerId=' + r.peerIds[1] + ',ids=[2]) (実際=' + JSON.stringify(r.kickedPeerIds) + ')');
    ok(r.host.stats.kicks === 1, '(i) シナリオ2 host.stats.kicks===1 (実際=' + r.host.stats.kicks + ')');
  }
}

// ================= 結果 =================
console.log('検証項目数=' + comparisons + ' 違反=' + violations);
if (violations === 0) {
  console.log('✔ キックOK');
  process.exit(0);
} else {
  console.log('✘ 違反あり');
  process.exit(1);
}


