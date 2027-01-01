// tools/check-client-net.js — 使い方: node tools/check-client-net.js
// 段階5-3: client.aborted / client.pings の公開と、validate の netutil 不在フォールバック廃止を検証
'use strict';
const netsim = require('./netsim');
netsim.loadLTS();
const { mulberry32 } = netsim;

const MAX_FRAMES = 30 * 60 * 10;
let violations = 0;
let checks = 0;
function check(cond, msg) {
  checks++;
  if (!cond) {
    if (violations < 20) {
      console.log('✘ ' + msg);
    }
    violations++;
  }
}
var ok = check;
function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

// ---- 共通セットアップ（1ピア・クライアント＋ホスト）----
// host.create が自動で init を送信するため、作成後は hub.pump() だけで init を届ける。
function createEnv(seed) {
  LTS.rng.setSource(mulberry32(seed));
  var players = [
    { name: 'CPU-1', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ];
  var settings = { count: 2, showPersonality: false, players: players };
  var hub = LTS.transport.createLoopbackHub();
  var conn = hub.connect();
  var client = LTS.client.create({
    transport: conn.transport,
    sendAck: true,
    extrapolate: false,
    onEvent: function (ev, frame) {
      /* スキップ */
    }
  });
  client.yourIds = [0];
  // 偽時計はオブジェクトでラップし、host.now クロージャからも参照・更新できるようにする（単値コピーだと host.now が常に0を返しレートリミッタが誤作動する）。
  var fakeNow = { v: 0 };
  var host = LTS.host.create({
    transport: hub.host,
    settings: settings,
    peers: [{
      peerId: conn.peerId,
      yourIds: [0],
      syncEveryFrame: false,
      ackRequired: true,
      remoteControl: false
    }],
    now: function () {
      return fakeNow.v;
    }
  });
  hub.pump();  // init を届ける
  return { hub: hub, conn: conn, client: client, host: host, state: host.state, fakeNow: fakeNow };
}

// 1frame 進行：hub.pump(); host.tick(); 偽時計+=33; hub.pump(); client.tick(); hub.pump();
function frameStep(env) {
  env.hub.pump();
  env.host.tick();
  env.fakeNow.v = env.fakeNow.v + 33;
  env.hub.pump();
  env.client.tick();
  env.hub.pump();
}

function staticPlayersOf(state) {
  return state.players.map(function (p) {
    return { id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman };
  });
}

// 手組み sync を作成（host.state の現在値から players を作成）
function makeHandSync(env) {
  var acks = env.client.ackLens();
  var st = env.state;
  return {
    type: 'sync',
    cycle: st.cycle,
    frame: st.frame,
    playFrame: st.playFrame,
    countFrame: st.countFrame,
    phase: st.phase,
    ended: st.ended,
    winnerId: st.winner ? st.winner.id : null,
    full: false,
    players: LTS.snapshot.makePlayers(st, acks),
    events: []
  };
}

// ---- (A) aborted ----
{
  var aChecks = 0;
  function aCheck(cond, msg) {
    check(cond, msg);
    aChecks++;
  }

  // (A-1) 通常試合 count=2, seed=1..3 を ended まで進める: 全 frame で aborted===false、終了後も false
  for (var seed = 1; seed <= 3; seed++) {
    var env1 = createEnv(seed);
    var ended = false;
    while (!env1.state.ended && env1.state.frame < MAX_FRAMES) {
      frameStep(env1);
      aCheck(env1.client.aborted === false, '(A-1) 通常試合中 aborted===false seed=' + seed + ' frame=' + env1.state.frame);
    }
    ended = env1.state.ended;
    aCheck(ended === true, '(A-1) 試合が ended になった seed=' + seed + ' frame=' + env1.state.frame);
    // 終了後さらに数フレーム進めて aborted が false のままか確認
    for (var ti = 0; ti < 5 && ended; ti++) {
      frameStep(env1);
      aCheck(env1.client.aborted === false, '(A-1) 終了後 aborted===false seed=' + seed + ' ti=' + ti);
    }
    aCheck(env1.client.aborted === false, '(A-1) 終了後最終 aborted===false seed=' + seed);
    aCheck(env1.client.view.ended === ended, '(A-1) view.ended 一致 seed=' + seed);
  }

  // (A-2) 中断試合 count=2, seed=1: playFrame>30 で kickPlayer(host.state, 1) → ended まで進め、
  //       client.aborted===true, client.view.ended===true, host.state.aborted===true
  {
    var env2 = createEnv(1);
    var kicked = false;
    while (!env2.state.ended && env2.state.frame < MAX_FRAMES) {
      if (!kicked && env2.state.playFrame > 30) {
        LTS.game.kickPlayer(env2.state, 1);
        kicked = true;
      }
      frameStep(env2);
      if (env2.client.aborted === true && !env2.state.ended) {
        aCheck(false, '(A-2) 終了前なのに aborted===true frame=' + env2.state.frame);
      }
    }
    var reachedEnded = env2.state.ended;
    aCheck(reachedEnded === true, '(A-2) 試合が ended になった (kicked=' + kicked + ' frame=' + env2.state.frame + ')');
    if (reachedEnded) {
      aCheck(env2.client.aborted === true, '(A-2) client.aborted===true');
      aCheck(env2.client.view.ended === true, '(A-2) client.view.ended===true');
      aCheck(env2.host.state.aborted === true, '(A-2) host.state.aborted===true');
    }
  }

  // (A-3) 継続: count=3 で1人 kick（kickPlayer(host.state,1)）しても ended にならない間は aborted===false
  {
    var players3 = [
      { name: 'CPU-1', colorIdx: 0, control: 'arrows', isHuman: false },
      { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false },
      { name: 'CPU-3', colorIdx: 2, control: 'arrows', isHuman: false }
    ];
    var settings3 = { count: 3, showPersonality: false, players: players3 };
    LTS.rng.setSource(mulberry32(7));
    var hub3 = LTS.transport.createLoopbackHub();
    var conn3 = hub3.connect();
    var client3 = LTS.client.create({
      transport: conn3.transport,
      sendAck: true,
      extrapolate: false,
      onEvent: function (ev, frame) { /* スキップ */ }
    });
    client3.yourIds = [0];
    var fakeNow3 = { v: 0 };
    var host3 = LTS.host.create({
      transport: hub3.host,
      settings: settings3,
      peers: [{ peerId: conn3.peerId, yourIds: [0], syncEveryFrame: false, ackRequired: true, remoteControl: false }],
      now: function () { return fakeNow3.v; }
    });
    hub3.pump();
    var state3 = host3.state;
    var kicked3 = false;
    var afterKickChecks = 0;
    while (!state3.ended && state3.frame < MAX_FRAMES) {
      if (!kicked3 && state3.playFrame > 20) {
        LTS.game.kickPlayer(state3, 1);
        kicked3 = true;
      }
      hub3.pump();
      host3.tick();
      fakeNow3.v = fakeNow3.v + 33;
      hub3.pump();
      client3.tick();
      hub3.pump();
      if (kicked3) afterKickChecks++;
      aCheck(client3.aborted === false, '(A-3) 3人試合 キック後 ended前 aborted===false frame=' + state3.frame);
    }
    // kick が実際に行われたことのガード（ended は残りプレイヤーの自然脱落で起こりうるためended自体は判定しない）
    aCheck(kicked3 === true, '(A-3) kickPlayer が呼ばれたこと');
    aCheck(afterKickChecks >= 1, '(A-3) キック後 frame 検査 >=1 (count=' + afterKickChecks + ')');
  }

  // (A-4) init リセット: aborted が true になった client に新しい init を送ると aborted===false
  {
    var env4 = createEnv(1);
    // kick して中断状態にする
    while (!env4.state.ended && env4.state.frame < MAX_FRAMES) {
      if (env4.state.playFrame > 30) {
        LTS.game.kickPlayer(env4.state, 1);
      }
      frameStep(env4);
    }
    aCheck(env4.state.ended === true, '(A-4) 中断状態を作成 ended=' + env4.state.ended);
    if (env4.state.ended) {
      aCheck(env4.client.aborted === true, '(A-4) init前 client.aborted===true');
      // 新しい init を送信
      env4.hub.host.send(env4.conn.peerId, {
        type: 'init',
        version: '1.0.0',
        players: staticPlayersOf(env4.state),
        yourIds: [0],
        showPersonality: false
      });
      env4.hub.pump();
      aCheck(env4.client.inited === true, '(A-4) init 再受信 inited===true');
      aCheck(env4.client.aborted === false, '(A-4) init 後 client.aborted===false');
      aCheck(env4.client.pings.length === 0, '(A-4) init 後 client.pings 空');
    }
  }

  ok(aChecks > 0, '(A) aborted グループで check が呼ばれた (count=' + aChecks + ')');
}

// ---- (B) pings ----
{
  var bChecks = 0;
  function bCheck(cond, msg) {
    check(cond, msg);
    bChecks++;
  }

  var envB = createEnv(2);
  // 初期は []
  bCheck(envB.client.pings.length === 0, '(B) 初期 pings 空 (length=' + envB.client.pings.length + ')');
  bCheck(deepEqual(envB.client.pings, []), '(B) 初期 pings deepEqual []');

  // init 後も [] （createEnv で init 送信済みのため再度確認）
  bCheck(deepEqual(envB.client.pings, []), '(B) init 後 pings 空');

  // 試合中のあるタイミングで手組み sync（pings:[10,-1,-2]）を送る
  var advanced = false;
  while (!envB.state.ended && envB.state.frame < MAX_FRAMES && !advanced) {
    frameStep(envB);
    // playing に入って十分進んだタイミングで手組み sync を送る
    if (envB.state.phase === 'playing' && envB.state.playFrame > 10) {
      var syncMsg = makeHandSync(envB);
      syncMsg.pings = [10, -1, -2];
      // frame は client.view.frame 以上（lastSyncFrame との比較で無視されない）
      if (syncMsg.frame < envB.client.view.frame) {
        syncMsg.frame = envB.client.view.frame;
      }
      var origPings = syncMsg.pings;
      envB.hub.host.send(envB.conn.peerId, syncMsg);
      envB.hub.pump();
      envB.client.tick();
      envB.hub.pump();
      bCheck(deepEqual(envB.client.pings, [10, -1, -2]), '(B) pings=[10,-1,-2] 反映 (pings=' + JSON.stringify(envB.client.pings) + ')');
      // 送信元配列の書き換えが client.pings に影響しない（参照共有なし）
      origPings.push(999);
      bCheck(deepEqual(envB.client.pings, [10, -1, -2]), '(B) 送信元 push 後も pings 不変 (参照共有なし)');
      advanced = true;
    }
  }
  bCheck(advanced === true, '(B) 手組み sync 送信タイミングに到達');

  // その後 pings の無い sync を送っても client.pings は [10,-1,-2] のまま（保持）
  {
    var syncNoPings = makeHandSync(envB);
    // pings を付けない（undefined）
    envB.hub.host.send(envB.conn.peerId, syncNoPings);
    envB.hub.pump();
    envB.client.tick();
    envB.hub.pump();
    bCheck(deepEqual(envB.client.pings, [10, -1, -2]), '(B) pings無し sync 後も保持 (pings=' + JSON.stringify(envB.client.pings) + ')');
  }

  // 新しい pings:[5] の sync → [5] に置き換わる
  {
    var syncPings5 = makeHandSync(envB);
    syncPings5.pings = [5];
    envB.hub.host.send(envB.conn.peerId, syncPings5);
    envB.hub.pump();
    envB.client.tick();
    envB.hub.pump();
    bCheck(deepEqual(envB.client.pings, [5]), '(B) pings:[5] に置き換え (pings=' + JSON.stringify(envB.client.pings) + ')');
  }

  // 不正 pings（['a']、7要素、[1.5]）の sync → rejectedMsgs が +1 ずつ増え、pings は変わらない
  var invalidPingsList = [
    ['a'],
    [1, 2, 3, 4, 5, 6, 7],
    [1.5]
  ];
  for (var i = 0; i < invalidPingsList.length; i++) {
    var bad = makeHandSync(envB);
    bad.pings = invalidPingsList[i];
    var rejectedBeforeEach = envB.client.rejectedMsgs;
    envB.hub.host.send(envB.conn.peerId, bad);
    envB.hub.pump();
    envB.client.tick();
    envB.hub.pump();
    bCheck(envB.client.rejectedMsgs === rejectedBeforeEach + 1, '(B) 不正 pings ' + JSON.stringify(invalidPingsList[i]) + ' で rejectedMsgs +1 (rejected=' + envB.client.rejectedMsgs + ')');
    bCheck(deepEqual(envB.client.pings, [5]), '(B) 不正 pings 後も pings 変わらず (pings=' + JSON.stringify(envB.client.pings) + ')');
  }

  // init を送ると client.pings が [] に戻る
  {
    envB.hub.host.send(envB.conn.peerId, {
      type: 'init',
      version: '1.0.0',
      players: staticPlayersOf(envB.state),
      yourIds: [0],
      showPersonality: false
    });
    envB.hub.pump();
    bCheck(deepEqual(envB.client.pings, []), '(B) init 後 pings 空に戻る (pings=' + JSON.stringify(envB.client.pings) + ')');
    bCheck(envB.client.aborted === false, '(B) init 後 aborted=false');
  }

  ok(bChecks > 0, '(B) pings グループで check が呼ばれた (count=' + bChecks + ')');
}

// ---- (C) 旧実装で落ちること（client.aborted / client.pings を参照）----
{
  var cChecks = 0;
  function cCheck(cond, msg) {
    check(cond, msg);
    cChecks++;
  }
  var envC = createEnv(3);
  cCheck(typeof envC.client.aborted === 'boolean', '(C) client.aborted は boolean (旧実装は undefined)');
  cCheck(Array.isArray(envC.client.pings), '(C) client.pings は配列 (旧実装は undefined)');
  // (A)(B) で client.aborted / client.pings を参照するチェックが旧実装で失敗すること
  cCheck(envC.client.aborted === false, '(C) client.aborted === false は旧実装で false (undefined !== false)');
  cCheck(deepEqual(envC.client.pings, []), '(C) client.pings deepEqual [] は旧実装で失敗 (undefined)');
  ok(cChecks > 0, '(C) 旧実装互換グループで check が呼ばれた (count=' + cChecks + ')');
}

// ---- (D) 壁時計（偽時計 now を ClientOptions に注入）----
{
  function makeDStaticPlayers() {
    LTS.rng.setSource(mulberry32(900));
    var st = LTS.game.createGame({ count: 2, showPersonality: false, players: [
      { name: 'CPU-1', colorIdx: 0, control: 'arrows', isHuman: false },
      { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
    ]});
    return staticPlayersOf(st);
  }
  function makeDClient(clk, onLinkChange, onHostLost, onKickedMatchEnd) {
    var hub = LTS.transport.createLoopbackHub();
    var conn = hub.connect();
    var client = LTS.client.create({
      transport: conn.transport,
      sendAck: false,
      extrapolate: false,
      now: function () { return clk.v; },
      onLinkChange: onLinkChange,
      onHostLost: onHostLost,
      onKickedMatchEnd: onKickedMatchEnd
    });
    client.yourIds = [0];
    hub.host.send(conn.peerId, {
      type: 'init',
      version: '1.0.0',
      players: makeDStaticPlayers(),
      yourIds: [0],
      showPersonality: false
    });
    hub.pump();
    return { hub: hub, conn: conn, client: client };
  }

  // ==== (D-1) tick 数に依存しないこと ====
  {
    var d1Checks = 0;
    function d1Check(cond, msg) { check(cond, msg); d1Checks++; }
    var clk1 = { v: 0 };
    var linkHistory1 = [];
    var hostLostCount1 = 0;
    var kickedMatchEndCount1 = 0;
    var envD1 = makeDClient(clk1,
      function (s) { linkHistory1.push(s); },
      function () { hostLostCount1++; },
      function () { kickedMatchEndCount1++; });
    var c1 = envD1.client;

    clk1.v = 999;
    c1.tick();
    envD1.hub.pump();
    d1Check(c1.linkState === 'ok', '(D-1) clk=999 → ok');

    clk1.v = 1000;
    c1.tick();
    envD1.hub.pump();
    d1Check(c1.linkState === 'lost', '(D-1) clk=1000 → lost');

    clk1.v = 1999;
    c1.tick();
    envD1.hub.pump();
    d1Check(c1.linkState === 'lost', '(D-1) clk=1999 → lost');

    clk1.v = 2000;
    c1.tick();
    envD1.hub.pump();
    d1Check(c1.linkState === 'kicked', '(D-1) clk=2000 → kicked');

    clk1.v = 4999;
    c1.tick();
    envD1.hub.pump();
    d1Check(c1.linkState === 'kicked', '(D-1) clk=4999 → kicked');
    d1Check(hostLostCount1 === 0, '(D-1) clk=4999 → onHostLost=0');

    clk1.v = 5000;
    c1.tick();
    envD1.hub.pump();
    d1Check(c1.linkState === 'hostDead', '(D-1) clk=5000 → hostDead');
    d1Check(hostLostCount1 === 1, '(D-1) clk=5000 → onHostLost=1');

    clk1.v = 6000;
    c1.tick();
    envD1.hub.pump();
    d1Check(c1.linkState === 'hostDead', '(D-1) clk=6000 → hostDead');
    d1Check(hostLostCount1 === 1, '(D-1) clk=6000 → onHostLost=1');

    d1Check(deepEqual(linkHistory1, ['lost', 'kicked', 'hostDead']), '(D-1) linkHistory 一致 (' + JSON.stringify(linkHistory1) + ')');

    ok(d1Checks > 0, '(D-1) チェック呼び出し数>0 (count=' + d1Checks + ')');
  }

  // ==== (D-2) 一度に飛ぶ場合 ====
  {
    var d2Checks = 0;
    function d2Check(cond, msg) { check(cond, msg); d2Checks++; }
    var clk2 = { v: 0 };
    var linkHistory2 = [];
    var hostLostCount2 = 0;
    var envD2 = makeDClient(clk2,
      function (s) { linkHistory2.push(s); },
      function () { hostLostCount2++; },
      function () {});
    var c2 = envD2.client;

    clk2.v = 6000;
    c2.tick();
    envD2.hub.pump();
    d2Check(c2.linkState === 'hostDead', '(D-2) clk=6000 → hostDead');
    d2Check(hostLostCount2 === 1, '(D-2) onHostLost=1');
    d2Check(deepEqual(linkHistory2, ['hostDead']), '(D-2) linkHistory = [hostDead] (' + JSON.stringify(linkHistory2) + ')');

    ok(d2Checks > 0, '(D-2) チェック呼び出し数>0 (count=' + d2Checks + ')');
  }

  // ==== (D-3) 復帰 ====
  {
    var d3Checks = 0;
    function d3Check(cond, msg) { check(cond, msg); d3Checks++; }
    var clk3 = { v: 0 };
    var linkHistory3 = [];
    var hostLostCount3 = 0;
    var envD3 = makeDClient(clk3,
      function (s) { linkHistory3.push(s); },
      function () { hostLostCount3++; },
      function () {});
    var c3 = envD3.client;
    var hub3 = envD3.hub;
    var conn3 = envD3.conn;

    clk3.v = 1000;
    c3.tick();
    hub3.pump();
    d3Check(c3.linkState === 'lost', '(D-3) clk=1000 → lost');

    hub3.host.send(conn3.peerId, { type: 'hold', cycle: 0 });
    hub3.pump();
    d3Check(c3.linkState === 'ok', '(D-3) hold 後 → ok');

    clk3.v = 1999;
    c3.tick();
    hub3.pump();
    d3Check(c3.linkState === 'ok', '(D-3) clk=1999 → ok');

    clk3.v = 2000;
    c3.tick();
    hub3.pump();
    d3Check(c3.linkState === 'lost', '(D-3) clk=2000 → lost');

    ok(d3Checks > 0, '(D-3) チェック呼び出し数>0 (count=' + d3Checks + ')');
  }

  // ==== (D-4) keepAlive は hostDead タイマーだけをリセット ====
  {
    var d4Checks = 0;
    function d4Check(cond, msg) { check(cond, msg); d4Checks++; }
    var clk4 = { v: 0 };
    var linkHistory4 = [];
    var hostLostCount4 = 0;
    var envD4 = makeDClient(clk4,
      function (s) { linkHistory4.push(s); },
      function () { hostLostCount4++; },
      function () {});
    var c4 = envD4.client;
    var hub4 = envD4.hub;
    var conn4 = envD4.conn;

    clk4.v = 1000;
    c4.tick();
    hub4.pump();
    d4Check(c4.linkState === 'lost', '(D-4) clk=1000 → lost');

    hub4.host.send(conn4.peerId, { type: 'keepAlive', seq: 1 });
    hub4.pump();

    clk4.v = 2000;
    c4.tick();
    hub4.pump();
    d4Check(c4.linkState === 'kicked', '(D-4) clk=2000 → kicked');

    clk4.v = 5999;
    c4.tick();
    hub4.pump();
    d4Check(c4.linkState === 'kicked', '(D-4) clk=5999 → kicked');

    clk4.v = 6000;
    c4.tick();
    hub4.pump();
    d4Check(c4.linkState === 'hostDead', '(D-4) clk=6000 → hostDead');
    d4Check(hostLostCount4 === 1, '(D-4) onHostLost=1');

    ok(d4Checks > 0, '(D-4) チェック呼び出し数>0 (count=' + d4Checks + ')');
  }

  // ==== (D-5) ended 後は判定しない ====
  {
    var d5Checks = 0;
    function d5Check(cond, msg) { check(cond, msg); d5Checks++; }
    var clk5 = { v: 0 };
    var linkHistory5 = [];
    var hostLostCount5 = 0;
    var envD5 = makeDClient(clk5,
      function (s) { linkHistory5.push(s); },
      function () { hostLostCount5++; },
      function () {});
    var c5 = envD5.client;
    var hub5 = envD5.hub;
    var conn5 = envD5.conn;

    LTS.rng.setSource(mulberry32(901));
    var st5 = LTS.game.createGame({ count: 2, showPersonality: false, players: [
      { name: 'CPU-1', colorIdx: 0, control: 'arrows', isHuman: false },
      { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
    ]});
    var endedSync = {
      type: 'sync',
      cycle: st5.cycle,
      frame: st5.frame + 1000,
      playFrame: st5.playFrame,
      countFrame: st5.countFrame,
      phase: 'ended',
      ended: true,
      winnerId: null,
      full: true,
      players: LTS.snapshot.makePlayers(st5, c5.ackLens()),
      events: []
    };
    hub5.host.send(conn5.peerId, endedSync);
    hub5.pump();
    c5.tick();
    hub5.pump();

    clk5.v = 100000;
    c5.tick();
    hub5.pump();
    d5Check(c5.linkState === 'ok', '(D-5) ended 後 clk=100000 → ok');
    d5Check(c5.view.ended === true, '(D-5) view.ended===true');

    ok(d5Checks > 0, '(D-5) チェック呼び出し数>0 (count=' + d5Checks + ')');
  }
// ==== (D-6) 既定（now 省略＝tick 由来）の等価性 ====
  {
    var d6Checks = 0;
    function d6Check(cond, msg) { check(cond, msg); d6Checks++; }
    var hub6 = LTS.transport.createLoopbackHub();
    var conn6 = hub6.connect();
    var linkHistory6 = [];
    var hostLostCount6 = 0;
    var c6 = LTS.client.create({
      transport: conn6.transport,
      sendAck: false,
      extrapolate: false,
      onLinkChange: function (s) { linkHistory6.push(s); },
      onHostLost: function () { hostLostCount6++; },
      onKickedMatchEnd: function () {}
    });
    c6.yourIds = [0];
    LTS.rng.setSource(mulberry32(902));
    var st6 = LTS.game.createGame({ count: 2, showPersonality: false, players: [
      { name: 'CPU-1', colorIdx: 0, control: 'arrows', isHuman: false },
      { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
    ]});
    hub6.host.send(conn6.peerId, {
      type: 'init',
      version: '1.0.0',
      players: staticPlayersOf(st6),
      yourIds: [0],
      showPersonality: false
    });
    hub6.pump();

    for (var i = 0; i < 29; i++) { c6.tick(); hub6.pump(); }
    d6Check(c6.linkState === 'ok', '(D-6) 29tick → ok');

    c6.tick(); hub6.pump();
    d6Check(c6.linkState === 'lost', '(D-6) 30tick → lost');

    for (var i = 31; i <= 59; i++) { c6.tick(); hub6.pump(); }
    d6Check(c6.linkState === 'lost', '(D-6) 59tick → lost');

    c6.tick(); hub6.pump();
    d6Check(c6.linkState === 'kicked', '(D-6) 60tick → kicked');

    for (var i = 61; i <= 149; i++) { c6.tick(); hub6.pump(); }
    d6Check(c6.linkState === 'kicked', '(D-6) 149tick → kicked');

    c6.tick(); hub6.pump();
    d6Check(c6.linkState === 'hostDead', '(D-6) 150tick → hostDead');
    d6Check(hostLostCount6 === 1, '(D-6) onHostLost=1');

    ok(d6Checks > 0, '(D-6) チェック呼び出し数>0 (count=' + d6Checks + ')');
  }

  // ==== (D-7) kicked ラッチ後の安定 ====
  {
    var d7Checks = 0;
    function d7Check(cond, msg) { check(cond, msg); d7Checks++; }
    var clk7 = { v: 0 };
    var linkHistory7 = [];
    var hostLostCount7 = 0;
    var kickedMatchEndCount7 = 0;
    var envD7 = makeDClient(clk7,
      function (s) { linkHistory7.push(s); },
      function () { hostLostCount7++; },
      function () { kickedMatchEndCount7++; });
    var c7 = envD7.client;
    var hub7 = envD7.hub;
    var conn7 = envD7.conn;

    clk7.v = 2000;
    c7.tick();
    hub7.pump();
    d7Check(c7.linkState === 'kicked', '(D-7) clk=2000 → kicked');

    clk7.v = 4999;
    c7.tick();
    hub7.pump();
    d7Check(c7.linkState === 'kicked', '(D-7) clk=4999 → kicked');

    LTS.rng.setSource(mulberry32(903));
    var st7 = LTS.game.createGame({ count: 2, showPersonality: false, players: [
      { name: 'CPU-1', colorIdx: 0, control: 'arrows', isHuman: false },
      { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
    ]});
    var endedSync7 = {
      type: 'sync',
      cycle: st7.cycle,
      frame: st7.frame + 1000,
      playFrame: st7.playFrame,
      countFrame: st7.countFrame,
      phase: 'ended',
      ended: true,
      winnerId: null,
      full: true,
      players: LTS.snapshot.makePlayers(st7, c7.ackLens()),
      events: []
    };
    hub7.host.send(conn7.peerId, endedSync7);
    hub7.pump();
    c7.tick();
    hub7.pump();

    d7Check(c7.linkState === 'kicked', '(D-7) ended sync 後 linkState=kicked');
    d7Check(c7.view.ended === true, '(D-7) view.ended===true');
    d7Check(kickedMatchEndCount7 === 1, '(D-7) onKickedMatchEnd=1');

    ok(d7Checks > 0, '(D-7) チェック呼び出し数>0 (count=' + d7Checks + ')');
  }
}

// ---- (E) ロビーメッセージ（startNotice / roster） ----
{
  var eChecks = 0;
  function eCheck(cond, msg) { check(cond, msg); eChecks++; }

  function makeLobbyClient(onLobbyMsg) {
    var hub = LTS.transport.createLoopbackHub();
    var conn = hub.connect();
    var client = LTS.client.create({
      transport: conn.transport,
      sendAck: false,
      extrapolate: false,
      onLobbyMessage: onLobbyMsg
    });
    client.yourIds = [0];
    return { hub: hub, conn: conn, client: client };
  }

  function lobbyStaticPlayers() {
    return [{ id: 0, name: 'CPU-1', colorIdx: 0, color: '#FF0055', isHuman: false }];
  }

  {
    var received = null;
    var env = makeLobbyClient(function (msg) {
      if (msg.type === 'roster') received = msg.names;
    });
    env.hub.host.send(env.conn.peerId, { type: 'roster', names: ['Alice', 'Bob'] });
    env.hub.pump();
    eCheck(received !== null && received[0] === 'Alice' && received[1] === 'Bob', '(E-1) roster names 一致 (実際=' + JSON.stringify(received) + ')');
    eCheck(env.client.inited === false, '(E-1) inited===false (実際=' + env.client.inited + ')');
    eCheck(env.client.rejectedMsgs === 0, '(E-1) rejectedMsgs===0 (実際=' + env.client.rejectedMsgs + ')');
  }

  {
    var receivedSec = null;
    var env = makeLobbyClient(function (msg) {
      if (msg.type === 'startNotice') receivedSec = msg.sec;
    });
    env.hub.host.send(env.conn.peerId, { type: 'startNotice', sec: 10 });
    env.hub.pump();
    eCheck(receivedSec === 10, '(E-2) startNotice sec 一致 (実際=' + receivedSec + ')');
    eCheck(env.client.inited === false, '(E-2) inited===false (実際=' + env.client.inited + ')');
    eCheck(env.client.rejectedMsgs === 0, '(E-2) rejectedMsgs===0 (実際=' + env.client.rejectedMsgs + ')');
  }

  {
    var received = null;
    var env = makeLobbyClient(function (msg) {
      if (msg.type === 'roster') received = msg.names;
    });
    env.hub.host.send(env.conn.peerId, {
      type: 'init', version: '1.0.0',
      players: lobbyStaticPlayers(),
      yourIds: [0], showPersonality: false
    });
    env.hub.pump();
    eCheck(env.client.inited === true, '(E-3) init 後 inited===true');
    received = null;
    env.hub.host.send(env.conn.peerId, { type: 'roster', names: ['Guest1'] });
    env.hub.pump();
    eCheck(received !== null && received[0] === 'Guest1', '(E-3) init 後 roster 届く (実際=' + JSON.stringify(received) + ')');
  }

  {
    var cbCalled = 0;
    var env = makeLobbyClient(function (msg) {
      cbCalled++;
      throw new Error('cb error');
    });
    env.hub.host.send(env.conn.peerId, { type: 'roster', names: ['a'] });
    env.hub.pump();
    eCheck(cbCalled === 1, '(E-5) コールバック呼ばれた (count=' + cbCalled + ')');
    eCheck(env.client.rejectedMsgs === 0, '(E-5) rejectedMsgs===0 (実際=' + env.client.rejectedMsgs + ')');
    env.hub.host.send(env.conn.peerId, {
      type: 'init', version: '1.0.0',
      players: lobbyStaticPlayers(),
      yourIds: [0], showPersonality: false
    });
    env.hub.pump();
    eCheck(env.client.inited === true, '(E-5) 例外後 init inited===true');
    eCheck(env.client.rejectedMsgs === 0, '(E-5) 例外後 rejectedMsgs===0 (実際=' + env.client.rejectedMsgs + ')');
  }

  {
    var hub = LTS.transport.createLoopbackHub();
    var conn = hub.connect();
    var client = LTS.client.create({
      transport: conn.transport,
      sendAck: false,
      extrapolate: false
    });
    client.yourIds = [0];
    hub.host.send(conn.peerId, { type: 'roster', names: ['a'] });
    hub.pump();
    hub.host.send(conn.peerId, { type: 'startNotice', sec: 5 });
    hub.pump();
    eCheck(client.rejectedMsgs === 0, '(E-6) onLobbyMessage未指定 rejectedMsgs===0 (実際=' + client.rejectedMsgs + ')');
    eCheck(client.inited === false, '(E-6) inited===false (実際=' + client.inited + ')');
  }

  {
    var received = null;
    var env = makeLobbyClient(function (msg) {
      if (msg.type === 'roster') received = msg.names;
    });
    env.client.linkState = 'hostDead';
    env.hub.host.send(env.conn.peerId, { type: 'roster', names: ['a'] });
    env.hub.pump();
    eCheck(received === null, '(E-7) hostDead 後 roster 届かない (実際=' + JSON.stringify(received) + ')');
    eCheck(env.client.rejectedMsgs === 0, '(E-7) rejectedMsgs===0 (実際=' + env.client.rejectedMsgs + ')');
  }

  {
    var env = makeLobbyClient(undefined);
    eCheck(env.client.initCount === 0, '(E-8) 初期 initCount===0 (実際=' + env.client.initCount + ')');
    env.hub.host.send(env.conn.peerId, {
      type: 'init', version: '1.0.0',
      players: lobbyStaticPlayers(),
      yourIds: [0], showPersonality: false
    });
    env.hub.pump();
    eCheck(env.client.initCount === 1, '(E-8) 1回目 init 後 initCount===1 (実際=' + env.client.initCount + ')');
    env.hub.host.send(env.conn.peerId, { type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [], events: [] });
    env.hub.pump();
    env.hub.host.send(env.conn.peerId, { type: 'hold', cycle: 1 });
    env.hub.pump();
    env.hub.host.send(env.conn.peerId, { type: 'keepAlive', seq: 1 });
    env.hub.pump();
    eCheck(env.client.initCount === 1, '(E-8) sync/hold/keepAlive 後 initCount 変わらず (実際=' + env.client.initCount + ')');
    env.hub.host.send(env.conn.peerId, { type: 'init', version: 'bad', players: [], yourIds: [0], showPersonality: false });
    env.hub.pump();
    eCheck(env.client.initCount === 1, '(E-8) 不正 init 後 initCount 変わらず (実際=' + env.client.initCount + ')');
    eCheck(env.client.rejectedMsgs === 1, '(E-8) 不正 init rejectedMsgs===1 (実際=' + env.client.rejectedMsgs + ')');
    env.hub.host.send(env.conn.peerId, {
      type: 'init', version: '1.0.0',
      players: lobbyStaticPlayers(),
      yourIds: [1], showPersonality: false
    });
    env.hub.pump();
    eCheck(env.client.initCount === 2, '(E-8) 2回目 init 後 initCount===2 (実際=' + env.client.initCount + ')');
  }

  {
    var clk = { v: 0 };
    var hubE9 = LTS.transport.createLoopbackHub();
    var connE9 = hubE9.connect();
    var clientE9 = LTS.client.create({
      transport: connE9.transport,
      sendAck: false,
      extrapolate: false,
      now: function () { return clk.v; },
      onLobbyMessage: function (msg) {}
    });
    clientE9.yourIds = [0];
    // (1) 1回目の init を送る
    hubE9.host.send(connE9.peerId, {
      type: 'init', version: '1.0.0',
      players: lobbyStaticPlayers(),
      yourIds: [0], showPersonality: false
    });
    hubE9.pump();
    eCheck(clientE9.inited === true, '(E-9) 1試合目 init 後 inited===true');

    // (2) clk.v = 2000 にして client.tick() を呼ぶ。linkState === 'kicked' になっていることを確認する
    clk.v = 2000;
    clientE9.tick();
    hubE9.pump();
    eCheck(clientE9.linkState === 'kicked', '(E-9) clk=2000 tick 後 linkState===kicked (実際=' + clientE9.linkState + ')');

    // (3) ended: true、aborted: true の sync を送る。view.ended === true、aborted === true を確認する
    var endedSync = {
      type: 'sync', cycle: 1, frame: 100, playFrame: 50, countFrame: 0,
      phase: 'ended', ended: true, winnerId: null,
      full: true, players: [], events: [], aborted: true
    };
    hubE9.host.send(connE9.peerId, endedSync);
    hubE9.pump();
    eCheck(clientE9.view.ended === true, '(E-9) view.ended===true');
    eCheck(clientE9.aborted === true, '(E-9) aborted===true');

    // (4) 2回目の init(yourIds=[1] など、1回目と違う値)を送る。すべて初期化されることを確認する
    hubE9.host.send(connE9.peerId, {
      type: 'init', version: '1.0.0',
      players: [{ id: 1, name: 'CPU-2', colorIdx: 1, color: '#0099FF', isHuman: false }],
      yourIds: [1], showPersonality: false
    });
    hubE9.pump();
    eCheck(clientE9.inited === true, '(E-9) 2試合目 inited===true');
    eCheck(clientE9.view.ended === false, '(E-9) view.ended===false (実際=' + clientE9.view.ended + ')');
    eCheck(clientE9.aborted === false, '(E-9) aborted===false (実際=' + clientE9.aborted + ')');
    eCheck(clientE9.linkState === 'ok', '(E-9) linkState===ok (実際=' + clientE9.linkState + ')');
    eCheck(clientE9.cycle === 0, '(E-9) cycle===0 (実際=' + clientE9.cycle + ')');
    eCheck(deepEqual(clientE9.yourIds, [1]), '(E-9) yourIds=[1] (実際=' + JSON.stringify(clientE9.yourIds) + ')');
  }

  ok(eChecks > 0, '(E) ロビーメッセージグループで check が呼ばれた (count=' + eChecks + ')');
}
// ---- (LW) lobbyWatch -----
{
  var lwChecks = 0;
  function lwCheck(cond, msg) { check(cond, msg); lwChecks++; }

  function makeLWClient(clk, lobbyWatch) {
    var hub = LTS.transport.createLoopbackHub();
    var conn = hub.connect();
    var client = LTS.client.create({
      transport: conn.transport,
      sendAck: false,
      extrapolate: false,
      now: function () { return clk.v; },
      onLinkChange: function () {},
      onHostLost: function () {},
      onKickedMatchEnd: function () {},
      lobbyWatch: lobbyWatch
    });
    client.yourIds = [0];
    return { hub: hub, conn: conn, client: client };
  }

  // ==== (LW-1) lobbyWatch 未指定：ended 後も 60 秒無音でも ok ====
  {
    var clk = { v: 250000 };
    var env = makeLWClient(clk, undefined);
    env.hub.host.send(env.conn.peerId, {
      type: 'init', version: '1.0.0',
      players: [{ id: 0, name: 'CPU-1', colorIdx: 0, color: '#FF0055', isHuman: false }],
      yourIds: [0], showPersonality: false
    });
    env.hub.pump();
    lwCheck(env.client.inited === true, '(LW-1) inited===true');

    var endedSync = {
      type: 'sync', cycle: 1, frame: 100, playFrame: 50, countFrame: 0,
      phase: 'ended', ended: true, winnerId: null,
      full: true, players: [], events: []
    };
    env.hub.host.send(env.conn.peerId, endedSync);
    env.hub.pump();
    env.client.tick();
    env.hub.pump();
    lwCheck(env.client.view.ended === true, '(LW-1) view.ended===true');

    clk.v = clk.v + 60000;
    env.client.tick();
    env.hub.pump();
    lwCheck(env.client.linkState === 'ok', '(LW-1) 60秒無音後 linkState=ok (実際=' + env.client.linkState + ')');
  }

  // ==== (LW-2) lobbyWatch:true：init 前、keepAlive ありなら120秒でもok、なしなら10秒でhostDead ====
  {
    // keepAlive あり
    {
      var clk = { v: 250000 };
      var env = makeLWClient(clk, true);
      lwCheck(env.client.inited === false, '(LW-2a) inited===false');

      var base = clk.v;
      for (var i = 0; i <= 120; i++) {
        clk.v = base + i * 1000;
        env.hub.host.send(env.conn.peerId, { type: 'keepAlive', seq: i });
        env.hub.pump();
        env.client.tick();
        env.hub.pump();
      }
      lwCheck(env.client.linkState === 'ok', '(LW-2a) keepAlive あり120秒後 linkState=ok (実際=' + env.client.linkState + ')');
    }

    // keepAlive なし
    {
      var clk = { v: 250000 };
      var env = makeLWClient(clk, true);
      lwCheck(env.client.inited === false, '(LW-2b) inited===false');

      clk.v = clk.v + 10000;
      env.client.tick();
      env.hub.pump();
      lwCheck(env.client.linkState === 'hostDead', '(LW-2b) keepAlive なし10秒後 linkState=hostDead (実際=' + env.client.linkState + ')');
    }
  }

  // ==== (LW-3) lobbyWatch:true：試合終了後、keepAlive ありならok、なしなら10秒でhostDead ====
  {
    // keepAlive あり
    {
      var clk = { v: 250000 };
      var env = makeLWClient(clk, true);
      env.hub.host.send(env.conn.peerId, {
        type: 'init', version: '1.0.0',
        players: [{ id: 0, name: 'CPU-1', colorIdx: 0, color: '#FF0055', isHuman: false }],
        yourIds: [0], showPersonality: false
      });
      env.hub.pump();
      lwCheck(env.client.inited === true, '(LW-3a) inited===true');

      var endedSync = {
        type: 'sync', cycle: 1, frame: 100, playFrame: 50, countFrame: 0,
        phase: 'ended', ended: true, winnerId: null,
        full: true, players: [], events: []
      };
      env.hub.host.send(env.conn.peerId, endedSync);
      env.hub.pump();
      env.client.tick();
      env.hub.pump();
      lwCheck(env.client.view.ended === true, '(LW-3a) view.ended===true');

      var base = clk.v;
      for (var i = 0; i <= 120; i++) {
        clk.v = base + i * 1000;
        env.hub.host.send(env.conn.peerId, { type: 'keepAlive', seq: i });
        env.hub.pump();
        env.client.tick();
        env.hub.pump();
      }
      lwCheck(env.client.linkState === 'ok', '(LW-3a) keepAlive あり ended後120秒 linkState=ok (実際=' + env.client.linkState + ')');
    }

    // keepAlive なし
    {
      var clk = { v: 250000 };
      var env = makeLWClient(clk, true);
      env.hub.host.send(env.conn.peerId, {
        type: 'init', version: '1.0.0',
        players: [{ id: 0, name: 'CPU-1', colorIdx: 0, color: '#FF0055', isHuman: false }],
        yourIds: [0], showPersonality: false
      });
      env.hub.pump();
      lwCheck(env.client.inited === true, '(LW-3b) inited===true');

      var endedSync = {
        type: 'sync', cycle: 1, frame: 100, playFrame: 50, countFrame: 0,
        phase: 'ended', ended: true, winnerId: null,
        full: true, players: [], events: []
      };
      env.hub.host.send(env.conn.peerId, endedSync);
      env.hub.pump();
      env.client.tick();
      env.hub.pump();
      lwCheck(env.client.view.ended === true, '(LW-3b) view.ended===true');

      clk.v = clk.v + 10000;
      env.client.tick();
      env.hub.pump();
      lwCheck(env.client.linkState === 'hostDead', '(LW-3b) keepAlive なし ended後10秒 linkState=hostDead (実際=' + env.client.linkState + ')');
    }
  }

  // ==== (LW-4) init 前の keepAlive が validate.checkDown を通り、rejectedMsgs を増やさない ====
  {
    var clk = { v: 250000 };
    var env = makeLWClient(clk, true);
    lwCheck(env.client.inited === false, '(LW-4) inited===false');

    var rejectedBefore = env.client.rejectedMsgs;
    env.hub.host.send(env.conn.peerId, { type: 'keepAlive', seq: 1 });
    env.hub.pump();
    env.client.tick();
    env.hub.pump();
    lwCheck(env.client.rejectedMsgs === rejectedBefore, '(LW-4) keepAlive 受信で rejectedMsgs 増なし (rejected=' + env.client.rejectedMsgs + ')');

    var r = LTS.validate.checkDown({ type: 'keepAlive', seq: 1 }, JSON.stringify({ type: 'keepAlive', seq: 1 }).length);
    lwCheck(r.ok === true, '(LW-4) validate.checkDown(keepAlive) ok=true (reason=' + r.reason + ')');
  }

  // ==== (LW-5) lobbyWatch:true：now()=250000作成時、無音で9.9秒はok、10秒でhostDead（init前・終了後）====
  {
    // (a) init 前
    {
      var clk5a = { v: 250000 };
      var env5a = makeLWClient(clk5a, true);
      lwCheck(env5a.client.inited === false, '(LW-5a) inited===false');
      lwCheck(env5a.client.linkState === 'ok', '(LW-5a) 作成直後 linkState=ok (実際=' + env5a.client.linkState + ')');

      clk5a.v = 250000 + 9900;
      env5a.client.tick();
      env5a.hub.pump();
      lwCheck(env5a.client.linkState === 'ok', '(LW-5a) 9.9秒後 linkState=ok (実際=' + env5a.client.linkState + ')');

      clk5a.v = 250000 + 10000;
      env5a.client.tick();
      env5a.hub.pump();
      lwCheck(env5a.client.linkState === 'hostDead', '(LW-5a) 10秒後 linkState=hostDead (実際=' + env5a.client.linkState + ')');
    }

    // (b) 試合終了後
    {
      var clk5b = { v: 250000 };
      var env5b = makeLWClient(clk5b, true);
      env5b.hub.host.send(env5b.conn.peerId, {
        type: 'init', version: '1.0.0',
        players: [{ id: 0, name: 'CPU-1', colorIdx: 0, color: '#FF0055', isHuman: false }],
        yourIds: [0], showPersonality: false
      });
      env5b.hub.pump();
      lwCheck(env5b.client.inited === true, '(LW-5b) inited===true');

      var endedSync = {
        type: 'sync', cycle: 1, frame: 100, playFrame: 50, countFrame: 0,
        phase: 'ended', ended: true, winnerId: null,
        full: true, players: [], events: []
      };
      env5b.hub.host.send(env5b.conn.peerId, endedSync);
      env5b.hub.pump();
      env5b.client.tick();
      env5b.hub.pump();
      lwCheck(env5b.client.view.ended === true, '(LW-5b) view.ended===true');
      lwCheck(env5b.client.linkState === 'ok', '(LW-5b) 終了直後 linkState=ok (実際=' + env5b.client.linkState + ')');

      clk5b.v = 250000 + 9900;
      env5b.client.tick();
      env5b.hub.pump();
      lwCheck(env5b.client.linkState === 'ok', '(LW-5b) 9.9秒後 linkState=ok (実際=' + env5b.client.linkState + ')');

      clk5b.v = 250000 + 10000;
      env5b.client.tick();
      env5b.hub.pump();
      lwCheck(env5b.client.linkState === 'hostDead', '(LW-5b) 10秒後 linkState=hostDead (実際=' + env5b.client.linkState + ')');
    }
  }

  ok(lwChecks > 0, '(LW) lobbyWatch グループで check が呼ばれた (count=' + lwChecks + ')');
}

// ---- (C) keepAlive ack / hostRtt（段階5-12e-1b）----
{
  var cChecks = 0;
  function cCheck(cond, msg) { check(cond, msg); cChecks++; }

  function makeCEnv() {
    LTS.rng.setSource(mulberry32(500));
    var hub = LTS.transport.createLoopbackHub();
    var conn = hub.connect();
    var sentAcks = [];
    var origSend = conn.transport.send;
    conn.transport.send = function (msg) {
      if (msg.type === 'keepAliveAck') { sentAcks.push(msg.seq); }
      origSend.call(conn.transport, msg);
    };
    var client = LTS.client.create({
      transport: conn.transport,
      sendAck: false,
      extrapolate: false
    });
    client.yourIds = [0];
    return { hub: hub, conn: conn, client: client, sentAcks: sentAcks };
  }

  function sendKeepAlive(env, seq, rtt) {
    var msg = { type: 'keepAlive', seq: seq };
    if (rtt !== undefined) { msg.rtt = rtt; }
    env.hub.host.send(env.conn.peerId, msg);
    env.hub.pump();
    env.client.tick();
    env.hub.pump();
  }

  // ==== C-1: keepAlive 受信で keepAliveAck を 1 通送る（3状態）====
  {
    // (a) init 前
    {
      var envA = makeCEnv();
      sendKeepAlive(envA, 7);
      cCheck(deepEqual(envA.sentAcks, [7]), '(C-1a) init 前 keepAliveAck seq=7 (送信=' + JSON.stringify(envA.sentAcks) + ')');
      cCheck(envA.client.rejectedMsgs === 0, '(C-1a) init 前 rejectedMsgs===0');
    }
    // (b) init 後
    {
      var envB = makeCEnv();
      envB.hub.host.send(envB.conn.peerId, {
        type: 'init', version: '1.0.0',
        players: [{ id: 0, name: 'CPU-1', colorIdx: 0, color: '#FF0055', isHuman: false }],
        yourIds: [0], showPersonality: false
      });
      envB.hub.pump();
      sendKeepAlive(envB, 3);
      cCheck(deepEqual(envB.sentAcks, [3]), '(C-1b) init 後 keepAliveAck seq=3 (送信=' + JSON.stringify(envB.sentAcks) + ')');
      cCheck(envB.client.hostRtt === null, '(C-1b) init 後 rttなし → hostRtt=null');
    }
    // (c) 試合終了後（ended）
    {
      var envC = makeCEnv();
      envC.hub.host.send(envC.conn.peerId, {
        type: 'init', version: '1.0.0',
        players: [{ id: 0, name: 'CPU-1', colorIdx: 0, color: '#FF0055', isHuman: false }],
        yourIds: [0], showPersonality: false
      });
      envC.hub.pump();
      var endedSync = {
        type: 'sync', cycle: 1, frame: 100, playFrame: 50, countFrame: 0,
        phase: 'ended', ended: true, winnerId: null, full: true, players: [], events: []
      };
      envC.hub.host.send(envC.conn.peerId, endedSync);
      envC.hub.pump();
      envC.client.tick();
      envC.hub.pump();
      cCheck(envC.client.view.ended === true, '(C-1c) view.ended===true');
      sendKeepAlive(envC, 11);
      cCheck(deepEqual(envC.sentAcks, [11]), '(C-1c) 試合終了後 keepAliveAck seq=11 (送信=' + JSON.stringify(envC.sentAcks) + ')');
    }
    ok(cChecks > 0, '(C-1) keepAliveAck 送信チェック (count=' + cChecks + ')');
  }

  // ==== C-2: keepAlive 以外では keepAliveAck を送らない ====
  {
    var envD = makeCEnv();
    // init してから非keepAliveメッセージを送る（inited でなければ sync は無視されるため）
    envD.hub.host.send(envD.conn.peerId, {
      type: 'init', version: '1.0.0',
      players: [{ id: 0, name: 'CPU-1', colorIdx: 0, color: '#FF0055', isHuman: false }],
      yourIds: [0], showPersonality: false
    });
    envD.hub.pump();
    envD.hub.host.send(envD.conn.peerId, { type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [], events: [] });
    envD.hub.pump();
    envD.hub.host.send(envD.conn.peerId, { type: 'startNotice', sec: 5 });
    envD.hub.pump();
    envD.hub.host.send(envD.conn.peerId, { type: 'roster', names: ['Alice'] });
    envD.hub.pump();
    envD.client.tick();
    envD.hub.pump();
    cCheck(deepEqual(envD.sentAcks, []), '(C-2) sync/startNotice/roster で keepAliveAck 未送信 (送信=' + JSON.stringify(envD.sentAcks) + ')');
    cCheck(envD.client.rejectedMsgs === 0, '(C-2) rejectedMsgs===0');
  }

  // ==== C-3: transport.send 例外でも処理が続く ====
  {
    var envE = makeCEnv();
    var throwOnAck = false;
    var origSend2 = envE.conn.transport.send;
    envE.conn.transport.send = function (msg) {
      if (msg.type === 'keepAliveAck') {
        envE.sentAcks.push(msg.seq);  // ack 試行を記録（二重カウント防止のため origSend2 は呼ばない）
        if (throwOnAck) { throw new Error('send error'); }
        return;
      }
      origSend2.call(envE.conn.transport, msg);
    };
    sendKeepAlive(envE, 5);
    throwOnAck = true;
    sendKeepAlive(envE, 6);
    throwOnAck = false;
    cCheck(envE.client.rejectedMsgs === 0, '(C-3) send例外後も rejectedMsgs===0 (実際=' + envE.client.rejectedMsgs + ')');
    cCheck(envE.client.linkState === 'ok', '(C-3) send例外後も linkState=ok');
    cCheck(deepEqual(envE.sentAcks, [5, 6]), '(C-3) 例外でも ack は試行されている (送信=' + JSON.stringify(envE.sentAcks) + ')');
  }

  // ==== C-4: hostRtt の保存 ====
  {
    var envF = makeCEnv();
    sendKeepAlive(envF, 1, 40);
    cCheck(envF.client.hostRtt === 40, '(C-4a) rtt=40 → hostRtt=40 (実際=' + envF.client.hostRtt + ')');
    cCheck(deepEqual(envF.sentAcks, [1]), '(C-4a) keepAliveAck seq=1 送信');
    sendKeepAlive(envF, 2, 0);
    cCheck(envF.client.hostRtt === 0, '(C-4b) rtt=0 → hostRtt=0（null と区別） (実際=' + envF.client.hostRtt + ')');
    cCheck(deepEqual(envF.sentAcks, [1, 2]), '(C-4b) keepAliveAck seq=2 送信');
    sendKeepAlive(envF, 3);
    cCheck(envF.client.hostRtt === null, '(C-4c) rttなし → hostRtt=null');
    cCheck(deepEqual(envF.sentAcks, [1, 2, 3]), '(C-4c) keepAliveAck seq=3 送信');
    var rejectedBeforeF = envF.client.rejectedMsgs;
    envF.hub.host.send(envF.conn.peerId, { type: 'keepAlive', seq: 4, rtt: -1 });
    envF.hub.pump();
    envF.client.tick();
    envF.hub.pump();
    cCheck(envF.client.rejectedMsgs === rejectedBeforeF + 1, '(C-4d) 不正 rtt で rejectedMsgs +1 (実際=' + envF.client.rejectedMsgs + ')');
    cCheck(envF.client.hostRtt === null, '(C-4d) 不正 rtt 後も hostRtt=null（更新されない）');
    cCheck(deepEqual(envF.sentAcks, [1, 2, 3]), '(C-4d) 不正 rtt では keepAliveAck 未送信 (送信=' + JSON.stringify(envF.sentAcks) + ')');
  }

  // ==== C-5: ack 返信後も rejectedMsgs / linkState が変わらない ====
  {
    var envG = makeCEnv();
    var rejectedBeforeG = envG.client.rejectedMsgs;
    var linkBefore = envG.client.linkState;
    sendKeepAlive(envG, 9);
    cCheck(envG.client.rejectedMsgs === rejectedBeforeG, '(C-5) ack 後も rejectedMsgs 不変');
    cCheck(envG.client.linkState === linkBefore, '(C-5) ack 後も linkState 不変');
    cCheck(deepEqual(envG.sentAcks, [9]), '(C-5) keepAliveAck seq=9 送信');
  }

  // ==== C-6: init 前に keepAlive(rtt=40) → hostRtt===40 → init → hostRtt===null ====
  {
    var envH = makeCEnv();
    sendKeepAlive(envH, 1, 40);
    cCheck(envH.client.hostRtt === 40, '(C-6a) init 前 keepAlive(rtt=40) → hostRtt=40 (実際=' + envH.client.hostRtt + ')');
    envH.hub.host.send(envH.conn.peerId, {
      type: 'init', version: '1.0.0',
      players: [{ id: 0, name: 'CPU-1', colorIdx: 0, color: '#FF0055', isHuman: false }],
      yourIds: [0], showPersonality: false
    });
    envH.hub.pump();
    cCheck(envH.client.inited === true, '(C-6b) init 受信 inited===true');
    cCheck(envH.client.hostRtt === null, '(C-6b) init 後 hostRtt=null (実際=' + envH.client.hostRtt + ')');
  }

  ok(cChecks > 0, '(C) keepAlive ack/hostRtt グループで check が呼ばれた (count=' + cChecks + ')');
}
// ---- (F) room / readyCheck ロビーメッセージ（段階6-3）----
{
  var fChecks = 0;
  function fCheck(cond, msg) { check(cond, msg); fChecks++; }

  function makeFClient(onLobbyMsg) {
    var hub = LTS.transport.createLoopbackHub();
    var conn = hub.connect();
    var client = LTS.client.create({
      transport: conn.transport,
      sendAck: false,
      extrapolate: false,
      onLobbyMessage: onLobbyMsg
    });
    client.yourIds = [0];
    return { hub: hub, conn: conn, client: client };
  }

  // (F-1) room: init 前でも届く、slots/pending はコピー、swapped あり
  {
    var received = null;
    var hub = LTS.transport.createLoopbackHub();
    var conn = hub.connect();
    var innerTransport = conn.transport;
    var clientHandler = null;
    var clientTransport = {
      send: function (msg) { innerTransport.send(msg); },
      onMessage: function (cb) { clientHandler = cb; innerTransport.onMessage(cb); },
      onClose: function (cb) { innerTransport.onClose(cb); }
    };
    var client = LTS.client.create({
      transport: clientTransport,
      sendAck: false,
      extrapolate: false,
      onLobbyMessage: function (msg) { received = msg; }
    });
    client.yourIds = [0];
    var roomMsg = {
      type: 'room', confirmed: true, you: 0,
      slots: [
        { name: 'ホスト', kind: 'host', control: 'arrows', colorIdx: 0, ready: true },
        { name: 'ゲスト', kind: 'guest', control: 'arrows', colorIdx: 1, ready: false }
      ],
      pending: [{ name: '待機1' }, { name: '待機2' }],
      swapped: true
    };
    // ハブの JSON コピーを介さず msg 自体をクライアントの受信ハンドラへ直接届け、
    // client 側が slots/pending をコピーせず参照を渡していないことを検証する
    clientHandler(roomMsg);
    fCheck(received !== null && received.type === 'room', '(F-1) room 受信 (type=' + (received ? received.type : 'なし') + ')');
    fCheck(received && received.confirmed === true && received.you === 0, '(F-1) confirmed/you 一致');
    fCheck(received && JSON.stringify(received.slots) === JSON.stringify(roomMsg.slots), '(F-1) slots 中身一致');
    fCheck(received && JSON.stringify(received.pending) === JSON.stringify(roomMsg.pending), '(F-1) pending 中身一致');
    fCheck(received && received.swapped === true, '(F-1) swapped=true');
    roomMsg.slots[0].name = '変更後';
    roomMsg.pending[0].name = '変更後';
    fCheck(received && received.slots[0].name === 'ホスト', '(F-1) slots はコピー（元の書き換えに影響されない）');
    fCheck(received && received.pending[0].name === '待機1', '(F-1) pending はコピー（元の書き換えに影響されない）');
    fCheck(client.inited === false, '(F-1) init 前でも届く (inited=' + client.inited + ')');
    fCheck(client.rejectedMsgs === 0, '(F-1) rejectedMsgs===0 (実際=' + client.rejectedMsgs + ')');
    fCheck(client.linkState === 'ok', '(F-1) linkState 変わらず ok (実際=' + client.linkState + ')');
    fCheck(client.cycle === 0, '(F-1) cycle 変わらず 0 (実際=' + client.cycle + ')');
  }
  // (F-2) room: swapped なし → キー自体を付けない
  {
    var received = null;
    var env = makeFClient(function (msg) { received = msg; });
    var roomMsg = { type: 'room', confirmed: false, you: -1,
      slots: [{ name: 'A', kind: 'cpu', control: 'arrows', colorIdx: 2, ready: true }],
      pending: []
    };
    env.hub.host.send(env.conn.peerId, roomMsg);
    env.hub.pump();
    fCheck(received && received.swapped === undefined, '(F-2) swapped なし → 値は undefined');
    fCheck(received && Object.keys(received).join(',') === 'type,confirmed,you,slots,pending', '(F-2) swapped キーなし (実際=' + Object.keys(received).join(',') + ')');
    fCheck(env.client.rejectedMsgs === 0, '(F-2) rejectedMsgs===0 (実際=' + env.client.rejectedMsgs + ')');
  }

  // (F-3) room: init 後（試合中）でも view / cycle / linkState / rejectedMsgs 変わらない
  {
    var received = null;
    var env = makeFClient(function (msg) { received = msg; });
    env.hub.host.send(env.conn.peerId, {
      type: 'init', version: '1.0.0',
      players: [{ id: 0, name: 'CPU-1', colorIdx: 0, color: '#FF0055', isHuman: false }],
      yourIds: [0], showPersonality: false
    });
    env.hub.pump();
    fCheck(env.client.inited === true, '(F-3) init 受信');
    var frameBefore = env.client.view.frame;
    var cycleBefore = env.client.cycle;
    var rejectedBefore = env.client.rejectedMsgs;
    env.hub.host.send(env.conn.peerId, {
      type: 'room', confirmed: true, you: 0,
      slots: [{ name: 'A', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }],
      pending: []
    });
    env.hub.pump();
    fCheck(received && received.type === 'room', '(F-3) 試合中も room 届く');
    fCheck(env.client.view.frame === frameBefore, '(F-3) view.frame 変わらず (実際=' + env.client.view.frame + ')');
    fCheck(env.client.cycle === cycleBefore, '(F-3) cycle 変わらず (実際=' + env.client.cycle + ')');
    fCheck(env.client.rejectedMsgs === rejectedBefore, '(F-3) rejectedMsgs 変わらず (実際=' + env.client.rejectedMsgs + ')');
    fCheck(env.client.linkState === 'ok', '(F-3) linkState 変わらず (実際=' + env.client.linkState + ')');
  }
  // (F-4) readyCheck: init 前後どちらでも届く
  {
    // init 前
    {
      var received = null;
      var env = makeFClient(function (msg) { received = msg; });
      env.hub.host.send(env.conn.peerId, { type: 'readyCheck', matchId: 'match-abc' });
      env.hub.pump();
      fCheck(received && received.type === 'readyCheck' && received.matchId === 'match-abc', '(F-4a) readyCheck init 前 (実際=' + JSON.stringify(received) + ')');
      fCheck(env.client.rejectedMsgs === 0, '(F-4a) rejectedMsgs===0');
    }
    // init 後
    {
      var received = null;
      var env = makeFClient(function (msg) { received = msg; });
      env.hub.host.send(env.conn.peerId, {
        type: 'init', version: '1.0.0',
        players: [{ id: 0, name: 'CPU-1', colorIdx: 0, color: '#FF0055', isHuman: false }],
        yourIds: [0], showPersonality: false
      });
      env.hub.pump();
      env.hub.host.send(env.conn.peerId, { type: 'readyCheck', matchId: 'match-xyz' });
      env.hub.pump();
      fCheck(received && received.type === 'readyCheck' && received.matchId === 'match-xyz', '(F-4b) readyCheck init 後 (実際=' + JSON.stringify(received) + ')');
      fCheck(env.client.rejectedMsgs === 0, '(F-4b) rejectedMsgs===0');
    }
  }

  // (F-5) 不正 room (you >= slots.length): checkDown で拒否、onLobbyMessage 未呼出、rejectedMsgs +1
  {
    var received = null;
    var env = makeFClient(function (msg) { received = msg; });
    var badRoom = {
      type: 'room', confirmed: true, you: 5,
      slots: [{ name: 'A', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }],
      pending: []
    };
    env.hub.host.send(env.conn.peerId, badRoom);
    env.hub.pump();
    fCheck(received === null, '(F-5) 不正 room で onLobbyMessage 未呼出 (実際=' + JSON.stringify(received) + ')');
    fCheck(env.client.rejectedMsgs === 1, '(F-5) rejectedMsgs===1 (実際=' + env.client.rejectedMsgs + ')');
    fCheck(env.client.linkState === 'ok', '(F-5) linkState 変わらず ok');
  }
  // (F-6) onLobbyMessage 例外: rejectedMsgs 増えず、次のメッセージが処理される
  {
    var cbCalled = 0;
    var env = makeFClient(function (msg) { cbCalled++; throw new Error('cb error'); });
    env.hub.host.send(env.conn.peerId, {
      type: 'room', confirmed: true, you: 0,
      slots: [{ name: 'A', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }],
      pending: []
    });
    env.hub.pump();
    fCheck(cbCalled === 1, '(F-6) コールバック呼ばれた (count=' + cbCalled + ')');
    fCheck(env.client.rejectedMsgs === 0, '(F-6) 1例外後も rejectedMsgs===0 (実際=' + env.client.rejectedMsgs + ')');
    env.hub.host.send(env.conn.peerId, { type: 'roster', names: ['x'] });
    env.hub.pump();
    fCheck(cbCalled === 2, '(F-6) 次のメッセージも処理される (count=' + cbCalled + ')');
    fCheck(env.client.rejectedMsgs === 0, '(F-6) 2例外後も rejectedMsgs===0 (実際=' + env.client.rejectedMsgs + ')');
  }

  // (F-7) onLobbyMessage 未指定: room / readyCheck で例外が出ない
  {
    var hub = LTS.transport.createLoopbackHub();
    var conn = hub.connect();
    var client = LTS.client.create({ transport: conn.transport, sendAck: false, extrapolate: false });
    client.yourIds = [0];
    hub.host.send(conn.peerId, { type: 'room', confirmed: true, you: 0,
      slots: [{ name: 'A', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }],
      pending: [], swapped: true });
    hub.host.send(conn.peerId, { type: 'readyCheck', matchId: 'm' });
    hub.pump();
    fCheck(client.rejectedMsgs === 0, '(F-7) onLobbyMessage未指定 rejectedMsgs===0 (実際=' + client.rejectedMsgs + ')');
    fCheck(client.inited === false, '(F-7) inited===false');
  }

  // (F-8) room は lastAnyAt を更新しない: lobbyWatch の hostDead 判定に影響しない
  {
    var clk = { v: 250000 };
    var hub = LTS.transport.createLoopbackHub();
    var conn = hub.connect();
    var client = LTS.client.create({
      transport: conn.transport,
      sendAck: false,
      extrapolate: false,
      now: function () { return clk.v; },
      onLobbyMessage: function () {},
      onLinkChange: function () {},
      onHostLost: function () {},
      onKickedMatchEnd: function () {},
      lobbyWatch: true
    });
    client.yourIds = [0];
    clk.v = 254000;
    hub.host.send(conn.peerId, { type: 'room', confirmed: true, you: 0,
      slots: [{ name: 'A', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }],
      pending: [] });
    hub.pump();
    client.tick();
    hub.pump();
    fCheck(client.linkState === 'ok', '(F-8) room 受信後 4秒 linkState=ok (実際=' + client.linkState + ')');
    clk.v = 260000;
    client.tick();
    hub.pump();
    fCheck(client.linkState === 'hostDead', '(F-8) 作成から10秒 linkState=hostDead（room は lastAnyAt 未更新） (実際=' + client.linkState + ')');
  }

  ok(fChecks > 0, '(F) room / readyCheck グループで check が呼ばれた (count=' + fChecks + ')');
  // ---- (G) roomKick ロビーメッセージ（段階6-4d-1a）----
  {
    var gChecks = 0;
    function gCheck(cond, msg) { check(cond, msg); gChecks++; }
    // (G-1) init 前と init 後に roomKick を受けると onLobbyMessage に { type:'roomKick' }（キーは type だけ）が届き、状態は変わらない
    {
      var received = [];
      var env = makeFClient(function (msg) { received.push(msg); });
      env.hub.host.send(env.conn.peerId, { type: 'roomKick' });
      env.hub.pump();
      gCheck(received.length === 1 && deepEqual(received[0], { type: 'roomKick' }), '(G-1) init 前 roomKick 届く (実際=' + JSON.stringify(received) + ')');
      gCheck(env.client.rejectedMsgs === 0, '(G-1) rejectedMsgs===0');
      gCheck(env.client.linkState === 'ok', '(G-1) linkState 変わらず ok');
      gCheck(env.client.cycle === 0, '(G-1) cycle 変わらず 0');
      gCheck(env.client.view.frame === 0, '(G-1) view.frame 変わらず 0');
      env.hub.host.send(env.conn.peerId, { type: 'init', version: '1.0.0', players: [{ id: 0, name: 'CPU-1', colorIdx: 0, color: '#FF0055', isHuman: false }], yourIds: [0], showPersonality: false });
      env.hub.pump();
      received = [];
      env.hub.host.send(env.conn.peerId, { type: 'roomKick' });
      env.hub.pump();
      gCheck(received.length === 1 && deepEqual(received[0], { type: 'roomKick' }), '(G-1) init 後 roomKick 届く (実際=' + JSON.stringify(received) + ')');
      env.hub.pump();
      gCheck(env.client.rejectedMsgs === 0, '(G-1) init 後 rejectedMsgs===0');
    }
    // (G-2) roomKick は lastAnyAt を更新しない（lobbyWatch:true、偽時計 250000 始点で 10 秒後に hostDead、F-8 と同じ形）
    {
      var clk = { v: 250000 };
      var hub = LTS.transport.createLoopbackHub();
      var conn = hub.connect();
      var client = LTS.client.create({
        transport: conn.transport, sendAck: false, extrapolate: false,
        now: function () { return clk.v; },
        onLobbyMessage: function () {}, onLinkChange: function () {}, onHostLost: function () {}, onKickedMatchEnd: function () {},
        lobbyWatch: true
      });
      client.yourIds = [0];
      hub.host.send(conn.peerId, { type: 'roomKick' });
      hub.pump();
      client.tick();
      hub.pump();
      gCheck(client.linkState === 'ok', '(G-2) roomKick 受信後 linkState=ok (実際=' + client.linkState + ')');
      clk.v = 259000;
      hub.host.send(conn.peerId, { type: 'roomKick' });
      hub.pump();
      client.tick();
      hub.pump();
      gCheck(client.linkState === 'ok', '(G-2) roomKick 再送後 9 秒 linkState=ok (実際=' + client.linkState + ')');
      clk.v = 260000;
      client.tick();
      hub.pump();
      gCheck(client.linkState === 'hostDead', '(G-2) 10秒後 linkState=hostDead（roomKick は lastAnyAt 未更新）(実際=' + client.linkState + ')');
    }
    // (G-3) onLobbyMessage 例外でも rejectedMsgs 増えず、次のメッセージが処理される
    {
      var cbCalled = 0;
      var env = makeFClient(function (msg) { cbCalled++; throw new Error('cb error'); });
      env.hub.host.send(env.conn.peerId, { type: 'roomKick' });
      env.hub.pump();
      gCheck(cbCalled === 1, '(G-3) コールバック呼ばれた (count=' + cbCalled + ')');
      gCheck(env.client.rejectedMsgs === 0, '(G-3) 1例外後も rejectedMsgs===0 (実際=' + env.client.rejectedMsgs + ')');
      env.hub.host.send(env.conn.peerId, { type: 'roomKick' });
      env.hub.pump();
      gCheck(cbCalled === 2, '(G-3) 次の roomKick も処理される (count=' + cbCalled + ')');
      gCheck(env.client.rejectedMsgs === 0, '(G-3) 2例外後も rejectedMsgs===0 (実際=' + env.client.rejectedMsgs + ')');
    }
    // (G-4) onLobbyMessage 未指定でも roomKick で例外が出ない
    {
      var hub = LTS.transport.createLoopbackHub();
      var conn = hub.connect();
      var client = LTS.client.create({ transport: conn.transport, sendAck: false, extrapolate: false });
      client.yourIds = [0];
      hub.host.send(conn.peerId, { type: 'roomKick' });
      hub.host.send(conn.peerId, { type: 'roomKick' });
      gCheck(client.rejectedMsgs === 0, '(G-4) onLobbyMessage未指定 rejectedMsgs===0 (実際=' + client.rejectedMsgs + ')');
      gCheck(client.inited === false, '(G-4) inited===false');
    }
    ok(gChecks > 0, '(G) roomKick グループで check が呼ばれた (count=' + gChecks + ')');
  }
  // ---- (I) reject ロビーメッセージ（段階7-B7）：welcome の後に届く reject が onLobbyMessage に1回届く ----
  {
    var iChecks = 0;
    function iCheck(cond, msg) { check(cond, msg); iChecks++; }
    var iReceived = [];
    var envI = makeFClient(function (msg) { iReceived.push(msg); });
    envI.hub.host.send(envI.conn.peerId, { type: 'welcome', pending: true, name: 'g1' });
    envI.hub.pump();
    iCheck(iReceived.length === 0, '(I-1) welcome は onLobbyMessage に届かない (実際=' + JSON.stringify(iReceived) + ')');
    envI.hub.host.send(envI.conn.peerId, { type: 'reject', reason: 'duplicate' });
    envI.hub.pump();
    iCheck(iReceived.length === 1, '(I-1) welcome 後の reject が1回届く (実際=' + JSON.stringify(iReceived) + ')');
    iCheck(iReceived.length > 0 && deepEqual(iReceived[0], { type: 'reject', reason: 'duplicate' }), '(I-1) reject の内容 (実際=' + JSON.stringify(iReceived[0]) + ')');
    iCheck(envI.client.rejectedMsgs === 0, '(I-1) rejectedMsgs===0 (実際=' + envI.client.rejectedMsgs + ')');
    iCheck(envI.client.linkState === 'ok', '(I-1) linkState=ok (実際=' + envI.client.linkState + ')');
    ok(iChecks > 0, '(I) reject グループで check が呼ばれた (count=' + iChecks + ')');
  }
}
// ---- (H) syncOk タイミング（段階7-2a：SYNC_ACK_FRAME 対応）----
{
  var hChecks = 0;
  function hCheck(cond, msg) { check(cond, msg); hChecks++; }

  function makeHEnv() {
    LTS.rng.setSource(mulberry32(777));
    var players = [
      { name: 'CPU-1', colorIdx: 0, control: 'arrows', isHuman: false },
      { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
    ];
    var settings = { count: 2, showPersonality: false, players: players };
    var hub = LTS.transport.createLoopbackHub();
    var conn = hub.connect();
    var syncOkSent = [];
    var origSend = conn.transport.send;
    conn.transport.send = function (msg) {
      if (msg.type === 'syncOk') { syncOkSent.push({ cycle: msg.cycle, input: msg.input }); }
      origSend.call(conn.transport, msg);
    };
    var client = LTS.client.create({
      transport: conn.transport,
      sendAck: true,
      extrapolate: false,
      onEvent: function () {}
    });
    client.yourIds = [0];
    var fakeNow = { v: 0 };
    var host = LTS.host.create({
      transport: hub.host,
      settings: settings,
      peers: [{ peerId: conn.peerId, yourIds: [0], syncEveryFrame: false, ackRequired: true, remoteControl: false }],
      now: function () { return fakeNow.v; }
    });
    hub.pump();  // init を届ける
    return { hub: hub, conn: conn, client: client, host: host, syncOkSent: syncOkSent, fakeNow: fakeNow };
  }

  function frameStep(env) {
    env.hub.pump();
    env.host.tick();
    env.fakeNow.v = env.fakeNow.v + 33;
    env.hub.pump();
    env.client.tick();
    env.hub.pump();
  }

  // (H-1) sync 受信後の1回目の tick で syncOk を1件だけ返す。受信前の tick では返さない。
  (function () {
    var env = makeHEnv();
    // playing になるまで進める（countdown は sync の cycle=0 なので syncOk は送信されない）
    var safety = 0;
    while (env.host.state.phase !== 'playing' && safety < 500) { frameStep(env); safety++; }
    hCheck(env.host.state.phase === 'playing', '(H-1) playing に到達');

    var syncOkBefore = env.syncOkSent.length;
    // 1 frame 進める：host が sync を送り、client が受信して次の tick で syncOk を送る
    frameStep(env);
    // 今回の frameStep で client.tick() が呼ばれ、syncOk が送信されるか確認
    // （SYNC_ACK_FRAME=1 なので、sync 受信後の最初の tick で送信）
    hCheck(env.syncOkSent.length === syncOkBefore + 1, '(H-1a) sync 受信後の1回目の tick で syncOk 1件 (前=' + syncOkBefore + ' 後=' + env.syncOkSent.length + ')');
    hCheck(env.syncOkSent[env.syncOkSent.length - 1].cycle === env.host.state.cycle, '(H-1b) syncOk の cycle = 現在の cycle (' + env.syncOkSent[env.syncOkSent.length - 1].cycle + ' vs ' + env.host.state.cycle + ')');

    // それ以降の tick（同じ cycle の継続）では syncOk は増えない（ackedCycle === cycle なので）
    var syncOkBefore2 = env.syncOkSent.length;
    frameStep(env);
    frameStep(env);
    hCheck(env.syncOkSent.length === syncOkBefore2, '(H-1c) 同じ cycle の後続 tick では syncOk 増えなし (前=' + syncOkBefore2 + ' 後=' + env.syncOkSent.length + ')');

    // 同じ cycle の再送 sync を送っても増えない（ackedCycle は既に cycle と等しい）
    var syncMsg = {
      type: 'sync', cycle: env.host.state.cycle, frame: env.host.state.frame,
      playFrame: env.host.state.playFrame, countFrame: env.host.state.countFrame,
      phase: env.host.state.phase, ended: env.host.state.ended, winnerId: null,
      full: false, players: [], events: []
    };
    env.hub.host.send(env.conn.peerId, syncMsg);
    env.hub.pump();
    env.client.tick();
    env.hub.pump();
    hCheck(env.syncOkSent.length === syncOkBefore2, '(H-1d) 同じ cycle の再送 sync では syncOk 増えなし (件数=' + env.syncOkSent.length + ')');
  })();

  // (H-2) 押した入力は次の syncOk に載る
  (function () {
    var env = makeHEnv();
    var safety = 0;
    while (env.host.state.phase !== 'playing' && safety < 500) { frameStep(env); safety++; }

    // 1つ目の syncOk（入力なし=0）を確認
    frameStep(env);
    var firstSyncOk = env.syncOkSent[env.syncOkSent.length - 1];
    hCheck(firstSyncOk.input === 0, '(H-2a) 最初の syncOk input=0 (実際=' + firstSyncOk.input + ')');

    // 入力を押す（右折=1）
    env.client.setInput(1);
    hCheck(env.client.heldInput === 1, '(H-2b) setInput(1) 後 heldInput=1');

    // 次の cycle の syncOk に入力が載る
    // 新しい cycle が始まるまで待つ（host の playFrame が CYCLE_FRAMES の倍数になる）
    var cyclesBefore = env.host.state.cycle;
    while (env.host.state.cycle === cyclesBefore) { frameStep(env); }
    var nextSyncOk = env.syncOkSent[env.syncOkSent.length - 1];
    hCheck(nextSyncOk.cycle > cyclesBefore, '(H-2c) 新しい cycle で syncOk 送信 (cycle=' + nextSyncOk.cycle + ')');
    hCheck(nextSyncOk.input === 1, '(H-2d) 次の syncOk に input=1 が載る (実際=' + nextSyncOk.input + ')');
  })();

  ok(hChecks > 0, '(H) syncOk タイミンググループで check が呼ばれた (count=' + hChecks + ')');
}

console.log('検証項目数=' + checks + ' 違反=' + violations);
if (violations === 0) {
  console.log('✔ クライアント拡張OK');
  process.exit(0);
} else {
  console.log('✘ 違反あり');
  process.exit(1);
}
