// tools/check-netjoin.js — 参加ハンドシェイク（段階5-7a）の契約テスト
// 使い方: node tools/check-netjoin.js
// src / js / index.html は変更しない。tools/ のみ。
'use strict';

const path = require('path');
const netsim = require('./netsim');
netsim.loadLTS();
require(path.join(__dirname, '..', 'js', 'peertransport.js'));
require(path.join(__dirname, '..', 'js', 'netjoin.js'));
require(path.join(__dirname, '..', 'js', 'netmux.js'));
require(path.join(__dirname, '..', 'js', 'netsession.js'));
const { createMemLink } = require('./memlink');
const { mulberry32 } = require('./netsim');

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

function newEnv(opts) {
  var ml = createMemLink();
  var hostT = LTS.peertransport.createHostTransport({ host: ml.host });
  var clk = { v: 0 };
  var kicks = [];
  var accepts = [];
  var leaves = [];
  var guests = [];
  var connectCount = 0;
  var keepAliveAcks = [];
  var heldAcks = [];
  var roomSetCalls = [];
  // onKeepAliveAck 未指定時は記録用の既定コールバックを設定。noKeepAliveAck===true で未指定（undefined）を再現。
  var onKeepAliveAckCb;
  if (opts && opts.noKeepAliveAck === true) {
    onKeepAliveAckCb = undefined;
  } else {
    onKeepAliveAckCb = (opts && opts.onKeepAliveAck) || function (peerId, seq) { keepAliveAcks.push({ peerId: peerId, seq: seq }); };
  }
  var onHeldKeepAliveAckCb = (opts && opts.onHeldKeepAliveAck) || undefined;
  var onRoomSetCb;
  if (opts && opts.noOnRoomSet === true) {
    onRoomSetCb = undefined;
  } else {
    onRoomSetCb = (opts && opts.onRoomSet) || function (peerId, msg) { roomSetCalls.push({ peerId: peerId, msg: msg }); };
  }
  var join = LTS.netjoin.createHost({
    transport: hostT,
    version: (opts && opts.version) || '1.0.0',
    maxGuests: (opts && opts.maxGuests !== undefined) ? opts.maxGuests : 2,
    now: function () { return clk.v; },
    kick: function (peerId) { kicks.push(peerId); hostT.closePeer(peerId); },
    onAccept: function (info) { accepts.push(info); },
    onLeave: function (info) { leaves.push(info); },
    onInRoom: (opts && opts.onInRoom) || undefined,
    onKeepAliveAck: onKeepAliveAckCb,
    onHeldKeepAliveAck: onHeldKeepAliveAckCb,
    onRoomSet: onRoomSetCb,
    onReady: (opts && opts.onReady) || undefined,
    usedNames: (opts && opts.usedNames) || undefined,
    holdWhen: (opts && opts.holdWhen) || undefined,
    holdFullWhen: (opts && opts.holdFullWhen) || undefined,
    onPending: (opts && opts.onPending) || undefined
  });
  return {
    ml: ml, hostT: hostT, clk: clk, kicks: kicks, accepts: accepts,
    leaves: leaves, join: join, guests: guests, connectCount: connectCount,
    keepAliveAcks: keepAliveAcks, heldAcks: heldAcks, roomSetCalls: roomSetCalls
  };
}

function connectGuest(env, ver, name) {
  var conn = env.ml.connect();
  var index = env.connectCount;
  env.connectCount++;
  var transport = LTS.peertransport.createClientTransport({ conn: conn });
  var results = [];
  var guest = LTS.netjoin.createGuest({
    transport: transport,
    version: ver,
    name: name,
    now: function () { return env.clk.v; },
    onResult: function (r) { results.push(r); }
  });
  env.guests.push(guest);
  return { index: index, conn: conn, transport: transport, results: results, guest: guest };
}

function step(env, n) {
  for (var k = 0; k < n; k++) {
    env.clk.v += 33;
    env.join.tick();
    var g = 0;
    while (g < env.guests.length) {
      env.guests[g].tick();
      g++;
    }
    env.ml.pump();
    env.ml.pump();
  }
}

// ============================================================
// J-1 受理
// ============================================================
countGroup('J-1 受理', function () {
  var env = newEnv();
  var g1 = connectGuest(env, '1.0.0', 'abc');
  step(env, 1);
  check(g1.results.length === 1, 'J-1 results 長が 1 であること (実際=' + g1.results.length + '件)');
  check(g1.results.length > 0, 'J-1 空振り防止(results)');
  check(g1.results[0].ok === true, 'J-1 results[0].ok===true であること');
  var acc = env.join.accepted();
  check(acc.length === 1, 'J-1 accepted() 長が 1 であること (実際=' + acc.length + '件)');
  check(acc.length > 0, 'J-1 空振り防止(accepted)');
  check(acc[0].peerId === 1 && acc[0].name === 'abc', 'J-1 accepted()[0]={peerId:1,name:"abc"} であること (実際=' + JSON.stringify(acc[0]) + ')');
  check(env.accepts.length === 1, 'J-1 accepts 長が 1 であること (実際=' + env.accepts.length + '件)');
  check(env.accepts.length > 0, 'J-1 空振り防止(accepts)');
  check(env.accepts[0].peerId === 1 && env.accepts[0].name === 'abc', 'J-1 accepts[0]={peerId:1,name:"abc"} であること');
  check(env.join.stats().accepted === 1, 'J-1 stats().accepted===1 であること (実際=' + env.join.stats().accepted + ')');
  check(env.join.stats().hello === 1, 'J-1 stats().hello===1 であること (実際=' + env.join.stats().hello + ')');
  check(env.kicks.length === 0, 'J-1 kicks が空であること (実際=' + env.kicks.length + '件)');

  var g2 = connectGuest(env, '1.0.5', 'def');
  step(env, 10);
  check(g2.results.length === 1, 'J-1 パッチ違いゲスト results 長が 1 であること (実際=' + g2.results.length + '件)');
  check(g2.results.length > 0, 'J-1 空振り防止(g2 results)');
  check(g2.results[0].ok === true, 'J-1 パッチ違いゲスト results[0].ok===true であること');
  var acc2 = env.join.accepted();
  check(acc2.length === 2, 'J-1 パッチ違い後 accepted() 長が 2 であること (実際=' + acc2.length + '件)');
  check(acc2.length > 0, 'J-1 空振り防止(acc2)');
  check(env.join.stats().accepted === 2, 'J-1 パッチ違い後 stats().accepted===2 であること');
});

// ============================================================
// J-2 バージョン不一致拒否
// ============================================================
countGroup('J-2 バージョン不一致拒否', function () {
  var env = newEnv();
  var g1 = connectGuest(env, '1.1.0', 'v1');
  step(env, 1);
  check(g1.results.length === 1, 'J-2 1人目 results 長が 1 であること (実際=' + g1.results.length + '件)');
  check(g1.results.length > 0, 'J-2 空振り防止(g1 results)');
  check(g1.results[0].ok === false && g1.results[0].reason === 'version', 'J-2 1人目 results[0]={ok:false,reason:"version"} であること');
  check(env.join.accepted().length === 0, 'J-2 1人目後 accepted() が空であること');
  check(env.join.stats().rejectedVersion === 1, 'J-2 stats().rejectedVersion===1 であること (実際=' + env.join.stats().rejectedVersion + ')');
  check(env.accepts.length === 0, 'J-2 accepts が空であること');

  check(env.kicks.length === 0, 'J-2 reject 直後 kicks が空であること (実際=' + env.kicks.length + '件)');
  check(env.ml.clientEnd(g1.index).isClosed() === false, 'J-2 reject 直後接続が閉じていないこと');

  step(env, 5);
  check(env.kicks.length === 0, 'J-2 linger 未満(165ms) kicks が空であること (実際=' + env.kicks.length + '件)');
  check(env.kicks.length === 0, 'J-2 空振り防止(kicks 165ms)');
  check(env.ml.clientEnd(g1.index).isClosed() === false, 'J-2 linger 未満接続が閉じていないこと');

  step(env, 20);
  check(env.kicks.length === 0, 'J-2 linger 未満(825ms) kicks が空であること (実際=' + env.kicks.length + '件)');
  check(env.kicks.length === 0, 'J-2 空振り防止(kicks 825ms)');
  check(env.ml.clientEnd(g1.index).isClosed() === false, 'J-2 linger 未満接続が閉じていないこと');

  step(env, 6);
  check(env.kicks.length === 1, 'J-2 linger 後 kicks 長が 1 であること (実際=' + env.kicks.length + '件)');
  check(env.kicks.length > 0, 'J-2 空振り防止(kicks)');
  check(env.kicks[0] === 1, 'J-2 kicks[0]===1 であること');
  check(env.ml.clientEnd(g1.index).isClosed() === true, 'J-2 linger 後接続が閉じていること');

  var kicksBefore = env.kicks.length;
  step(env, 10);
  check(env.kicks.length === kicksBefore, 'J-2 追加 step でも kicks が増えないこと (実際=' + env.kicks.length + ')');

  var env2 = newEnv();
  var g2 = connectGuest(env2, '2.0.0', 'v2');
  step(env2, 1);
  check(g2.results.length === 1, 'J-2 2人目 results 長が 1 であること (実際=' + g2.results.length + '件)');
  check(g2.results.length > 0, 'J-2 2人目 空振り防止(results)');
  check(g2.results[0].ok === false && g2.results[0].reason === 'version', 'J-2 2人目 results[0]={ok:false,reason:"version"} であること');
  check(env2.join.stats().rejectedVersion === 1, 'J-2 2人目 stats().rejectedVersion===1 であること');

  check(g2.results.length === 1, 'J-2 2人目結果が1件のままであること (実際=' + g2.results.length + '件)');
});

// ============================================================
// J-3 満席拒否
// ============================================================
countGroup('J-3 満席拒否', function () {
  var env = newEnv({ maxGuests: 2 });
  var g1 = connectGuest(env, '1.0.0', 'a');
  var g2 = connectGuest(env, '1.0.0', 'b');
  var g3 = connectGuest(env, '1.0.0', 'c');
  step(env, 1);
  var acc = env.join.accepted();
  check(acc.length === 2, 'J-3 1・2人目受理後 accepted() 長が 2 であること (実際=' + acc.length + '件)');
  check(acc.length > 0, 'J-3 空振り防止(acc)');
  check(env.join.stats().rejectedFull === 1, 'J-3 3人目前 stats().rejectedFull===1 であること (実際=' + env.join.stats().rejectedFull + ')');
  check(g3.results.length === 1, 'J-3 3人目 results 長が 1 であること (実際=' + g3.results.length + '件)');
  check(g3.results.length > 0, 'J-3 3人目 空振り防止(results)');
  check(g3.results[0].ok === false && g3.results[0].reason === 'full', 'J-3 3人目 results[0]={ok:false,reason:"full"} であること');
  check(env.join.stats().rejectedFull === 1, 'J-3 stats().rejectedFull===1 であること (実際=' + env.join.stats().rejectedFull + ')');

  var env2 = newEnv({ maxGuests: 0 });
  var h1 = connectGuest(env2, '1.0.0', 'x');
  step(env2, 1);
  check(h1.results.length === 1, 'J-3 maxGuests=0 1人目 results 長が 1 であること (実際=' + h1.results.length + '件)');
  check(h1.results.length > 0, 'J-3 maxGuests=0 空振り防止(results)');
  check(h1.results[0].ok === false && h1.results[0].reason === 'full', 'J-3 maxGuests=0 results[0]={ok:false,reason:"full"} であること');
  check(env2.join.accepted().length === 0, 'J-3 maxGuests=0 accepted() が空であること');

  env.ml.disconnect(g1.index);
  step(env, 1);
  check(env.leaves.length === 1, 'J-3 切断後 leaves 長が 1 であること (実際=' + env.leaves.length + '件)');
  check(env.leaves.length > 0, 'J-3 空振り防止(leaves)');
  check(env.leaves[0].peerId === 1 && env.leaves[0].name === 'a', 'J-3 leaves[0]={peerId:1,name:"a"} であること');
  var accAfter = env.join.accepted();
  check(accAfter.length === 1, 'J-3 切断後 accepted() 長が 1 であること (実際=' + accAfter.length + '件)');
  check(accAfter.length > 0, 'J-3 空振り防止(accAfter)');
  check(accAfter[0].peerId === 2 && accAfter[0].name === 'b', 'J-3 切断後 accepted()[0]={peerId:2,name:"b"} であること');
  var g4 = connectGuest(env, '1.0.0', 'd');
  step(env, 1);
  var accFinal = env.join.accepted();
  check(accFinal.length === 2, 'J-3 4人目受理後 accepted() 長が 2 であること (実際=' + accFinal.length + '件)');
  check(accFinal.length > 0, 'J-3 空振り防止(accFinal)');
  check(accFinal[1].peerId === 4 && accFinal[1].name === 'd', 'J-3 4人目 accepted()[1]={peerId:4,name:"d"} であること');
  check(env.join.stats().accepted === 3, 'J-3 累計 stats().accepted===3 であること');
});

