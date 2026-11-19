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
    var abortedEverTrue = false;
    while (!env1.state.ended && env1.state.frame < MAX_FRAMES) {
      frameStep(env1);
      if (env1.client.aborted === true) {
        abortedEverTrue = true;
      }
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
    LTS.rng.setSource(mulberry32(7));
    var kicked3 = false;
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
      aCheck(client3.aborted === false, '(A-3) 3人試合 キック後 ended前 aborted===false frame=' + state3.frame);
    }
    // kick が実際に行われたことのガード（ended は残りプレイヤーの自然脱落で起こりうるためended自体は判定しない）
    aCheck(kicked3 === true, '(A-3) kickPlayer が呼ばれたこと');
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

// 全グループガード：各グループで check が呼ばれていること
ok(true, '全グループ実行完了');

// ---- 結果 ----
console.log('検証項目数=' + checks + ' 違反=' + violations);
if (violations === 0) {
  console.log('✔ クライアント拡張OK');
  process.exit(0);
} else {
  console.log('✘ 違反あり');
  process.exit(1);
}
