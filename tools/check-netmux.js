// tools/check-netmux.js — netmux（段階5-8a）の契約テスト
// 使い方: node tools/check-netmux.js
// src / js / index.html は変更しない。tools/ のみ。
'use strict';

const path = require('path');
const netsim = require('./netsim');
netsim.loadLTS();
require(path.join(__dirname, '..', 'js', 'peertransport.js'));
require(path.join(__dirname, '..', 'js', 'netmux.js'));
const { createMemLink } = require('./memlink');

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

function newEnv() {
  var hub = LTS.transport.createLoopbackHub();
  var ml = createMemLink();
  var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
  var closed = [];
  var mux = LTS.netmux.createHostMux([
    { transport: hub.host },
    { transport: peerT, closePeer: function (id) { peerT.closePeer(id); } }
  ]);
  return { hub: hub, ml: ml, peerT: peerT, closed: closed, mux: mux };
}

// ============================================================
// M-1 ルーティング
// ============================================================
countGroup('M-1 ルーティング', function () {
  var env = newEnv();
  var lc = env.hub.connect();
  var p0conn = env.ml.connect();
  var p0t = LTS.peertransport.createClientTransport({ conn: p0conn });
  var p1conn = env.ml.connect();
  var p1t = LTS.peertransport.createClientTransport({ conn: p1conn });
  env.hub.pump();
  env.ml.pump();

  var peers = env.mux.peers();
  check(JSON.stringify(peers) === JSON.stringify([1, 100, 101]), 'M-1 peers()===[1,100,101] (実際=' + JSON.stringify(peers) + ')');
  check(peers.length > 0, 'M-1 空振り防止(peers)');

  var received = [];
  env.mux.onMessage(function (peerId, msg) {
    received.push({ peerId: peerId, seq: msg.seq });
  });

  lc.transport.send({ type: 'keepAlive', seq: 1 });
  p0t.send({ type: 'keepAlive', seq: 2 });
  p1t.send({ type: 'keepAlive', seq: 3 });
  env.hub.pump();
  env.ml.pump();

  check(received.length === 3, 'M-1 受信件数===3 (実際=' + received.length + '件)');
  check(received.length > 0, 'M-1 空振り防止(received)');

  var peerIds = [];
  var i = 0;
  while (i < received.length) {
    peerIds.push(received[i].peerId);
    i++;
  }
  check(JSON.stringify(peerIds.sort()) === JSON.stringify([1, 100, 101]), 'M-1 受信peerId===1,100,101 (実際=' + JSON.stringify(peerIds.sort()) + ')');

  var lcGot = [];
  var p0Got = [];
  var p1Got = [];
  lc.transport.onMessage(function (msg) { lcGot.push(msg); });
  p0t.onMessage(function (msg) { p0Got.push(msg); });
  p1t.onMessage(function (msg) { p1Got.push(msg); });

  env.mux.send(1, { type: 'keepAlive', seq: 10 });
  env.hub.pump();
  env.ml.pump();
  check(lcGot.length === 1 && lcGot[0].seq === 10, 'M-1 send(1) loopbackのみ (lcGot=' + JSON.stringify(lcGot) + ')');
  check(lcGot.length > 0, 'M-1 空振り防止(lcGot)');
  check(p0Got.length === 0, 'M-1 send(1) peer0には届かない');
  check(p1Got.length === 0, 'M-1 send(1) peer1には届かない');

  env.mux.send(100, { type: 'keepAlive', seq: 20 });
  env.hub.pump();
  env.ml.pump();
  check(p0Got.length === 1 && p0Got[0].seq === 20, 'M-1 send(100) peer0のみ (p0Got=' + JSON.stringify(p0Got) + ')');
  check(p0Got.length > 0, 'M-1 空振り防止(p0Got)');
  check(lcGot.length === 1, 'M-1 send(100) loopbackには追加で届かない');
  check(p1Got.length === 0, 'M-1 send(100) peer1には届かない');

  env.mux.send(101, { type: 'keepAlive', seq: 30 });
  env.hub.pump();
  env.ml.pump();
  check(p1Got.length === 1 && p1Got[0].seq === 30, 'M-1 send(101) peer1のみ (p1Got=' + JSON.stringify(p1Got) + ')');
  check(p1Got.length > 0, 'M-1 空振り防止(p1Got)');

  env.mux.send(999, { type: 'keepAlive', seq: 99 });
  env.hub.pump();
  env.ml.pump();
  check(lcGot.length === 1, 'M-1 send(999) loopback追加なし');
  check(p0Got.length === 1, 'M-1 send(999) peer0追加なし');
  check(p1Got.length === 1, 'M-1 send(999) peer1追加なし');

  env.mux.broadcast({ type: 'keepAlive', seq: 100 });
  env.hub.pump();
  env.ml.pump();
  check(lcGot.length === 2, 'M-1 broadcast loopback 2件 (実際=' + lcGot.length + '件)');
  check(lcGot.length > 0, 'M-1 空振り防止(lcGot2)');
  check(p0Got.length === 2, 'M-1 broadcast peer0 2件 (実際=' + p0Got.length + '件)');
  check(p0Got.length > 0, 'M-1 空振り防止(p0Got2)');
  check(p1Got.length === 2, 'M-1 broadcast peer1 2件 (実際=' + p1Got.length + '件)');
  check(p1Got.length > 0, 'M-1 空振り防止(p1Got2)');
});