// ============================================================
// J-4 開始後拒否
// ============================================================
countGroup('J-4 開始後拒否', function () {
  var env = newEnv();
  var g1 = connectGuest(env, '1.0.0', 'a');
  step(env, 1);
  check(env.join.accepted().length === 1, 'J-4 1人目受理済みであること');
  env.join.start();

  var g2 = connectGuest(env, '1.0.0', 'b');
  step(env, 1);
  check(g2.results.length === 1, 'J-4 started 後 results 長が 1 であること (実際=' + g2.results.length + '件)');
  check(g2.results.length > 0, 'J-4 空振り防止(results)');
  check(g2.results[0].ok === false && g2.results[0].reason === 'started', 'J-4 results[0]={ok:false,reason:"started"} であること');
  check(env.join.stats().rejectedStarted === 1, 'J-4 stats().rejectedStarted===1 であること (実際=' + env.join.stats().rejectedStarted + ')');

  var g3 = connectGuest(env, '1.1.0', 'c');
  step(env, 1);
  check(g3.results.length === 1, 'J-4 started+version 不一致 results 長が 1 であること (実際=' + g3.results.length + '件)');
  check(g3.results.length > 0, 'J-4 空振り防止(results3)');
  check(g3.results[0].ok === false && g3.results[0].reason === 'started', 'J-4 started 優先 results[0]={ok:false,reason:"started"} であること');

  var env2 = newEnv({ maxGuests: 1 });
  var s1 = connectGuest(env2, '1.0.0', 's1');
  step(env2, 1);
  check(env2.join.accepted().length === 1, 'J-4 env2 1人目受理済みであること');
  env2.join.start();
  var s2 = connectGuest(env2, '1.0.0', 's2');
  step(env2, 1);
  check(s2.results.length === 1, 'J-4 started+満席 results 長が 1 であること (実際=' + s2.results.length + '件)');
  check(s2.results.length > 0, 'J-4 空振り防止(s2 results)');
  check(s2.results[0].ok === false && s2.results[0].reason === 'started', 'J-4 started+満席 results[0]={ok:false,reason:"started"} であること');

  var env3 = newEnv({ maxGuests: 1 });
  var v1 = connectGuest(env3, '1.0.0', 'v1');
  step(env3, 1);
  check(env3.join.accepted().length === 1, 'J-4 env3 1人目受理済みであること');
  var v2 = connectGuest(env3, '1.1.0', 'v2');
  step(env3, 1);
  check(v2.results.length === 1, 'J-4 version+満席 results 長が 1 であること (実際=' + v2.results.length + '件)');
  check(v2.results.length > 0, 'J-4 空振り防止(v2 results)');
  check(v2.results[0].ok === false && v2.results[0].reason === 'version', 'J-4 version+満席 results[0]={ok:false,reason:"version"} であること');
});

// ============================================================
// J-5 不正な hello
// ============================================================
countGroup('J-5 不正な hello', function () {
  var invalidNames = ['a b', 'a\u0001b', 'あいうえおかa', '12345678901234567890123456789012345678901234567890123456789012'];
  var i = 0;
  while (i < invalidNames.length) {
    var env = newEnv();
    var g = connectGuest(env, '1.0.0', invalidNames[i]);
    step(env, 1);
    check(g.results.length === 1 && g.results[0].ok === false && g.results[0].reason === 'closed', 'J-5a name=' + JSON.stringify(invalidNames[i]) + ' results[0]={ok:false,reason:"closed"} であること (実際=' + JSON.stringify(g.results) + ')');
    check(env.kicks.length === 1, 'J-5a name=' + JSON.stringify(invalidNames[i]) + ' kicks 長が 1 であること (実際=' + env.kicks.length + '件)');
    check(env.kicks.length > 0, 'J-5a 空振り防止(kicks)');
    check(env.kicks[0] === 1, 'J-5a kicks[0]===1 であること');
    check(env.join.accepted().length === 0, 'J-5a accepted() が空であること');
    check(env.join.stats().invalid >= 1, 'J-5a stats().invalid が増えていること (実際=' + env.join.stats().invalid + ')');
    check(env.ml.clientEnd(g.index).isClosed() === true, 'J-5a 接続が閉じていること');
    i++;
  }
  // 数値名 → checkName が not_string で拒否
  (function () {
    var env = newEnv();
    var conn = env.ml.connect();
    var index = env.connectCount;
    env.connectCount++;
    var transport = LTS.peertransport.createClientTransport({ conn: conn });
    var results = [];
    var guest = LTS.netjoin.createGuest({
      transport: transport,
      version: "1.0.0",
      name: 123,
      now: function () { return env.clk.v; },
      onResult: function (r) { results.push(r); }
    });
    env.guests.push(guest);
    step(env, 1);
    check(results.length === 1 && results[0].ok === false && results[0].reason === "closed", "J-5a name=123 results closed 件数=" + results.length);
    check(env.kicks.length === 1, "J-5a name=123 kicks 件数=" + env.kicks.length);
    check(env.kicks.length > 0, "J-5a name=123 空振り防止(kicks)");
    check(env.kicks[0] === 1, "J-5a name=123 kicks[0]===1");
    check(env.join.accepted().length === 0, "J-5a name=123 accepted 件数=" + env.join.accepted().length);
    check(env.join.stats().invalid >= 1, "J-5a name=123 invalid=" + env.join.stats().invalid);
    check(env.ml.clientEnd(index).isClosed() === true, "J-5a name=123 closed");
  })();

  var envB = newEnv();
  var connB = envB.ml.connect();
  var indexB = envB.connectCount;
  envB.connectCount++;
  envB.ml.hostEnd(indexB).emitData(JSON.stringify({ type: 'syncOk', cycle: 1, input: 0 }));
  envB.ml.hostEnd(indexB).emitData(JSON.stringify({ type: 'keepAliveAck', seq: 1 }));
  envB.ml.hostEnd(indexB).emitData(JSON.stringify({ type: 'resync' }));
  step(envB, 1);
  check(envB.join.stats().ignored >= 3, 'J-5b stats().ignored が増えていること (実際=' + envB.join.stats().ignored + ')');
  check(envB.join.accepted().length === 0, 'J-5b accepted() が空であること');
  check(envB.kicks.length === 0, 'J-5b kicks が空であること');
  check(envB.ml.clientEnd(indexB).isClosed() === false, 'J-5b 接続が閉じていないこと');

  var transportB = LTS.peertransport.createClientTransport({ conn: connB });
  transportB.send({ type: 'hello', version: '1.0.0', name: 'pending-ok' });
  step(envB, 1);
  check(envB.join.accepted().length === 1, 'J-5b 正しい hello 後 accepted() 長が 1 であること (実際=' + envB.join.accepted().length + '件)');
  check(envB.join.accepted().length > 0, 'J-5b 空振り防止(accepted)');
  check(envB.join.accepted()[0].name === 'pending-ok', 'J-5b accepted()[0].name==="pending-ok" であること');

  var envC = newEnv();
  var gC = connectGuest(envC, '1.0.0', 'original');
  step(envC, 1);
  check(envC.join.accepted().length === 1, 'J-5c 1回目の受理済みであること');
  gC.transport.send({ type: 'hello', version: '1.0.0', name: 'zzz' });
  step(envC, 1);
  check(envC.join.stats().ignored >= 1, 'J-5c stats().ignored が増えていること (実際=' + envC.join.stats().ignored + ')');
  var accC = envC.join.accepted();
  check(accC.length === 1, 'J-5c 二重 hello 後 accepted() 長が 1 であること (実際=' + accC.length + '件)');
  check(accC.length > 0, 'J-5c 空振り防止(accC)');
  check(accC[0].name === 'original', 'J-5c accepted()[0].name は元のまま "original" であること');
  check(envC.accepts.length === 1, 'J-5c accepts が1件のままであること (実際=' + envC.accepts.length + '件)');

  var envD = newEnv();
  var gD = connectGuest(envD, '1.0.0', 'peercheck');
  gD.transport.send({ type: 'hello', version: '1.0.0', name: 'peercheck', peerId: 999 });
  step(envD, 1);
  var accD = envD.join.accepted();
  check(accD.length === 1, 'J-5d accepted() 長が 1 であること (実際=' + accD.length + '件)');
  check(accD.length > 0, 'J-5d 空振り防止(accD)');
  check(accD[0].peerId === 1, 'J-5d accepted()[0].peerId===1 であること (実際のpeerId)');
  check(accD[0].peerId !== 999, 'J-5d accepted()[0].peerId !== 999 であること');

  var invalidVersions = ['abc', 123];
  var j = 0;
  while (j < invalidVersions.length) {
    var envE = newEnv();
    var ge = connectGuest(envE, String(invalidVersions[j]), 'ver');
    step(envE, 1);
    check(ge.results.length === 1, 'J-5e version=' + JSON.stringify(invalidVersions[j]) + ' results 長が 1 であること (実際=' + ge.results.length + '件)');
    check(ge.results.length > 0, 'J-5e 空振り防止(results)');
    check(ge.results[0].ok === false && ge.results[0].reason === 'version', 'J-5e results[0]={ok:false,reason:"version"} であること');
    check(envE.join.stats().rejectedVersion >= 1, 'J-5e stats().rejectedVersion が増えていること (実際=' + envE.join.stats().rejectedVersion + ')');
    j++;
  }
});

// ============================================================
// J-6 hello タイムアウト
// ============================================================
countGroup('J-6 hello タイムアウト', function () {
  var env = newEnv();
  var conn = env.ml.connect();
  var index = env.connectCount;
  env.connectCount++;
  var stepsBefore = Math.floor((5000 - 33) / 33);
  step(env, stepsBefore);
  check(env.kicks.length === 0, 'J-6 タイムアウト直前 kicks が空であること (実際=' + env.kicks.length + '件)');
  step(env, 152);
  check(env.kicks.length === 1, 'J-6 タイムアウト後 kicks 長が 1 であること (実際=' + env.kicks.length + '件)');
  check(env.kicks.length > 0, 'J-6 空振り防止(kicks)');
  check(env.kicks[0] === 1, 'J-6 kicks[0]===1 であること');
  check(env.join.stats().timeouts === 1, 'J-6 stats().timeouts===1 であること (実際=' + env.join.stats().timeouts + ')');
  check(env.ml.clientEnd(index).isClosed() === true, 'J-6 接続が閉じていること');

  var env2 = newEnv();
  var g2 = connectGuest(env2, '1.0.0', 'ok');
  step(env2, 1);
  check(env2.join.accepted().length === 1, 'J-6 env2 受理済みであること');
  step(env2, 200);
  check(env2.kicks.length === 0, 'J-6 受理済みゲスト kicks が空であること (実際=' + env2.kicks.length + '件)');
});

// ============================================================
// J-7 ゲスト側の結果通知（1回だけ）
// ============================================================
countGroup('J-7 ゲスト側の結果通知', function () {
  (function () {
    var env = newEnv();
    var g = connectGuest(env, '1.0.0', 'closed-test');
    env.ml.disconnect(g.index);
    check(g.results.length === 1, 'J-7a results 長が 1 であること (実際=' + g.results.length + '件)');
    var resultsBefore = g.results.length;
    step(env, 5);
    check(g.results.length === resultsBefore, 'J-7a disconnect 後 step でも results が増えないこと (実際=' + g.results.length + ')');
    check(g.results.length > 0, 'J-7a 空振り防止(results)');
    check(g.results[0].ok === false && g.results[0].reason === 'closed', 'J-7a results[0]={ok:false,reason:"closed"} であること');
  })();

  (function () {
    var env = newEnv();
    env.join.destroy();
    var g = connectGuest(env, '1.0.0', 'timeout-test');
    step(env, 1);
    check(g.results.length === 0, 'J-7b タイムアウト前 results が空であること (実際=' + g.results.length + '件)');
    var stepsToTimeout = Math.ceil(10000 / 33);
    step(env, stepsToTimeout);
    check(g.results.length === 1, 'J-7b タイムアウト後 results 長が 1 であること (実際=' + g.results.length + '件)');
    check(g.results.length > 0, 'J-7b 空振り防止(results2)');
    check(g.results[0].ok === false && g.results[0].reason === 'timeout', 'J-7b results[0]={ok:false,reason:"timeout"} であること');
    var resultsBefore = g.results.length;
    step(env, 10);
    check(g.results.length === resultsBefore, 'J-7b タイムアウト後結果が増えないこと (実際=' + g.results.length + ')');
  })();

  (function () {
    var env = newEnv();
    var g = connectGuest(env, '1.0.0', 'welcome-ok');
    step(env, 1);
    check(g.results.length === 1, 'J-7c welcome 受信済みであること');
    env.ml.disconnect(g.index);
    step(env, 5);
    check(g.results.length === 1, 'J-7c 切断後 results が増えないこと (実際=' + g.results.length + '件)');
  })();

  (function () {
    var env = newEnv();
    var g = connectGuest(env, '1.0.0', 'destroy-test');
    g.guest.destroy();
    step(env, 1);
    check(g.results.length === 0, 'J-7d destroy 後 results が空であること (実際=' + g.results.length + '件)');
  })();

  (function () {
    var env = newEnv();
    var g = connectGuest(env, '1.0.0', 'bogus-test');
    // step を行わず bogus reject を注入（welcome が来る前）
    env.ml.clientEnd(g.index).emitData(JSON.stringify({ type: 'reject', reason: 'bogus' }));
    check(g.results.length === 0, 'J-7e bogus reject 注入後 results が空であること (実際=' + g.results.length + '件)');
    check(g.results.length === 0, 'J-7e 空振り防止(results 0件)');
    // step で通常の welcome が届く
    step(env, 1);
    check(g.results.length === 1, 'J-7e welcome 後 results 長が 1 であること (実際=' + g.results.length + '件)');
    check(g.results.length > 0, 'J-7e 空振り防止(results)');
    check(g.results[0].ok === true, 'J-7e results[0].ok===true であること');
  })();
});

