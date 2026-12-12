// tools/check-netguest.js — ゲスト端末 netsession.createGuest の契約テスト（段階5-8c-2）
// 使い方: node tools/check-netguest.js
// src / js / index.html / 他の tools は変更しない。tools/check-netguest.js のみ新規作成。
'use strict';

const path = require('path');
const netsim = require('./netsim');
netsim.loadLTS();
require(path.join(__dirname, '..', 'js', 'peertransport.js'));
require(path.join(__dirname, '..', 'js', 'netmux.js'));
require(path.join(__dirname, '..', 'js', 'netjoin.js'));
require(path.join(__dirname, '..', 'js', 'netsession.js'));
const { createMemLink } = require('./memlink');
const { mulberry32 } = netsim;

var C = LTS.config;

var violations = 0;
var checked = 0;

function check(cond, msg) {
  checked++;
  if (!cond) {
    violations++;
    if (violations <= 20) {
      console.log('✘ ' + msg);
    }
  }
}

function countGroup(desc, fn) {
  var before = checked;
  fn();
  var n = checked - before;
  if (n === 0) {
    console.log('✘ [ガード] ' + desc + ': 件数が0です');
    violations++;
  }
  console.log(desc + ' 件数=' + n);
  return n;
}

function makeSettings(count) {
  var players = [];
  var i = 0;
  while (i < count) {
    players.push({ name: 'CPU-' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
    i++;
  }
  return { count: count, showPersonality: false, players: players };
}

function pickResult(r) {
  return { frame: r.frame, ended: r.ended, winner: r.winner, personalities: r.personalities, crashes: r.crashes };
}

function hostPickResult(sess) {
  var st = sess.state;
  return {
    frame: st.frame, ended: st.ended, winner: st.winner ? st.winner.id : null,
    personalities: st.players.map(function (p) { return p.personality; }),
    crashes: (st.crashLog || []).map(function (c) { return [c.frame, c.id, c.cause]; })
  };
}

function runRawRemote(count, seed, remoteIds) {
  LTS.rng.setSource(mulberry32(seed * 100 + count));
  var state = LTS.game.createGame(makeSettings(count));
  var remote = {
    has: function (id) { return remoteIds.indexOf(id) >= 0; },
    take: function () { return 0; }
  };
  while (!state.ended && state.frame < 100000) {
    if (LTS.game.beginFrame(state)) LTS.game.advance(state, LTS.driver.collectCommands(state, remote));
    state.events.length = 0;
  }
  return pickResult({ frame: state.frame, ended: state.ended, winner: state.winner ? state.winner.id : null,
    personalities: state.players.map(function (p) { return p.personality; }),
    crashes: (state.crashLog || []).map(function (c) { return [c.frame, c.id, c.cause]; }) });
}

function setupHostSide(opts) {
  opts = opts || {};
  var ml = createMemLink();
  var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
  var clk = { v: 0 };
  var accepted = [];
  var onLeaveRecords = [];
  var join = LTS.netjoin.createHost({
    transport: peerT,
    version: opts.version !== undefined ? opts.version : C.GAME_VERSION,
    maxGuests: opts.maxGuests !== undefined ? opts.maxGuests : 2,
    now: function () { return clk.v; },
    kick: function (peerId) { peerT.closePeer(peerId); },
    onAccept: function (info) { accepted.push({ peerId: info.peerId, name: info.name }); },
    onLeave: function (info) { onLeaveRecords.push({ peerId: info.peerId, name: info.name, clk: clk.v }); }
  });
  return {
    ml: ml, peerT: peerT, clk: clk, join: join, accepted: accepted,
    guests: [], onLeaveRecords: onLeaveRecords
  };
}

function addGuest(env, name, version) {
  var index = env.guests.length;
  var conn = env.ml.connect();
  var transport = LTS.peertransport.createClientTransport({ conn: conn });
  var sentAcks = [];  // 段階5-12e-1b: ゲストから返した keepAliveAck の seq を記録
  var origSend = transport.send;
  transport.send = function (msg) {
    if (msg.type === 'keepAliveAck') { sentAcks.push(msg.seq); }
    origSend.call(transport, msg);
  };
  var c = { joinResults: [], linkHistory: [], hostLost: 0, events: [], sentAcks: sentAcks };
  var guest = LTS.netsession.createGuest({
    transport: transport,
    name: name,
    version: version,
    now: function () { return env.clk.v; },
    onJoinResult: function (r) { c.joinResults.push(r); },
    onEvent: function (ev, f) {
      c.events.push({ type: ev.type, id: ev.id, fromDir: ev.fromDir, toDir: ev.toDir, frame: f });
    },
    onLinkChange: function (s) { c.linkHistory.push(s); },
    onHostLost: function () { c.hostLost++; }
  });
  env.guests.push({ index: index, conn: conn, transport: transport, guest: guest, c: c });
  return env.guests[env.guests.length - 1];
}

function stepJoin(env) {
  env.ml.pump();
  if (env.join) env.join.tick();
  var g = 0;
  while (g < env.guests.length) {
    env.guests[g].guest.tick();
    g++;
  }
  env.ml.pump();
  env.clk.v += 33;
}

function startMatch(env, guestYourIds) {
  env.join.destroy();
  env.join = null;
  var guests = [];
  var g = 0;
  while (g < env.accepted.length) {
    guests.push({ peerId: env.accepted[g].peerId, yourIds: guestYourIds[g] });
    g++;
  }
  var sess = LTS.netsession.createHost({
    settings: makeSettings(3),
    peerTransport: env.peerT,
    guests: guests,
    onEvent: function () {},
    onKick: function () {},
    syncMode: 'strict',
    now: function () { return env.clk.v; }
  });
  env.ml.pump();
  env.sess = sess;
  return sess;
}

function runMatch(env, maxFrames, onGuestInput) {
  var hostEnded = false;
  var endedExtraLoops = 0;
  var netFrames = 0;
  for (var netFrame = 0; netFrame < maxFrames; netFrame++) {
    netFrames = netFrame + 1;
    env.sess.tick();
    env.ml.pump();
    env.clk.v += 33;
    var g = 0;
    while (g < env.guests.length) {
      if (onGuestInput) onGuestInput(env, g, netFrame);
      env.guests[g].guest.tick();
      env.ml.pump();
      g++;
    }
    if (env.sess.state.ended && !hostEnded) {
      hostEnded = true;
      endedExtraLoops = 0;
    }
    if (hostEnded) {
      endedExtraLoops++;
      if (endedExtraLoops >= 5) break;
    }
  }
  return { netFrames: netFrames, timedOut: netFrames >= maxFrames };
}
// ============================================================
// G-1 参加成功
// ============================================================
countGroup('G-1 参加成功', function () {
  LTS.rng.setSource(mulberry32(1 * 100 + 3));
  var env = setupHostSide();
  addGuest(env, 'g0');
  addGuest(env, 'g1');
  check(env.guests[0].guest.status() === 'joining', 'G-1 welcome 前 status joining (実際=' + env.guests[0].guest.status() + ')');
  check(env.guests[0].guest.client() === null, 'G-1 welcome 前 client null');
  check(env.guests[0].guest.view() === null, 'G-1 welcome 前 view null');
  stepJoin(env);
  stepJoin(env);
  stepJoin(env);
  var g0 = env.guests[0];
  var g1 = env.guests[1];
  check(g0.guest.status() === 'waiting', 'G-1 ゲスト0 status waiting (実際=' + g0.guest.status() + ')');
  check(g1.guest.status() === 'waiting', 'G-1 ゲスト1 status waiting (実際=' + g1.guest.status() + ')');
  check(g0.guest.client() !== null, 'G-1 ゲスト0 client 非 null');
  check(g0.guest.view() !== null, 'G-1 ゲスト0 view 非 null');
  check(g1.guest.client() !== null, 'G-1 ゲスト1 client 非 null');
  check(g1.guest.view() !== null, 'G-1 ゲスト1 view 非 null');
  check(g0.c.joinResults.length === 1 && g0.c.joinResults[0].ok === true, 'G-1 ゲスト0 onJoinResult {ok:true} 1回 (実際=' + JSON.stringify(g0.c.joinResults) + ')');
  check(g1.c.joinResults.length === 1 && g1.c.joinResults[0].ok === true, 'G-1 ゲスト1 onJoinResult {ok:true} 1回 (実際=' + JSON.stringify(g1.c.joinResults) + ')');
  check(env.accepted.length === 2, 'G-1 ホスト accepted 2人 (実際=' + env.accepted.length + '人)');
  check(env.accepted[0].peerId === 100 && env.accepted[0].name === 'g0', 'G-1 accepted[0]={peerId:100,name:"g0"} (実際=' + JSON.stringify(env.accepted[0]) + ')');
  check(env.accepted[1].peerId === 101 && env.accepted[1].name === 'g1', 'G-1 accepted[1]={peerId:101,name:"g1"} (実際=' + JSON.stringify(env.accepted[1]) + ')');
  check(g0.guest.client().rejectedMsgs === 0, 'G-1 ゲスト0 rejectedMsgs===0 (実際=' + g0.guest.client().rejectedMsgs + ')');
  check(g1.guest.client().rejectedMsgs === 0, 'G-1 ゲスト1 rejectedMsgs===0 (実際=' + g1.guest.client().rejectedMsgs + ')');
});

// ============================================================
// G-2 通し試合
// ============================================================
countGroup('G-2 通し試合', function () {
  LTS.rng.setSource(mulberry32(1 * 100 + 3));
  var env = setupHostSide();
  addGuest(env, 'g0');
  addGuest(env, 'g1');
  stepJoin(env);
  stepJoin(env);
  check(env.guests[0].guest.status() === 'waiting' && env.guests[1].guest.status() === 'waiting', 'G-2 両ゲスト welcome 後 waiting');
  startMatch(env, [[1], [2]]);
  check(env.guests[0].guest.status() === 'playing', 'G-2 ゲスト0 status playing (init 受信) (実際=' + env.guests[0].guest.status() + ')');
  check(env.guests[1].guest.status() === 'playing', 'G-2 ゲスト1 status playing (init 受信) (実際=' + env.guests[1].guest.status() + ')');
  var res = runMatch(env, 30 * 60 * 20);
  check(res.timedOut === false, 'G-2 timedOut===false');
  check(env.guests[0].guest.view().ended === true, 'G-2 ゲスト0 view.ended===true');
  check(env.guests[1].guest.view().ended === true, 'G-2 ゲスト1 view.ended===true');
  check(env.guests[0].guest.client().aborted === false, 'G-2 ゲスト0 aborted===false');
  check(env.guests[1].guest.client().aborted === false, 'G-2 ゲスト1 aborted===false');
  var hostWinner = env.sess.state.winner ? env.sess.state.winner.id : null;
  check(env.guests[0].guest.client().winnerId === hostWinner, 'G-2 ゲスト0 winnerId===' + hostWinner + ' (実際=' + env.guests[0].guest.client().winnerId + ')');
  check(env.guests[1].guest.client().winnerId === hostWinner, 'G-2 ゲスト1 winnerId===' + hostWinner + ' (実際=' + env.guests[1].guest.client().winnerId + ')');
  check(env.guests[0].guest.client().rejectedMsgs === 0, 'G-2 ゲスト0 rejectedMsgs===0 (実際=' + env.guests[0].guest.client().rejectedMsgs + ')');
  check(env.guests[1].guest.client().rejectedMsgs === 0, 'G-2 ゲスト1 rejectedMsgs===0 (実際=' + env.guests[1].guest.client().rejectedMsgs + ')');
  check(env.guests[0].c.hostLost === 0, 'G-2 ゲスト0 onHostLost 呼び出し0 (実際=' + env.guests[0].c.hostLost + ')');
  check(env.guests[1].c.hostLost === 0, 'G-2 ゲスト1 onHostLost 呼び出し0 (実際=' + env.guests[1].c.hostLost + ')');
  var g0bad = false;
  var i = 0;
  while (i < env.guests[0].c.linkHistory.length) {
    if (env.guests[0].c.linkHistory[i] === 'lost' || env.guests[0].c.linkHistory[i] === 'kicked' || env.guests[0].c.linkHistory[i] === 'hostDead') { g0bad = true; }
    i++;
  }
  var g1bad = false;
  i = 0;
  while (i < env.guests[1].c.linkHistory.length) {
    if (env.guests[1].c.linkHistory[i] === 'lost' || env.guests[1].c.linkHistory[i] === 'kicked' || env.guests[1].c.linkHistory[i] === 'hostDead') { g1bad = true; }
    i++;
  }
  check(g0bad === false, 'G-2 ゲスト0 onLinkChange に lost/kicked/hostDead なし (実際=' + JSON.stringify(env.guests[0].c.linkHistory) + ')');
  check(g1bad === false, 'G-2 ゲスト1 onLinkChange に lost/kicked/hostDead なし (実際=' + JSON.stringify(env.guests[1].c.linkHistory) + ')');
  var rawRemote = runRawRemote(3, 1, [1, 2]);
  check(rawRemote.frame > 0, 'G-2 rawRemote.frame>0 (実際=' + rawRemote.frame + ')');
  var rawFull = netsim.runRaw(3, 1);
  check(hostPickResult(env.sess).frame < rawFull.frame, 'G-2 ホスト frame < 全CPU raw frame (host.frame=' + hostPickResult(env.sess).frame + ' rawFull.frame=' + rawFull.frame + ')');
  check(JSON.stringify(pickResult(hostPickResult(env.sess))) === JSON.stringify(rawRemote),
    'G-2 ホスト結果が runRawRemote(3,1,[1,2]) と一致 (raw.frame=' + rawRemote.frame + ' host.frame=' + hostPickResult(env.sess).frame + ' raw.winner=' + rawRemote.winner + ' host.winner=' + hostPickResult(env.sess).winner + ')');
  check(env.guests[0].guest.client().syncApplied > 0, 'G-2 ゲスト0 syncApplied>0 (実際=' + env.guests[0].guest.client().syncApplied + ')');
  check(env.guests[1].guest.client().syncApplied > 0, 'G-2 ゲスト1 syncApplied>0 (実際=' + env.guests[1].guest.client().syncApplied + ')');
  check(env.guests[0].guest.view().frame > 0, 'G-2 ゲスト0 view().frame>0 (実際=' + env.guests[0].guest.view().frame + ')');
  check(env.guests[1].guest.view().frame > 0, 'G-2 ゲスト1 view().frame>0 (実際=' + env.guests[1].guest.view().frame + ')');
  check(JSON.stringify(env.guests[0].guest.client().yourIds) === JSON.stringify([1]), 'G-2 ゲスト0 yourIds=[1] (実際=' + JSON.stringify(env.guests[0].guest.client().yourIds) + ')');
  check(JSON.stringify(env.guests[1].guest.client().yourIds) === JSON.stringify([2]), 'G-2 ゲスト1 yourIds=[2] (実際=' + JSON.stringify(env.guests[1].guest.client().yourIds) + ')');
});

// ============================================================
// G-3 ゲスト入力
// ============================================================
countGroup('G-3 ゲスト入力', function () {
  LTS.rng.setSource(mulberry32(1 * 100 + 3));
  var envA = setupHostSide();
  addGuest(envA, 'g0');
  addGuest(envA, 'g1');
  stepJoin(envA);
  stepJoin(envA);
  startMatch(envA, [[1], [2]]);
  var resA = runMatch(envA, 30 * 60 * 20);
  check(resA.timedOut === false, 'G-3 rA timedOut===false');

  LTS.rng.setSource(mulberry32(1 * 100 + 3));
  var envB = setupHostSide();
  addGuest(envB, 'g0');
  addGuest(envB, 'g1');
  stepJoin(envB);
  stepJoin(envB);
  startMatch(envB, [[1], [2]]);
  var turnIdx = 0;
  var resB = runMatch(envB, 30 * 60 * 20, function (env, g, netFrame) {
    if (g === 0 && netFrame % 15 === 0) {
      var v = (turnIdx % 2 === 0) ? 1 : -1;
      turnIdx++;
      env.guests[g].guest.setInput(v);
    }
  });
  check(resB.timedOut === false, 'G-3 rB timedOut===false');

  var ts = [];
  var evts = envB.guests[0].c.events;
  var k = 0;
  while (k < evts.length) {
    var ev = evts[k];
    if (ev.type === 'turn' && ev.id === 1) {
      ts.push((ev.toDir - ev.fromDir + 4) % 4);
    }
    k++;
  }
  check(ts.length >= 4, 'G-3 ゲスト0 id=1 turn 件数>=4 (実際=' + ts.length + ')');
  check(ts.length > 0 && ts[0] === 1, 'G-3 guestTurnSteps[0][1] 先頭が 1 (実際=' + JSON.stringify(ts) + ')');
  var altOk = true;
  var t = 1;
  while (t < ts.length) {
    if (ts[t] === ts[t - 1]) { altOk = false; break; }
    t++;
  }
  check(altOk, 'G-3 guestTurnSteps[0][1] 1/3 交互 (実際=' + JSON.stringify(ts) + ')');
  var all13 = true;
  t = 0;
  while (t < ts.length) {
    if (ts[t] !== 1 && ts[t] !== 3) { all13 = false; break; }
    t++;
  }
  check(all13, 'G-3 guestTurnSteps[0][1] 全要素 1 または 3 (実際=' + JSON.stringify(ts) + ')');
  check(JSON.stringify(pickResult(hostPickResult(envB.sess))) !== JSON.stringify(pickResult(hostPickResult(envA.sess))),
    'G-3 入力が結果に影響 (rA.frame=' + hostPickResult(envA.sess).frame + ' rB.frame=' + hostPickResult(envB.sess).frame + ')');
  check(envB.guests[0].c.hostLost === 0, 'G-3 ゲスト0 onHostLost 0 (実際=' + envB.guests[0].c.hostLost + ')');
  check(envB.guests[0].guest.client().rejectedMsgs === 0, 'G-3 ゲスト0 rejectedMsgs===0 (実際=' + envB.guests[0].guest.client().rejectedMsgs + ')');
  var guest1Turn2 = 0;
  var k2 = 0;
  var evts1 = envB.guests[1].c.events;
  while (k2 < evts1.length) {
    if (evts1[k2].type === 'turn' && evts1[k2].id === 2) { guest1Turn2++; }
    k2++;
  }
  check(guest1Turn2 === 0, 'G-3 ゲスト1 id=2 turn 件数===0 (実際=' + guest1Turn2 + ')');
  check(JSON.stringify(envB.guests[0].guest.client().yourIds) === JSON.stringify([1]), 'G-3 ゲスト0 yourIds=[1] (実際=' + JSON.stringify(envB.guests[0].guest.client().yourIds) + ')');
});

// ============================================================
// G-4 参加の失敗系
// ============================================================
countGroup('G-4 参加の失敗系', function () {

  (function () {
    var env = setupHostSide();
    addGuest(env, 'g0', '9.0.0');
    stepJoin(env);
    stepJoin(env);
    stepJoin(env);
    var g0 = env.guests[0];
    check(g0.c.joinResults.length === 1, 'G-4a joinResults 長 1 (実際=' + g0.c.joinResults.length + '件)');
    check(g0.c.joinResults[0].ok === false && g0.c.joinResults[0].reason === 'version', 'G-4a results[0]={ok:false,reason:"version"} (実際=' + JSON.stringify(g0.c.joinResults[0]) + ')');
    check(g0.guest.status() === 'failed', 'G-4a status failed (実際=' + g0.guest.status() + ')');
    check(g0.guest.client() === null, 'G-4a client null');
    check(g0.guest.view() === null, 'G-4a view null');
    var ex1 = null;
    try {
      for (var i = 0; i < 5; i++) stepJoin(env);
    } catch (e) { ex1 = e; }
    check(ex1 === null, 'G-4a 以後 tick 例外なし (実際=' + (ex1 ? String(ex1) : 'なし') + ')');
    var ex2 = null;
    try { g0.guest.setInput(1); g0.guest.setInput(-1); } catch (e) { ex2 = e; }
    check(ex2 === null, 'G-4a setInput 例外なし (実際=' + (ex2 ? String(ex2) : 'なし') + ')');
  })();

  (function () {
    var env = setupHostSide({ maxGuests: 2 });
    addGuest(env, 'a');
    addGuest(env, 'b');
    stepJoin(env);
    stepJoin(env);
    check(env.accepted.length === 2, 'G-4b accepted 2人 (実際=' + env.accepted.length + '人)');
    addGuest(env, 'c');
    stepJoin(env);
    stepJoin(env);
    var g2 = env.guests[2];
    check(g2.c.joinResults.length === 1 && g2.c.joinResults[0].reason === 'full', 'G-4b 3人目 reason full (実際=' + JSON.stringify(g2.c.joinResults[0]) + ')');
    var lingerSteps = Math.ceil(C.JOIN_REJECT_LINGER_MS / 33) + 6;
    var i = 0;
    while (i < lingerSteps) { stepJoin(env); i++; }
    check(env.ml.clientEnd(g2.index).isClosed() === true, 'G-4b linger 後 transport close (isClosed=' + env.ml.clientEnd(g2.index).isClosed() + ')');
    check(g2.c.joinResults.length === 1, 'G-4b 3人目 joinResults 1回のみ (実際=' + g2.c.joinResults.length + '件)');
    env.join.start();
    addGuest(env, 'd');
    stepJoin(env);
    stepJoin(env);
    var g3 = env.guests[3];
    check(g3.c.joinResults.length === 1 && g3.c.joinResults[0].reason === 'started', 'G-4b 4人目 reason started (実際=' + JSON.stringify(g3.c.joinResults[0]) + ')');
    i = 0;
    while (i < lingerSteps) { stepJoin(env); i++; }
    check(env.ml.clientEnd(g3.index).isClosed() === true, 'G-4b started 後 transport close (isClosed=' + env.ml.clientEnd(g3.index).isClosed() + ')');
    check(g3.c.joinResults.length === 1, 'G-4b 4人目 joinResults 1回のみ (実際=' + g3.c.joinResults.length + '件)');
    check(env.guests[0].guest.status() === 'waiting', 'G-4b ゲストa status waiting (実際=' + env.guests[0].guest.status() + ')');
    check(env.guests[1].guest.status() === 'waiting', 'G-4b ゲストb status waiting (実際=' + env.guests[1].guest.status() + ')');
    check(env.guests[0].c.joinResults.length === 1 && env.guests[0].c.joinResults[0].ok === true, 'G-4b ゲストa joinResults {ok:true} 1件 (実際=' + JSON.stringify(env.guests[0].c.joinResults) + ')');
    check(env.guests[1].c.joinResults.length === 1 && env.guests[1].c.joinResults[0].ok === true, 'G-4b ゲストb joinResults {ok:true} 1件 (実際=' + JSON.stringify(env.guests[1].c.joinResults) + ')');
  })();

  (function () {
    var ml = createMemLink();
    var clk = { v: 0 };
    var joinResults = [];
    var conn = ml.connect();
    var transport = LTS.peertransport.createClientTransport({ conn: conn });
    var guest = LTS.netsession.createGuest({
      transport: transport, name: 't', version: C.GAME_VERSION,
      now: function () { return clk.v; },
      onJoinResult: function (r) { joinResults.push(r); },
      onEvent: function () {}, onLinkChange: function () {}, onHostLost: function () {}
    });
    var i = 0;
    while (i < 320) { guest.tick(); ml.pump(); clk.v += 33; i++; }
    check(joinResults.length === 1, 'G-4c joinResults 長 1 (実際=' + joinResults.length + '件)');
    check(joinResults[0].ok === false && joinResults[0].reason === 'timeout', 'G-4c results[0]={ok:false,reason:"timeout"} (実際=' + JSON.stringify(joinResults[0]) + ')');
    check(guest.status() === 'failed', 'G-4c status failed (実際=' + guest.status() + ')');
    check(guest.client() === null, 'G-4c client null');
    check(guest.view() === null, 'G-4c view null');
  })();

  (function () {
    var env = setupHostSide();
    addGuest(env, 'g0');
    env.ml.disconnect(env.guests[0].index);
    var g0 = env.guests[0];
    check(g0.c.joinResults.length === 1 && g0.c.joinResults[0].reason === 'closed', 'G-4d results[0]={ok:false,reason:"closed"} (実際=' + JSON.stringify(g0.c.joinResults[0]) + ')');
    check(g0.guest.status() === 'failed', 'G-4d status failed (実際=' + g0.guest.status() + ')');
    check(g0.guest.client() === null, 'G-4d client null');
    check(g0.guest.view() === null, 'G-4d view null');
  })();

  (function () {
    // PeerTransport の safeSend は send の失敗を握りつぶす（既知のリスク）。hello が届かない場合は、
    // ホストの hello タイムアウトによるキック（または welcome タイムアウト）で失敗する。
    // env.ml.connect() で作られる接続番号は env.guests.length と一致する（最初の接続＝0）。
    var env = setupHostSide();
    var conn = env.ml.connect();
    env.ml.setSendFail(env.guests.length, 'client', true);
    var transport = LTS.peertransport.createClientTransport({ conn: conn });
    var joinResults = [];
    var firstResultClk = null;
    var guest = LTS.netsession.createGuest({
      transport: transport, name: 'sf', version: C.GAME_VERSION,
      now: function () { return env.clk.v; },
      onJoinResult: function (r) {
        if (joinResults.length === 0) { firstResultClk = env.clk.v; }
        joinResults.push(r);
      },
      onEvent: function () {}, onLinkChange: function () {}, onHostLost: function () {}
    });
    env.guests.push({ index: env.guests.length, conn: conn, transport: transport, guest: guest, c: { joinResults: joinResults, linkHistory: [], hostLost: 0, events: [] } });
    // 1) createGuest の直後: 同期的には何も報告されない
    check(joinResults.length === 0, 'G-4e createGuest直後 joinResults.length===0 (実際=' + joinResults.length + '件)');
    check(guest.status() === 'joining', 'G-4e createGuest直後 status=joining (実際=' + guest.status() + ')');
    check(guest.client() === null, 'G-4e createGuest直後 client null');
    // 2) 結果が出るまで joinResults.length は 0 のまま。結果の時刻 t は hello タイムアウト範囲内
    var resultSeen = false;
    for (var i = 0; i < 400; i++) {
      stepJoin(env);
      if (!resultSeen && joinResults.length === 1) {
        resultSeen = true;
      }
      if (resultSeen && firstResultClk !== null && env.clk.v - firstResultClk > 2500) break;
    }
    check(resultSeen === true, 'G-4e 結果が出ること');
    check(C.JOIN_HELLO_TIMEOUT_SEC * 1000 <= firstResultClk && firstResultClk <= C.JOIN_HELLO_TIMEOUT_SEC * 1000 + 2000,
      'G-4e 結果時刻 firstResultClk=' + firstResultClk + ' ms (helloタイムアウト ' + C.JOIN_HELLO_TIMEOUT_SEC * 1000 + 'ms 範囲内)');
    // 3) 結果: joinResults がちょうど1件で {ok:false, reason:'closed'}、status()==='failed'、client()===null
    check(joinResults.length === 1, 'G-4e joinResults ちょうど1件 (実際=' + joinResults.length + '件)');
    check(joinResults[0].ok === false && joinResults[0].reason === 'closed',
      'G-4e joinResults[0]={ok:false,reason:"closed"} (実際=' + JSON.stringify(joinResults[0]) + ')');
    check(guest.status() === 'failed', 'G-4e status failed (実際=' + guest.status() + ')');
    check(guest.client() === null, 'G-4e client null');
    // 4) 後続の tick() と setInput() で例外なし。さらに clk を 15 秒進めても joinResults は1件のまま（guest.tick を呼び続ける）
    var ex1 = null;
    try {
      for (var i = 0; i < 5; i++) stepJoin(env);
    } catch (e) { ex1 = e; }
    check(ex1 === null, 'G-4e 以後 tick 例外なし (実際=' + (ex1 ? String(ex1) : 'なし') + ')');
    var ex2 = null;
    try { guest.setInput(1); guest.setInput(-1); } catch (e) { ex2 = e; }
    check(ex2 === null, 'G-4e setInput 例外なし (実際=' + (ex2 ? String(ex2) : 'なし') + ')');
    var lenBefore = joinResults.length;
    for (var i = 0; i < 455; i++) { stepJoin(env); } // 15秒 = 15000ms / 33 ≈ 455 ステップ
    check(joinResults.length === lenBefore, 'G-4e 15秒後も joinResults 1件のまま (実際=' + joinResults.length + '件)');
    // 5) ホスト側: join.stats().accepted===0
    check(env.join.stats().accepted === 0, 'G-4e join.stats().accepted===0 (実際=' + env.join.stats().accepted + ')');
  })();
});

// ============================================================
// G-5 destroy
// ============================================================
countGroup('G-5 destroy', function () {

  (function () {
    var env = setupHostSide();
    addGuest(env, 'g0');
    env.guests[0].guest.destroy();
    check(env.guests[0].guest.status() === 'destroyed', 'G-5a destroy直後 status=destroyed (実際=' + env.guests[0].guest.status() + ')');
    // ホスト側の netjoin は hello を受理して welcome を送る（destroy 後も netjoin は残っている）
    var k = 0;
    while (k < 5) { stepJoin(env); k++; }
    check(env.accepted.length === 1, 'G-5a ホスト accepted 1人 (実際=' + env.accepted.length + '人)');
    check(env.guests[0].c.joinResults.length === 0, 'G-5a destroy後に welcome が届いても onJoinResult 未呼出 (実際=' + env.guests[0].c.joinResults.length + '件)');
    check(env.guests[0].guest.client() === null, 'G-5a client null');
    check(env.guests[0].guest.view() === null, 'G-5a view null');
    check(env.guests[0].guest.status() === 'destroyed', 'G-5a status destroyed (実際=' + env.guests[0].guest.status() + ')');
    var ex1 = null;
    try { env.guests[0].guest.tick(); env.guests[0].guest.tick(); } catch (e) { ex1 = e; }
    check(ex1 === null, 'G-5a destroy 後 tick 例外なし (実際=' + (ex1 ? String(ex1) : 'なし') + ')');
    var ex2 = null;
    try { env.guests[0].guest.setInput(1); } catch (e) { ex2 = e; }
    check(ex2 === null, 'G-5a setInput 例外なし (実際=' + (ex2 ? String(ex2) : 'なし') + ')');
  })();

  (function () {
    LTS.rng.setSource(mulberry32(1 * 100 + 3));
    var env = setupHostSide();
    addGuest(env, 'g0');
    addGuest(env, 'g1');
    stepJoin(env);
    stepJoin(env);
    startMatch(env, [[1], [2]]);
    runMatch(env, 80);
    // destroy 前のゲスト0 のコールバック回数を記録
    var ev0Before = env.guests[0].c.events.length;
    var link0Before = env.guests[0].c.linkHistory.length;
    var hl0Before = env.guests[0].c.hostLost;
    env.guests[0].guest.destroy();
    check(env.guests[0].guest.status() === 'destroyed', 'G-5b status destroyed (実際=' + env.guests[0].guest.status() + ')');
    // ゲスト0 の接続を切る（destroy 後）
    env.ml.disconnect(env.guests[0].index);
    // 比較対照: ゲスト1 は destroy せず、同じ ml.disconnect で切る
    env.ml.disconnect(env.guests[1].index);
    runMatch(env, 40);
    // ゲスト1 は切断でコールバックが実際に発火する
    check(env.guests[1].c.hostLost === 1, 'G-5b ゲスト1 onHostLost 1回 (実際=' + env.guests[1].c.hostLost + '回)');
    check(env.guests[1].guest.client().linkState === 'hostDead', 'G-5b ゲスト1 linkState hostDead (実際=' + env.guests[1].guest.client().linkState + ')');
    // ゲスト0 は destroy 後なのでコールバックが増えない（onHostLost 抑止）
    check(env.guests[0].c.hostLost === hl0Before, 'G-5b ゲスト0 onHostLost 増えなし (前=' + hl0Before + ' 後=' + env.guests[0].c.hostLost + ')');
    check(env.guests[0].c.linkHistory.length === link0Before, 'G-5b ゲスト0 onLinkChange 増えなし (前=' + link0Before + ' 後=' + env.guests[0].c.linkHistory.length + ')');
    check(env.guests[0].guest.status() === 'destroyed', 'G-5b ゲスト0 status destroyed (実際=' + env.guests[0].guest.status() + ')');
    // destroy 後に onEvent が発火する状況を作るにはゲスト側の ack が必要で、destroy 後は ack を送らないためホストが待機する。
    // onEvent 抑止の検証は対象外。
  })();

});

// ============================================================
// G-6 ロビー待ち（welcome 後 60 秒待機：ホストは 1 秒ごとに keepAlive を送信）
// ============================================================
countGroup('G-6 ロビー待ち', function () {
  LTS.rng.setSource(mulberry32(1 * 100 + 3));
  var env = setupHostSide();
  env.clk.v = 250000;  // 時計は 0 以外から始める（相対時刻の動作を確かめる）
  addGuest(env, 'g0');
  addGuest(env, 'g1');
  stepJoin(env);
  stepJoin(env);
  check(env.guests[0].guest.status() === 'waiting' && env.guests[1].guest.status() === 'waiting', 'G-6 welcome 後 両ゲスト waiting');
  check(env.guests[0].c.hostLost === 0, 'G-6 onHostLost 0 (待機前)');
  check(env.guests[1].c.hostLost === 0, 'G-6 ゲスト1 onHostLost 0 (待機前)');
  check(env.guests[0].guest.client().linkState === 'ok', 'G-6 ゲスト0 linkState ok (待機前)');
  check(env.guests[1].guest.client().linkState === 'ok', 'G-6 ゲスト1 linkState ok (待機前)');
  // 60秒以上待機。ホスト役はテスト用トランスポート経由で、1秒ごとに
  // { type: 'keepAlive', seq: n }（n は 1 から増える）を両ゲストへ送る。
  var i = 0;
  var lastKeepAliveAt = env.clk.v;
  var keepAliveSeq = 0;
  while (i < Math.ceil(60000 / 33) + 1) {
    if (env.clk.v - lastKeepAliveAt >= 1000) {
      keepAliveSeq++;
      env.ml.clientEnd(env.guests[0].index).emitData(JSON.stringify({ type: 'keepAlive', seq: keepAliveSeq }));
      env.ml.clientEnd(env.guests[1].index).emitData(JSON.stringify({ type: 'keepAlive', seq: keepAliveSeq }));
      lastKeepAliveAt = env.clk.v;
    }
    stepJoin(env);
    i++;
  }
  check(env.guests[0].guest.status() === 'waiting', 'G-6 ゲスト0 60秒後 status waiting (実際=' + env.guests[0].guest.status() + ')');
  check(env.guests[1].guest.status() === 'waiting', 'G-6 ゲスト1 60秒後 status waiting (実際=' + env.guests[1].guest.status() + ')');
  check(env.guests[0].c.hostLost === 0 && env.guests[1].c.hostLost === 0, 'G-6 60秒後 onHostLost 0 (g0=' + env.guests[0].c.hostLost + ' g1=' + env.guests[1].c.hostLost + ')');
  check(env.guests[0].guest.client().linkState === 'ok', 'G-6 ゲスト0 linkState ok (60秒後)');
  check(env.guests[1].guest.client().linkState === 'ok', 'G-6 ゲスト1 linkState ok (60秒後)');
  // 段階5-12e-1b: ゲストから keepAliveAck が seq 順に返ること。rejectedMsgs===0 は維持。
  var expectedAcks = [];
  var k = 0;
  while (k < keepAliveSeq) { expectedAcks.push(k + 1); k++; }
  var g0Acks = JSON.stringify(env.guests[0].c.sentAcks);
  var g1Acks = JSON.stringify(env.guests[1].c.sentAcks);
  var expectedJson = JSON.stringify(expectedAcks);
  check(g0Acks === expectedJson, 'G-6 ゲスト0 keepAliveAck seq 順 (実際=' + g0Acks + ' 期待=' + expectedJson + ')');
  check(g1Acks === expectedJson, 'G-6 ゲスト1 keepAliveAck seq 順 (実際=' + g1Acks + ' 期待=' + expectedJson + ')');
  check(expectedAcks.length > 0, 'G-6 空振り防止(keepAliveAck 件数>0)');
  check(env.guests[0].guest.client().rejectedMsgs === 0, 'G-6 ゲスト0 rejectedMsgs===0 (実際=' + env.guests[0].guest.client().rejectedMsgs + ')');
  check(env.guests[1].guest.client().rejectedMsgs === 0, 'G-6 ゲスト1 rejectedMsgs===0 (実際=' + env.guests[1].guest.client().rejectedMsgs + ')');
  startMatch(env, [[1], [2]]);
  var res = runMatch(env, 30 * 60 * 20);
  check(res.timedOut === false, 'G-6 timedOut===false');
  check(env.guests[0].guest.status() === 'playing', 'G-6 ゲスト0 playing');
  check(env.guests[1].guest.status() === 'playing', 'G-6 ゲスト1 playing');
  check(env.guests[0].guest.view().ended === true, 'G-6 ゲスト0 view.ended===true');
  check(env.guests[1].guest.view().ended === true, 'G-6 ゲスト1 view.ended===true');
  check(env.guests[0].guest.client().aborted === false, 'G-6 ゲスト0 aborted===false');
  check(env.guests[1].guest.client().aborted === false, 'G-6 ゲスト1 aborted===false');
  check(env.guests[0].guest.client().rejectedMsgs === 0, 'G-6 ゲスト0 rejectedMsgs===0 (実際=' + env.guests[0].guest.client().rejectedMsgs + ')');
  check(env.guests[1].guest.client().rejectedMsgs === 0, 'G-6 ゲスト1 rejectedMsgs===0 (実際=' + env.guests[1].guest.client().rejectedMsgs + ')');
});

// ============================================================
// G-6b ロビー待ち: keepAlive なしで LOBBY_HOST_DEAD_SEC の境界を確認
// ============================================================
countGroup('G-6b ロビー待ち keepAlive なし hostDead 境界', function () {
  LTS.rng.setSource(mulberry32(2 * 100 + 3));
  var env = setupHostSide();
  env.clk.v = 250000;  // G-6 と同じ設定（時計は 0 以外から始める）
  addGuest(env, 'g0');
  addGuest(env, 'g1');
  stepJoin(env);
  stepJoin(env);
  check(env.guests[0].guest.status() === 'waiting' && env.guests[1].guest.status() === 'waiting', 'G-6b welcome 後 両ゲスト waiting');
  check(env.guests[0].c.hostLost === 0, 'G-6b onHostLost 0 (待機前)');
  check(env.guests[1].c.hostLost === 0, 'G-6b ゲスト1 onHostLost 0 (待機前)');
  check(env.guests[0].guest.client().linkState === 'ok', 'G-6b ゲスト0 linkState ok (待機前)');
  check(env.guests[1].guest.client().linkState === 'ok', 'G-6b ゲスト1 linkState ok (待機前)');
  // keepAlive は一切送らない（ホストから完全に無音）
  var t0 = env.clk.v;
  // 9.9秒経過しても hostDead にならない
  while (env.clk.v - t0 < 9900) { stepJoin(env); }
  check(env.guests[0].c.hostLost === 0, 'G-6b ゲスト0 9.9秒 onHostLost 0 (実際=' + env.guests[0].c.hostLost + ')');
  check(env.guests[1].c.hostLost === 0, 'G-6b ゲスト1 9.9秒 onHostLost 0 (実際=' + env.guests[1].c.hostLost + ')');
  // 10秒（LOBBY_HOST_DEAD_SEC）経過で hostDead になる（境界）
  while (env.clk.v - t0 < 10100) { stepJoin(env); }
  check(env.guests[0].c.hostLost === 1, 'G-6b ゲスト0 10秒 onHostLost 1 (実際=' + env.guests[0].c.hostLost + ')');
  check(env.guests[1].c.hostLost === 1, 'G-6b ゲスト1 10秒 onHostLost 1 (実際=' + env.guests[1].c.hostLost + ')');
  check(env.guests[0].guest.client().linkState === 'hostDead', 'G-6b ゲスト0 linkState hostDead (実際=' + env.guests[0].guest.client().linkState + ')');
  check(env.guests[1].guest.client().linkState === 'hostDead', 'G-6b ゲスト1 linkState hostDead (実際=' + env.guests[1].guest.client().linkState + ')');
});

// ============================================================
// G-7 切断
// ============================================================
countGroup('G-7 切断', function () {

  (function () {
    LTS.rng.setSource(mulberry32(1 * 100 + 3));
    var env = setupHostSide();
    addGuest(env, 'g0');
    addGuest(env, 'g1');
    stepJoin(env);
    stepJoin(env);
    startMatch(env, [[1], [2]]);
    runMatch(env, 40);
    env.ml.disconnect(env.guests[0].index);
    var g0 = env.guests[0];
    var g1 = env.guests[1];
    var hl1Before = g1.c.hostLost;
    runMatch(env, 60);
    check(g0.c.hostLost === 1, 'G-7a ゲスト0 onHostLost 1回 (実際=' + g0.c.hostLost + '回)');
    check(g0.guest.client().linkState === 'hostDead', 'G-7a ゲスト0 linkState hostDead (実際=' + g0.guest.client().linkState + ')');
    check(g1.c.hostLost === hl1Before, 'G-7a ゲスト1 影響なし (onHostLost ' + hl1Before + '→' + g1.c.hostLost + ')');
    check(g1.guest.client().linkState === 'ok', 'G-7a ゲスト1 linkState ok (実際=' + g1.guest.client().linkState + ')');
    check(g1.guest.status() === 'playing', 'G-7a ゲスト1 status playing (実際=' + g1.guest.status() + ')');
  })();

  (function () {
    var env = setupHostSide();
    addGuest(env, 'g0');
    addGuest(env, 'g1');
    stepJoin(env);
    stepJoin(env);
    env.ml.disconnect(env.guests[0].index);
    var g0 = env.guests[0];
    check(g0.c.hostLost === 1, 'G-7b ゲスト0 onHostLost 1回 (実際=' + g0.c.hostLost + '回)');
    check(g0.guest.status() === 'waiting', 'G-7b ゲスト0 status waiting (まま) (実際=' + g0.guest.status() + ')');
    check(g0.guest.client() !== null && g0.guest.client().inited === false, 'G-7b ゲスト0 client inited false');
    check(g0.guest.client().linkState === 'hostDead', 'G-7b ゲスト0 linkState hostDead (実際=' + g0.guest.client().linkState + ')');
    check(env.guests[1].guest.status() === 'waiting', 'G-7b ゲスト1 status waiting (実際=' + env.guests[1].guest.status() + ')');
  })();

});

// ============================================================
// N-1 ロビーメッセージ: welcome 後の roster が onLobbyMessage に届く
// ============================================================
countGroup('N-1 ロビーメッセージ welcome 後 roster', function () {
  var ml = createMemLink();
  var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
  var clk = { v: 0 };
  var accepted = [];
  var join = LTS.netjoin.createHost({
    transport: peerT,
    version: C.GAME_VERSION,
    maxGuests: 2,
    now: function () { return clk.v; },
    kick: function (peerId) { peerT.closePeer(peerId); },
    onAccept: function (info) { accepted.push({ peerId: info.peerId, name: info.name }); },
    onLeave: function () {}
  });
  var lobbyMsgs = [];
  var conn = ml.connect();
  var transport = LTS.peertransport.createClientTransport({ conn: conn });
  var guest = LTS.netsession.createGuest({
    transport: transport,
    name: 'g0',
    version: C.GAME_VERSION,
    now: function () { return clk.v; },
    onJoinResult: function (r) {},
    onLobbyMessage: function (msg) { lobbyMsgs.push(msg); },
    onEvent: function () {}, onLinkChange: function () {}, onHostLost: function () {}
  });
  function stepN() {
    ml.pump();
    join.tick();
    guest.tick();
    ml.pump();
    clk.v += 33;
  }
  for (var i = 0; i < 10; i++) stepN();
  check(accepted.length === 1, 'N-1 accepted 1人 (実際=' + accepted.length + '人)');
  check(accepted.length > 0, 'N-1 空振り防止(accepted)');
  check(guest.status() === 'waiting', 'N-1 status waiting (実際=' + guest.status() + ')');
  ml.clientEnd(0).emitData(JSON.stringify({ type: 'roster', names: ['Alice', 'Bob'] }));
  for (var i = 0; i < 5; i++) stepN();
  check(lobbyMsgs.length === 1, 'N-1 onLobbyMessage 1回 (実際=' + lobbyMsgs.length + '回)');
  check(lobbyMsgs.length > 0, 'N-1 空振り防止(lobbyMsgs)');
  check(lobbyMsgs[0].type === 'roster' && JSON.stringify(lobbyMsgs[0].names) === JSON.stringify(['Alice', 'Bob']), 'N-1 roster names 一致 (実際=' + JSON.stringify(lobbyMsgs) + ')');
  guest.destroy();
});

// ============================================================
// N-2 ロビーメッセージ: destroy 後の roster は届かない
// ============================================================
countGroup('N-2 ロビーメッセージ destroy 後 roster', function () {
  var ml = createMemLink();
  var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
  var clk = { v: 0 };
  var accepted = [];
  var join = LTS.netjoin.createHost({
    transport: peerT,
    version: C.GAME_VERSION,
    maxGuests: 2,
    now: function () { return clk.v; },
    kick: function (peerId) { peerT.closePeer(peerId); },
    onAccept: function (info) { accepted.push({ peerId: info.peerId, name: info.name }); },
    onLeave: function () {}
  });
  var lobbyMsgs = [];
  var conn = ml.connect();
  var transport = LTS.peertransport.createClientTransport({ conn: conn });
  var guest = LTS.netsession.createGuest({
    transport: transport,
    name: 'g0',
    version: C.GAME_VERSION,
    now: function () { return clk.v; },
    onJoinResult: function (r) {},
    onLobbyMessage: function (msg) { lobbyMsgs.push(msg); },
    onEvent: function () {}, onLinkChange: function () {}, onHostLost: function () {}
  });
  function stepN() {
    ml.pump();
    join.tick();
    guest.tick();
    ml.pump();
    clk.v += 33;
  }
  for (var i = 0; i < 10; i++) stepN();
  guest.destroy();
  ml.clientEnd(0).emitData(JSON.stringify({ type: 'roster', names: ['Alice', 'Bob'] }));
  for (var i = 0; i < 5; i++) stepN();
  check(lobbyMsgs.length === 0, 'N-2 destroy 後 onLobbyMessage 未呼出 (実際=' + lobbyMsgs.length + '回)');
  check(guest.status() === 'destroyed', 'N-2 status destroyed (実際=' + guest.status() + ')');
});

// ============================================================
// N-3 welcome の name/pending を onJoinResult に引き継ぎ（段階6-3）
// ============================================================
countGroup('N-3 welcome name/pending 引き継ぎ', function () {
  LTS.rng.setSource(mulberry32(4 * 100 + 3));

  // ---- N-3a: welcome{name:'ゲスト2'} ----
  (function () {
    var ml = createMemLink();
    var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
    var clk = { v: 250000 };  // 偽時計は 250000 始点
    var join = LTS.netjoin.createHost({
      transport: peerT,
      version: C.GAME_VERSION,
      maxGuests: 2,
      now: function () { return clk.v; },
      kick: function (peerId) { peerT.closePeer(peerId); },
      onAccept: function () {},
      onLeave: function () {}
    });
    var conn = ml.connect();
    var transport = LTS.peertransport.createClientTransport({ conn: conn });
    var joinResults = [];
    var guest = LTS.netsession.createGuest({
      transport: transport,
      name: 'g0',
      version: C.GAME_VERSION,
      now: function () { return clk.v; },
      onJoinResult: function (r) { joinResults.push(r); },
      onEvent: function () {}, onLinkChange: function () {}, onHostLost: function () {}
    });
    ml.clientEnd(0).emitData(JSON.stringify({ type: 'welcome', name: 'ゲスト2' }));
    var r0 = joinResults[0];
    check(joinResults.length === 1, 'N-3a joinResults 長 1 (実際=' + joinResults.length + '件)');
    check(joinResults.length > 0, 'N-3a 空振り防止(joinResults)');
    check(r0 && r0.ok === true && r0.name === 'ゲスト2' && r0.pending === undefined, 'N-3a onJoinResult {ok:true,name:\"ゲスト2\"} (実際=' + JSON.stringify(r0) + ')');
    check(guest.status() === 'waiting', 'N-3a status waiting (実際=' + guest.status() + ')');
    check(guest.client() !== null, 'N-3a client 非 null');
    check(guest.client().inited === false, 'N-3a inited===false');
    guest.destroy();
  })();

  // ---- N-3b: welcome{pending:true,name:'abc'}、その後 room が onLobbyMessage に届く ----
  (function () {
    var ml = createMemLink();
    var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
    var clk = { v: 250000 };
    var join = LTS.netjoin.createHost({
      transport: peerT,
      version: C.GAME_VERSION,
      maxGuests: 2,
      now: function () { return clk.v; },
      kick: function (peerId) { peerT.closePeer(peerId); },
      onAccept: function () {},
      onLeave: function () {}
    });
    var conn = ml.connect();
    var transport = LTS.peertransport.createClientTransport({ conn: conn });
    var joinResults = [];
    var lobbyMsgs = [];
    var roomMsg = { type: 'room', confirmed: true, you: 0,
      slots: [{ name: 'ホスト', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }],
      pending: [{ name: '待機' }],
      swapped: true };
    var guest = LTS.netsession.createGuest({
      transport: transport,
      name: 'g0',
      version: C.GAME_VERSION,
      now: function () { return clk.v; },
      onJoinResult: function (r) { joinResults.push(r); },
      onLobbyMessage: function (msg) { lobbyMsgs.push(msg); },
      onEvent: function () {}, onLinkChange: function () {}, onHostLost: function () {}
    });
    ml.clientEnd(0).emitData(JSON.stringify({ type: 'welcome', pending: true, name: 'abc' }));
    var r0 = joinResults[0];
    check(joinResults.length === 1, 'N-3b joinResults 長 1 (実際=' + joinResults.length + '件)');
    check(joinResults.length > 0, 'N-3b 空振り防止(joinResults)');
    check(r0 && r0.ok === true && r0.pending === true && r0.name === 'abc', 'N-3b onJoinResult {ok:true,pending:true,name:\"abc\"} (実際=' + JSON.stringify(r0) + ')');
    check(guest.status() === 'waiting', 'N-3b status waiting (実際=' + guest.status() + ')');
    check(guest.client() !== null, 'N-3b client 非 null');
    ml.clientEnd(0).emitData(JSON.stringify(roomMsg));
    ml.pump();
    check(lobbyMsgs.length === 1, 'N-3b onLobbyMessage 1回 (実際=' + lobbyMsgs.length + '回)');
    check(lobbyMsgs.length > 0, 'N-3b 空振り防止(lobbyMsgs)');
    var lm0 = lobbyMsgs[0];
    check(lm0 && lm0.type === 'room' && lm0.confirmed === true && lm0.you === 0, 'N-3b room confirmed/you (実際=' + JSON.stringify(lm0) + ')');
    check(lm0 && JSON.stringify(lm0.slots) === JSON.stringify(roomMsg.slots), 'N-3b slots 中身一致');
    check(lm0 && JSON.stringify(lm0.pending) === JSON.stringify(roomMsg.pending), 'N-3b pending 中身一致');
    check(lm0 && lm0.swapped === true, 'N-3b swapped=true キーあり');
    roomMsg.slots[0].name = '変更後';
    roomMsg.pending[0].name = '変更後';
    check(lm0 && lm0.slots[0].name === 'ホスト', 'N-3b slots はコピー（元の書き換えに影響されない）');
    check(lm0 && lm0.pending[0].name === '待機', 'N-3b pending はコピー（元の書き換えに影響されない）');
    guest.destroy();
  })();
// ---- N-3c: 通常 welcome{} → onJoinResult に渡る値のキーは ['ok'] のみ ----
(function () {
  var ml = createMemLink();
  var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
  var clk = { v: 250000 };
  var join = LTS.netjoin.createHost({
    transport: peerT,
    version: C.GAME_VERSION,
    maxGuests: 2,
    now: function () { return clk.v; },
    kick: function (peerId) { peerT.closePeer(peerId); },
    onAccept: function () {},
    onLeave: function () {}
  });
  var conn = ml.connect();
  var transport = LTS.peertransport.createClientTransport({ conn: conn });
  var joinResults = [];
  var guest = LTS.netsession.createGuest({
    transport: transport,
    name: 'g0',
    version: C.GAME_VERSION,
    now: function () { return clk.v; },
    onJoinResult: function (r) { joinResults.push(r); },
    onEvent: function () {}, onLinkChange: function () {}, onHostLost: function () {}
  });
  function stepN() {
    ml.pump();
    join.tick();
    guest.tick();
    ml.pump();
    clk.v += 33;
  }
  for (var i = 0; i < 10; i++) stepN();
  check(joinResults.length === 1, 'N-3c joinResults 長 1 (実際=' + joinResults.length + '件)');
  check(joinResults.length > 0, 'N-3c 空振り防止(joinResults)');
  var r0 = joinResults[0];
  check(r0 && r0.ok === true && Object.keys(r0).join(',') === 'ok', 'N-3c onJoinResult キーが [ok] のみ (実際=' + JSON.stringify(r0) + ')');
  check(guest.status() === 'waiting', 'N-3c status waiting (実際=' + guest.status() + ')');
  guest.destroy();
})();
  });
// ============================================================
// サマリー
// ============================================================
console.log('検証項目数=' + checked + ' 違反=' + violations);
if (violations === 0) {
  console.log('✔ ゲスト端末OK');
} else {
  console.log('✘ 違反あり');
  process.exit(1);
}

