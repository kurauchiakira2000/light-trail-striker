// tools/check-peertransport.js — MemLink と peertransport の契約テスト（段階5-6b-1)
// (A) 契約テスト と (B) MemLink 自身の検証 のみ。(C)(D) は次の依頼で追加。
// 使い方: node tools/check-peertransport.js
// src / js / index.html / netsim.js は変更しない。tools/ のみ。
'use strict';

const path = require('path');
const netsim = require('./netsim');
netsim.loadLTS();
require(path.join(__dirname, '..', 'js', 'peertransport.js'));
const { createMemLink } = require('./memlink');
const { mulberry32 } = netsim;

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

// makeEnv(kind) → { name, hostT, connect(), pump(), frameTick(), disconnect(i), silenceUp(i), setDelay(i,dir,n) }
// connect() は { index, peerId, transport } を返す。index は connect の呼出順（0,1,…）。
// loopback: hub を新規作成。peer: ml=createMemLink() と hostT=createHostTransport({host: ml.host})。
// connect() は必ず hostT 作成より後に呼ぶ（makeEnv が hostT を作ってから返す）。
function makeEnv(kind) {
  if (kind === 'loopback') {
    var hub = LTS.transport.createLoopbackHub();
    var connectCount = 0;
    return {
      name: 'loopback',
      hostT: hub.host,
      connect: function () {
        var result = hub.connect();
        var index = connectCount++;
        return { index: index, peerId: result.peerId, transport: result.transport };
      },
      pump: hub.pump,
      frameTick: hub.frameTick,
      disconnect: function (i) { hub.disconnect(i + 1); },
      silenceUp: function (i) { hub.setFault(i + 1, 'up', { dropRate: 1 }); },
      setDelay: function (i, dir, frames) { hub.setFault(i + 1, dir, { delayFrames: frames }); }
    };
  }
  var ml = createMemLink();
  var connectCount = 0;
  var hostT = LTS.peertransport.createHostTransport({ host: ml.host });
  return {
    name: 'peer',
    hostT: hostT,
    connect: function () {
      var conn = ml.connect();
      var index = connectCount++;
      var transport = LTS.peertransport.createClientTransport({ conn: conn });
      var peers = hostT.peers();
      var peerId = peers[peers.length - 1];
      return { index: index, peerId: peerId, transport: transport };
    },
    pump: ml.pump,
    frameTick: ml.frameTick,
    disconnect: function (i) { ml.disconnect(i); },
    silenceUp: function (i) { ml.setDrop(i, 'up', true); },
    setDelay: function (i, dir, frames) { ml.setDelay(i, dir, frames); }
  };
}
function runContract(kind) {
  var prefix = '(' + kind + ') ';

  // ---- A-1 順序 ----
  countGroup(prefix + 'A-1 順序', function () {
    var env = makeEnv(kind);
    var client = env.connect();
    var transport = client.transport;
    var received = [];
    env.hostT.onMessage(function (peerId, msg) {
      received.push({ peerId: peerId, seq: msg.seq });
    });
    var i = 0;
    while (i < 50) {
      transport.send({ type: 'keepAlive', seq: i + 1 });
      i++;
    }
    var n = env.pump();
    check(n === 50, prefix + 'A-1 pump 戻り値が 50 であること: ' + n);
    check(received.length === 50, prefix + 'A-1 ホスト受信数が 50 であること: ' + received.length);
    check(received.length > 0, prefix + 'A-1 空振り防止');
    var orderOk = true;
    var k = 0;
    while (k < received.length) {
      if (received[k].peerId !== client.peerId || received[k].seq !== k + 1) {
        orderOk = false;
      }
      k++;
    }
    check(orderOk, prefix + 'A-1 受信順序が送信順と一致すること');
  });

  // ---- A-2 複製 ----
  countGroup(prefix + 'A-2 複製', function () {
    var env = makeEnv(kind);
    var client = env.connect();
    var transport = client.transport;
    var hostReceived = [];
    var clientReceived = [];
    env.hostT.onMessage(function (peerId, msg) {
      hostReceived.push(msg);
      env.hostT.send(peerId, { type: 'keepAliveAck', seq: msg.seq });
    });
    transport.onMessage(function (msg) {
      clientReceived.push(msg);
    });
    var orig = { type: 'keepAlive', seq: 99 };
    transport.send(orig);
    orig.seq = 777;
    env.pump();
    env.pump();
    check(hostReceived.length === 1, prefix + 'A-2 ホスト受信数が 1 であること: ' + hostReceived.length);
    check(hostReceived.length > 0, prefix + 'A-2 空振り防止(ホスト受信)');
    if (hostReceived.length >= 1) {
      check(hostReceived[0].seq === 99, prefix + 'A-2 ホスト受信は送信時点の値(seq=99)であること: ' + hostReceived[0].seq);
      check(hostReceived[0] !== orig, prefix + 'A-2 ホスト受信msgは送信msgと別オブジェクトであること');
    }
    check(clientReceived.length === 1, prefix + 'A-2 クライアント受信数が 1 であること: ' + clientReceived.length);
    check(clientReceived.length > 0, prefix + 'A-2 空振り防止(クライアント受信)');
    if (clientReceived.length >= 1) {
      check(clientReceived[0].seq === 99, prefix + 'A-2 クライアント受信は送信時点の値(seq=99)であること: ' + clientReceived[0].seq);
      check(clientReceived[0] !== orig, prefix + 'A-2 クライアント受信msgは送信msgと別オブジェクトであること');
      check(clientReceived[0] !== hostReceived[0], prefix + 'A-2 上り下りの受信msgは別オブジェクトであること');
    }
  });

  // ---- A-3 peerId ----
  countGroup(prefix + 'A-3 peerId', function () {
    var env = makeEnv(kind);
    var c0 = env.connect();
    var c1 = env.connect();
    var c2 = env.connect();
    var clients = [c0, c1, c2];
    var peerIds = [c0.peerId, c1.peerId, c2.peerId];
    var peers = env.hostT.peers();
    check(peers.length === 3, prefix + 'A-3 peers() 長が 3 であること: ' + peers.length);
    check(peers[0] < peers[1] && peers[1] < peers[2], prefix + 'A-3 peers() が昇順であること');
    check(peers[0] === peerIds[0] && peers[1] === peerIds[1] && peers[2] === peerIds[2], prefix + 'A-3 peers() と connect 順の peerId が一致すること');
    var hostReceived = [[], [], []];
    var indexOfClient = function (peerId) {
      var m = 0;
      while (m < clients.length) {
        if (clients[m].peerId === peerId) return m;
        m++;
      }
      return -1;
    };
    env.hostT.onMessage(function (peerId, msg) {
      var idx = indexOfClient(peerId);
      if (idx >= 0) {
        hostReceived[idx].push({ peerId: peerId, seq: msg.seq });
      }
    });
    c0.transport.send({ type: 'keepAlive', seq: 1 });
    c1.transport.send({ type: 'keepAlive', seq: 2 });
    c2.transport.send({ type: 'keepAlive', seq: 3 });
    env.pump();
    check(hostReceived[0].length === 1 && hostReceived[0][0].seq === 1, prefix + 'A-3 クライアント0からの受信 peerId は各自のものであること');
    check(hostReceived[1].length === 1 && hostReceived[1][0].seq === 2, prefix + 'A-3 クライアント1からの受信 peerId は各自のものであること');
    check(hostReceived[2].length === 1 && hostReceived[2][0].seq === 3, prefix + 'A-3 クライアント2からの受信 peerId は各自のものであること');
    check(hostReceived[0].length > 0, prefix + 'A-3 空振り防止');
    // なりすまし
    c0.transport.send({ type: 'keepAlive', seq: 1, peerId: 999 });
    env.pump();
    check(hostReceived[0].length === 2, prefix + 'A-3 なりすまし後もクライアント0からの受信が2件であること: ' + hostReceived[0].length);
    check(hostReceived[0][1].peerId === peerIds[0] && hostReceived[0][1].peerId !== 999, prefix + 'A-3 なりすまし peerId は無視されホスト受信 peerId は自分のものであること');
  });

  // ---- A-4 切断 ----
  countGroup(prefix + 'A-4 切断', function () {
    var env = makeEnv(kind);
    var c0 = env.connect();
    var c1 = env.connect();
    var c2 = env.connect();
    var peerIds = [c0.peerId, c1.peerId, c2.peerId];
    var allHostRecv = [];
    var closeEvents = [];
    env.hostT.onMessage(function (peerId, msg) {
      allHostRecv.push({ peerId: peerId, seq: msg.seq });
    });
    env.hostT.onPeerClose(function (peerId) {
      closeEvents.push(peerId);
    });
    var client0Closed = false;
    c0.transport.onClose(function () {
      client0Closed = true;
    });
    var recvFor = function (peerId) {
      var out = [];
      var m = 0;
      while (m < allHostRecv.length) {
        if (allHostRecv[m].peerId === peerId) {
          out.push(allHostRecv[m]);
        }
        m++;
      }
      return out;
    };
    env.disconnect(0);
    check(closeEvents.length === 1 && closeEvents[0] === peerIds[0], prefix + 'A-4 disconnect(0) で onPeerClose がその peerId で1回であること');
    check(client0Closed === true, prefix + 'A-4 クライアント0の onClose が1回であること');
    check(env.hostT.peers().indexOf(peerIds[0]) < 0, prefix + 'A-4 peers() からその peerId が消えること');
    check(recvFor(peerIds[0]).length === 0, prefix + 'A-4 切断前のクライアント0受信が0件であること');
    env.disconnect(0);
    check(closeEvents.length === 1, prefix + 'A-4 2度目の disconnect(0) でも onPeerClose 通知が増えないこと');
    check(client0Closed === true, prefix + 'A-4 2度目の disconnect(0) でも onClose が増えないこと');
    c0.transport.send({ type: 'keepAlive', seq: 1 });
    env.pump();
    check(recvFor(peerIds[0]).length === 0, prefix + 'A-4 切断後のクライアント0 send はホストに届かないこと');
    var ex = null;
    try {
      env.hostT.send(peerIds[0], { type: 'keepAlive', seq: 9 });
    } catch (e) {
      ex = e;
    }
    check(ex === null, prefix + 'A-4 切断後の hostT.send は例外を出さないこと (例外=' + (ex ? ex.message : 'なし') + ')');
    check(recvFor(peerIds[1]).length === 0 && recvFor(peerIds[2]).length === 0, prefix + 'A-4 存在しない宛先への send で他クライアントに届かないこと');
    c1.transport.send({ type: 'keepAlive', seq: 5 });
    env.pump();
    var r1 = recvFor(peerIds[1]);
    check(r1.length === 1 && r1[0].seq === 5, prefix + 'A-4 クライアント1 は通信を続けられること (実際=' + r1.length + '件)');
    check(r1.length > 0, prefix + 'A-4 空振り防止(クライアント1)');
  });

  // ---- A-5 コールバック未設定 ----
  countGroup(prefix + 'A-5 コールバック未設定', function () {
    var env = makeEnv(kind);
    var client = env.connect();
    var ex = null;
    try {
      env.hostT.broadcast({ type: 'keepAliveAck', seq: 1 });
      env.pump();
    } catch (e) {
      ex = e;
    }
    check(ex === null, prefix + 'A-5 pump で例外が出ないこと (例外=' + (ex ? ex.message : 'なし') + ')');
  });
  // ---- A-6 peers() のコピー ----
  countGroup(prefix + 'A-6 peers() のコピー', function () {
    var env = makeEnv(kind);
    env.connect();
    env.connect();
    env.connect();
    var p = env.hostT.peers();
    var len = p.length;
    p.push(999);
    p[0] = -1;
    var p2 = env.hostT.peers();
    check(p2.length === len, prefix + 'A-6 返却配列を書き換えても次の peers() 長は影響を受けない (実際=' + p2.length + ')');
    check(p2.indexOf(999) < 0, prefix + 'A-6 書き換え値が次の peers() に反映されないこと');
    check(p2[0] !== -1, prefix + 'A-6 最初の要素が書き換え前の値を保つこと');
    check(len > 0, prefix + 'A-6 空振り防止');
  });

  // ---- A-7 send/broadcast ----
  countGroup(prefix + 'A-7 send/broadcast', function () {
    var env = makeEnv(kind);
    var c0 = env.connect();
    var c1 = env.connect();
    var hostRecv = [];
    var c0Recv = [];
    var c1Recv = [];
    env.hostT.onMessage(function (peerId, msg) {
      hostRecv.push(msg);
    });
    c0.transport.onMessage(function (msg) {
      c0Recv.push(msg);
    });
    c1.transport.onMessage(function (msg) {
      c1Recv.push(msg);
    });
    env.hostT.broadcast({ type: 'keepAliveAck', seq: 7 });
    env.pump();
    check(c0Recv.length === 1 && c0Recv[0].seq === 7, prefix + 'A-7 broadcast はクライアント0に1通届くこと (実際=' + c0Recv.length + '件)');
    check(c1Recv.length === 1 && c1Recv[0].seq === 7, prefix + 'A-7 broadcast はクライアント1に1通届くこと (実際=' + c1Recv.length + '件)');
    check(c0Recv.length > 0, prefix + 'A-7 空振り防止(クライアント0)');
    check(hostRecv.length === 0, prefix + 'A-7 broadcast はホストには届かないこと');
    var ex = null;
    try {
      env.hostT.send(9999, { type: 'keepAlive', seq: 1 });
    } catch (e) {
      ex = e;
    }
    check(ex === null, prefix + 'A-7 存在しない peerId への send は例外を出さないこと (例外=' + (ex ? ex.message : 'なし') + ')');
    env.pump();
    check(c0Recv.length === 1 && c1Recv.length === 1, prefix + 'A-7 存在しない peerId への send で誰にも届かないこと');
  });

  // ---- A-8 再入 ----
  countGroup(prefix + 'A-8 再入', function () {
    var env = makeEnv(kind);
    var c0 = env.connect();
    var c1 = env.connect();
    var hostRecv = [];
    var c0Recv = [];
    var c1Recv = [];
    env.hostT.onMessage(function (peerId, msg) {
      hostRecv.push(msg);
      env.hostT.broadcast({ type: 'keepAliveAck', seq: msg.seq });
    });
    c0.transport.onMessage(function (msg) {
      c0Recv.push(msg);
    });
    c1.transport.onMessage(function (msg) {
      c1Recv.push(msg);
    });
    c0.transport.send({ type: 'keepAlive', seq: 1 });
    var n1 = env.pump();
    check(n1 === 1, prefix + 'A-8 pump1 の戻り値が 1 であること: ' + n1);
    check(hostRecv.length === 1, prefix + 'A-8 ホスト受信数が 1 であること');
    check(c0Recv.length === 0 && c1Recv.length === 0, prefix + 'A-8 同じ pump 内ではクライアント未受信であること');
    var n2 = env.pump();
    check(n2 === 2, prefix + 'A-8 pump2 の戻り値が 2 であること: ' + n2);
    check(c0Recv.length === 1 && c1Recv.length === 1, prefix + 'A-8 次の pump でクライアントに届くこと (実際=' + c0Recv.length + ',' + c1Recv.length + ')');
    check(c0Recv.length > 0, prefix + 'A-8 空振り防止');
  });

  // ---- A-9 onMessage の置き換え ----
  countGroup(prefix + 'A-9 onMessage の置き換え', function () {
    var env = makeEnv(kind);
    var client = env.connect();
    var call1 = 0;
    var call2 = 0;
    env.hostT.onMessage(function () {
      call1++;
    });
    env.hostT.onMessage(function () {
      call2++;
    });
    client.transport.send({ type: 'keepAlive', seq: 1 });
    env.pump();
    check(call1 === 0, prefix + 'A-9 以前の onMessage は呼ばれないこと');
    check(call2 === 1, prefix + 'A-9 後の onMessage だけが呼ばれること (実際=' + call2 + ')');
    check(call2 > 0, prefix + 'A-9 空振り防止');
  });

  // ---- A-10 複数クライアント FIFO ----
  countGroup(prefix + 'A-10 複数クライアント FIFO', function () {
    var env = makeEnv(kind);
    var c0 = env.connect();
    var c1 = env.connect();
    var r0 = [];
    var r1 = [];
    var p0 = c0.peerId;
    var p1 = c1.peerId;
    env.hostT.onMessage(function (peerId, msg) {
      if (peerId === p0) {
        r0.push(msg.seq);
      } else if (peerId === p1) {
        r1.push(msg.seq);
      }
    });
    c0.transport.send({ type: 'keepAlive', seq: 10 });
    c1.transport.send({ type: 'keepAlive', seq: 20 });
    c0.transport.send({ type: 'keepAlive', seq: 11 });
    c1.transport.send({ type: 'keepAlive', seq: 21 });
    c0.transport.send({ type: 'keepAlive', seq: 12 });
    c1.transport.send({ type: 'keepAlive', seq: 22 });
    env.pump();
    check(r0.length === 3 && r0[0] === 10 && r0[1] === 11 && r0[2] === 12, prefix + 'A-10 クライアント0 の受信順が送信順であること (実際=' + JSON.stringify(r0) + ')');
    check(r1.length === 3 && r1[0] === 20 && r1[1] === 21 && r1[2] === 22, prefix + 'A-10 クライアント1 の受信順が送信順であること (実際=' + JSON.stringify(r1) + ')');
    check(r0.length > 0, prefix + 'A-10 空振り防止');
  });
}
function runMemLink() {
  // ---- B-1 遅延 ----
  countGroup('(B) 遅延', function () {
    var ml = createMemLink();
    var hostConn = null;
    ml.host.onConnection(function (c) {
      hostConn = c;
    });
    var clientConn = ml.connect();
    var delivered = [];
    clientConn.onData(function (data) {
      delivered.push(data);
    });
    ml.setDelay(0, 'down', 3);
    hostConn.send('1');
    hostConn.send('2');
    var n0 = ml.pump();
    check(n0 === 0, '(B-1) now=0 の pump では届かないこと (戻り値=' + n0 + ')');
    ml.frameTick();
    ml.frameTick();
    var n1 = ml.pump();
    check(n1 === 0, '(B-1) now=2 の pump では届かないこと (戻り値=' + n1 + ')');
    ml.frameTick();
    var n2 = ml.pump();
    check(n2 === 2, '(B-1) now=3 の pump で2件届くこと (戻り値=' + n2 + ')');
    check(delivered.length === 2 && delivered[0] === '1' && delivered[1] === '2', '(B-1) 配信順序が [1,2] であること (実際=' + JSON.stringify(delivered) + ')');
    check(delivered.length > 0, '(B-1) 空振り防止');
  });

  // ---- B-2 切断 ----
  countGroup('(B) 切断', function () {
    var ml = createMemLink();
    var hostConn = null;
    ml.host.onConnection(function (c) {
      hostConn = c;
    });
    var clientConn = ml.connect();
    var hostCloseCount = 0;
    var clientCloseCount = 0;
    hostConn.onClose(function () {
      hostCloseCount++;
    });
    clientConn.onClose(function () {
      clientCloseCount++;
    });
    ml.disconnect(0);
    check(hostCloseCount === 1, '(B-2) host 端の onClose が1回であること (実際=' + hostCloseCount + ')');
    check(clientCloseCount === 1, '(B-2) client 端の onClose が1回であること (実際=' + clientCloseCount + ')');
    ml.disconnect(0);
    check(hostCloseCount === 1, '(B-2) 2度目の disconnect(0) でも host onClose が増えないこと');
    check(clientCloseCount === 1, '(B-2) 2度目の disconnect(0) でも client onClose が増えないこと');
    var ex = null;
    try {
      hostConn.send('x');
      clientConn.send('y');
    } catch (e) {
      ex = e;
    }
    check(ex === null, '(B-2) 閉じた後の send は例外なしで捨てられること (例外=' + (ex ? ex.message : 'なし') + ')');
    var ml2 = createMemLink();
    var hostConn2 = null;
    ml2.host.onConnection(function (c) {
      hostConn2 = c;
    });
    var clientConn2 = ml2.connect();
    var clientCloseCount2 = 0;
    clientConn2.onClose(function () {
      clientCloseCount2++;
    });
    hostConn2.close();
    check(clientCloseCount2 === 1, '(B-2) host 端からの close() で client 端の onClose が1回であること (実際=' + clientCloseCount2 + ')');
    check(clientCloseCount2 > 0, '(B-2) 空振り防止');
  });

  // ---- B-3 emitData ----
  countGroup('(B) emitData', function () {
    var ml = createMemLink();
    var hostConn = null;
    ml.host.onConnection(function (c) {
      hostConn = c;
    });
    var clientConn = ml.connect();
    var hostGot = [];
    var clientGot = [];
    hostConn.onData(function (data) {
      hostGot.push(data);
    });
    clientConn.onData(function (data) {
      clientGot.push(data);
    });
    ml.disconnect(0);
    ml.hostEnd(0).emitData('from-host');
    ml.clientEnd(0).emitData('from-client');
    check(hostGot.length === 1 && hostGot[0] === 'from-host', '(B-3) 閉じた host 端でも emitData で onData が呼ばれること');
    check(clientGot.length === 1 && clientGot[0] === 'from-client', '(B-3) 閉じた client 端でも emitData で onData が呼ばれること');
    check(hostGot.length > 0, '(B-3) 空振り防止');
  });

  // ---- B-4 再入 ----
  countGroup('(B) 再入', function () {
    var ml = createMemLink();
    var hostConn = null;
    ml.host.onConnection(function (c) {
      hostConn = c;
    });
    var clientConn = ml.connect();
    var downGot = [];
    var upGot = [];
    clientConn.onData(function (data) {
      downGot.push(data);
      hostConn.send('reply:' + data);
    });
    hostConn.onData(function (data) {
      upGot.push(data);
    });
    hostConn.send('msg1');
    var n1 = ml.pump();
    check(n1 === 1, '(B-4) pump1 の戻り値が 1 であること: ' + n1);
    check(downGot.length === 1 && upGot.length === 0, '(B-4) pump1 は client へ1件配信し、host 側へは届かないこと');
    check(ml.pending() === 1, '(B-4) pump 中に積んだメッセージは同じ pump 内では配信されず pending=1 であること');
    var n2 = ml.pump();
    check(n2 === 1, '(B-4) pump2 の戻り値が 1 であること: ' + n2);
    check(downGot.length === 2 && downGot[0] === 'msg1' && downGot[1] === 'reply:msg1', '(B-4) 次の pump で配信されること (実際=' + JSON.stringify(downGot) + ')');
    check(downGot.length > 0, '(B-4) 空振り防止');
  });

  // ---- B-5 例外 (pump 中のコールバック) ----
  countGroup('(B) 例外-1 pump中コールバック', function () {
    var ml = createMemLink();
    var hostConn = null;
    ml.host.onConnection(function (c) {
      hostConn = c;
    });
    var clientConn = ml.connect();
    var hostGot = [];
    hostConn.onData(function (data) {
      if (data === 'b') {
        throw new Error('boom');
      }
      hostGot.push(data);
    });
    clientConn.send('a');
    clientConn.send('b');
    clientConn.send('c');
    var ex = null;
    var n = -1;
    try {
      n = ml.pump();
    } catch (e) {
      ex = e;
    }
    check(ex === null, '(B-5) コールバック throw でも pump は例外を出さないこと (例外=' + (ex ? ex.message : 'なし') + ')');
    check(hostGot.length === 2 && hostGot[0] === 'a' && hostGot[1] === 'c', '(B-5) 後続メッセージ(c) が配信されること (実際=' + JSON.stringify(hostGot) + ')');
    check(hostGot.length > 0, '(B-5) 空振り防止');
  });

  // ---- B-5 例外 (onClose) ----
  countGroup('(B) 例外-2 onClose', function () {
    var ml = createMemLink();
    var hostConn = null;
    ml.host.onConnection(function (c) {
      hostConn = c;
    });
    var clientConn = ml.connect();
    var hostCloseCount = 0;
    var clientCloseCount = 0;
    hostConn.onClose(function () {
      throw new Error('close boom');
    });
    clientConn.onClose(function () {
      clientCloseCount++;
    });
    var ex = null;
    try {
      clientConn.close();
    } catch (e) {
      ex = e;
    }
    check(ex === null, '(B-5) onClose throw でも close は例外を出さないこと (例外=' + (ex ? ex.message : 'なし') + ')');
    check(clientCloseCount === 1, '(B-5) 閉じた側の onClose も1回呼ばれること (実際=' + clientCloseCount + ')');
    check(hostCloseCount === 0, '(B-5) 例外を投げたコールバックは中断されカウントされないこと');
  });

  // ---- B-6 index 固定 ----
  countGroup('(B) index 固定', function () {
    var ml = createMemLink();
    ml.host.onConnection(function () {});
    var c0 = ml.connect();
    var c1 = ml.connect();
    var c2 = ml.connect();
    var got2 = [];
    c2.onData(function (data) {
      got2.push(data);
    });
    ml.disconnect(1);
    ml.disconnect(1);
    ml.disconnect(0);
    check(ml.clientEnd(0).isClosed() === true, '(B-6) index 0 が閉じていること');
    check(ml.clientEnd(1).isClosed() === true, '(B-6) index 1 が閉じていること');
    check(ml.clientEnd(2).isClosed() === false, '(B-6) index 2 が閉じていないこと（接続 index の詰め直しなし）');
    ml.clientEnd(2).emitData('survivor');
    check(got2.length === 1 && got2[0] === 'survivor', '(B-6) index 2 は通信可能であること (実際=' + got2.length + '件)');
    check(got2.length > 0, '(B-6) 空振り防止');
  });

  // ---- B-7 host 未登録 ----
  countGroup('(B) host 未登録', function () {
    var ml = createMemLink();
    var c0 = ml.connect();
    check(ml.clientEnd(0).isClosed() === true, '(B-7) onConnection 未登録の connect() は即 close されること (isClosed=' + ml.clientEnd(0).isClosed() + ')');
    var ml2 = createMemLink();
    ml2.host.close();
    var c1 = ml2.connect();
    check(ml2.clientEnd(0).isClosed() === true, '(B-7) host.close() 後の connect() は即 close されること (isClosed=' + ml2.clientEnd(0).isClosed() + ')');
  });

  // ---- B-8 FIFO 維持 ----
  countGroup('(B) FIFO 維持', function () {
    var ml = createMemLink();
    var hostConn = null;
    ml.host.onConnection(function (c) {
      hostConn = c;
    });
    var clientConn = ml.connect();
    var clientDelivered = [];
    clientConn.onData(function (data) {
      clientDelivered.push(JSON.parse(data).seq);
    });
    ml.setDelay(0, 'down', 5);
    hostConn.send(JSON.stringify({ type: 'keepAlive', seq: 1 }));
    ml.setDelay(0, 'down', 0);
    hostConn.send(JSON.stringify({ type: 'keepAlive', seq: 2 }));
    var delivered = false;
    for (var t = 0; t < 20 && !delivered; t++) {
      ml.frameTick();
      ml.pump();
      if (clientDelivered.length === 2) {
        delivered = true;
      }
    }
    check(clientDelivered.length === 2, '(B-8) 2件とも届くこと (実際=' + clientDelivered.length + '件)');
    check(clientDelivered.length > 0, '(B-8) 空振り防止');
    check(clientDelivered[0] === 1 && clientDelivered[1] === 2, '(B-8) FIFO 順序 [1,2] であり追い越しがないこと (実際=' + JSON.stringify(clientDelivered) + ')');
  });

  // ---- B-9 drop / sendFail ----
  countGroup('(B) drop / sendFail', function () {
    var ml = createMemLink();
    var hostConn = null;
    ml.host.onConnection(function (c) {
      hostConn = c;
    });
    var clientConn = ml.connect();
    var hostGot = [];
    hostConn.onData(function (data) {
      hostGot.push(JSON.parse(data).seq);
    });
    ml.setDrop(0, 'up', true);
    clientConn.send(JSON.stringify({ type: 'keepAlive', seq: 1 }));
    ml.pump();
    check(hostGot.length === 0, '(B-9) drop 中は届かないこと (実際=' + hostGot.length + '件)');
    ml.setDrop(0, 'up', false);
    clientConn.send(JSON.stringify({ type: 'keepAlive', seq: 2 }));
    ml.pump();
    check(hostGot.length === 1 && hostGot[0] === 2, '(B-9) drop 解除後は届くこと (実際=' + JSON.stringify(hostGot) + ')');
    check(hostGot.length > 0, '(B-9) 空振り防止');

    var ml2 = createMemLink();
    ml2.host.onConnection(function () {});
    var clientConn2 = ml2.connect();
    ml2.setSendFail(0, 'client', true);
    var ex = null;
    try {
      clientConn2.send(JSON.stringify({ type: 'keepAlive', seq: 1 }));
    } catch (e) {
      ex = e;
    }
    check(ex !== null, '(B-9) sendFail 中は例外を投げること');
    ml2.setSendFail(0, 'client', false);
    var ex2 = null;
    try {
      clientConn2.send(JSON.stringify({ type: 'keepAlive', seq: 2 }));
    } catch (e) {
      ex2 = e;
    }
    check(ex2 === null, '(B-9) sendFail 解除後は正常であること (例外=' + (ex2 ? ex2.message : 'なし') + ')');
  });
}

// ============================================================
// テスト実行
// ============================================================
['loopback', 'peer'].forEach(function (kind) {
  runContract(kind);
});
runMemLink();

// ============================================================
// サマリー
// ============================================================
console.log('検証項目数=' + checked + ' 違反=' + violations);
if (violations === 0) {
  console.log('✔ ピア通信OK');
} else {
  console.log('✘ 違反あり');
  process.exit(1);
}