countGroup('J-7f ゲストsend失敗（hello 不達→ホスト側 timeout kick で closed）', function () {
  var env = newEnv();
  var conn = env.ml.connect();
  var index = env.connectCount;
  env.connectCount++;
  env.ml.setSendFail(index, 'client', true);
  var transport = LTS.peertransport.createClientTransport({ conn: conn });
  var results = [];
  var guest = LTS.netjoin.createGuest({
    transport: transport,
    version: '1.0.0',
    name: 'sendfail',
    now: function () { return env.clk.v; },
    onResult: function (r) { results.push(r); }
  });
  env.guests.push(guest);
  // hello が届かないため welcome が来ず、ホスト側の hello タイムアウトで kick → closed
  var stepsToWelcomeTimeout = Math.ceil(LTS.config.JOIN_WELCOME_TIMEOUT_SEC * 1000 / 33);
  step(env, stepsToWelcomeTimeout);
  check(results.length === 1, 'J-7f results 長が 1 であること (実際=' + results.length + '件)');
  check(results.length > 0, 'J-7f 空振り防止(results)');
  check(results[0].ok === false && results[0].reason === 'closed', 'J-7f results[0]={ok:false,reason:"closed"} であること');
  check(results[0].reason !== 'timeout', 'J-7f results[0].reason !== "timeout" であること');
  check(env.join.stats().hello === 0, 'J-7f stats().hello === 0 であること (実際=' + env.join.stats().hello + ')');
  check(env.join.stats().timeouts === 1, 'J-7f stats().timeouts === 1 であること (実際=' + env.join.stats().timeouts + ')');
  check(env.join.accepted().length === 0, 'J-7f accepted() が空であること');
  check(env.kicks.length === 1, 'J-7f kicks 長が 1 であること (実際=' + env.kicks.length + '件)');
  check(env.kicks.length > 0, 'J-7f 空振り防止(kicks)');
  check(env.kicks[0] === 1, 'J-7f kicks[0]===1 であること');
  var resultsBefore = results.length;
  step(env, 10);
  check(results.length === resultsBefore, 'J-7f 追加 step でも results が増えないこと (実際=' + results.length + ')');
});

// ============================================================
// J-8 destroy
// ============================================================
countGroup('J-8 destroy', function () {
  var env = newEnv();
  env.join.destroy();
  var g = connectGuest(env, '1.0.0', 'destroy-host');
  step(env, 1);
  check(env.join.accepted().length === 0, 'J-8 destroy 後 accepted() が空であること');
  check(env.join.stats().hello === 0, 'J-8 stats().hello が増えていないこと (実際=' + env.join.stats().hello + ')');
  check(env.kicks.length === 0, 'J-8 kicks が増えていないこと (実際=' + env.kicks.length + '件)');
  check(env.ml.clientEnd(g.index).isClosed() === false, 'J-8 接続が閉じていないこと');
});

// ============================================================
// J-9 統合
// ============================================================
countGroup('J-9 統合', function () {
  var env = newEnv();
  var g1 = connectGuest(env, '1.0.0', 'g1');
  var g2 = connectGuest(env, '1.1.0', 'g2');
  var g3 = connectGuest(env, '1.0.0', 'g3');
  step(env, 1);
  check(g1.results.length === 1 && g1.results[0].ok === true, 'J-9 g1 受理であること');
  check(g2.results.length === 1 && g2.results[0].ok === false && g2.results[0].reason === 'version', 'J-9 g2 version 拒否であること');
  check(g3.results.length === 1 && g3.results[0].ok === true, 'J-9 g3 受理であること');
  var acc = env.join.accepted();
  check(acc.length === 2, 'J-9 accepted() 長が 2 であること (実際=' + acc.length + '件)');
  check(acc.length > 0, 'J-9 空振り防止(acc)');
  check(acc[0].peerId === 1 && acc[0].name === 'g1', 'J-9 acc[0]={peerId:1,name:"g1"} であること');
  check(acc[1].peerId === 3 && acc[1].name === 'g3', 'J-9 acc[1]={peerId:3,name:"g3"} であること');

  env.join.start();
  var g4 = connectGuest(env, '1.0.0', 'g4');
  step(env, 1);
  check(g4.results.length === 1, 'J-9 g4 results 長が 1 であること (実際=' + g4.results.length + '件)');
  check(g4.results.length > 0, 'J-9 空振り防止(g4 results)');
  check(g4.results[0].ok === false && g4.results[0].reason === 'started', 'J-9 g4 results[0]={ok:false,reason:"started"} であること');
});


// ============================================================
// B-1..B-8 reopen（段階5-11c-1。netjoin.createHost の reopen）
// B-1, B-2 は J-1, J-4 と重複するため削除（段階5-11c-2）
// ============================================================


countGroup('B-3 onMessage 上書き後に reopen で受理復活', function () {

  var env = newEnv();

  var gA = connectGuest(env, '1.0.0', 'A');

  step(env, 1);

  check(env.join.accepted().length === 1, 'B-3 まず A が受理済みであること');

  var captured = [];

  env.hostT.onMessage(function (peerId, msg) { captured.push({ peerId: peerId, type: msg && msg.type }); });

  var gB = connectGuest(env, '1.0.0', 'B');

  step(env, 1);

  check(gB.results.length === 0, 'B-3 上書き中は B の hello が受理されないこと (実際=' + gB.results.length + '件)');

  check(captured.length > 0, 'B-3 上書きハンドラがメッセージを奪っていること (実際=' + captured.length + '件)');

  env.join.reopen();

  var gC = connectGuest(env, '1.0.0', 'C');

  step(env, 1);

  check(gC.results.length === 1, 'B-3 reopen 後 C results 長が 1 であること (実際=' + gC.results.length + '件)');

  check(gC.results.length > 0 && gC.results[0].ok === true, 'B-3 reopen 後 C の hello が受理されること');

});

countGroup('B-4 reopen 後も受理済みゲストは維持', function () {

  var env = newEnv();

  var gA = connectGuest(env, '1.0.0', 'A');

  step(env, 1);

  env.join.reopen();

  var acc = env.join.accepted();

  check(acc.length === 1, 'B-4 accepted() 長が 1 であること (実際=' + acc.length + '件)');

  check(acc.length > 0 && acc[0].peerId === 1 && acc[0].name === 'A', 'B-4 reopen 後も accepted()[0]={peerId:1,name:"A"} であること');

});

countGroup('B-5 reopen 後 hello 以外は ignored だけで閉じない', function () {

  var env = newEnv();

  var gA = connectGuest(env, '1.0.0', 'A');

  step(env, 1);

  env.join.reopen();

  var ignoredBefore = env.join.stats().ignored;

  env.ml.hostEnd(gA.index).emitData(JSON.stringify({ type: 'syncOk', cycle: 1, input: 0 }));

  step(env, 1);

  check(env.join.stats().ignored === ignoredBefore + 1, 'B-5 stats().ignored が 1 増えること (実際=' + env.join.stats().ignored + ')');

  check(env.join.accepted().length === 1, 'B-5 accepted() 長が 1 であること (実際=' + env.join.accepted().length + '件)');

  check(env.join.accepted().length > 0 && env.join.accepted()[0].name === 'A', 'B-5 reopen 後も A が accepted() に残ること');

  check(env.ml.clientEnd(gA.index).isClosed() === false, 'B-5 A の接続が閉じられていないこと');

  check(env.kicks.length === 0, 'B-5 kicks が空であること (実際=' + env.kicks.length + '件)');

});

countGroup('B-6 reopen 後は started=false で hello を受理', function () {

  var env = newEnv();

  var gA = connectGuest(env, '1.0.0', 'A');

  step(env, 1);

  env.join.start();

  env.join.reopen();

  var gC = connectGuest(env, '1.0.0', 'C');

  step(env, 1);

  check(gC.results.length === 1, 'B-6 C results 長が 1 であること (実際=' + gC.results.length + '件)');

  check(gC.results.length > 0 && gC.results[0].ok === true, 'B-6 reopen 後は started 拒否されず C が受理されること');

  check(env.join.stats().rejectedStarted === 0, 'B-6 stats().rejectedStarted が増えないこと');

});

countGroup('B-7 destroy 後に reopen も受理しない', function () {

  var env = newEnv();

  env.join.destroy();

  env.join.reopen();

  var gC = connectGuest(env, '1.0.0', 'C');

  step(env, 1);

  check(gC.results.length === 0, 'B-7 destroy 後は welcome が送られないこと (実際=' + gC.results.length + '件)');

  check(env.join.accepted().length === 0, 'B-7 accepted() が空であること');

});

countGroup('B-8 reopen 連続 2 回でも welcome は 1 通', function () {

  var env = newEnv();

  var welcomeCount = 0;

  var origSend = env.hostT.send;

  env.hostT.send = function (peerId, msg) {

    if (msg && msg.type === 'welcome') welcomeCount++;

    origSend.call(env.hostT, peerId, msg);

  };

  env.join.reopen();

  env.join.reopen();

  var gC = connectGuest(env, '1.0.0', 'C');

  step(env, 1);

  check(welcomeCount === 1, 'B-8 welcome は 1 回だけ送られること (実際=' + welcomeCount + '回)');

  check(gC.results.length === 1, 'B-8 C results 長が 1 であること (実際=' + gC.results.length + '件)');

  check(gC.results.length > 0 && gC.results[0].ok === true, 'B-8 C の hello が受理されること');

});

// ============================================================
// K inRoom 通知（段階5-11g-1b：netjoin.ts）
// ============================================================
countGroup('K-1 受理済みピアから inRoom', function () {
  var onInRoomCalls = [];
  var env = newEnv({ onInRoom: function (pid) { onInRoomCalls.push(pid); } });
  var g1 = connectGuest(env, '1.0.0', 'abc');
  step(env, 1);
  check(env.join.accepted().length === 1, 'K-1 受理済みであること');

  var ignoredBefore = env.join.stats().ignored;
  var invalidBefore = env.join.stats().invalid;

  env.ml.hostEnd(g1.index).emitData(JSON.stringify({ type: 'inRoom' }));
  step(env, 1);

  check(onInRoomCalls.length === 1, 'K-1 onInRoom 1 回 (実際=' + onInRoomCalls.length + '回)');
  check(onInRoomCalls[0] === 1, 'K-1 onInRoom の引数が peerId=1 (実際=' + onInRoomCalls[0] + ')');
  check(env.join.stats().ignored === ignoredBefore, 'K-1 stats().ignored 増えない');
  check(env.join.stats().invalid === invalidBefore, 'K-1 stats().invalid 増えない');
  check(env.kicks.length === 0, 'K-1 kicks が空であること');
});

countGroup('K-2 pending ピアから inRoom', function () {
  var onInRoomCalls = [];
  var env = newEnv({ onInRoom: function (pid) { onInRoomCalls.push(pid); } });
  var conn = env.ml.connect();
  var index = env.connectCount;
  env.connectCount++;

  var ignoredBefore = env.join.stats().ignored;

  env.ml.hostEnd(index).emitData(JSON.stringify({ type: 'inRoom' }));
  step(env, 1);

  check(onInRoomCalls.length === 0, 'K-2 pending から inRoom では呼ばれない');
  check(env.join.stats().ignored === ignoredBefore + 1, 'K-2 stats().ignored が 1 増える (実際=' + env.join.stats().ignored + ')');
  check(env.kicks.length === 0, 'K-2 kick は呼ばれない');
});