// ============================================================
// M-2 切断通知
// ============================================================
countGroup('M-2 切断通知', function () {
  var env = newEnv();
  var lc = env.hub.connect();
  var p0conn = env.ml.connect();
  var p0t = LTS.peertransport.createClientTransport({ conn: p0conn });
  var p1conn = env.ml.connect();
  var p1t = LTS.peertransport.createClientTransport({ conn: p1conn });
  env.hub.pump();
  env.ml.pump();

  var peerCloseIds = [];
  env.mux.onPeerClose(function (peerId) {
    peerCloseIds.push(peerId);
  });

  env.ml.disconnect(0);
  env.hub.pump();
  env.ml.pump();

  check(JSON.stringify(peerCloseIds) === JSON.stringify([100]), 'M-2 ml.disconnect(0) onPeerClose=[100] (実際=' + JSON.stringify(peerCloseIds) + ')');
  check(peerCloseIds.length > 0, 'M-2 空振り防止(peerCloseIds)');

  var peersAfter = env.mux.peers();
  check(JSON.stringify(peersAfter) === JSON.stringify([1, 101]), 'M-2 peers()=[1,101] (実際=' + JSON.stringify(peersAfter) + ')');
  check(peersAfter.length > 0, 'M-2 空振り防止(peersAfter)');

  env.hub.disconnect(1);
  env.hub.pump();
  env.ml.pump();

  check(JSON.stringify(peerCloseIds) === JSON.stringify([100, 1]), 'M-2 hub.disconnect(1) onPeerClose追加 (実際=' + JSON.stringify(peerCloseIds) + ')');
  check(peerCloseIds.length > 0, 'M-2 空振り防止(peerCloseIds2)');

  var ex = null;
  try { env.mux.send(100, { type: 'keepAlive', seq: 1 }); } catch (e) { ex = e; }
  check(ex === null, 'M-2 切断済みsend 例外なし');
});

