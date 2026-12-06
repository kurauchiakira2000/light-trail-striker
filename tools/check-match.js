// tools/check-match.js — MatchHandle（src/match.ts）の契約テスト（段階5-9a）
// 使い方: node tools/check-match.js
// src / js / index.html / 他の tools は変更しない。tools/check-match.js のみ新規作成。
'use strict';

const path = require('path');
const netsim = require('./netsim');
netsim.loadLTS();
require(path.join(__dirname, '..', 'js', 'session.js'));
require(path.join(__dirname, '..', 'js', 'peertransport.js'));
require(path.join(__dirname, '..', 'js', 'netmux.js'));
require(path.join(__dirname, '..', 'js', 'netjoin.js'));
require(path.join(__dirname, '..', 'js', 'netsession.js'));
require(path.join(__dirname, '..', 'js', 'match.js'));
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

function addGuest(env, name, version, readInput) {
  var index = env.guests.length;
  var conn = env.ml.connect();
  var transport = LTS.peertransport.createClientTransport({ conn: conn });
  var c = { joinResults: [], linkHistory: [], hostLost: 0, events: [] };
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
  var handle = LTS.match.createGuest(guest, { readInput: readInput });
  env.guests.push({ index: index, conn: conn, transport: transport, guest: guest, handle: handle, c: c });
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

function stepMatch(env) {
  env.sess.tick();
  env.ml.pump();
  env.clk.v += 33;
  var g = 0;
  while (g < env.guests.length) {
    env.guests[g].handle.tick();
    env.ml.pump();
    g++;
  }
}

function runMatchHandles(env, maxFrames) {
  var hostEnded = false;
  var endedExtraLoops = 0;
  var netFrames = 0;
  for (var netFrame = 0; netFrame < maxFrames; netFrame++) {
    netFrames = netFrame + 1;
    stepMatch(env);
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
// M-1 ローカル
// ============================================================
countGroup('M-1 ローカル', function () {
  LTS.rng.setSource(mulberry32(1 * 100 + 3));
  var settings = makeSettings(3);
  var session = LTS.session.create({ settings: settings });
  var handle = LTS.match.createLocal(session);
  check(handle.kind === 'local', 'M-1 kind===local (実際=' + handle.kind + ')');
  check(handle.canPause === true, 'M-1 canPause===true');
  check(handle.canRetry === true, 'M-1 canRetry===true');
  check(handle.recordsStats === true, 'M-1 recordsStats===true');
  check(handle.session === session, 'M-1 session 同一');
  check(handle.phase() === 'playing', 'M-1 phase===playing (実際=' + handle.phase() + ')');
  check(handle.view() === session.view, 'M-1 view()===session.view 同一参照');
  check(handle.linkState() === 'ok', 'M-1 linkState===ok (実際=' + handle.linkState() + ')');
  check(handle.hasEnded() === false, 'M-1 開始直後 hasEnded===false');
  check(handle.resultShown() === false, 'M-1 開始直後 resultShown===false');

  var maxTicks = 30 * 60 * 20;
  var ticks = 0;
  while (!handle.hasEnded() && ticks < maxTicks) {
    handle.tick();
    ticks++;
  }
  check(ticks < maxTicks, 'M-1 終了まで到達 (ticks=' + ticks + ' max=' + maxTicks + ')');
  check(handle.hasEnded() === true, 'M-1 終了後 hasEnded===true');
  check(handle.hasEnded() === session.state.ended, 'M-1 hasEnded===session.state.ended');
  check(handle.result().aborted === false, 'M-1 result().aborted===false');
  check(session.state.winner !== null, 'M-1 ガード session.state.winner !== null (実際=' + JSON.stringify(session.state.winner ? session.state.winner.name : null) + ')');
  var expWinner = session.state.winner ? session.state.winner.name : null;
  check(handle.result().winnerName === expWinner, 'M-1 result().winnerName===' + JSON.stringify(expWinner) + ' (実際=' + JSON.stringify(handle.result().winnerName) + ')');
  check(session.state.frame > 0, 'M-1 ガード session.state.frame>0 (実際=' + session.state.frame + ')');

  // 同一シードで handle なしの session.tick() だけで進行した結果と一致
  LTS.rng.setSource(mulberry32(1 * 100 + 3));
  var settings2 = makeSettings(3);
  var session2 = LTS.session.create({ settings: settings2 });
  var rawTicks = 0;
  while (!session2.state.ended && session2.state.frame < 100000) {
    session2.tick();
    rawTicks++;
  }
  check(session2.state.frame === session.state.frame, 'M-1 同一シード frame 一致 (handle=' + session.state.frame + ' raw=' + session2.state.frame + ')');
  check((session2.state.winner ? session2.state.winner.id : null) === (session.state.winner ? session.state.winner.id : null), 'M-1 同一シード winner id 一致');
  check(ticks === rawTicks, 'M-1 handle 経由 tick 回数===raw 回数 (handle=' + ticks + ' raw=' + rawTicks + ')');

  session.state.aborted = true;
  check(handle.result().aborted === true, 'M-1 state.aborted=true 後 result().aborted===true (実際=' + handle.result().aborted + ')');
  session.state.aborted = false;
  check(handle.result().aborted === false, 'M-1 state.aborted=false 後 result().aborted===false (実際=' + handle.result().aborted + ')');
  handle.markResultShown();
  check(handle.resultShown() === true, 'M-1 markResultShown 後 resultShown===true');
  check(session.state.resultShown === true, 'M-1 markResultShown 後 session.state.resultShown===true');

  var viewBefore = handle.view();
  try { handle.destroy(); } catch (e) { check(false, 'M-1 destroy 例外: ' + String(e)); }
  check(handle.view() === viewBefore, 'M-1 destroy 後 view() 同一参照');
});
// ============================================================
// M-2 ゲスト
// ============================================================
countGroup('M-2 ゲスト', function () {
  LTS.rng.setSource(mulberry32(1 * 100 + 3));
  var env = setupHostSide();
  addGuest(env, 'g0');
  addGuest(env, 'g1');
  var h0 = env.guests[0].handle;
  var h1 = env.guests[1].handle;
  check(h0.phase() === 'joining', 'M-2 参加前 phase===joining (実際=' + h0.phase() + ')');
  check(h0.view() === null, 'M-2 参加前 view===null');
  check(h0.linkState() === 'ok', 'M-2 参加前 linkState===ok');
  check(h0.hasEnded() === false, 'M-2 参加前 hasEnded===false');
  check(JSON.stringify(h0.result()) === JSON.stringify({ aborted: false, winnerName: null }), 'M-2 参加前 result()==={aborted:false,winnerName:null} (実際=' + JSON.stringify(h0.result()) + ')');
  check(h1.phase() === 'joining', 'M-2 ゲスト1 参加前 phase===joining');

  stepJoin(env);
  stepJoin(env);
  check(env.guests[0].guest.status() === 'waiting' && env.guests[1].guest.status() === 'waiting', 'M-2 welcome 後 waiting');

  startMatch(env, [[1], [2]]);
  check(h0.phase() === 'playing', 'M-2 試合中 phase===playing (実際=' + h0.phase() + ')');
  check(h1.phase() === 'playing', 'M-2 ゲスト1 試合中 phase===playing');
  check(h0.kind === 'guest', 'M-2 kind===guest');
  check(h0.canPause === false, 'M-2 canPause===false');
  check(h0.canRetry === false, 'M-2 canRetry===false');
  check(h0.recordsStats === false, 'M-2 recordsStats===false');
  check(h0.session === null, 'M-2 session===null');

  var res = runMatchHandles(env, 30 * 60 * 20);
  check(res.timedOut === false, 'M-2 timedOut===false');
  check(h0.hasEnded() === true, 'M-2 終了後 hasEnded===true');
  check(h0.result().aborted === false, 'M-2 終了後 aborted===false');

  var hostWinnerName = env.sess.state.winner ? env.sess.state.winner.name : null;
  check(hostWinnerName !== null, 'M-2 ガード hostWinnerName !== null (実際=' + JSON.stringify(hostWinnerName) + ')');
  check(h0.result().winnerName === hostWinnerName, 'M-2 winnerName===' + JSON.stringify(hostWinnerName) + ' (実際=' + JSON.stringify(h0.result().winnerName) + ')');
  var gv = h0.view();
  var hostWinnerId = env.sess.state.winner ? env.sess.state.winner.id : null;
  var gvWinnerName = gv && gv.players[hostWinnerId] ? gv.players[hostWinnerId].name : null;
  check(h0.result().winnerName === gvWinnerName, 'M-2 ゲスト側 view の winner 名と一致 (handle=' + JSON.stringify(h0.result().winnerName) + ' view=' + JSON.stringify(gvWinnerName) + ')');
  check(h0.linkState() === 'ok', 'M-2 終了後 linkState===ok (実際=' + h0.linkState() + ')');

  check(h0.resultShown() === false, 'M-2 markResultShown 前 resultShown===false');
  h0.markResultShown();
  check(h0.resultShown() === true, 'M-2 markResultShown 後 resultShown===true');
  h0.markResultShown();
  check(h0.resultShown() === true, 'M-2 2回目 markResultShown 後も resultShown===true');
});

// ============================================================
// M-3 ゲスト入力
// ============================================================
countGroup('M-3 ゲスト入力', function () {
  LTS.rng.setSource(mulberry32(1 * 100 + 3));
  var envA = setupHostSide();
  addGuest(envA, 'g0');
  addGuest(envA, 'g1');
  stepJoin(envA);
  stepJoin(envA);
  startMatch(envA, [[1], [2]]);
  runMatchHandles(envA, 30 * 60 * 20);

  LTS.rng.setSource(mulberry32(1 * 100 + 3));
  var envB = setupHostSide();
  var turnIdx = 0;
  var readInputCount = 0;
  var readInputPhases = [];
  var readInput = function () {
    readInputCount++;
    readInputPhases.push(envB.guests[0].handle.phase());
    if (readInputCount % 15 !== 1) return 0;
    var v = (turnIdx % 2 === 0) ? 1 : -1;
    turnIdx++;
    return v;
  };
  addGuest(envB, 'g0', undefined, readInput);
  addGuest(envB, 'g1');
  stepJoin(envB);
  stepJoin(envB);
  var k3 = 0;
  while (k3 < 3) {
    envB.guests[0].handle.tick();
    k3++;
  }
  check(readInputCount === 0, 'M-3 waiting 中 readInput 呼び出し回数===0 (実際=' + readInputCount + ')');
  startMatch(envB, [[1], [2]]);
  var resB = runMatchHandles(envB, 30 * 60 * 20);
  check(resB.timedOut === false, 'M-3 rB timedOut===false');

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
  check(ts.length >= 4, 'M-3 ゲスト0 id=1 turn 件数>=4 (実際=' + ts.length + ')');
  check(ts.length > 0 && ts[0] === 1, 'M-3 先頭が 1 (実際=' + JSON.stringify(ts) + ')');
  var altOk = true;
  var t = 1;
  while (t < ts.length) {
    if (ts[t] === ts[t - 1]) { altOk = false; break; }
    t++;
  }
  check(altOk, 'M-3 1/3 交互 (実際=' + JSON.stringify(ts) + ')');
  var all13 = true;
  t = 0;
  while (t < ts.length) {
    if (ts[t] !== 1 && ts[t] !== 3) { all13 = false; break; }
    t++;
  }
  check(all13, 'M-3 全要素 1 または 3 (実際=' + JSON.stringify(ts) + ')');
  check(JSON.stringify(pickResult(hostPickResult(envB.sess))) !== JSON.stringify(pickResult(hostPickResult(envA.sess))),
    'M-3 入力が結果に影響 (rA.frame=' + hostPickResult(envA.sess).frame + ' rB.frame=' + hostPickResult(envB.sess).frame + ')');
  check(readInputCount > 0, 'M-3 readInput 呼び出し回数>0 (実際=' + readInputCount + ')');
  var phasesAllPlaying = true;
  var p = 0;
  while (p < readInputPhases.length) {
    if (readInputPhases[p] !== 'playing') { phasesAllPlaying = false; break; }
    p++;
  }
  check(phasesAllPlaying, 'M-3 readInput 呼び出し時 phase 常に playing (実際=' + JSON.stringify(readInputPhases) + ')');

  var guest1Turn2 = 0;
  var k2 = 0;
  var evts1 = envB.guests[1].c.events;
  while (k2 < evts1.length) {
    if (evts1[k2].type === 'turn' && evts1[k2].id === 2) { guest1Turn2++; }
    k2++;
  }
  check(guest1Turn2 === 0, 'M-3 ゲスト1 id=2 turn 件数===0 (実際=' + guest1Turn2 + ')');
});
// ============================================================
// M-4 ホスト停止
// ============================================================
countGroup('M-4 ホスト停止', function () {

  (function () {
    LTS.rng.setSource(mulberry32(1 * 100 + 3));
    var env = setupHostSide();
    addGuest(env, 'g0');
    addGuest(env, 'g1');
    stepJoin(env);
    stepJoin(env);
    startMatch(env, [[1], [2]]);
    for (var i = 0; i < 40; i++) stepMatch(env);
    env.ml.disconnect(env.guests[0].index);
    env.ml.pump();
    for (var i = 0; i < 5; i++) stepMatch(env);
    var h0 = env.guests[0].handle;
    var h1 = env.guests[1].handle;
    check(h0.linkState() === 'hostDead', 'M-4a ゲスト0 linkState===hostDead (実際=' + h0.linkState() + ')');
    check(h0.hasEnded() === true, 'M-4a ゲスト0 hasEnded===true');
    check(h0.result().aborted === true, 'M-4a ゲスト0 result().aborted===true');
    check(h0.result().winnerName === null, 'M-4a ゲスト0 result().winnerName===null');
    check(h0.view() !== null, 'M-4a ゲスト0 view() 非 null');
    check(h1.linkState() === 'ok', 'M-4a ゲスト1 linkState===ok (実際=' + h1.linkState() + ')');
    check(h1.hasEnded() === false, 'M-4a ゲスト1 hasEnded===false');
  })();

  (function () {
    LTS.rng.setSource(mulberry32(1 * 100 + 3));
    var env = setupHostSide();
    addGuest(env, 'g0');
    addGuest(env, 'g1');
    stepJoin(env);
    stepJoin(env);
    // startMatch しない（waiting のまま）
    env.ml.disconnect(env.guests[0].index);
    env.ml.pump();
    var h0 = env.guests[0].handle;
    check(h0.linkState() === 'hostDead', 'M-4b waiting ゲスト0 linkState===hostDead (実際=' + h0.linkState() + ')');
    check(h0.hasEnded() === true, 'M-4b waiting ゲスト0 hasEnded===true');
    check(h0.result().aborted === true, 'M-4b waiting ゲスト0 result().aborted===true');
    check(h0.phase() === 'waiting', 'M-4b waiting ゲスト0 phase===waiting (実際=' + h0.phase() + ')');
  })();
});

// ============================================================
// M-5 参加失敗・破棄
// ============================================================
countGroup('M-5 参加失敗・破棄', function () {

  (function () {
    var env = setupHostSide();
    addGuest(env, 'g0', '9.0.0');
    stepJoin(env);
    stepJoin(env);
    stepJoin(env);
    var h0 = env.guests[0].handle;
    check(h0.phase() === 'failed', 'M-5a phase===failed (実際=' + h0.phase() + ')');
    check(h0.view() === null, 'M-5a view===null');
    check(h0.hasEnded() === false, 'M-5a hasEnded===false');
    check(h0.linkState() === 'ok', 'M-5a linkState===ok (実際=' + h0.linkState() + ')');
  })();

  (function () {
    LTS.rng.setSource(mulberry32(1 * 100 + 3));
    var env = setupHostSide();
    addGuest(env, 'g0');
    addGuest(env, 'g1');
    stepJoin(env);
    stepJoin(env);
    startMatch(env, [[1], [2]]);
    runMatchHandles(env, 80);
    var h0 = env.guests[0].handle;
    var viewBefore = h0.view();
    h0.destroy();
    check(h0.phase() === 'destroyed', 'M-5b destroy 後 phase===destroyed (実際=' + h0.phase() + ')');
    var ex1 = null;
    try { h0.tick(); h0.tick(); } catch (e) { ex1 = e; }
    check(ex1 === null, 'M-5b destroy 後 tick 例外なし (実際=' + (ex1 ? String(ex1) : 'なし') + ')');
    check(h0.view() === viewBefore, 'M-5b destroy 後 view() 破棄前と同じ参照');
  })();
});

// ============================================================
// サマリー
// ============================================================
// ============================================================
// M-6 ホスト
// ============================================================

// netsession.createHost を指定の count で作成する（既存 startMatch は count=3 固定のため別途）。
// 既存の setupHostSide / addGuest / stepJoin を流用する。
function startMatchCount(env, count, guestYourIds) {
  env.join.destroy();
  env.join = null;
  var guests = [];
  var g = 0;
  while (g < env.accepted.length) {
    guests.push({ peerId: env.accepted[g].peerId, yourIds: guestYourIds[g] });
    g++;
  }
  var sess = LTS.netsession.createHost({
    settings: makeSettings(count),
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

// ホストハンドル + ゲストセッションを 1 netFrame ぶん進行する（stepMatch に準ずる）。
function stepHostMatch(env, h, guest) {
  h.tick();
  env.ml.pump();
  if (guest) {
    guest.tick();
    env.ml.pump();
  }
  env.clk.v += 33;
}

// ============================================================
// M-6a 構成
// ============================================================
countGroup('M-6a 構成', function () {
  LTS.rng.setSource(mulberry32(6 * 100 + 3));
  var env = setupHostSide();
  addGuest(env, 'g0');
  stepJoin(env);
  stepJoin(env);
  var sess = startMatchCount(env, 3, [[1]]);
  var h = LTS.match.createHost(sess);
  check(h.kind === 'host', 'M-6a kind===host (実際=' + h.kind + ')');
  check(h.canPause === false, 'M-6a canPause===false');
  check(h.canRetry === false, 'M-6a canRetry===false');
  check(h.recordsStats === false, 'M-6a recordsStats===false');
  check(h.phase() === 'playing', 'M-6a phase===playing (実際=' + h.phase() + ')');
  check(h.session === sess, 'M-6a session 渡した NetHostSession と同一');
  check(h.view() === sess.view, 'M-6a view()===session.view 同一参照');
  check(h.linkState() === 'ok', 'M-6a linkState===ok (実際=' + h.linkState() + ')');
  check(h.hasEnded() === false, 'M-6a 開始直後 hasEnded===false');
});

// ============================================================
// M-6b 通し試合
// ============================================================
countGroup('M-6b 通し試合', function () {
  LTS.rng.setSource(mulberry32(7 * 100 + 3));
  var env = setupHostSide();
  addGuest(env, 'g0');
  stepJoin(env);
  stepJoin(env);
  var sess = startMatchCount(env, 3, [[1]]);
  var h = LTS.match.createHost(sess);
  var guest = env.guests[0].guest;

  // 数 tick 進める：frame が進み、view は非 null
  stepHostMatch(env, h, guest);
  stepHostMatch(env, h, guest);
  check(sess.state.frame > 0, 'M-6b frame>0 (実際=' + sess.state.frame + ')');
  check(h.view() !== null, 'M-6b view() 非 null');
  check(h.view() === sess.view, 'M-6b view()===session.view 同一参照');
  check(h.linkState() === 'ok', 'M-6b linkState===ok (実際=' + h.linkState() + ')');

  check(h.hasEnded() === false, 'M-6b 開始直後 hasEnded===false');
  check(h.resultShown() === false, 'M-6b 開始直後 resultShown===false');

  // 試合を最後まで進める
  var hostEnded = false;
  var endedExtraLoops = 0;
  var netFrames = 0;
  var maxFrames = 30 * 60 * 20;
  for (var netFrame = 0; netFrame < maxFrames; netFrame++) {
    netFrames = netFrame + 1;
    stepHostMatch(env, h, guest);
    if (sess.state.ended && !hostEnded) {
      hostEnded = true;
      endedExtraLoops = 0;
    }
    if (hostEnded) {
      endedExtraLoops++;
      if (endedExtraLoops >= 5) break;
    }
  }
  check(netFrames < maxFrames, 'M-6b 終了まで到達 (netFrames=' + netFrames + ')');
  check(sess.state.ended === true, 'M-6b 終了後 state.ended===true');
  check(h.hasEnded() === true, 'M-6b 終了後 hasEnded===true');
  check(h.result().aborted === false, 'M-6b 結果 aborted===false');
  check(sess.state.winner !== null, 'M-6b ガード session.state.winner !== null (実際=' + JSON.stringify(sess.state.winner ? sess.state.winner.name : null) + ')');
  check(h.result().winnerName === sess.state.winner.name, 'M-6b winnerName===' + JSON.stringify(sess.state.winner.name) + ' (実際=' + JSON.stringify(h.result().winnerName) + ')');
  check(h.resultShown() === false, 'M-6b markResultShown 前 resultShown===false');
  h.markResultShown();
  check(h.resultShown() === true, 'M-6b markResultShown 後 resultShown===true');
  check(sess.state.resultShown === true, 'M-6b markResultShown 後 session.state.resultShown===true');
});

// ============================================================
// M-6c 中断（ゲスト切断 → KICK_SEC 経過後 host が kick → aborted で終了）
// ============================================================
countGroup('M-6c 中断', function () {
  LTS.rng.setSource(mulberry32(7 * 100 + 3));
  var env = setupHostSide();
  addGuest(env, 'g0');
  stepJoin(env);
  stepJoin(env);
  // count=2: ホスト側プレイヤー1人 + ゲスト1人。ゲストをキックすると参加者が1人以下になり aborted で中断する。
  var sess = startMatchCount(env, 2, [[1]]);
  var h = LTS.match.createHost(sess);

  // 試合開始直後にゲストを切断（syncOk が二度と届かなくなる）
  env.ml.disconnect(env.guests[0].index);
  env.ml.pump();

  // カウントダウン(90フレーム) + KICK_SEC*FPS(60tick) + 余裕 までホストだけを回す
  var i = 0;
  while (i < 800 && sess.state.ended !== true) {
    h.tick();
    env.ml.pump();
    env.clk.v += 33;
    i++;
  }
  check(sess.state.ended === true, 'M-6c 試合が終了した (ticks=' + i + ')');
  check(sess.state.aborted === true, 'M-6c state.aborted===true (実際=' + sess.state.aborted + ')');
  check(sess.state.winner === null, 'M-6c state.winner===null (実際=' + JSON.stringify(sess.state.winner ? sess.state.winner.name : null) + ')');
  check(h.hasEnded() === true, 'M-6c hasEnded===true');
  check(h.result().aborted === true, 'M-6c result().aborted===true (実際=' + h.result().aborted + ')');
  check(h.result().winnerName === null, 'M-6c result().winnerName===null (実際=' + JSON.stringify(h.result().winnerName) + ')');
});

// ============================================================
// M-6d destroy
// ============================================================
countGroup('M-6d destroy', function () {
  LTS.rng.setSource(mulberry32(8 * 100 + 3));
  var env = setupHostSide();
  addGuest(env, 'g0');
  stepJoin(env);
  stepJoin(env);
  var sess = startMatchCount(env, 3, [[1]]);
  var h = LTS.match.createHost(sess);
  var guest = env.guests[0].guest;

  // destroy 前は tick で frame が進むこと
  stepHostMatch(env, h, guest);
  stepHostMatch(env, h, guest);
  var frameBefore = sess.state.frame;
  stepHostMatch(env, h, guest);
  var frameAfterTick = sess.state.frame;
  check(frameAfterTick > frameBefore, 'M-6d destroy 前 1tick で frame 進む (before=' + frameBefore + ' after=' + frameAfterTick + ')');

  // destroy(): netsession.destroy() を呼ぶ。2 回目も例外にならない（netsession.destroy はフラグ設定のみで冪等）。
  h.destroy();
  var frameAtDestroy = sess.state.frame;
  stepHostMatch(env, h, guest);
  // netsession.destroy() 後は tick() が無効化されるため frame は変化しない
  check(sess.state.frame === frameAtDestroy, 'M-6d destroy 後 tick でも frame 変化なし (=' + sess.state.frame + ')');

  var ex = null;
  try { h.destroy(); } catch (e) { ex = e; }
  check(ex === null, 'M-6d 2 回目の destroy() 例外なし (実際=' + (ex ? String(ex) : 'なし') + ')');
});

// ============================================================
// M-7 ゲスト linkState==='kicked'
// ============================================================
countGroup('M-7 ゲスト linkState===\'kicked\'', function () {
  LTS.rng.setSource(mulberry32(11 * 100 + 3));
  var env = setupHostSide();
  addGuest(env, 'g0');
  addGuest(env, 'g1');
  stepJoin(env);
  stepJoin(env);
  startMatch(env, [[1], [2]]);

  var h0 = env.guests[0].handle;
  var h1 = env.guests[1].handle;

  // a) キック前：正常な状態
  check(h0.linkState() === 'ok', 'M-7a キック前 linkState===ok (実際=' + h0.linkState() + ')');
  check(h0.hasEnded() === false, 'M-7a キック前 hasEnded===false');
  check(h0.result().aborted === false, 'M-7a キック前 result().aborted===false');

  // ホスト→ゲスト（down）を全廃棄。ゲストは sync/hold を受信しなくなり、
  // CLIENT_KICKED_SEC(2s) の無音で linkState === 'kicked' になる（hostDead(5s) より先）。
  env.ml.setDrop(env.guests[0].index, 'down', true);

  var i = 0;
  var maxLoops = 400; // 約13.2s。kicked は 2s 後には到達するはず
  while (i < maxLoops && h0.linkState() !== 'kicked') {
    stepMatch(env);
    i++;
  }
  check(h0.linkState() === 'kicked', 'M-7b kicked に到達 (loops=' + i + ' max=' + maxLoops + ' 実際=' + h0.linkState() + ')');

  if (h0.linkState() === 'kicked') {
    // b) キック後：終了・中断扱い
    check(h0.hasEnded() === true, 'M-7b kick後 hasEnded===true');
    check(h0.result().aborted === true, 'M-7b kick後 result().aborted===true (実際=' + h0.result().aborted + ')');
    check(h0.result().winnerName === null, 'M-7b kick後 result().winnerName===null (実際=' + JSON.stringify(h0.result().winnerName) + ')');

    // 'ok' には戻らない（数 tick 間 kicked を維持）
    var k = 0;
    while (k < 5 && h0.linkState() === 'kicked') {
      stepMatch(env);
      k++;
    }
    check(h0.linkState() === 'kicked', 'M-7b 数tick後も linkState===kicked (実際=' + h0.linkState() + ')');
    check(h0.hasEnded() === true, 'M-7b 数tick後 hasEnded===true');
    check(h0.result().aborted === true, 'M-7b 数tick後 result().aborted===true');

    // c) ホストの試合は継続中：他ゲストは ok のまま、終了していない
    check(h1.linkState() === 'ok', 'M-7c 他ゲスト linkState===ok (実際=' + h1.linkState() + ')');
    check(h1.hasEnded() === false, 'M-7c 他ゲスト hasEnded===false');
  }
});


// ============================================================
// M-8 GuestMatchOptions.ownsGuest
// ============================================================
countGroup('M-8 GuestMatchOptions.ownsGuest', function () {

  // ゲストを playing にまで進める共通ヘルパー（このグループ内でのみ使用）
  function guestToPlaying(env) {
    var loops = 0;
    while (loops < 200 && env.guests[0].guest.status() !== 'playing') {
      stepMatch(env);
      env.clk.v += 33;
      loops++;
    }
    return env.guests[0].guest.status() === 'playing';
  }

  // (a) ownsGuest 未指定 → destroy() で guest.destroy() を呼ぶ（従来どおり）
  (function () {
    LTS.rng.setSource(mulberry32(30 * 100 + 3));
    var env = setupHostSide();
    addGuest(env, 'g0');
    stepJoin(env);
    stepJoin(env);
    startMatch(env, [[1]]);
    check(guestToPlaying(env), 'M-8a ゲスト playing に到達');
    var guest = env.guests[0].guest;
    var handle = LTS.match.createGuest(guest); // ownsGuest 未指定（既定 true）
    handle.destroy();
    check(guest.status() === 'destroyed', 'M-8a 未指定 destroy 後 guest.status()==="destroyed" (実際=' + guest.status() + ')');
  })();

  // (b) ownsGuest === true → 同じく guest.destroy() を呼ぶ
  (function () {
    LTS.rng.setSource(mulberry32(31 * 100 + 3));
    var env = setupHostSide();
    addGuest(env, 'g0');
    stepJoin(env);
    stepJoin(env);
    startMatch(env, [[1]]);
    check(guestToPlaying(env), 'M-8b ゲスト playing に到達');
    var guest = env.guests[0].guest;
    var handle = LTS.match.createGuest(guest, { ownsGuest: true });
    handle.destroy();
    check(guest.status() === 'destroyed', 'M-8b ownsGuest=true destroy 後 guest.status()==="destroyed" (実際=' + guest.status() + ')');
  })();

  // (c) ownsGuest === false → destroy() は guest.destroy() を呼ばない
  //     guest.status() は destroy 前と同じで、guest.tick() が動作し続ける。
  //     続けて guest.destroy() で destroyed になる。
  (function () {
    LTS.rng.setSource(mulberry32(32 * 100 + 3));
    var env = setupHostSide();
    addGuest(env, 'g0');
    stepJoin(env);
    stepJoin(env);
    startMatch(env, [[1]]);
    check(guestToPlaying(env), 'M-8c ゲスト playing に到達');
    var guest = env.guests[0].guest;
    var handle = LTS.match.createGuest(guest, { ownsGuest: false });
    handle.destroy();
    check(guest.status() === 'playing', 'M-8c ownsGuest=false destroy 後 guest.status() 不変 (実際=' + guest.status() + ')');
    // guest.tick() が従来どおり動作する（例外にならず、状態が進む）
    var ex = null;
    try { guest.tick(); } catch (e) { ex = e; }
    check(ex === null, 'M-8c ownsGuest=false destroy 後 guest.tick() 例外なし');
    check(guest.status() === 'playing', 'M-8c ownsGuest=false tick 後も status===playing (実際=' + guest.status() + ')');
    // 続けて guest.destroy() で destroyed になる
    guest.destroy();
    check(guest.status() === 'destroyed', 'M-8c ownsGuest=false guest.destroy() 後 status==="destroyed"');
  })();
});

// ============================================================
// M-9 pings()
// ============================================================
countGroup('M-9 pings()', function () {
  var before = checked;

  // ローカル: 常に空配列。呼ぶたびに別の配列。返した配列を書き換えても次は [] のまま。
  (function () {
    LTS.rng.setSource(mulberry32(50 * 100 + 3));
    var settings = makeSettings(3);
    var session = LTS.session.create({ settings: settings });
    var handle = LTS.match.createLocal(session);
    check(Array.isArray(handle.pings()) && handle.pings().length === 0, 'M-9 ローカル pings()===[]');
    check(handle.pings() !== handle.pings(), 'M-9 ローカル 呼ぶたび別の配列');
    var ret = handle.pings();
    ret.push(999);
    check(handle.pings().length === 0, 'M-9 ローカル 書き換え後も次の pings() は[] (length=' + handle.pings().length + ')');
  })();

  // ホスト: 常に空配列。呼ぶたびに別の配列。
  (function () {
    LTS.rng.setSource(mulberry32(51 * 100 + 3));
    var env = setupHostSide();
    addGuest(env, 'g0');
    stepJoin(env);
    stepJoin(env);
    var sess = startMatchCount(env, 3, [[1]]);
    var handle = LTS.match.createHost(sess);
    check(Array.isArray(handle.pings()) && handle.pings().length === 0, 'M-9 ホスト pings()===[]');
    check(handle.pings() !== handle.pings(), 'M-9 ホスト 呼ぶたび別の配列');
    var ret2 = handle.pings();
    ret2.push(999);
    check(handle.pings().length === 0, 'M-9 ホスト 書き換え後も次の pings() は[] (length=' + handle.pings().length + ')');
  })();

  // ゲスト: 実ホストと接続し、sync が届いた後
  (function () {
    LTS.rng.setSource(mulberry32(52 * 100 + 3));
    var env = setupHostSide();
    addGuest(env, 'g0');
    addGuest(env, 'g1');
    stepJoin(env);
    stepJoin(env);
    startMatch(env, [[1], [2]]);
    var res = runMatchHandles(env, 30 * 60 * 20);
    check(res.timedOut === false, 'M-9 ゲスト timedOut===false');

    var h0 = env.guests[0].handle;
    var guest0 = env.guests[0].guest;
    var c = guest0.client();
    check(c !== null, 'M-9 ゲスト client() 非 null');
    // client() が null の場合、それ以降は client.pings を参照するためここで抜ける。
    // 正常経路（client non-null）では下記の check をすべて実行する。
    if (c === null) return;

    // startMatch(env, [[1], [2]]) により guest0 の yourIds=[1]。自分のスロットは index 1。
    var yourId0 = 1;

    var pings = h0.pings();
    var beforeJson = JSON.stringify(c.pings);
    check(JSON.stringify(pings) === beforeJson, 'M-9 ゲスト pings() の中身===client.pings (client.pings=' + beforeJson + ')');
    check(pings !== c.pings, 'M-9 ゲスト pings() !== client.pings（別オブジェクト＝コピー）');
    check(pings.length === env.sess.state.players.length, 'M-9 ゲスト pings 長さ===プレイヤー数（computePings は state.players.length 分の配列を返す；length=' + pings.length + ' players=' + env.sess.state.players.length + '）');
    // 返した配列を書き換えても、client.pings と次の pings() は変わらない
    pings[0] = 999;
    check(JSON.stringify(h0.pings()) === beforeJson, 'M-9 ゲスト 書き換え後も次の pings() は client.pings と同一');
    check(JSON.stringify(c.pings) === beforeJson, 'M-9 ゲスト 書き換え後も client.pings は不変');
    check(pings[yourId0] !== -1, 'M-9 ゲスト yourIds[0]=' + yourId0 + ' スロット !== -1（ゲストは ackRequired なので owner があり -1 にならない；実際=' + pings[yourId0] + '）');
  })();

  // ゲスト MatchHandle を destroy した後: pings() は例外を投げず、配列を返す（中身は問わない）
  (function () {
    LTS.rng.setSource(mulberry32(53 * 100 + 3));
    var env = setupHostSide();
    addGuest(env, 'g0');
    stepJoin(env);
    stepJoin(env);
    startMatch(env, [[1]]);
    var h0 = env.guests[0].handle;
    h0.destroy();
    var ex = null;
    var pings = null;
    try { pings = h0.pings(); } catch (e) { ex = e; }
    check(ex === null, 'M-9 ゲスト destroy 後 pings() 例外なし（実際=' + (ex ? String(ex) : 'なし') + '）');
    check(Array.isArray(pings), 'M-9 ゲスト destroy 後 pings() は配列である（実際=' + (pings === null ? 'null' : JSON.stringify(pings)) + '）');
  })();

  // F-2: guest.client() が null のスタブで createGuest を呼んでも pings() は安全
  //      構築時には guest のメソッドは呼ばれない（opts のみ参照）。pings() 検証時に client() のみ呼ばれる。
  (function () {
    var stub = { client: function () { return null; } };
    var handle = LTS.match.createGuest(stub);
    var ex = null;
    var p = null;
    try { p = handle.pings(); } catch (e) { ex = e; }
    check(ex === null, 'F-2 client null 時 pings() 例外なし（実際=' + (ex ? String(ex) : 'なし') + '）');
    check(ex === null && Array.isArray(p) && p.length === 0, 'F-2 client null 時 pings()===[]');
    var a = null;
    var b = null;
    try { a = handle.pings(); } catch (e) { ex = e; }
    try { b = handle.pings(); } catch (e) { ex = e; }
    check(ex === null && a !== b, 'F-2 client null 時 pings() は呼ぶたび新しい配列');
  })();

  // 空振り防止：グループ内の check 件数が期待どおり（19件）
  check(checked - before === 19, 'M-9 チェック件数が期待どおり(19)');
});

console.log('検証項目数=' + checked + ' 違反=' + violations);
if (violations === 0) {
  console.log('✔ MatchHandle OK');
} else {
  console.log('✘ 違反あり');
  process.exit(1);
}