countGroup('K-3 started 後でも受理済みピアから inRoom', function () {
  var onInRoomCalls = [];
  var env = newEnv({ onInRoom: function (pid) { onInRoomCalls.push(pid); } });
  var g1 = connectGuest(env, '1.0.0', 'abc');
  step(env, 1);
  check(env.join.accepted().length === 1, 'K-3 受理済みであること');
  env.join.start();

  env.ml.hostEnd(g1.index).emitData(JSON.stringify({ type: 'inRoom' }));
  step(env, 1);

  check(onInRoomCalls.length === 1, 'K-3 started 後でも onInRoom 呼ばれる (実際=' + onInRoomCalls.length + '回)');
  check(onInRoomCalls[0] === 1, 'K-3 started 後 peerId=1 (実際=' + onInRoomCalls[0] + ')');
});

countGroup('K-4 reopen 後でも受理済みピアから inRoom', function () {
  var onInRoomCalls = [];
  var env = newEnv({ onInRoom: function (pid) { onInRoomCalls.push(pid); } });
  var g1 = connectGuest(env, '1.0.0', 'abc');
  step(env, 1);
  check(env.join.accepted().length === 1, 'K-4 受理済みであること');
  env.join.reopen();

  env.ml.hostEnd(g1.index).emitData(JSON.stringify({ type: 'inRoom' }));
  step(env, 1);

  check(onInRoomCalls.length === 1, 'K-4 reopen 後でも onInRoom 呼ばれる (実際=' + onInRoomCalls.length + '回)');
  check(onInRoomCalls[0] === 1, 'K-4 reopen 後 peerId=1 (実際=' + onInRoomCalls[0] + ')');
});

countGroup('K-5 rejected / closing ピアから inRoom', function () {
  var onInRoomCalls = [];
  var env = newEnv({ onInRoom: function (pid) { onInRoomCalls.push(pid); } });
  var g1 = connectGuest(env, '1.1.0', 'badversion');
  step(env, 1);
  check(env.join.accepted().length === 0, 'K-5 version 拒否で rejected であること');

  env.ml.hostEnd(g1.index).emitData(JSON.stringify({ type: 'inRoom' }));
  step(env, 1);

  check(onInRoomCalls.length === 0, 'K-5 rejected ピアから inRoom では呼ばれない');
  check(env.kicks.length === 0, 'K-5 kick は呼ばれない');
});

countGroup('K-6 巨大フィールド付き inRoom (MAX_MSG_BYTES_UP 超)', function () {
  // peertransport の既定 maxRecvLen は MAX_MSG_BYTES_UP（4096）で、それより大きいデータは
  // transport 層で oversize 拒否され netjoin に到達しない。maxRecvLen を大きめに取った
  // 専用環境で、checkUp 側の too_large 拒否を検証する。
  var onInRoomCalls = [];
  var ml = createMemLink();
  var hostT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 1, maxRecvLen: 20000 });
  var clk = { v: 0 };
  var kicks = [];
  var join = LTS.netjoin.createHost({
    transport: hostT,
    version: '1.0.0',
    maxGuests: 2,
    now: function () { return clk.v; },
    kick: function (peerId) { kicks.push(peerId); hostT.closePeer(peerId); },
    onAccept: function (info) { },
    onLeave: function (info) { },
    onInRoom: function (pid) { onInRoomCalls.push(pid); }
  });
  var conn = ml.connect();
  ml.pump();
  var transport = LTS.peertransport.createClientTransport({ conn: conn });
  var results = [];
  var guest = LTS.netjoin.createGuest({
    transport: transport,
    version: '1.0.0',
    name: 'abc',
    now: function () { return clk.v; },
    onResult: function (r) { results.push(r); }
  });
  // hello ハンドシェイクを完了
  for (var kk = 0; kk < 3; kk++) {
    clk.v += 33;
    join.tick();
    guest.tick();
    ml.pump();
    ml.pump();
  }
  check(join.accepted().length === 1, 'K-6 受理済みであること');

  var invalidBefore = join.stats().invalid;
  var ignoredBefore = join.stats().ignored;

  var bigMsg = { type: 'inRoom', padding: 'x'.repeat(LTS.config.MAX_MSG_BYTES_UP + 100) };
  ml.hostEnd(0).emitData(JSON.stringify(bigMsg));
  for (var kk = 0; kk < 2; kk++) {
    clk.v += 33;
    join.tick();
    guest.tick();
    ml.pump();
    ml.pump();
  }

  check(onInRoomCalls.length === 0, 'K-6 巨大フィールドでは onInRoom 呼ばれない');
  check(join.stats().invalid === invalidBefore + 1, 'K-6 stats().invalid が 1 増える (実際=' + join.stats().invalid + ')');
  check(join.stats().ignored === ignoredBefore, 'K-6 stats().ignored 増えない');
  check(kicks.length === 0, 'K-6 kick は呼ばれない');
});

// ============================================================
// M keepAliveAck（段階5-12e-1a：netjoin.ts の onKeepAliveAck 受け口）
// ============================================================

countGroup('M-1 受理済みピアの keepAliveAck で onKeepAliveAck が呼ばれる', function () {
  var env = newEnv();
  var g1 = connectGuest(env, '1.0.0', 'abc');
  step(env, 1);
  check(env.join.accepted().length === 1, 'M-1 受理済みであること');
  check(env.keepAliveAcks.length === 0, 'M-1 ack 前は呼ばれていない (実際=' + env.keepAliveAcks.length + '回)');

  env.ml.hostEnd(g1.index).emitData(JSON.stringify({ type: 'keepAliveAck', seq: 7 }));
  step(env, 1);

  check(env.keepAliveAcks.length === 1, 'M-1 onKeepAliveAck が 1 回呼ばれる (実際=' + env.keepAliveAcks.length + '回)');
  check(env.keepAliveAcks.length > 0, 'M-1 空振り防止(keepAliveAcks)');
  check(env.keepAliveAcks[0].peerId === 1 && env.keepAliveAcks[0].seq === 7, 'M-1 引数 peerId=1,seq=7 (実際=' + JSON.stringify(env.keepAliveAcks[0]) + ')');
  check(env.join.stats().ignored === 0, 'M-1 stats().ignored が増えない (実際=' + env.join.stats().ignored + ')');
  check(env.kicks.length === 0, 'M-1 kicks が空であること');
});

countGroup('M-2 未受理ピアの keepAliveAck は呼ばれず ignored++', function () {
  var env = newEnv();
  var conn = env.ml.connect();
  var index = env.connectCount;
  env.connectCount++;

  var ignoredBefore = env.join.stats().ignored;
  env.ml.hostEnd(index).emitData(JSON.stringify({ type: 'keepAliveAck', seq: 3 }));
  step(env, 1);

  check(env.keepAliveAcks.length === 0, 'M-2 未受理では onKeepAliveAck が呼ばれない');
  check(env.join.stats().ignored === ignoredBefore + 1, 'M-2 stats().ignored が 1 増える (実際=' + env.join.stats().ignored + ')');
  check(env.join.accepted().length === 0, 'M-2 accepted() が空であること');
  check(env.kicks.length === 0, 'M-2 kicks が空であること');
});

countGroup('M-3 seq 不正（非整数）の keepAliveAck は呼ばれず ignored++', function () {
  var env = newEnv();
  var g1 = connectGuest(env, '1.0.0', 'abc');
  step(env, 1);
  check(env.join.accepted().length === 1, 'M-3 受理済みであること');

  var ignoredBefore = env.join.stats().ignored;
  env.ml.hostEnd(g1.index).emitData(JSON.stringify({ type: 'keepAliveAck', seq: 'x' }));
  step(env, 1);

  check(env.keepAliveAcks.length === 0, 'M-3 seq 不正では onKeepAliveAck が呼ばれない');
  check(env.join.stats().ignored === ignoredBefore + 1, 'M-3 stats().ignored が 1 増える (実際=' + env.join.stats().ignored + ')');
  check(env.kicks.length === 0, 'M-3 kicks が空であること');
});

countGroup('M-4 onKeepAliveAck 未指定時は ignored になり例外を出さない', function () {
  var env = newEnv({ noKeepAliveAck: true });
  var g1 = connectGuest(env, '1.0.0', 'abc');
  step(env, 1);
  check(env.join.accepted().length === 1, 'M-4 受理済みであること');

  var ignoredBefore = env.join.stats().ignored;
  var threw = false;
  try {
    env.ml.hostEnd(g1.index).emitData(JSON.stringify({ type: 'keepAliveAck', seq: 5 }));
    step(env, 1);
  } catch (e) {
    threw = true;
  }
  check(threw === false, 'M-4 例外を出さない');
  check(env.join.stats().ignored === ignoredBefore + 1, 'M-4 stats().ignored が 1 増える (実際=' + env.join.stats().ignored + ')');
  check(env.kicks.length === 0, 'M-4 kicks が空であること');
});

// ============================================================
// N-1 オプション未指定：welcome は { type:'welcome' } のみ
// ============================================================
countGroup('N-1 オプション未指定 welcome は type のみ', function () {
  var welcomes = [];
  var env = newEnv();
  var origSend = env.hostT.send;
  env.hostT.send = function (peerId, msg) {
    if (msg && msg.type === 'welcome') {
      welcomes.push(msg);
    }
    origSend.call(env.hostT, peerId, msg);
  };
  var g1 = connectGuest(env, '1.0.0', 'abc');
  step(env, 1);
  check(welcomes.length === 1, 'N-1 welcome が 1 通送られた (実際=' + welcomes.length + '通)');
  check(welcomes.length > 0, 'N-1 空振り防止(welcomes)');
  check(JSON.stringify(Object.keys(welcomes[0]).sort()) === JSON.stringify(['type']), 'N-1 welcome キー集合は [\"type\"] のみ (実際=' + JSON.stringify(Object.keys(welcomes[0])) + ')');
  check(welcomes[0].name === undefined, 'N-1 welcome に name キーが無い');
  var acc = env.join.accepted();
  check(acc.length === 1 && acc[0].name === 'abc', 'N-1 accepted()[0]={peerId:1,name:\"abc\"} 変更なし');
  check(acc.length > 0, 'N-1 空振り防止(acc)');
  check(env.join.stats().pending === 0, 'N-1 stats().pending===0');
  check(env.join.stats().rejectedDuplicate === 0, 'N-1 stats().rejectedDuplicate===0');
});

// ============================================================
// N-2 usedNames で同名は振り直し、非同名は name 無し
// ============================================================
countGroup('N-2 usedNames 同名は振り直し', function () {
  var welcomes = [];
  var pendingInfos = [];
  var env = newEnv({
    usedNames: function () { return ['ゲスト1']; },
    onPending: function (info) { pendingInfos.push(info); }
  });
  var origSend = env.hostT.send;
  env.hostT.send = function (peerId, msg) {
    if (msg && msg.type === 'welcome') {
      welcomes.push(msg);
    }
    origSend.call(env.hostT, peerId, msg);
  };
  var g1 = connectGuest(env, '1.0.0', 'ゲスト1');
  step(env, 1);
  check(g1.results.length === 1 && g1.results[0].ok === true && g1.results[0].name === 'ゲスト2', 'N-2 同名ゲスト1 結果 name=ゲスト2 (実際=' + JSON.stringify(g1.results[0]) + ')');
  check(g1.results.length > 0, 'N-2 空振り防止(results)');
  var acc = env.join.accepted();
  check(acc.length === 1 && acc[0].name === 'ゲスト2', 'N-2 accepted()[0].name==="ゲスト2" (実際=' + JSON.stringify(acc[0]) + ')');
  check(acc.length > 0, 'N-2 空振り防止(acc)');
  check(env.accepts.length === 1 && env.accepts[0].name === 'ゲスト2', 'N-2 onAccept info.name==="ゲスト2"');
  check(env.join.stats().rejectedDuplicate === 0, 'N-2 stats().rejectedDuplicate===0');
  check(env.join.stats().accepted === 1, 'N-2 stats().accepted===1');
  check(pendingInfos.length === 0, 'N-2 onPending 未呼出');
  check(welcomes.length === 1 && welcomes[0].name === 'ゲスト2', 'N-2 welcome に name:"ゲスト2"');
  check(welcomes.length > 0, 'N-2 空振り防止(welcomes)');
  // 同名でなければ welcome に name が付かず、results に name キーが無い
  var g2 = connectGuest(env, '1.0.0', 'ゲスト3');
  step(env, 1);
  check(g2.results.length === 1 && g2.results[0].ok === true && g2.results[0].name === undefined, 'N-2 通常名 結果に name キー無し (実際=' + JSON.stringify(g2.results[0]) + ')');
  check(g2.results.length > 0, 'N-2 空振り防止(results2)');
  check(JSON.stringify(Object.keys(g2.results[0]).sort()) === JSON.stringify(['ok']), 'N-2 結果のキーは [\"ok\"] のみ (実際=' + JSON.stringify(Object.keys(g2.results[0])) + ')');
  check(welcomes.length === 2 && welcomes[1].name === undefined, 'N-2 2つ目 welcome に name 無し');
  check(welcomes.length > 1, 'N-2 空振り防止(welcomes2)');
  var acc2 = env.join.accepted();
  check(acc2.length === 2 && acc2[1].name === 'ゲスト3', 'N-2 accepted()[1].name==="ゲスト3"');
});