// ============================================================
// M-3 closePeer
// ============================================================
countGroup('M-3 closePeer', function () {
  var env = newEnv();
  var lc = env.hub.connect();
  var p0conn = env.ml.connect();
  var p0t = LTS.peertransport.createClientTransport({ conn: p0conn });
  var p1conn = env.ml.connect();
  var p1t = LTS.peertransport.createClientTransport({ conn: p1conn });
  env.hub.pump();
  env.ml.pump();

  var p1Closed = false;
  p1t.onClose(function () { p1Closed = true; });
  var peerCloseIds = [];
  env.mux.onPeerClose(function (peerId) {
    peerCloseIds.push(peerId);
  });

  env.mux.closePeer(101);
  env.hub.pump();
  env.ml.pump();

  check(p1Closed === true, 'M-3 closePeer(101) p1.onClose 呼ばれた');
  check(JSON.stringify(peerCloseIds) === JSON.stringify([101]), 'M-3 onPeerClose=[101] (実際=' + JSON.stringify(peerCloseIds) + ')');
  check(peerCloseIds.length > 0, 'M-3 空振り防止(peerCloseIds)');

  var peersAfter = env.mux.peers();
  check(JSON.stringify(peersAfter) === JSON.stringify([1, 100]), 'M-3 peers() 101除去 (実際=' + JSON.stringify(peersAfter) + ')');
  check(peersAfter.length > 0, 'M-3 空振り防止(peersAfter)');

  var ex = null;
  try { env.mux.closePeer(999); } catch (e) { ex = e; }
  check(ex === null, 'M-3 closePeer(999) 例外なし');
  check(env.mux.peers().length === 2, 'M-3 closePeer(999) 後peers件数変更なし');

  try { env.mux.closePeer(1); } catch (e) { ex = e; }
  check(ex === null, 'M-3 closePeer(1) 例外なし');
  var peersStill = env.mux.peers();
  check(JSON.stringify(peersStill) === JSON.stringify([1, 100]), 'M-3 closePeer(1) 後peers維持 (実際=' + JSON.stringify(peersStill) + ')');
});

// ============================================================
// M-4 コールバック（fake HostTransport を使用）
// ============================================================
countGroup('M-4 コールバック', function () {
  // 偽の HostTransport（例外を握りつぶさない）
  function makeFakePart(ids) {
    var onMsg = null;
    var onClose = null;
    var sent = [];
    return {
      t: {
        send: function (id, m) { sent.push([id, m]); },
        broadcast: function (m) { sent.push(['all', m]); },
        onMessage: function (cb) { onMsg = cb; },
        onPeerClose: function (cb) { onClose = cb; },
        peers: function () { return ids.slice(); }
      },
      emitMsg: function (id, m) { onMsg(id, m); },
      emitClose: function (id) { onClose(id); },
      sent: sent
    };
  }

  // M-4a: onMessage 未設定で emitMsg → 例外なし
  (function () {
    var fake = makeFakePart([1]);
    var mux = LTS.netmux.createHostMux([{ transport: fake.t }]);
    var ex = null;
    try { fake.emitMsg(1, { type: 'keepAlive', seq: 1 }); } catch (e) { ex = e; }
    check(ex === null, 'M-4a onMessage 未設定 emitMsg 例外なし');
  })();

  // M-4b: onMessage 設定 → emitMsg で1回呼ばれ、peerId と seq が正しい。2回設定で後のものだけ
  (function () {
    var fake = makeFakePart([1]);
    var mux = LTS.netmux.createHostMux([{ transport: fake.t }]);
    var lastPeerId = null;
    var lastSeq = null;
    mux.onMessage(function (peerId, msg) { lastPeerId = peerId; lastSeq = msg.seq; });
    fake.emitMsg(1, { type: 'keepAlive', seq: 7 });
    check(lastPeerId === 1 && lastSeq === 7, 'M-4b onMessage 1回目 正しく呼ばれる (peerId=' + lastPeerId + ' seq=' + lastSeq + ')');
    check(lastPeerId !== null, 'M-4b 空振り防止(lastPeerId)');

    var laterPeerId = null;
    mux.onMessage(function (peerId, msg) { laterPeerId = peerId; });
    fake.emitMsg(1, { type: 'keepAlive', seq: 8 });
    check(laterPeerId === 1, 'M-4b onMessage 2回目設定後 後だけ呼ばれる (peerId=' + laterPeerId + ')');
  })();

  // M-4c: onMessage が throw → emitMsg が例外を出さない。その後カウント用に差し替え、次の emitMsg が届く
  (function () {
    var fake = makeFakePart([1]);
    var mux = LTS.netmux.createHostMux([{ transport: fake.t }]);
    var ex = null;
    mux.onMessage(function (peerId, msg) { throw new Error('mux onMessage throw'); });
    try { fake.emitMsg(1, { type: 'keepAlive', seq: 9 }); } catch (e) { ex = e; }
    check(ex === null, 'M-4c onMessage throw 時 emitMsg 例外なし');

    var count = 0;
    mux.onMessage(function (peerId, msg) { count++; });
    fake.emitMsg(1, { type: 'keepAlive', seq: 10 });
    check(count === 1, 'M-4c 例外後 onMessage 差し替えで次の emitMsg が届く (count=' + count + ')');
    check(count > 0, 'M-4c 空振り防止(count)');
  })();

  // M-4d: onPeerClose 未設定で emitClose → 例外なし。設定すると [1] で1回
  (function () {
    var fake = makeFakePart([1]);
    var mux = LTS.netmux.createHostMux([{ transport: fake.t }]);
    var ex = null;
    try { fake.emitClose(1); } catch (e) { ex = e; }
    check(ex === null, 'M-4d onPeerClose 未設定 emitClose 例外なし');

    var closeIds = [];
    mux.onPeerClose(function (peerId) { closeIds.push(peerId); });
    fake.emitClose(1);
    check(JSON.stringify(closeIds) === JSON.stringify([1]), 'M-4d onPeerClose 設定後 [1] で1回 (実際=' + JSON.stringify(closeIds) + ')');
    check(closeIds.length > 0, 'M-4d 空振り防止(closeIds)');
  })();

  // M-4e: onPeerClose が throw → emitClose が例外を出さない。その後差し替えて emitClose(2) が届く
  (function () {
    var fake = makeFakePart([1]);
    var mux = LTS.netmux.createHostMux([{ transport: fake.t }]);
    var ex = null;
    mux.onPeerClose(function (peerId) { throw new Error('mux onPeerClose throw'); });
    try { fake.emitClose(1); } catch (e) { ex = e; }
    check(ex === null, 'M-4e onPeerClose throw 時 emitClose 例外なし');

    var closeIds2 = [];
    mux.onPeerClose(function (peerId) { closeIds2.push(peerId); });
    fake.emitClose(2);
    check(JSON.stringify(closeIds2) === JSON.stringify([2]), 'M-4e onPeerClose 差し替え後 [2] で1回 (実際=' + JSON.stringify(closeIds2) + ')');
    check(closeIds2.length > 0, 'M-4e 空振り防止(closeIds2)');
  })();
});