// ============================================================
// N-3 usedNames で通常名の重複は 'duplicate' 拒否
// ============================================================
countGroup('N-3 usedNames 通常名重複は duplicate 拒否', function () {
  var env = newEnv({ usedNames: function () { return ['Taro']; } });
  var g1 = connectGuest(env, '1.0.0', 'Taro');
  step(env, 1);
  check(g1.results.length === 1 && g1.results[0].ok === false && g1.results[0].reason === 'duplicate', 'N-3 results[0]={ok:false,reason:\"duplicate\"} (実際=' + JSON.stringify(g1.results[0]) + ')');
  check(g1.results.length > 0, 'N-3 空振り防止(results)');
  check(env.join.accepted().length === 0, 'N-3 accepted() が空');
  check(env.join.stats().rejectedDuplicate === 1, 'N-3 stats().rejectedDuplicate===1 (実際=' + env.join.stats().rejectedDuplicate + ')');
  check(env.join.stats().accepted === 0, 'N-3 stats().accepted===0');
});

// ============================================================
// N-4 holdWhen=true は保留(pending)；version 不一致は version 拒否
// ============================================================
countGroup('N-4 holdWhen=true は保留', function () {
  var pendingInfos = [];
  var env = newEnv({
    holdWhen: function () { return true; },
    onPending: function (info) { pendingInfos.push(info); }
  });
  var g1 = connectGuest(env, '1.0.0', 'abc');
  step(env, 1);
  check(g1.results.length === 1 && g1.results[0].ok === true && g1.results[0].pending === true && g1.results[0].name === 'abc', 'N-4 結果={ok:true,pending:true,name:\"abc\"} (実際=' + JSON.stringify(g1.results[0]) + ')');
  check(g1.results.length > 0, 'N-4 空振り防止(results)');
  check(env.join.accepted().length === 0, 'N-4 accepted() が空');
  check(env.join.pendingList().length === 1 && env.join.pendingList()[0].name === 'abc', 'N-4 pendingList() に1件 name=abc');
  check(pendingInfos.length === 1 && pendingInfos[0].name === 'abc', 'N-4 onPending 1回 name=abc');
  check(env.join.stats().pending === 1, 'N-4 stats().pending===1 (実際=' + env.join.stats().pending + ')');
  check(env.join.stats().accepted === 0, 'N-4 stats().accepted===0');
  // version 不一致は holdWhen が true でも version 拒否（保留にならない）
  var g2 = connectGuest(env, '1.1.0', 'def');
  step(env, 1);
  check(g2.results.length === 1 && g2.results[0].ok === false && g2.results[0].reason === 'version', 'N-4 version 不一致は version 拒否 (実際=' + JSON.stringify(g2.results[0]) + ')');
  check(g2.results.length > 0, 'N-4 空振り防止(results2)');
  check(env.join.pendingList().length === 1, 'N-4 pendingList は1件のまま');
  check(env.join.stats().rejectedVersion === 1, 'N-4 stats().rejectedVersion===1');
});

// ============================================================
// N-5 holdWhen=true 時は満席でも保留；false に戻れば通常の受理/満席拒否
// ============================================================
countGroup('N-5 holdWhen=true 時は満席でも保留', function () {
  var holdFlag = true;
  var env = newEnv({
    maxGuests: 1,
    holdWhen: function () { return holdFlag; }
  });
  var g1 = connectGuest(env, '1.0.0', 'a');
  step(env, 1);
  check(env.join.pendingList().length === 1, 'N-5a 1人目保留');
  var g2 = connectGuest(env, '1.0.0', 'b');
  step(env, 1);
  check(env.join.pendingList().length === 2, 'N-5a 満席でも2人目保留 (実際=' + env.join.pendingList().length + '件)');
  check(g2.results.length === 1 && g2.results[0].pending === true, 'N-5a 2人目 pending welcome');
  check(g2.results.length > 0, 'N-5a 空振り防止(results2)');
  // holdWhen=false に戻る
  holdFlag = false;
  var g3 = connectGuest(env, '1.0.0', 'c');
  step(env, 1);
  check(g3.results.length === 1 && g3.results[0].ok === true && g3.results[0].pending === undefined, 'N-5b holdWhen=false 後は通常受理 (実際=' + JSON.stringify(g3.results[0]) + ')');
  check(g3.results.length > 0, 'N-5b 空振り防止(results3)');
  check(env.join.accepted().length === 1, 'N-5b accepted() 長が 1');
  var g4 = connectGuest(env, '1.0.0', 'd');
  step(env, 1);
  check(g4.results.length === 1 && g4.results[0].ok === false && g4.results[0].reason === 'full', 'N-5b 以降満席拒否 (実際=' + JSON.stringify(g4.results[0]) + ')');
  check(g4.results.length > 0, 'N-5b 空振り防止(results4)');
});

// ============================================================
// N-6 promote：保留中ゲストを受理
// ============================================================
countGroup('N-6 promote', function () {
  var welcomes = [];
  var pendingInfos = [];
  var env = newEnv({
    maxGuests: 1,
    holdWhen: function () { return true; },
    onPending: function (info) { pendingInfos.push(info); },
    usedNames: function () { return ['ゲスト1']; }
  });
  var origSend = env.hostT.send;
  env.hostT.send = function (peerId, msg) {
    if (msg && msg.type === 'welcome') {
      welcomes.push(msg);
    }
    origSend.call(env.hostT, peerId, msg);
  };
  var g1 = connectGuest(env, '1.0.0', 'ゲスト1');
  step(env, 1);
  check(env.join.pendingList().length === 1, 'N-6 pendingList 1件');
  check(env.join.accepted().length === 0, 'N-6 accepted() 空');
  var welcomeBefore = welcomes.length;

  check(env.join.promote(1) === true, 'N-6 promote(1)===true');
  var acc = env.join.accepted();
  check(acc.length === 1 && acc[0].name === 'ゲスト2', 'N-6 promote 後 accepted()[0].name==="ゲスト2" (実際=' + JSON.stringify(acc[0]) + ')');
  check(acc.length > 0, 'N-6 空振り防止(acc)');
  check(env.join.pendingList().length === 0, 'N-6 pendingList から消える');
  check(env.accepts.length === 1 && env.accepts[0].name === 'ゲスト2', 'N-6 onAccept 1回 name=ゲスト2');
  check(welcomes.length === welcomeBefore, 'N-6 promote で welcome 追加送信なし');

  // held でない / 既に accepted / 不在の peerId は false
  check(env.join.promote(1) === false, 'N-6 promote 既にaccepted は false');
  check(env.join.promote(99) === false, 'N-6 promote 不在peerId は false');

  // 満席時は promote 失敗（order.length >= maxGuests）
  var g2 = connectGuest(env, '1.0.0', 'b');
  step(env, 1);
  check(env.join.pendingList().length === 1, 'N-6 満席でも保留');
  check(env.join.promote(2) === false, 'N-6 満席時 promote(2)===false');
  check(env.join.pendingList().length === 1, 'N-6 promote 失敗後も held のまま');

  // destroy 後は false
  env.join.destroy();
  check(env.join.promote(2) === false, 'N-6 destroy 後 promote===false');

  // promote 時の名前重複：ゲスト形式は振り直し、通常名は拒否して要求を取り消す（段階7-B7）
  var env2 = newEnv({
    maxGuests: 5,
    holdWhen: function () { return true; },
    usedNames: function () { return ['ゲスト1', 'Taro']; }
  });
  var rejects = [];
  var origSend2 = env2.hostT.send;
  env2.hostT.send = function (peerId, msg) {
    if (msg && msg.type === 'reject') {
      rejects.push({ peerId: peerId, reason: msg.reason });
    }
    origSend2.call(env2.hostT, peerId, msg);
  };
  var h1 = connectGuest(env2, '1.0.0', 'ゲスト1');
  var h2 = connectGuest(env2, '1.0.0', 'Taro');
  step(env2, 1);
  check(env2.join.pendingList().length === 2, 'N-6 env2 pendingList 2件');
  check(env2.join.promote(1) === true, 'N-6 ゲスト形式 promote(1)===true');
  var acc2 = env2.join.accepted();
  check(acc2.length === 1 && acc2[0].name === 'ゲスト2', 'N-6 promote 後 name=ゲスト2 (実際=' + JSON.stringify(acc2[0]) + ')');
  check(acc2.length > 0, 'N-6 空振り防止(acc2)');
  check(env2.join.promote(2) === false, 'N-6 通常名 promote(2)===false');
  var pl2 = env2.join.pendingList();
  check(pl2.length === 0, 'N-6 重複名は保留から消える (実際=' + JSON.stringify(pl2) + ')');
  check(rejects.length === 1, 'N-6 reject が1回送られる (実際=' + rejects.length + '件)');
  check(rejects.length > 0, 'N-6 空振り防止(rejects)');
  check(rejects.length > 0 && rejects[0].peerId === 2 && rejects[0].reason === 'duplicate', 'N-6 reject={peerId:2,reason:duplicate} (実際=' + JSON.stringify(rejects[0]) + ')');
  check(env2.join.stats().rejectedDuplicate === 1, 'N-6 stats().rejectedDuplicate===1 (実際=' + env2.join.stats().rejectedDuplicate + ')');
  // 猶予（JOIN_REJECT_LINGER_MS=1000ms）後に接続が閉じる
  step(env2, 15);
  check(env2.ml.clientEnd(h2.index).isClosed() === false, 'N-6 猶予未満(495ms)では接続が閉じていない');
  step(env2, 16);
  check(env2.ml.clientEnd(h2.index).isClosed() === true, 'N-6 猶予後(1023ms)に接続が閉じる');
});

// ============================================================
// N-7 held 切断は leaves 増やさず pendingList から外れ；inRoom/keepAliveAck は ignored；hello タイムアウト対象外
// ============================================================
countGroup('N-7 held 切断と無視', function () {
  var env = newEnv({ holdWhen: function () { return true; } });
  var g1 = connectGuest(env, '1.0.0', 'a');
  var g2 = connectGuest(env, '1.0.0', 'b');
  step(env, 1);
  check(env.join.pendingList().length === 2, 'N-7 pendingList 2件');
  check(env.leaves.length === 0, 'N-7 leaves 0件');

  env.ml.disconnect(g1.index);
  step(env, 1);
  check(env.join.pendingList().length === 1, 'N-7 切断後 pendingList 1件 (実際=' + env.join.pendingList().length + '件)');
  check(env.join.pendingList()[0].peerId === 2, 'N-7 pendingList()[0].peerId===2');
  check(env.leaves.length === 0, 'N-7 leaves 増えない (実際=' + env.leaves.length + '件)');

  // held から inRoom / keepAliveAck は呼ばれず ignored++
  var inRoomCalls = [];
  var keepAliveAckCalls = [];
  var env3 = newEnv({
    holdWhen: function () { return true; },
    onInRoom: function (pid) { inRoomCalls.push(pid); },
    onKeepAliveAck: function (pid, seq) { keepAliveAckCalls.push({ pid: pid, seq: seq }); }
  });
  var h1 = connectGuest(env3, '1.0.0', 'x');
  step(env3, 1);
  var ignoredBefore = env3.join.stats().ignored;
  env3.ml.hostEnd(h1.index).emitData(JSON.stringify({ type: 'inRoom' }));
  env3.ml.hostEnd(h1.index).emitData(JSON.stringify({ type: 'keepAliveAck', seq: 1 }));
  step(env3, 1);
  check(inRoomCalls.length === 0, 'N-7 held から inRoom は呼ばれない');
  check(keepAliveAckCalls.length === 0, 'N-7 held から keepAliveAck は呼ばれない');
  check(env3.join.stats().ignored === ignoredBefore + 2, 'N-7 stats().ignored +2 (実際=' + env3.join.stats().ignored + ')');

  // held は hello タイムアウトの対象外（5秒以上 step しても kicks が空）
  var env4 = newEnv({ holdWhen: function () { return true; } });
  var k1 = connectGuest(env4, '1.0.0', 'k');
  step(env4, 1);
  check(env4.join.pendingList().length === 1, 'N-7 env4 保留中');
  var stepsBefore = Math.floor((5000 - 33) / 33);
  step(env4, stepsBefore);
  check(env4.kicks.length === 0, 'N-7 タイムアウト直前 kicks 空');
  step(env4, 200);
  check(env4.kicks.length === 0, 'N-7 5秒以上経過しても kicks 空 (実際=' + env4.kicks.length + '件)');
  check(env4.join.pendingList().length === 1, 'N-7 pendingList 1件のまま');
});

// ============================================================
// N-8 保留は到着順；中間切断後も順序保持
// ============================================================
countGroup('N-8 保留は到着順', function () {
  var env = newEnv({ holdWhen: function () { return true; } });
  var g1 = connectGuest(env, '1.0.0', 'a');
  var g2 = connectGuest(env, '1.0.0', 'b');
  var g3 = connectGuest(env, '1.0.0', 'c');
  step(env, 1);
  var pl = env.join.pendingList();
  check(pl.length === 3, 'N-8 pendingList 長が 3 (実際=' + pl.length + '件)');
  check(pl.length > 0, 'N-8 空振り防止(pl)');
  check(pl[0].peerId === 1 && pl[0].name === 'a', 'N-8 pl[0]={peerId:1,name:\"a\"}');
  check(pl[1].peerId === 2 && pl[1].name === 'b', 'N-8 pl[1]={peerId:2,name:\"b\"}');
  check(pl[2].peerId === 3 && pl[2].name === 'c', 'N-8 pl[2]={peerId:3,name:\"c\"}');

  env.ml.disconnect(g2.index);
  step(env, 1);
  var pl2 = env.join.pendingList();
  check(pl2.length === 2, 'N-8 中間切断後 長が 2 (実際=' + pl2.length + '件)');
  check(pl2.length > 0, 'N-8 空振り防止(pl2)');
  check(pl2[0].peerId === 1 && pl2[0].name === 'a', 'N-8 pl2[0]={peerId:1,name:\"a\"}');
  check(pl2[1].peerId === 3 && pl2[1].name === 'c', 'N-8 pl2[1]={peerId:3,name:\"c\"}');
});

// ============================================================
// O-1 feed: onMessage 上書き後も feed で手動受理（段階6-2b）
// ============================================================

countGroup('O-1 feed: onMessage 上書き後も feed で受理', function () {
  var env = newEnv();

  // onMessage を他者に奪う
  var stolen = [];
  env.hostT.onMessage(function (peerId, msg) { stolen.push({ peerId: peerId, type: msg && msg.type }); });

  var g1 = connectGuest(env, '1.0.0', 'feed-test');
  // step せずに feed を直接呼ぶ（onMessage は奪われているので hello は届かない）
  env.join.feed(1, { type: 'hello', version: '1.0.0', name: 'feed-test' });
  step(env, 1);

  check(g1.results.length === 1 && g1.results[0].ok === true, 'O-1 feed で welcome が届く (実際=' + JSON.stringify(g1.results) + ')');
  check(g1.results.length > 0, 'O-1 空振り防止(results)');
  var acc = env.join.accepted();
  check(acc.length === 1 && acc[0].peerId === 1 && acc[0].name === 'feed-test', 'O-1 accepted() に入る (実際=' + JSON.stringify(acc) + ')');
  check(acc.length > 0, 'O-1 空振り防止(acc)');
  check(env.accepts.length === 1, 'O-1 onAccept 1回');
  check(stolen.length === 1, 'O-1 onMessage 上書きで g1 の初回 hello は奪われている (stolen=' + JSON.stringify(stolen) + ')');

  // destroy 後の feed は何もしない
  env.join.destroy();
  env.join.feed(1, { type: 'hello', version: '1.0.0', name: 'feed-test2' });
  step(env, 1);
  check(env.join.accepted().length === 1, 'O-1 destroy 後は accepted が増えない');
  check(g1.results.length === 1, 'O-1 destroy 後は welcome が追加で届かない (実際=' + g1.results.length + '件)');
  check(g1.results.length === 1, 'O-1 空振り防止(g1results after destroy)');

  // destroy 後に新規ピアの feed を呼んでも受理されない
  var g2conn = env.ml.connect();
  var g2t = LTS.peertransport.createClientTransport({ conn: g2conn });
  env.ml.pump();
  env.join.feed(2, { type: 'hello', version: '1.0.0', name: 'g2' });
  step(env, 1);
  check(env.join.accepted().length === 1, 'O-1 destroy 後 新規feed は受理されない (accepted=' + env.join.accepted().length + ')');
  check(env.join.accepted().length === 1, 'O-1 空振り防止(accepted after destroy feed)');
});
// ============================================================
// O-2 統合: 試合中の未参加接続メッセージを feed へルーティング（段階6-2b）
// ============================================================

countGroup('O-2 統合: keepOpen=true で未参加接続の hello を onOther/feed へ', function () {
  LTS.rng.setSource(mulberry32(7));

  var ml = createMemLink();
  var hostT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
  var clk = { v: 250000 };
  var kicks = [];
  var accepts = [];

  var holdFlag = false;
  var join = LTS.netjoin.createHost({
    transport: hostT,
    version: '1.0.0',
    maxGuests: 2,
    now: function () { return clk.v; },
    kick: function (peerId) { kicks.push(peerId); hostT.closePeer(peerId); },
    onAccept: function (info) { accepts.push(info); },
    holdWhen: function () { return holdFlag; },
    onPending: function () {}
  });

  var g1conn = ml.connect();
  var g1t = LTS.peertransport.createClientTransport({ conn: g1conn });
  var g2conn = ml.connect();
  var g2t = LTS.peertransport.createClientTransport({ conn: g2conn });
  ml.pump();

  var g1results = [];
  var g1guest = LTS.netjoin.createGuest({
    transport: g1t, version: '1.0.0', name: 'g1',
    now: function () { return clk.v; },
    onResult: function (r) { g1results.push(r); }
  });
  var g2results = [];
  var g2guest = LTS.netjoin.createGuest({
    transport: g2t, version: '1.0.0', name: 'g2',
    now: function () { return clk.v; },
    onResult: function (r) { g2results.push(r); }
  });

  for (var k = 0; k < 3; k++) {
    clk.v += 33;
    join.tick();
    g1guest.tick();
    g2guest.tick();
    ml.pump();
    ml.pump();
  }
  check(join.accepted().length === 2, 'O-2 g1,g2 受理 (実際=' + join.accepted().length + '件)');
  check(join.accepted().length > 0, 'O-2 空振り防止(accepted)');

  holdFlag = true;

  var settings = { count: 3, showPersonality: false, players: [
    { name: 'CPU-1', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false },
    { name: 'CPU-3', colorIdx: 2, control: 'arrows', isHuman: false }
  ]};
  var acc = join.accepted();
  var guests = [];
  var i = 0;
  while (i < acc.length) {
    guests.push({ peerId: acc[i].peerId, yourIds: [i + 1] });
    i++;
  }
  check(guests.length === 2, 'O-2 guests 長が 2');

  console.log('O-2 SETUP DONE');

  var onOtherCalls = [];
  var sess = LTS.netsession.createHost({
    settings: settings,
    peerTransport: hostT,
    guests: guests,
    keepOpen: true,
    onOther: function (peerId, msg) { onOtherCalls.push({ peerId: peerId, type: msg && msg.type }); join.feed(peerId, msg); },
    onEvent: function () {},
    onKick: function () {},
    syncMode: 'strict',
    now: function () { return clk.v; }
  });
  ml.pump();

  var rejectedMsgsBefore = sess.host.stats.rejectedMsgs;

  // g1 が syncOk を送信 → onOther を介さずホストに届く（isGame(ゲスト)===true のはず）
  var onOtherBefore = onOtherCalls.length;
  var syncOkBefore = sess.host.stats.syncOkAccepted;
  g1t.send({ type: 'syncOk', cycle: 1, input: 0 });
  ml.pump();
  for (var k = 0; k < 3; k++) {
    clk.v += 33;
    sess.tick();
    ml.pump();
    ml.pump();
  }
  check(onOtherCalls.length === onOtherBefore, 'O-2 g1 の syncOk は onOther を介さない (onOtherCalls=' + onOtherCalls.length + ')');
  check(onOtherCalls.length === onOtherBefore, 'O-2 空振り防止(onOtherBefore)');
  check(sess.host.stats.syncOkAccepted > syncOkBefore, 'O-2 g1 の syncOk はホストに届く (syncOkAccepted=' + sess.host.stats.syncOkAccepted + ')');

  var g3conn = ml.connect();
  var g3t = LTS.peertransport.createClientTransport({ conn: g3conn });
  var g3results = [];
  var g3guest = LTS.netjoin.createGuest({
    transport: g3t, version: '1.0.0', name: 'g3',
    now: function () { return clk.v; },
    onResult: function (r) { g3results.push(r); }
  });
  ml.pump();

  g3t.send({ type: 'hello', version: '1.0.0', name: 'g3' });
  ml.pump();

  for (var k = 0; k < 5; k++) {
    clk.v += 33;
    sess.tick();
    ml.pump();
    ml.pump();
    g1guest.tick();
    g2guest.tick();
    g3guest.tick();
    ml.pump();
    ml.pump();
  }

  check(g3results.length === 1 && g3results[0].ok === true && g3results[0].pending === true, 'O-2 g3 welcome{pending:true} が届く (実際=' + JSON.stringify(g3results) + ')');
  check(g3results.length > 0, 'O-2 空振り防止(g3results)');

  var pl = join.pendingList();
  check(pl.length === 1, 'O-2 pendingList 長が 1 (実際=' + pl.length + '件)');
  check(pl.length > 0, 'O-2 空振り防止(pendingList)');

  check(sess.host.stats.rejectedMsgs === rejectedMsgsBefore, 'O-2 host.stats.rejectedMsgs 増えなし (before=' + rejectedMsgsBefore + ' after=' + sess.host.stats.rejectedMsgs + ')');

  var frameBefore = sess.state.frame;
  for (var k = 0; k < 30; k++) {
    sess.tick();
    ml.pump();
    ml.pump();
    clk.v += 33;
  }
  check(sess.state.frame > frameBefore, 'O-2 frame が進む (before=' + frameBefore + ' after=' + sess.state.frame + ')');
  check(sess.state.frame > 0, 'O-2 空振り防止(frame)');

  // keepOpen 未指定の対照：従来どおり lock されて新規接続が rejectedConn になる
  (function () {
    var ml2 = createMemLink();
    var hostT2 = LTS.peertransport.createHostTransport({ host: ml2.host, firstPeerId: 200 });
    var join2 = LTS.netjoin.createHost({
      transport: hostT2,
      version: '1.0.0',
      maxGuests: 2,
      now: function () { return clk.v; },
      kick: function () {},
      onAccept: function () {},
      holdWhen: function () { return true; },
      onPending: function () {}
    });
    var c1 = ml2.connect();
    var c2 = ml2.connect();
    ml2.pump();
    var gg1results = [];
    var gg1 = LTS.netjoin.createGuest({ transport: LTS.peertransport.createClientTransport({ conn: c1 }), version: '1.0.0', name: 'a', now: function () { return clk.v; }, onResult: function (r) { gg1results.push(r); } });
    var gg2results = [];
    var gg2 = LTS.netjoin.createGuest({ transport: LTS.peertransport.createClientTransport({ conn: c2 }), version: '1.0.0', name: 'b', now: function () { return clk.v; }, onResult: function (r) { gg2results.push(r); } });
    for (var k = 0; k < 3; k++) { clk.v += 33; join2.tick(); gg1.tick(); gg2.tick(); ml2.pump(); ml2.pump(); }
    join2.holdWhen = function () { return false; };
    var pl2 = join2.pendingList();
    join2.promote(pl2[0].peerId);
    join2.promote(pl2[1].peerId);
    for (var k = 0; k < 3; k++) { clk.v += 33; join2.tick(); gg1.tick(); gg2.tick(); ml2.pump(); ml2.pump(); }

    var settings2 = { count: 3, showPersonality: false, players: [
      { name: 'CPU-1', colorIdx: 0, control: 'arrows', isHuman: false },
      { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false },
      { name: 'CPU-3', colorIdx: 2, control: 'arrows', isHuman: false }
    ]};
    var acc2 = join2.accepted();
    var guests2 = [];
    var j = 0;
    while (j < acc2.length) { guests2.push({ peerId: acc2[j].peerId, yourIds: [j + 1] }); j++; }

    var sess2 = LTS.netsession.createHost({
      settings: settings2,
      peerTransport: hostT2,
      guests: guests2,
      onOther: function (peerId, msg) { join2.feed(peerId, msg); },
      onEvent: function () {},
      onKick: function () {},
      syncMode: 'strict',
      now: function () { return clk.v; }
    });
    ml2.pump();

    var rejectedConnBefore = hostT2.stats().rejectedConn;

    var c3 = ml2.connect();
    ml2.pump();
    check(hostT2.stats().rejectedConn === rejectedConnBefore + 1, 'O-2 対照: rejectedConn が増える (before=' + rejectedConnBefore + ' after=' + hostT2.stats().rejectedConn + ')');
    check(hostT2.stats().rejectedConn > 0, 'O-2 対照 空振り防止(rejectedConn)');
    check(ml2.clientEnd(2).isClosed() === true, 'O-2 対照: 新規接続が即 close される');
  })();
});