// ============================================================
// M-5 peers のコピーと重複除去
// ============================================================
countGroup('M-5 peers のコピーと重複除去', function () {
  var env = newEnv();
  var lc = env.hub.connect();
  env.hub.pump();
  env.ml.pump();

  var p = env.mux.peers();
  var pCopy = p.slice();
  p[0] = 999;
  var p2 = env.mux.peers();
  check(JSON.stringify(p2) === JSON.stringify(pCopy), 'M-5 peers() コピー独立 (p2=' + JSON.stringify(p2) + ')');
  check(p2.length > 0, 'M-5 空振り防止(p2)');

  var ml2a = createMemLink();
  var ml2b = createMemLink();
  var peerT1 = LTS.peertransport.createHostTransport({ host: ml2a.host, firstPeerId: 1 });
  var peerT2 = LTS.peertransport.createHostTransport({ host: ml2b.host, firstPeerId: 1 });
  var mux2 = LTS.netmux.createHostMux([
    { transport: peerT1 },
    { transport: peerT2 }
  ]);
  var c1conn = ml2a.connect();
  var c1t = LTS.peertransport.createClientTransport({ conn: c1conn });
  var c2conn = ml2b.connect();
  var c2t = LTS.peertransport.createClientTransport({ conn: c2conn });
  ml2a.pump();
  ml2b.pump();

  var peersDup = mux2.peers();
  check(JSON.stringify(peersDup) === JSON.stringify([1]), 'M-5 重複part peers()=[1] (実際=' + JSON.stringify(peersDup) + ')');
  check(peersDup.length > 0, 'M-5 空振り防止(peersDup)');

  var c1Got = [];
  var c2Got = [];
  c1t.onMessage(function (msg) { c1Got.push(msg); });
  c2t.onMessage(function (msg) { c2Got.push(msg); });
  mux2.send(1, { type: 'keepAlive', seq: 1 });
  ml2a.pump();
  ml2b.pump();
  check(c1Got.length === 1, 'M-5 重複part send(1) 先頭partのみ (c1Got=' + JSON.stringify(c1Got) + ')');
  check(c1Got.length > 0, 'M-5 空振り防止(c1Got)');
  check(c2Got.length === 0, 'M-5 重複part send(1) 2nd partには届かない');
});