// ============================================================
// P-1 受理済みゲストの roomSet が onRoomSet に届く
// ============================================================
countGroup('P-1 受理済みゲストの roomSet が onRoomSet に届く', function () {
  var env = newEnv();
  var g1 = connectGuest(env, '1.0.0', 'abc');
  step(env, 1);
  check(env.join.accepted().length === 1, 'P-1 受理済みであること');
  check(env.join.accepted().length > 0, 'P-1 空振り防止(accepted)');

  env.ml.hostEnd(g1.index).emitData(JSON.stringify({ type: 'roomSet', control: 'wasd' }));
  step(env, 1);
  check(env.roomSetCalls.length === 1, 'P-1 onRoomSet が 1 回呼ばれる (実際=' + env.roomSetCalls.length + '回)');
  check(env.roomSetCalls.length > 0, 'P-1 空振り防止(roomSetCalls)');
  check(env.roomSetCalls[0].peerId === 1, 'P-1 peerId===1 (実際=' + env.roomSetCalls[0].peerId + ')');
  check(JSON.stringify(env.roomSetCalls[0].msg) === JSON.stringify({ control: 'wasd' }), 'P-1 msg={control:"wasd"} (実際=' + JSON.stringify(env.roomSetCalls[0].msg) + ')');
  check(env.join.stats().invalid === 0, 'P-1 stats().invalid が増えない (実際=' + env.join.stats().invalid + ')');
  check(env.kicks.length === 0, 'P-1 kicks が空であること');

  env.ml.hostEnd(g1.index).emitData(JSON.stringify({ type: 'roomSet', colorIdx: 2 }));
  step(env, 1);
  check(env.roomSetCalls.length === 2, 'P-1 onRoomSet が 2 回呼ばれる (実際=' + env.roomSetCalls.length + '回)');
  check(env.roomSetCalls[1].peerId === 1, 'P-1 2 回目 peerId===1 (実際=' + env.roomSetCalls[1].peerId + ')');
  check(JSON.stringify(env.roomSetCalls[1].msg) === JSON.stringify({ colorIdx: 2 }), 'P-1 2 回目 msg={colorIdx:2} (実際=' + JSON.stringify(env.roomSetCalls[1].msg) + ')');
  check(env.kicks.length === 0, 'P-1 kicks が空であること (2 回目)');
});

// ============================================================
// P-2 不正な roomSet は onRoomSet を呼ばず invalid++ でキックしない
// ============================================================
countGroup('P-2 不正な roomSet は onRoomSet を呼ばず invalid++ でキックしない', function () {
  var env = newEnv();
  var g1 = connectGuest(env, '1.0.0', 'abc');
  step(env, 1);
  check(env.join.accepted().length === 1, 'P-2 受理済みであること');

  var invalidBefore = env.join.stats().invalid;
  var ignoredBefore = env.join.stats().ignored;

  env.ml.hostEnd(g1.index).emitData(JSON.stringify({ type: 'roomSet', control: 'a b' }));
  step(env, 1);
  check(env.roomSetCalls.length === 0, 'P-2 control:"a b" で onRoomSet 呼び出しなし');
  check(env.join.stats().invalid === invalidBefore + 1, 'P-2 stats().invalid が 1 増える (実際=' + env.join.stats().invalid + ')');
  check(env.join.stats().ignored === ignoredBefore, 'P-2 stats().ignored は増えない');
  check(env.kicks.length === 0, 'P-2 kicks が空であること');
  check(env.ml.clientEnd(g1.index).isClosed() === false, 'P-2 接続が閉じていないこと');

  env.ml.hostEnd(g1.index).emitData(JSON.stringify({ type: 'roomSet', colorIdx: 6 }));
  step(env, 1);
  check(env.roomSetCalls.length === 0, 'P-2 colorIdx:6 で onRoomSet 呼び出しなし');
  check(env.join.stats().invalid === invalidBefore + 2, 'P-2 stats().invalid が 2 増える');
  check(env.kicks.length === 0, 'P-2 kicks が空であること');

  env.ml.hostEnd(g1.index).emitData(JSON.stringify({ type: 'roomSet' }));
  step(env, 1);
  check(env.roomSetCalls.length === 0, 'P-2 キーなしで onRoomSet 呼び出しなし');
  check(env.join.stats().invalid === invalidBefore + 3, 'P-2 stats().invalid が 3 増える');
  check(env.kicks.length === 0, 'P-2 kicks が空であること');
  check(env.ml.clientEnd(g1.index).isClosed() === false, 'P-2 接続が閉じていないこと (最終)');
});

// ============================================================
// P-3 未受理・held からの roomSet は onRoomSet を呼ばず ignored++
// ============================================================
countGroup('P-3 未受理・held からの roomSet は onRoomSet を呼ばず ignored++', function () {
  // 未受理: 接続直後（hello 前）の roomSet
  (function () {
    var env = newEnv();
    var conn = env.ml.connect();
    var index = env.connectCount;
    env.connectCount++;
    var transport = LTS.peertransport.createClientTransport({ conn: conn });
    var guest = LTS.netjoin.createGuest({
      transport: transport,
      version: '1.0.0',
      name: 'pre-accepted',
      now: function () { return env.clk.v; },
      onResult: function () {}
    });
    env.guests.push(guest);
    env.ml.hostEnd(index).emitData(JSON.stringify({ type: 'roomSet', control: 'wasd' }));
    step(env, 1);
    check(env.roomSetCalls.length === 0, 'P-3a 未受理で onRoomSet 呼び出しなし');
    check(env.join.stats().ignored >= 1, 'P-3a stats().ignored が増える (実際=' + env.join.stats().ignored + ')');
    check(env.kicks.length === 0, 'P-3a kicks が空であること');
  })();

  // held: holdWhen=true で保留中
  (function () {
    var env = newEnv({ holdWhen: function () { return true; } });
    var g1 = connectGuest(env, '1.0.0', 'held');
    step(env, 1);
    check(env.join.accepted().length === 0, 'P-3b held 中は accepted にならない');
    var ignoredBefore = env.join.stats().ignored;
    env.ml.hostEnd(g1.index).emitData(JSON.stringify({ type: 'roomSet', colorIdx: 3 }));
    step(env, 1);
    check(env.roomSetCalls.length === 0, 'P-3b held で onRoomSet 呼び出しなし');
    check(env.join.stats().ignored === ignoredBefore + 1, 'P-3b stats().ignored が 1 増える (実際=' + env.join.stats().ignored + ')');
    check(env.kicks.length === 0, 'P-3b kicks が空であること');
  })();

  // onRoomSet 未指定でも例外が出ず ignored++
  (function () {
    var env = newEnv({ noOnRoomSet: true });
    var g1 = connectGuest(env, '1.0.0', 'no-cb');
    step(env, 1);
    check(env.join.accepted().length === 1, 'P-3c 受理済みであること');
    var threw = false;
    try {
      env.ml.hostEnd(g1.index).emitData(JSON.stringify({ type: 'roomSet', control: 'wasd' }));
      step(env, 1);
    } catch (e) {
      threw = true;
    }
    check(threw === false, 'P-3c onRoomSet 未指定で例外を出さない');
    check(env.join.stats().ignored >= 1, 'P-3c stats().ignored が増える (実際=' + env.join.stats().ignored + ')');
    check(env.kicks.length === 0, 'P-3c kicks が空であること');
  })();
});

// ============================================================
// P-4 onRoomSet が例外を投げても後続のメッセージが処理される
// ============================================================
countGroup('P-4 onRoomSet が例外を投げても後続のメッセージが処理される', function () {
  var throwing = false;
  var callCount = 0;
  var lastMsg = null;
  var env = newEnv({
    onRoomSet: function (peerId, msg) {
      callCount = callCount + 1;
      lastMsg = msg;
      if (!throwing) {
        throwing = true;
        throw new Error('onRoomSet error');
      }
    }
  });
  var g1 = connectGuest(env, '1.0.0', 'abc');
  step(env, 1);
  check(env.join.accepted().length === 1, 'P-4 受理済みであること');

  env.ml.hostEnd(g1.index).emitData(JSON.stringify({ type: 'roomSet', control: 'wasd' }));
  step(env, 1);
  check(callCount === 1, 'P-4 onRoomSet が 1 回呼ばれる (実際=' + callCount + '回)');
  check(callCount > 0, 'P-4 空振り防止(callCount)');
  check(env.kicks.length === 0, 'P-4 kicks が空であること (例外後)');
  check(env.ml.clientEnd(g1.index).isClosed() === false, 'P-4 接続が閉じていないこと');

  env.ml.hostEnd(g1.index).emitData(JSON.stringify({ type: 'roomSet', colorIdx: 4 }));
  step(env, 1);
  check(callCount === 2, 'P-4 2 回目の roomSet も処理される (実際=' + callCount + '回)');
  check(JSON.stringify(lastMsg) === JSON.stringify({ colorIdx: 4 }), 'P-4 2 回目 msg={colorIdx:4} (実際=' + JSON.stringify(lastMsg) + ')');
  check(env.kicks.length === 0, 'P-4 kicks が空であること (2 回目)');
});

// ============================================================
// Q-1 holdFullWhen=true は保留せず full 拒否
// ============================================================
countGroup('Q-1 holdFullWhen=true は保留せず full 拒否', function () {
  var holdFlag = true;
  var fullFlag = true;
  var env = newEnv({
    maxGuests: 2,
    holdWhen: function () { return holdFlag; },
    holdFullWhen: function () { return fullFlag; }
  });
  var g1 = connectGuest(env, '1.0.0', 'a');
  step(env, 1);
  check(g1.results.length === 1 && g1.results[0].ok === false && g1.results[0].reason === 'full', 'Q-1 holdFullWhen=true で full 拒否 (実際=' + JSON.stringify(g1.results[0]) + ')');
  check(g1.results.length > 0, 'Q-1 空振り防止(results)');
  check(env.join.pendingList().length === 0, 'Q-1 pendingList 空');
  check(env.join.stats().rejectedFull === 1, 'Q-1 stats().rejectedFull===1 (実際=' + env.join.stats().rejectedFull + ')');
  check(env.join.stats().accepted === 0, 'Q-1 stats().accepted===0');
  check(env.join.stats().pending === 0, 'Q-1 stats().pending===0');
  // version 不一致は従来どおり version
  var g2 = connectGuest(env, '1.1.0', 'b');
  step(env, 1);
  check(g2.results.length === 1 && g2.results[0].ok === false && g2.results[0].reason === 'version', 'Q-1 version 不一致は version 拒否 (実際=' + JSON.stringify(g2.results[0]) + ')');
  check(g2.results.length > 0, 'Q-1 空振り防止(results2)');
  check(env.join.stats().rejectedVersion === 1, 'Q-1 stats().rejectedVersion===1');
});

// ============================================================
// Q-2 holdFullWhen=false/未指定 は従来どおり保留
// ============================================================
countGroup('Q-2 holdFullWhen=false/未指定 は従来どおり保留', function () {
  // holdFullWhen 未指定
  var env1 = newEnv({
    holdWhen: function () { return true; }
  });
  var g1 = connectGuest(env1, '1.0.0', 'a');
  step(env1, 1);
  check(g1.results.length === 1 && g1.results[0].ok === true && g1.results[0].pending === true, 'Q-2a holdFullWhen 未指定で保留 (実際=' + JSON.stringify(g1.results[0]) + ')');
  check(g1.results.length > 0, 'Q-2a 空振り防止(results)');
  check(env1.join.pendingList().length === 1, 'Q-2a pendingList 1件');
  check(env1.join.stats().pending === 1, 'Q-2a stats().pending===1');
  // holdFullWhen = false
  var holdFlag = true;
  var fullFlag = false;
  var env2 = newEnv({
    holdWhen: function () { return holdFlag; },
    holdFullWhen: function () { return fullFlag; }
  });
  var g2 = connectGuest(env2, '1.0.0', 'b');
  step(env2, 1);
  check(g2.results.length === 1 && g2.results[0].ok === true && g2.results[0].pending === true, 'Q-2b holdFullWhen=false で保留 (実際=' + JSON.stringify(g2.results[0]) + ')');
  check(g2.results.length > 0, 'Q-2b 空振り防止(results2)');
  check(env2.join.pendingList().length === 1, 'Q-2b pendingList 1件');
});

// ============================================================
// Q-3 holdFullWhen 偽→真 で拒否切替；既存保留はそのまま
// ============================================================
countGroup('Q-3 holdFullWhen 偽→真 で拒否切替', function () {
  var holdFlag = true;
  var fullFlag = false;
  var env = newEnv({
    maxGuests: 2,
    holdWhen: function () { return holdFlag; },
    holdFullWhen: function () { return fullFlag; }
  });
  // 最初は full=false なので保留
  var g1 = connectGuest(env, '1.0.0', 'a');
  step(env, 1);
  check(env.join.pendingList().length === 1, 'Q-3a 最初は保留 (full=false)');
  check(g1.results.length === 1 && g1.results[0].pending === true, 'Q-3a pending welcome');
  // full=true に切替
  fullFlag = true;
  var g2 = connectGuest(env, '1.0.0', 'b');
  step(env, 1);
  check(g2.results.length === 1 && g2.results[0].ok === false && g2.results[0].reason === 'full', 'Q-3b full=true で full 拒否 (実際=' + JSON.stringify(g2.results[0]) + ')');
  check(g2.results.length > 0, 'Q-3b 空振り防止(results2)');
  check(env.join.pendingList().length === 1, 'Q-3b 既存の保留はそのまま');
  check(env.join.stats().rejectedFull === 1, 'Q-3b stats().rejectedFull===1');
  // さらに full=true のまま
  var g3 = connectGuest(env, '1.0.0', 'c');
  step(env, 1);
  check(g3.results.length === 1 && g3.results[0].ok === false && g3.results[0].reason === 'full', 'Q-3c full=true で引き続き full 拒否 (実際=' + JSON.stringify(g3.results[0]) + ')');
  check(g3.results.length > 0, 'Q-3c 空振り防止(results3)');
});

// ============================================================
// R-1 受理済みの ready が onReady に届く（段階6-5b：netjoin.ts）
// ============================================================
countGroup('R-1 受理済み ready が onReady に届く', function () {
  var readyCalls = [];
  var env = newEnv({ onReady: function (peerId, matchId) { readyCalls.push({ peerId: peerId, matchId: matchId }); } });
  var g1 = connectGuest(env, '1.0.0', 'abc');
  step(env, 1);
  check(env.join.accepted().length === 1, 'R-1 受理済みであること');

  env.ml.hostEnd(g1.index).emitData(JSON.stringify({ type: 'ready', matchId: 'abc123def456ghi7' }));
  step(env, 1);

  check(readyCalls.length === 1, 'R-1 onReady が 1 回呼ばれる (実際=' + readyCalls.length + '回)');
  check(readyCalls.length > 0, 'R-1 空振り防止(readyCalls)');
  check(readyCalls[0].peerId === 1 && readyCalls[0].matchId === 'abc123def456ghi7', 'R-1 onReady 引数 peerId=1,matchId="abc123def456ghi7" (実際=' + JSON.stringify(readyCalls[0]) + ')');
  check(env.join.stats().invalid === 0, 'R-1 stats().invalid が増えない (実際=' + env.join.stats().invalid + ')');
  check(env.join.stats().ignored === 0, 'R-1 stats().ignored が増えない (実際=' + env.join.stats().ignored + ')');
  check(env.kicks.length === 0, 'R-1 kicks が空であること');
  check(env.ml.clientEnd(g1.index).isClosed() === false, 'R-1 接続が閉じていないこと');
});

countGroup('R-2 不正な ready は onReady を呼ばず invalid++（キックなし・接続継続）', function () {
  var readyCalls = [];
  var cases = [
    { label: 'matchId が数値', msg: { type: 'ready', matchId: 123 } },
    { label: 'matchId が 65 文字', msg: { type: 'ready', matchId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } },
    { label: 'matchId キー無し', msg: { type: 'ready' } }
  ];
  var c = 0;
  while (c < cases.length) {
    var env = newEnv({ onReady: function (peerId, matchId) { readyCalls.push({ peerId: peerId, matchId: matchId }); } });
    var g = connectGuest(env, '1.0.0', 'abc');
    step(env, 1);
    check(env.join.accepted().length === 1, cases[c].label + ' 受理済みであること');

    env.ml.hostEnd(g.index).emitData(JSON.stringify(cases[c].msg));
    step(env, 1);

    check(readyCalls.length === 0, cases[c].label + ' onReady が呼ばれない (実際=' + readyCalls.length + '回)');
    check(env.join.stats().invalid >= 1, cases[c].label + ' stats().invalid が増えている (実際=' + env.join.stats().invalid + ')');
    check(env.kicks.length === 0, cases[c].label + ' kicks が空であること');
    check(env.ml.clientEnd(g.index).isClosed() === false, cases[c].label + ' 接続が閉じていないこと');
    c++;
  }
});

countGroup('R-3 未受理・held・onReady 未指定の ready は呼ばれず ignored++（例外なし）', function () {
  // 未受理ピアからの ready（onReady 指定でも呼ばれない）
  (function () {
    var readyCalls = [];
    var env = newEnv({ onReady: function (peerId, matchId) { readyCalls.push({ peerId: peerId, matchId: matchId }); } });
    var conn = env.ml.connect();
    var index = env.connectCount;
    env.connectCount++;
    var ignoredBefore = env.join.stats().ignored;
    env.ml.hostEnd(index).emitData(JSON.stringify({ type: 'ready', matchId: 'abc123' }));
    step(env, 1);
    check(readyCalls.length === 0, 'R-3a 未受理 ready で onReady が呼ばれない (実際=' + readyCalls.length + '回)');
    check(env.join.stats().ignored === ignoredBefore + 1, 'R-3a 未受理 ready で stats().ignored が 1 増える (実際=' + env.join.stats().ignored + ')');
    check(env.kicks.length === 0, 'R-3a kicks が空であること');
    check(env.ml.clientEnd(index).isClosed() === false, 'R-3a 接続が閉じていないこと');
  })();

  // held ピアからの ready
  (function () {
    var holdFlag = true;
    var env = newEnv({ holdWhen: function () { return holdFlag; } });
    var conn = env.ml.connect();
    var index = env.connectCount;
    env.connectCount++;
    var transport = LTS.peertransport.createClientTransport({ conn: conn });
    var results = [];
    var guest = LTS.netjoin.createGuest({
      transport: transport,
      version: '1.0.0',
      name: 'held',
      now: function () { return env.clk.v; },
      onResult: function (r) { results.push(r); }
    });
    env.guests.push(guest);
    step(env, 1);
    check(env.join.pendingList().length === 1, 'R-3b 保留中であること');

    var ignoredBefore = env.join.stats().ignored;
    env.ml.hostEnd(index).emitData(JSON.stringify({ type: 'ready', matchId: 'abc123' }));
    step(env, 1);
    check(env.join.stats().ignored === ignoredBefore + 1, 'R-3b held ready で stats().ignored が 1 増える (実際=' + env.join.stats().ignored + ')');
    check(env.kicks.length === 0, 'R-3b kicks が空であること');
  })();

  // onReady 未指定
  (function () {
    var env = newEnv();
    var g1 = connectGuest(env, '1.0.0', 'abc');
    step(env, 1);
    check(env.join.accepted().length === 1, 'R-3c 受理済みであること');

    var ignoredBefore = env.join.stats().ignored;
    var threw = false;
    try {
      env.ml.hostEnd(g1.index).emitData(JSON.stringify({ type: 'ready', matchId: 'abc123' }));
      step(env, 1);
    } catch (e) {
      threw = true;
    }
    check(threw === false, 'R-3c 例外を出さない');
    check(env.join.stats().ignored === ignoredBefore + 1, 'R-3c onReady 未指定で stats().ignored が 1 増える (実際=' + env.join.stats().ignored + ')');
    check(env.kicks.length === 0, 'R-3c kicks が空であること');
  })();
});

// ============================================================
// SA-1..SA-3 保留中(held)ピアの keepAliveAck（段階6-6：netjoin.ts の onHeldKeepAliveAck）
// ============================================================

countGroup('SA-1 保留中ピアの keepAliveAck で onHeldKeepAliveAck が呼ばれる', function () {
  var env = newEnv({
    holdWhen: function () { return true; },
    onHeldKeepAliveAck: function (pid, seq) { env.heldAcks.push({ peerId: pid, seq: seq }); },
    onKeepAliveAck: function (pid, seq) { env.keepAliveAcks.push({ peerId: pid, seq: seq }); }
  });
  var g1 = connectGuest(env, '1.0.0', 'held');
  step(env, 1);
  check(env.join.accepted().length === 0, 'SA-1 accepted が空であること');
  check(env.join.pendingList().length === 1, 'SA-1 pendingList 長が 1 であること (実際=' + env.join.pendingList().length + '件)');
  check(g1.results.length === 1 && g1.results[0].pending === true, 'SA-1 welcome pending=true であること');

  env.ml.hostEnd(g1.index).emitData(JSON.stringify({ type: 'keepAliveAck', seq: 11 }));
  step(env, 1);

  check(env.heldAcks.length === 1, 'SA-1 onHeldKeepAliveAck が 1 回呼ばれる (実際=' + env.heldAcks.length + '回)');
  check(env.heldAcks.length > 0 && env.heldAcks[0].peerId === 1 && env.heldAcks[0].seq === 11, 'SA-1 引数 peerId=1,seq=11 (実際=' + JSON.stringify(env.heldAcks[0]) + ')');
  check(env.keepAliveAcks.length === 0, 'SA-1 onKeepAliveAck は呼ばれない (実際=' + env.keepAliveAcks.length + '回)');
  check(env.join.stats().ignored === 0, 'SA-1 stats().ignored が増えない (実際=' + env.join.stats().ignored + ')');
  check(env.kicks.length === 0, 'SA-1 kicks が空であること');
});

countGroup('SA-2 受理済みピアの keepAliveAck で onKeepAliveAck が呼ばれる', function () {
  var env = newEnv();
  var g1 = connectGuest(env, '1.0.0', 'accepted');
  step(env, 1);
  check(env.join.accepted().length === 1, 'SA-2 accepted 長が 1 であること');

  env.ml.hostEnd(g1.index).emitData(JSON.stringify({ type: 'keepAliveAck', seq: 22 }));
  step(env, 1);

  check(env.keepAliveAcks.length === 1, 'SA-2 onKeepAliveAck が 1 回呼ばれる (実際=' + env.keepAliveAcks.length + '回)');
  check(env.keepAliveAcks.length > 0 && env.keepAliveAcks[0].peerId === 1 && env.keepAliveAcks[0].seq === 22, 'SA-2 引数 peerId=1,seq=22 (実際=' + JSON.stringify(env.keepAliveAcks[0]) + ')');
  check(env.heldAcks.length === 0, 'SA-2 onHeldKeepAliveAck は呼ばれない (実際=' + env.heldAcks.length + '回)');
  check(env.join.stats().ignored === 0, 'SA-2 stats().ignored が増えない (実際=' + env.join.stats().ignored + ')');
  check(env.kicks.length === 0, 'SA-2 kicks が空であること');
});

countGroup('SA-3 保留中ピアの keepAliveAck で onHeldKeepAliveAck 未指定／非整数 seq は ignored++', function () {
  (function () {
    var env = newEnv({ holdWhen: function () { return true; }, noHeldKeepAliveAck: true });
    var g1 = connectGuest(env, '1.0.0', 'held-nocb');
    step(env, 1);
    check(env.join.pendingList().length === 1, 'SA-3a pendingList 長が 1 であること');
    var ignoredBefore = env.join.stats().ignored;
    env.ml.hostEnd(g1.index).emitData(JSON.stringify({ type: 'keepAliveAck', seq: 33 }));
    step(env, 1);
    check(env.join.stats().ignored === ignoredBefore + 1, 'SA-3a stats().ignored が 1 増える (実際=' + env.join.stats().ignored + ')');
    check(env.kicks.length === 0, 'SA-3a kicks が空であること');
  })();
  (function () {
    var env = newEnv({ holdWhen: function () { return true; } });
    var g1 = connectGuest(env, '1.0.0', 'held-badseq');
    step(env, 1);
    var ignoredBefore = env.join.stats().ignored;
    env.ml.hostEnd(g1.index).emitData(JSON.stringify({ type: 'keepAliveAck', seq: 'x' }));
    step(env, 1);
    check(env.join.stats().ignored === ignoredBefore + 1, 'SA-3b stats().ignored が 1 増える (実際=' + env.join.stats().ignored + ')');
    check(env.heldAcks.length === 0, 'SA-3b onHeldKeepAliveAck が呼ばれない (実際=' + env.heldAcks.length + '回)');
    check(env.kicks.length === 0, 'SA-3b kicks が空であること');
  })();
});

// ============================================================
// サマリー
// ============================================================

console.log('検証項目数=' + checked + ' 違反=' + violations);
if (violations === 0) {
  console.log('✔ 参加ハンドシェイクOK');
} else {
  console.log('✘ 違反あり');
  process.exit(1);
}