// ============================================================
// M-6 isGame/onOther ルーティング（段階6-2b）
// ============================================================

countGroup('M-6a isGame/onOther 未指定: 全ピア mux.onMessage へ', function () {
  var env = newEnv();
  var lc = env.hub.connect();
  var p0conn = env.ml.connect();
  var p0t = LTS.peertransport.createClientTransport({ conn: p0conn });
  var p1conn = env.ml.connect();
  var p1t = LTS.peertransport.createClientTransport({ conn: p1conn });
  env.hub.pump();
  env.ml.pump();

  var muxGot = [];
  env.mux.onMessage(function (peerId, msg) { muxGot.push({ peerId: peerId, seq: msg.seq }); });

  lc.transport.send({ type: 'keepAlive', seq: 1 });
  p0t.send({ type: 'keepAlive', seq: 2 });
  p1t.send({ type: 'keepAlive', seq: 3 });
  env.hub.pump();
  env.ml.pump();

  check(muxGot.length === 3, 'M-6a mux.onMessage 3件 (実際=' + muxGot.length + '件)');
  check(muxGot.length > 0, 'M-6a 空振り防止(muxGot)');
  var ids = [];
  var i = 0;
  while (i < muxGot.length) { ids.push(muxGot[i].peerId); i++; }
  check(JSON.stringify(ids.sort()) === JSON.stringify([1, 100, 101]), 'M-6a 受信peerId===1,100,101 (実際=' + JSON.stringify(ids.sort()) + ')');
});

countGroup('M-6b isGame と onOther 指定: false は onOther へ、true は mux.onMessage へ', function () {
  var env = newEnv();
  var lc = env.hub.connect();
  var p0conn = env.ml.connect();
  var p0t = LTS.peertransport.createClientTransport({ conn: p0conn });
  var p1conn = env.ml.connect();
  var p1t = LTS.peertransport.createClientTransport({ conn: p1conn });
  env.hub.pump();
  env.ml.pump();

  var muxGot = [];
  var otherGot = [];
  var mux = LTS.netmux.createHostMux([
    { transport: env.hub.host, isGame: function (pid) { return pid === 1; } },
    { transport: env.peerT, closePeer: function (id) { env.peerT.closePeer(id); }, isGame: function (pid) { return pid === 100; } }
  ], { onOther: function (peerId, msg) { otherGot.push({ peerId: peerId, seq: msg.seq }); } });
  mux.onMessage(function (peerId, msg) { muxGot.push({ peerId: peerId, seq: msg.seq }); });

  p0t.send({ type: 'keepAlive', seq: 10 });
  p1t.send({ type: 'keepAlive', seq: 11 });
  lc.transport.send({ type: 'keepAlive', seq: 12 });
  env.hub.pump();
  env.ml.pump();

  check(muxGot.length === 2, 'M-6b mux.onMessage 2件 (実際=' + muxGot.length + '件)');
  check(muxGot.length > 0, 'M-6b 空振り防止(muxGot)');
  check(otherGot.length === 1, 'M-6b onOther 1件 (実際=' + otherGot.length + '件)');
  check(otherGot.length > 0, 'M-6b 空振り防止(otherGot)');
  var muxIds = [];
  var i = 0;
  while (i < muxGot.length) { muxIds.push(muxGot[i].peerId); i++; }
  check(JSON.stringify(muxIds.sort()) === JSON.stringify([1, 100]), 'M-6b mux peerId=[1,100] (実際=' + JSON.stringify(muxIds.sort()) + ')');
  check(otherGot[0].peerId === 101 && otherGot[0].seq === 11, 'M-6b onOther peerId=101 seq=11 (実際=' + JSON.stringify(otherGot[0]) + ')');
});

countGroup('M-6c onOther だけ指定(isGame なし)、isGame だけ指定(onOther なし): mux.onMessage へ', function () {
  // onOther だけ
  (function () {
    var env = newEnv();
    var lc = env.hub.connect();
    var p0conn = env.ml.connect();
    var p0t = LTS.peertransport.createClientTransport({ conn: p0conn });
    env.hub.pump();
    env.ml.pump();
    var muxGot = [];
    var mux = LTS.netmux.createHostMux([
      { transport: env.hub.host },
      { transport: env.peerT, closePeer: function (id) { env.peerT.closePeer(id); } }
    ], { onOther: function (peerId, msg) { /* 未使用 */ } });
    mux.onMessage(function (peerId, msg) { muxGot.push({ peerId: peerId, seq: msg.seq }); });
    lc.transport.send({ type: 'keepAlive', seq: 1 });
    p0t.send({ type: 'keepAlive', seq: 2 });
    env.hub.pump();
    env.ml.pump();
    check(muxGot.length === 2, 'M-6c onOtherのみ: mux.onMessage 2件 (実際=' + muxGot.length + '件)');
    check(muxGot.length > 0, 'M-6c 空振り防止(muxGot)');
  })();
  // isGame だけ
  (function () {
    var env = newEnv();
    var lc = env.hub.connect();
    var p0conn = env.ml.connect();
    var p0t = LTS.peertransport.createClientTransport({ conn: p0conn });
    env.hub.pump();
    env.ml.pump();
    var muxGot = [];
    var mux = LTS.netmux.createHostMux([
      { transport: env.hub.host },
      { transport: env.peerT, closePeer: function (id) { env.peerT.closePeer(id); }, isGame: function (pid) { return pid === 100; } }
    ]);
    mux.onMessage(function (peerId, msg) { muxGot.push({ peerId: peerId, seq: msg.seq }); });
    lc.transport.send({ type: 'keepAlive', seq: 1 });
    p0t.send({ type: 'keepAlive', seq: 2 });
    env.hub.pump();
    env.ml.pump();
    check(muxGot.length === 2, 'M-6c isGameのみ: mux.onMessage 2件 (実際=' + muxGot.length + '件)');
    check(muxGot.length > 0, 'M-6c 空振り防止(muxGot2)');
  })();
});

countGroup('M-6d onOther が例外を投げても後続処理が続く', function () {
  var env = newEnv();
  var p0conn = env.ml.connect();
  var p0t = LTS.peertransport.createClientTransport({ conn: p0conn });
  var p1conn = env.ml.connect();
  var p1t = LTS.peertransport.createClientTransport({ conn: p1conn });
  env.hub.pump();
  env.ml.pump();

  var muxGot = [];
  var otherCount = 0;
  var throwOn = [false, true, false];
  var throwIdx = 0;
  var mux = LTS.netmux.createHostMux([
    { transport: env.peerT, closePeer: function (id) { env.peerT.closePeer(id); }, isGame: function (pid) { return false; } }
  ], { onOther: function (peerId, msg) {
    otherCount++;
    if (throwIdx < throwOn.length && throwOn[throwIdx]) { throwIdx++; throw new Error('onOther throw'); }
    throwIdx++;
  } });
  mux.onMessage(function (peerId, msg) { muxGot.push({ peerId: peerId, seq: msg.seq }); });

  p0t.send({ type: 'keepAlive', seq: 100 });
  p1t.send({ type: 'keepAlive', seq: 101 });
  env.ml.pump();

  check(otherCount === 2, 'M-6d onOther 呼び出し2件 (実際=' + otherCount + '件)');
  check(otherCount > 0, 'M-6d 空振り防止(otherCount)');
  check(muxGot.length === 0, 'M-6d mux.onMessage には届かない (isGame=false 全員)');
  p0t.send({ type: 'keepAlive', seq: 102 });
  env.ml.pump();
  check(otherCount === 3, 'M-6d 例外後も onOther 処理が続く (実際=' + otherCount + '件)');
  check(otherCount > 0, 'M-6d 空振り防止(otherCount2)');
});

console.log('検証項目数=' + checked + ' 違反=' + violations);
if (violations === 0) {
  console.log('✔ netmuxOK');
} else {
  console.log('✘ 違反あり');
  process.exit(1);
}