// tools/check-peertransport.js — MemLink と peertransport の契約テスト（段階5-6b-3)
// (A) 契約テスト、(B) MemLink 自身の検証、(C) PeerTransport 固有テスト。(D) 実試合の通しと C-9c 補強を追加。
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
    if (hostReceived[0].length === 2) {
      check(hostReceived[0][1].peerId === peerIds[0] && hostReceived[0][1].peerId !== 999, prefix + 'A-3 なりすまし peerId は無視されホスト受信 peerId は自分のものであること');
    }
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
      hostCloseCount++;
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
    check(hostCloseCount === 1, '(B-5) throw する onClose も1回は呼ばれること (実際=' + hostCloseCount + ')');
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

function newPeer(opts) {
  var ml = createMemLink();
  var hostT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: (opts && opts.firstPeerId), maxRecvLen: (opts && opts.maxRecvLen) });
  return { ml: ml, hostT: hostT };
}

function connectClient(p, copts) {
  var conn = p.ml.connect();
  var clientT = LTS.peertransport.createClientTransport({ conn: conn, maxRecvLen: (copts && copts.maxRecvLen) });
  return { conn: conn, clientT: clientT };
}

function runPeerSpecific() {
  var prefix = '(C) ';
    // ==== C-1 巨大 ====
    countGroup(prefix + 'C-1 巨大', function () {
      // a) ホスト既定(4096)
      (function () {
        var p = newPeer();
        var hostMsgs = [];
        p.hostT.onMessage(function (peerId, msg) { hostMsgs.push(msg); });
        var c = connectClient(p);
        var s1 = '"' + 'a'.repeat(4094) + '"';
        check(s1.length === 4096, prefix + 'C-1a s1 長が 4096 であること (実際=' + s1.length + ')');
        p.ml.hostEnd(0).emitData(s1);
        check(hostMsgs.length === 1, prefix + 'C-1a 4096 は受理されること (実際=' + hostMsgs.length + '件)');
        check(hostMsgs.length > 0, prefix + 'C-1a 空振り防止');
        check(p.hostT.stats().oversize === 0, prefix + 'C-1a 4096 では oversize===0 であること');
        check(p.hostT.stats().maxRecvLen === 4096, prefix + 'C-1a maxRecvLen===4096 であること');
        var s2 = '"' + 'a'.repeat(4095) + '"';
        check(s2.length === 4097, prefix + 'C-1a s2 長が 4097 であること (実際=' + s2.length + ')');
        p.ml.hostEnd(0).emitData(s2);
        check(hostMsgs.length === 1, prefix + 'C-1a 4097 は破棄され onMessage が増えないこと (実際=' + hostMsgs.length + '件)');
        check(p.hostT.stats().oversize === 1, prefix + 'C-1a 4097 では oversize===1 であること');
      })();
      // b) クライアント既定(262144)
      (function () {
        var p = newPeer();
        var clientMsgs = [];
        var c = connectClient(p);
        c.clientT.onMessage(function (msg) { clientMsgs.push(msg); });
        var s1 = '"' + 'a'.repeat(262142) + '"';
        check(s1.length === 262144, prefix + 'C-1b s1 長が 262144 であること (実際=' + s1.length + ')');
        p.ml.clientEnd(0).emitData(s1);
        check(clientMsgs.length === 1, prefix + 'C-1b 262144 は受理されること (実際=' + clientMsgs.length + '件)');
        check(clientMsgs.length > 0, prefix + 'C-1b 空振り防止');
        check(c.clientT.stats().oversize === 0, prefix + 'C-1b 262144 では oversize===0 であること');
        var s2 = '"' + 'a'.repeat(262143) + '"';
        check(s2.length === 262145, prefix + 'C-1b s2 長が 262145 であること (実際=' + s2.length + ')');
        p.ml.clientEnd(0).emitData(s2);
        check(clientMsgs.length === 1, prefix + 'C-1b 262145 は破棄され cbMsg が増えないこと (実際=' + clientMsgs.length + '件)');
        check(c.clientT.stats().oversize === 1, prefix + 'C-1b 262145 では oversize===1 であること');
      })();
      // c) maxRecvLen オプション
      (function () {
        var p = newPeer({ maxRecvLen: 100 });
        var hostMsgs = [];
        p.hostT.onMessage(function (peerId, msg) { hostMsgs.push(msg); });
        var c = connectClient(p);
        var s100 = '"' + 'a'.repeat(98) + '"';
        check(s100.length === 100, prefix + 'C-1c サーバ側100 長確認 (実際=' + s100.length + ')');
        p.ml.hostEnd(0).emitData(s100);
        check(hostMsgs.length === 1, prefix + 'C-1c サーバ側100 は受理されること (実際=' + hostMsgs.length + '件)');
        check(hostMsgs.length > 0, prefix + 'C-1c 空振り防止(サーバ側)');
        var s101 = '"' + 'a'.repeat(99) + '"';
        check(s101.length === 101, prefix + 'C-1c サーバ側101 長確認 (実際=' + s101.length + ')');
        p.ml.hostEnd(0).emitData(s101);
        check(hostMsgs.length === 1, prefix + 'C-1c サーバ側101 は破棄されること (実際=' + hostMsgs.length + '件)');
        check(p.hostT.stats().oversize === 1, prefix + 'C-1c サーバ側 oversize===1 であること');

        var p2 = newPeer();
        var c2 = connectClient(p2, { maxRecvLen: 50 });
        var clientMsgs = [];
        c2.clientT.onMessage(function (msg) { clientMsgs.push(msg); });
        var s50 = '"' + 'a'.repeat(48) + '"';
        check(s50.length === 50, prefix + 'C-1c クライアント側50 長確認 (実際=' + s50.length + ')');
        p2.ml.clientEnd(0).emitData(s50);
        check(clientMsgs.length === 1, prefix + 'C-1c クライアント側50 は受理されること (実際=' + clientMsgs.length + '件)');
        check(clientMsgs.length > 0, prefix + 'C-1c 空振り防止(クライアント側)');
        var s51 = '"' + 'a'.repeat(49) + '"';
        check(s51.length === 51, prefix + 'C-1c クライアント側51 長確認 (実際=' + s51.length + ')');
        p2.ml.clientEnd(0).emitData(s51);
        check(clientMsgs.length === 1, prefix + 'C-1c クライアント側51 は破棄されること (実際=' + clientMsgs.length + '件)');
        check(c2.clientT.stats().oversize === 1, prefix + 'C-1c クライアント側 oversize===1 であること');
      })();
    });
    // ==== C-2 不正 ====
    countGroup(prefix + 'C-2 不正', function () {
      var p = newPeer();
      var hostMsgs = [];
      p.hostT.onMessage(function (peerId, msg) { hostMsgs.push(msg); });
      var c = connectClient(p);
      var bad = ['{not json', '', 123, null, {}, undefined];
      for (var i = 0; i < bad.length; i++) {
        p.ml.hostEnd(0).emitData(bad[i]);
      }
      check(hostMsgs.length === 0, prefix + 'C-2 ホスト: 不正データ6件 all rejected (実際=' + hostMsgs.length + '件)');
      check(p.hostT.stats().badJson === 6, prefix + 'C-2 ホスト: badJson===6 であること (実際=' + p.hostT.stats().badJson + ')');
      p.ml.hostEnd(0).emitData(JSON.stringify({ type: 'keepAlive', seq: 1 }));
      check(hostMsgs.length === 1 && hostMsgs[0].seq === 1, prefix + 'C-2 ホスト: 正常メッセージは届くこと (実際=' + JSON.stringify(hostMsgs) + ')');
      check(hostMsgs.length > 0, prefix + 'C-2 空振り防止(ホスト)');

      var p2 = newPeer();
      var c2 = connectClient(p2);
      var clientMsgs = [];
      c2.clientT.onMessage(function (msg) { clientMsgs.push(msg); });
      for (var i = 0; i < bad.length; i++) {
        p2.ml.clientEnd(0).emitData(bad[i]);
      }
      check(clientMsgs.length === 0, prefix + 'C-2 クライアント: 不正データ6件 all rejected (実際=' + clientMsgs.length + '件)');
      check(c2.clientT.stats().badJson === 6, prefix + 'C-2 クライアント: badJson===6 であること (実際=' + c2.clientT.stats().badJson + ')');
      p2.ml.clientEnd(0).emitData(JSON.stringify({ type: 'keepAlive', seq: 1 }));
      check(clientMsgs.length === 1 && clientMsgs[0].seq === 1, prefix + 'C-2 クライアント: 正常メッセージは届くこと (実際=' + JSON.stringify(clientMsgs) + ')');
      check(clientMsgs.length > 0, prefix + 'C-2 空振り防止(クライアント)');
    });
    // ==== C-3 lock ====
    countGroup(prefix + 'C-3 lock', function () {
      var p = newPeer();
      var openEvents = [];
      var closeEvents = [];
      p.hostT.onPeerOpen(function (peerId) { openEvents.push(peerId); });
      p.hostT.onPeerClose(function (peerId) { closeEvents.push(peerId); });
      var c1 = connectClient(p);
      check(openEvents.length === 1 && openEvents[0] === 1, prefix + 'C-3 1本目 connect で onPeerOpen=[1] であること (実際=' + JSON.stringify(openEvents) + ')');
      check(openEvents.length > 0, prefix + 'C-3 空振り防止(open)');
      p.hostT.lock();
      var conn2 = p.ml.connect();
      var conn2Closed = false;
      conn2.onClose(function () { conn2Closed = true; });
      check(p.ml.clientEnd(1).isClosed() === true, prefix + 'C-3 lock 後 2本目は即 close されること (isClosed=' + p.ml.clientEnd(1).isClosed() + ')');
      check(p.hostT.stats().rejectedConn === 1, prefix + 'C-3 rejectedConn===1 であること (実際=' + p.hostT.stats().rejectedConn + ')');
      var peers = p.hostT.peers();
      check(peers.length === 1 && peers[0] === 1, prefix + 'C-3 peers() が [1] のままであること (実際=' + JSON.stringify(peers) + ')');
      check(openEvents.length === 1, prefix + 'C-3 onPeerOpen が [1] のままであること (実際=' + JSON.stringify(openEvents) + ')');
      check(closeEvents.length === 0, prefix + 'C-3 onPeerClose は呼ばれないこと (実際=' + closeEvents.length + '回)');
    });
    // ==== C-4 closePeer ====
    countGroup(prefix + 'C-4 closePeer', function () {
      var p = newPeer();
      var closeEvents = [];
      var connCloseCount = 0;
      p.hostT.onPeerClose(function (peerId) { closeEvents.push(peerId); });
      var c = connectClient(p);
      c.conn.onClose(function () { connCloseCount++; });
      p.hostT.closePeer(1);
      check(closeEvents.length === 1 && closeEvents[0] === 1, prefix + 'C-4 closePeer(1) で onPeerClose が [1] の1回であること (実際=' + JSON.stringify(closeEvents) + ')');
      check(closeEvents.length > 0, prefix + 'C-4 空振り防止(onPeerClose)');
      check(connCloseCount === 1, prefix + 'C-4 生 conn の onClose が1回であること (実際=' + connCloseCount + '回)');
      var peers = p.hostT.peers();
      check(peers.length === 0, prefix + 'C-4 peers() から 1 が消えること (実際=' + JSON.stringify(peers) + ')');
      check(p.ml.clientEnd(0).isClosed() === true, prefix + 'C-4 clientEnd(0).isClosed()===true であること (実際=' + p.ml.clientEnd(0).isClosed() + ')');
      p.hostT.closePeer(999);
      check(closeEvents.length === 1, prefix + 'C-4 存在しない peerId(999) の closePeer で通知が増えないこと (実際=' + closeEvents.length + '回)');
      p.hostT.closePeer(1);
      check(closeEvents.length === 1, prefix + 'C-4 もう一度 closePeer(1) でも通知が増えないこと (実際=' + closeEvents.length + '回)');
    });
    // ==== C-5 peerId 非再利用と firstPeerId ====
    countGroup(prefix + 'C-5 peerId 非再利用と firstPeerId', function () {
      var p = newPeer();
      connectClient(p);
      p.ml.disconnect(0);
      connectClient(p);
      var peers = p.hostT.peers();
      check(peers.length === 1 && peers[0] === 2, prefix + 'C-5 1 の再利用なし: peers()=[2] であること (実際=' + JSON.stringify(peers) + ')');
      check(peers.length > 0, prefix + 'C-5 空振り防止(非再利用)');
      var p2 = newPeer({ firstPeerId: 100 });
      connectClient(p2);
      connectClient(p2);
      var peers2 = p2.hostT.peers();
      check(peers2.length === 2 && peers2[0] === 100 && peers2[1] === 101, prefix + 'C-5 firstPeerId=100 で peers()=[100,101] であること (実際=' + JSON.stringify(peers2) + ')');
      check(peers2.length > 0, prefix + 'C-5 空振り防止(firstPeerId)');
    });
    // ==== C-6 onPeerOpen ====
    countGroup(prefix + 'C-6 onPeerOpen', function () {
      var p = newPeer();
      var openEvents = [];
      p.hostT.onPeerOpen(function (peerId) { openEvents.push(peerId); });
      connectClient(p);
      connectClient(p);
      connectClient(p);
      check(openEvents.length === 3 && openEvents[0] === 1 && openEvents[1] === 2 && openEvents[2] === 3, prefix + 'C-6 onPeerOpen が [1,2,3] の順であること (実際=' + JSON.stringify(openEvents) + ')');
      check(openEvents.length > 0, prefix + 'C-6 空振り防止');
      var callB = 0;
      p.hostT.onPeerOpen(function (peerId) { callB++; });
      connectClient(p);
      check(callB === 1, prefix + 'C-6 置き換え後の onPeerOpen だけが呼ばれること (実際=' + callB + '回)');
      check(callB > 0, prefix + 'C-6 空振り防止(置き換え後)');
    });
    // ==== C-7 切断後の data 無視 ====
    countGroup(prefix + 'C-7 切断後の data 無視', function () {
      var p = newPeer();
      var hostMsgs = [];
      var clientMsgs = [];
      p.hostT.onMessage(function (peerId, msg) { hostMsgs.push(msg); });
      var c = connectClient(p);
      c.clientT.onMessage(function (msg) { clientMsgs.push(msg); });
      p.ml.disconnect(0);
      p.ml.hostEnd(0).emitData(JSON.stringify({ type: 'keepAlive', seq: 99 }));
      p.ml.clientEnd(0).emitData(JSON.stringify({ type: 'keepAlive', seq: 99 }));
      check(hostMsgs.length === 0, prefix + 'C-7 ホスト: 切断後 emitData は無視されること (実際=' + hostMsgs.length + '件)');
      check(clientMsgs.length === 0, prefix + 'C-7 クライアント: 切断後 emitData は無視されること (実際=' + clientMsgs.length + '件)');
    });
    // ==== C-8 コールバック例外 ====
    countGroup(prefix + 'C-8 コールバック例外', function () {
      // a) ホスト onMessage が最初の1回だけ throw
      (function () {
        var p = newPeer();
        var hostCalls = 0;
        p.hostT.onMessage(function (peerId, msg) {
          hostCalls++;
          if (hostCalls === 1) {
            throw new Error('host boom');
          }
        });
        var c = connectClient(p);
        c.conn.send(JSON.stringify({ type: 'keepAlive', seq: 1 }));
        c.conn.send(JSON.stringify({ type: 'keepAlive', seq: 2 }));
        var ex = null;
        try { p.ml.pump(); } catch (e) { ex = e; }
        check(ex === null, prefix + 'C-8a pump は例外を出さないこと (例外=' + (ex ? ex.message : 'なし') + ')');
        check(hostCalls === 2, prefix + 'C-8a onMessage は2回呼ばれること (実際=' + hostCalls + '回)');
        check(hostCalls > 0, prefix + 'C-8a 空振り防止');
        check(p.hostT.stats().callbackErrors === 1, prefix + 'C-8a callbackErrors===1 であること (実際=' + p.hostT.stats().callbackErrors + ')');
      })();
      // b) onPeerClose が throw
      (function () {
        var p = newPeer();
        var closeCalls = 0;
        p.hostT.onPeerClose(function (peerId) {
          closeCalls++;
          throw new Error('close boom');
        });
        connectClient(p);
        var ex = null;
        try { p.ml.disconnect(0); } catch (e) { ex = e; }
        check(ex === null, prefix + 'C-8b disconnect は例外を出さないこと (例外=' + (ex ? ex.message : 'なし') + ')');
        check(closeCalls === 1, prefix + 'C-8b onPeerClose は1回呼ばれること (実際=' + closeCalls + '回)');
        check(closeCalls > 0, prefix + 'C-8b 空振り防止');
        check(p.hostT.stats().callbackErrors === 1, prefix + 'C-8b callbackErrors===1 であること (実際=' + p.hostT.stats().callbackErrors + ')');
      })();
      // c) クライアント cbMsg が throw
      (function () {
        var p = newPeer();
        var clientCalls = 0;
        var c = connectClient(p);
        c.clientT.onMessage(function (msg) {
          clientCalls++;
          if (clientCalls === 1) {
            throw new Error('client boom');
          }
        });
        p.hostT.send(1, { type: 'keepAlive', seq: 1 });
        var ex = null;
        try { p.ml.pump(); } catch (e) { ex = e; }
        check(ex === null, prefix + 'C-8c pump は例外を出さないこと (例外=' + (ex ? ex.message : 'なし') + ')');
        p.hostT.send(1, { type: 'keepAlive', seq: 2 });
        try { p.ml.pump(); } catch (e) { ex = e; }
        check(ex === null, prefix + 'C-8c 2回目の pump も例外を出さないこと (例外=' + (ex ? ex.message : 'なし') + ')');
        check(clientCalls === 2, prefix + 'C-8c cbMsg は2回呼ばれること (実際=' + clientCalls + '回)');
        check(clientCalls > 0, prefix + 'C-8c 空振り防止');
        check(c.clientT.stats().callbackErrors === 1, prefix + 'C-8c client callbackErrors===1 であること (実際=' + c.clientT.stats().callbackErrors + ')');
      })();
      // d) クライアント onClose が throw
      (function () {
        var p = newPeer();
        var closeCalls = 0;
        var c = connectClient(p);
        c.clientT.onClose(function () {
          closeCalls++;
          throw new Error('client close boom');
        });
        var ex = null;
        try { p.ml.disconnect(0); } catch (e) { ex = e; }
        check(ex === null, prefix + 'C-8d disconnect は例外を出さないこと (例外=' + (ex ? ex.message : 'なし') + ')');
        check(closeCalls === 1, prefix + 'C-8d client onClose は1回呼ばれること (実際=' + closeCalls + '回)');
        check(closeCalls > 0, prefix + 'C-8d 空振り防止');
        check(c.clientT.stats().callbackErrors === 1, prefix + 'C-8d client callbackErrors===1 であること (実際=' + c.clientT.stats().callbackErrors + ')');
      })();
    });
    // ==== C-9 送信失敗 ====
    countGroup(prefix + 'C-9 送信失敗', function () {
      // a) ホスト
      (function () {
        var p = newPeer();
        var c = connectClient(p);
        var hostGot = [];
        c.conn.onData(function (data) { hostGot.push(JSON.parse(data).seq); });
        p.ml.setSendFail(0, 'host', true);
        var ex = null;
        try { p.hostT.send(1, { type: 'keepAlive', seq: 1 }); } catch (e) { ex = e; }
        check(ex === null, prefix + 'C-9a sendFail 中の hostT.send は例外を出さないこと (例外=' + (ex ? ex.message : 'なし') + ')');
        check(p.hostT.stats().sendErrors === 1, prefix + 'C-9a sendFail 中 sendErrors===1 であること (実際=' + p.hostT.stats().sendErrors + ')');
        var peers = p.hostT.peers();
        check(peers.length === 1 && peers[0] === 1, prefix + 'C-9a peers() は変わらないこと (実際=' + JSON.stringify(peers) + ')');
        p.ml.setSendFail(0, 'host', false);
        p.hostT.send(1, { type: 'keepAlive', seq: 1 });
        p.ml.pump();
        check(hostGot.length === 1 && hostGot[0] === 1, prefix + 'C-9a 解除後の send は届くこと (実際=' + JSON.stringify(hostGot) + ')');
        check(hostGot.length > 0, prefix + 'C-9a 空振り防止');
      })();
      // b) 循環参照オブジェクトと undefined
      (function () {
        var p = newPeer();
        connectClient(p);
        var o = {};
        o.self = o;
        var ex = null;
        try { p.hostT.send(1, o); } catch (e) { ex = e; }
        check(ex === null, prefix + 'C-9b 循環参照オブジェクト send は例外を出さないこと (例外=' + (ex ? ex.message : 'なし') + ')');
        check(p.hostT.stats().sendErrors === 1, prefix + 'C-9b 循環参照で sendErrors===1 であること (実際=' + p.hostT.stats().sendErrors + ')');
        try { p.hostT.send(1, undefined); } catch (e) { ex = e; }
        check(ex === null, prefix + 'C-9b undefined send は例外を出さないこと (例外=' + (ex ? ex.message : 'なし') + ')');
        check(p.hostT.stats().sendErrors === 2, prefix + 'C-9b undefined でも sendErrors===2 であること (実際=' + p.hostT.stats().sendErrors + ')');
      })();
      // c) クライアント側
      (function () {
        var p = newPeer();
        var c = connectClient(p);
        var hostReceived = [];
        p.hostT.onMessage(function (peerId, msg) { hostReceived.push(msg); });
        p.ml.setSendFail(0, 'client', true);
        var ex = null;
        try { c.clientT.send({ type: 'keepAlive', seq: 1 }); } catch (e) { ex = e; }
        check(ex === null, prefix + 'C-9c sendFail 中の clientT.send は例外を出さないこと (例外=' + (ex ? ex.message : 'なし') + ')');
        check(c.clientT.stats().sendErrors === 1, prefix + 'C-9c sendFail 中 client sendErrors===1 であること (実際=' + c.clientT.stats().sendErrors + ')');
        p.ml.setSendFail(0, 'client', false);
        try { c.clientT.send({ type: 'keepAlive', seq: 2 }); } catch (e) { ex = e; }
        check(ex === null, prefix + 'C-9c 解除後の clientT.send は正常であること (例外=' + (ex ? ex.message : 'なし') + ')');
        p.ml.pump();
        check(hostReceived.length === 1 && hostReceived[0].seq === 2, prefix + 'C-9c 解除後に seq===2 が1件届くこと (実際=' + JSON.stringify(hostReceived) + ')');
        check(hostReceived.length > 0, prefix + 'C-9c 空振り防止');
        var hasSeq1 = false;
        for (var k2 = 0; k2 < hostReceived.length; k2++) { if (hostReceived[k2].seq === 1) hasSeq1 = true; }
        check(!hasSeq1, prefix + 'C-9c sendFail 中 seq===1 は届かないこと');
        var o = {}; o.self = o;
        try { c.clientT.send(o); } catch (e) { ex = e; }
        check(ex === null, prefix + 'C-9c 循環参照 client send は例外を出さないこと (例外=' + (ex ? ex.message : 'なし') + ')');
        try { c.clientT.send(undefined); } catch (e) { ex = e; }
        check(ex === null, prefix + 'C-9c undefined client send は例外を出さないこと (例外=' + (ex ? ex.message : 'なし') + ')');
        check(c.clientT.stats().sendErrors === 3, prefix + 'C-9c 解除後も sendErrors===3 であること (実際=' + c.clientT.stats().sendErrors + ')');
      })();

    });
    // ==== C-10 stats ====
    countGroup(prefix + 'C-10 stats', function () {
      var p = newPeer();
      var c = connectClient(p);
      var L1 = JSON.stringify({ type: 'keepAlive', seq: 1 }).length;
      var L2 = JSON.stringify({ type: 'keepAliveAck', seq: 1 }).length;
      var hostGot = [];
      p.hostT.onMessage(function (peerId, msg) {
        hostGot.push(msg);
        p.hostT.send(peerId, { type: 'keepAliveAck', seq: msg.seq });
      });
      var clientGot = [];
      c.clientT.onMessage(function (msg) { clientGot.push(msg); });
      c.clientT.send({ type: 'keepAlive', seq: 1 });
      p.ml.pump();
      p.ml.pump();
      check(hostGot.length === 1 && hostGot[0].seq === 1, prefix + 'C-10 ホストが受信すること (実際=' + JSON.stringify(hostGot) + ')');
      check(hostGot.length > 0, prefix + 'C-10 空振り防止(ホスト)');
      check(clientGot.length === 1 && clientGot[0].seq === 1, prefix + 'C-10 クライアントが受信すること (実際=' + JSON.stringify(clientGot) + ')');
      check(clientGot.length > 0, prefix + 'C-10 空振り防止(クライアント)');
      var hs = p.hostT.stats();
      check(hs.sent === 1, prefix + 'C-10 host sent===1 であること (実際=' + hs.sent + ')');
      check(hs.received === 1, prefix + 'C-10 host received===1 であること (実際=' + hs.received + ')');
      check(hs.maxSentLen === L2, prefix + 'C-10 host maxSentLen===L2 であること (実際=' + hs.maxSentLen + ')');
      check(hs.maxRecvLen === L1, prefix + 'C-10 host maxRecvLen===L1 であること (実際=' + hs.maxRecvLen + ')');
      check(hs.badJson === 0 && hs.oversize === 0 && hs.sendErrors === 0 && hs.callbackErrors === 0 && hs.rejectedConn === 0, prefix + 'C-10 host 他全項目0 であること');
      var cs = c.clientT.stats();
      check(cs.sent === 1, prefix + 'C-10 client sent===1 であること (実際=' + cs.sent + ')');
      check(cs.received === 1, prefix + 'C-10 client received===1 であること (実際=' + cs.received + ')');
      check(cs.maxSentLen === L1, prefix + 'C-10 client maxSentLen===L1 であること (実際=' + cs.maxSentLen + ')');
      check(cs.maxRecvLen === L2, prefix + 'C-10 client maxRecvLen===L2 であること (実際=' + cs.maxRecvLen + ')');
      check(cs.badJson === 0 && cs.oversize === 0 && cs.sendErrors === 0 && cs.callbackErrors === 0 && cs.rejectedConn === 0, prefix + 'C-10 client 他全項目0 であること');
      var hsCopy = p.hostT.stats();
      hsCopy.sent = 999;
      check(p.hostT.stats().sent === 1, prefix + 'C-10 stats() の戻り値を書き換えても再取得時に1のままであること (実際=' + p.hostT.stats().sent + ')');
    });
// ==== C-11 lock/unlock (段階5-11c-1) ====
countGroup(prefix + 'C-11 lock/unlock', function () {
  // A-1 lock 後の新規接続は拒否
  countGroup(prefix + 'A-1 lock 後の新規接続は拒否', function () {
    var p = newPeer();
    p.hostT.onMessage(function (peerId, msg) {});
    connectClient(p);
    p.hostT.lock();
    var c2 = connectClient(p);
    p.ml.pump();
    check(p.ml.clientEnd(1).isClosed() === true, prefix + 'A-1 lock 後 2本目は即 close されること');
    check(p.hostT.peers().length === 1 && p.hostT.peers()[0] === 1, prefix + 'A-1 peers() は [1] のままであること (実際=' + JSON.stringify(p.hostT.peers()) + ')');
    check(p.hostT.stats().rejectedConn === 1, prefix + 'A-1 rejectedConn===1 であること (実際=' + p.hostT.stats().rejectedConn + ')');
  });
  // A-2 lock 後に unlock で受理
  countGroup(prefix + 'A-2 unlock 後は新規接続を受理', function () {
    var p = newPeer();
    p.hostT.onMessage(function (peerId, msg) {});
    connectClient(p);
    p.hostT.lock();
    p.hostT.unlock();
    var c2 = connectClient(p);
    p.ml.pump();
    var peers = p.hostT.peers();
    check(peers.length === 2 && peers.indexOf(2) >= 0, prefix + 'A-2 unlock 後 2本目が受理され peers() に含まれること (実際=' + JSON.stringify(peers) + ')');
    check(p.hostT.stats().rejectedConn === 0, prefix + 'A-2 rejectedConn は増えないこと (実際=' + p.hostT.stats().rejectedConn + ')');
  });
  // A-3 unlock 後に再 lock で再び拒否
  countGroup(prefix + 'A-3 再 lock 後は再び拒否', function () {
    var p = newPeer();
    p.hostT.onMessage(function (peerId, msg) {});
    connectClient(p);
    p.hostT.lock();
    p.hostT.unlock();
    p.hostT.lock();
    var c2 = connectClient(p);
    p.ml.pump();
    check(p.ml.clientEnd(1).isClosed() === true, prefix + 'A-3 再 lock 後 2本目は即 close されること');
    check(p.hostT.peers().length === 1, prefix + 'A-3 peers() は [1] のままであること');
    check(p.hostT.stats().rejectedConn === 1, prefix + 'A-3 rejectedConn===1 であること (実際=' + p.hostT.stats().rejectedConn + ')');
  });
  // A-4 lock/unlock の間も既存接続の送受信は動く
  countGroup(prefix + 'A-4 lock/unlock の間も既存接続の送受信は動く', function () {
    var p = newPeer();
    var hostMsgs = [];
    var clientMsgs = [];
    var c = connectClient(p);
    p.hostT.onMessage(function (peerId, msg) { hostMsgs.push(msg); });
    c.clientT.onMessage(function (msg) { clientMsgs.push(msg); });
    p.hostT.lock();
    p.hostT.unlock();
    c.conn.send(JSON.stringify({ type: 'keepAlive', seq: 1 }));
    p.hostT.send(1, { type: 'keepAlive', seq: 2 });
    p.ml.pump();
    check(hostMsgs.length === 1 && hostMsgs[0].seq === 1, prefix + 'A-4 クライアントからの送信が届くこと');
    check(clientMsgs.length === 1 && clientMsgs[0].seq === 2, prefix + 'A-4 ホストからの送信が届くこと');
    check(p.hostT.stats().rejectedConn === 0, prefix + 'A-4 rejectedConn は増えないこと');
  });
  // A-5 未 lock で unlock を呼んでも新規接続は受理されたまま
  countGroup(prefix + 'A-5 未 lock 状態での unlock も問題なし', function () {
    var p = newPeer();
    p.hostT.onMessage(function (peerId, msg) {});
    p.hostT.unlock();
    connectClient(p);
    connectClient(p);
    p.ml.pump();
    var peers = p.hostT.peers();
    check(peers.length === 2, prefix + 'A-5 unlock のみでも新規接続は受理されること (実際=' + JSON.stringify(peers) + ')');
    check(p.hostT.stats().rejectedConn === 0, prefix + 'A-5 rejectedConn は増えないこと (実際=' + p.hostT.stats().rejectedConn + ')');
  });
});
  }


function runner(kind, opts) {
  var count = opts.count;
  var seed = opts.seed;
  var guests = opts.guests;
  var peerYourIds = opts.peerYourIds;
  var syncMode = opts.syncMode !== undefined ? opts.syncMode : 'strict';
  var graceCycles = opts.graceCycles;
  var faultScript = opts.faultScript;
  var maxNetFrames = opts.maxNetFrames !== undefined ? opts.maxNetFrames : 30 * 60 * 20;

  LTS.rng.setSource(mulberry32(seed * 100 + count));
  var clk = { v: 0 };
  var env = makeEnv(kind);

  var clientConns = [];
  var clients = [];
  var linkHistory = [];
  var hostLostCalls = [];
  for (var g = 0; g < guests; g++) {
    var conn = env.connect();
    var client = LTS.client.create({
      transport: conn.transport,
      sendAck: true,
      extrapolate: true,
      onLinkChange: (function (i) { return function (s) { linkHistory[i].push(s); }; })(g),
      onHostLost: (function (i) { return function () { hostLostCalls[i]++; }; })(g)
    });
    clientConns.push(conn);
    clients.push(client);
    linkHistory.push([]);
    hostLostCalls.push(0);
  }

  var players = [];
  for (var i = 0; i < count; i++) {
    players.push({ name: 'CPU-' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
  }
  var settings = { count: count, showPersonality: false, players: players };
  var peers = [];
  for (var g = 0; g < guests; g++) {
    peers.push({
      peerId: clientConns[g].peerId,
      yourIds: (peerYourIds && peerYourIds[g]) ? peerYourIds[g].slice() : [],
      syncEveryFrame: false,
      ackRequired: true,
      remoteControl: false
    });
  }
  var kicks = [];
  var host = LTS.host.create({
    transport: env.hostT,
    settings: settings,
    peers: peers,
    syncMode: syncMode,
    graceCycles: graceCycles,
    now: function () { return clk.v; },
    onKick: function (peerId, ids) { kicks.push({ peerId: peerId, ids: ids.slice() }); }
  });

  env.pump();

  var netFrames = 0;
  var timedOut = false;
  var hostEnded = false;
  var endedExtraLoops = 0;
  for (var netFrame = 0; netFrame < maxNetFrames; netFrame++) {
    netFrames = netFrame + 1;
    env.frameTick();
    env.pump();
    host.tick();
    clk.v += 33;
    env.pump();
    for (var g = 0; g < guests; g++) {
      clients[g].tick();
      env.pump();
    }
    if (faultScript) {
      faultScript(netFrame, env, { host: host, clients: clients });
    }
    if (host.state.ended && !hostEnded) {
      hostEnded = true;
      endedExtraLoops = 0;
    }
    if (hostEnded) {
      endedExtraLoops++;
      if (endedExtraLoops >= 5) break;
    }
  }
  if (netFrames >= maxNetFrames) timedOut = true;

  return {
    frame: host.state.frame,
    ended: host.state.ended,
    winner: host.state.winner ? host.state.winner.id : null,
    personalities: host.state.players.map(function (p) { return p.personality; }),
    crashes: (host.state.crashLog || []).map(function (c) { return [c.frame, c.id, c.cause]; }),
    aborted: host.state.aborted === true,
    host: host,
    clients: clients,
    linkHistory: linkHistory,
    hostLostCalls: hostLostCalls,
    kicks: kicks,
    timedOut: timedOut,
    env: env,
    transports: clientConns.map(function(c) { return c.transport; })
  };
}

function runMatches() {
  var prefix = '(D) ';

  function pickResult(r) {
    return { frame: r.frame, ended: r.ended, winner: r.winner, personalities: r.personalities, crashes: r.crashes };
  }

  function allSyncAppliedOk(r) {
    for (var g = 0; g < r.clients.length; g++) {
      if (r.clients[g].syncApplied <= 0) return false;
    }
    return true;
  }

  var baseOpts = { count: 3, seed: 1, guests: 2, peerYourIds: [[1], [2]], syncMode: 'strict' };

  // D-1 障害なし
  ['loopback', 'peer'].forEach(function (kind) {
    countGroup(prefix + 'D-1 障害なし (' + kind + ')', function () {
      var raw = netsim.runRaw(3, 1);
      var r = runner(kind, baseOpts);
      check(JSON.stringify(pickResult(r)) === JSON.stringify(pickResult(raw)), prefix + 'D-1 結果が raw と一致 (' + kind + ')');
      check(r.timedOut === false, prefix + 'D-1 timedOut===false (' + kind + ')');
      check(r.frame > 0 && allSyncAppliedOk(r), prefix + 'D-1 frame>0 && 全クライアント syncApplied>0 (' + kind + ')');
      var allRejected0 = true;
      for (var g = 0; g < r.clients.length; g++) {
        if (r.clients[g].rejectedMsgs !== 0) allRejected0 = false;
      }
      check(allRejected0, prefix + 'D-1 全クライアント rejectedMsgs===0 (' + kind + ')');
      check(r.host.stats.syncOkRejected === 0 && r.host.stats.rejectedMsgs === 0 && r.host.stats.kicks === 0, prefix + 'D-1 host 統計 (' + kind + ')');
      check(r.host.stats.syncOkAccepted > 0, prefix + 'D-1 syncOkAccepted>0 (' + kind + ')');
      if (kind === 'peer') {
        var hs = r.env.hostT.stats();
        check(hs.badJson === 0 && hs.oversize === 0 && hs.sendErrors === 0 && hs.callbackErrors === 0, prefix + 'D-1 peer host stats エラー0 (' + kind + ')');
        check(hs.sent > 0 && hs.received > 0 && hs.maxSentLen > 0 && hs.maxRecvLen > 0, prefix + 'D-1 peer host stats 正の値 (' + kind + ')');
        for (var g = 0; g < r.clients.length; g++) {
          var cs = r.transports[g].stats();
          check(cs.badJson === 0 && cs.oversize === 0 && cs.sendErrors === 0 && cs.callbackErrors === 0, prefix + 'D-1 peer client' + g + ' stats エラー0 (' + kind + ')');
          check(cs.sent > 0 && cs.received > 0 && cs.maxSentLen > 0 && cs.maxRecvLen > 0, prefix + 'D-1 peer client' + g + ' stats 正の値 (' + kind + ')');
        }
      }
    });
  });

  (function () {
    var rL = runner('loopback', baseOpts);
    var rP = runner('peer', baseOpts);
    check(rL.host.stats.syncSent === rP.host.stats.syncSent, prefix + 'D-1 loopback/peer host.stats.syncSent 一致 (loopback=' + rL.host.stats.syncSent + ' peer=' + rP.host.stats.syncSent + ')');
    check(rL.frame === rP.frame, prefix + 'D-1 loopback/peer ended frame 一致 (loopback=' + rL.frame + ' peer=' + rP.frame + ')');
  })();

  // D-2 遅延
  ['loopback', 'peer'].forEach(function (kind) {
    countGroup(prefix + 'D-2 遅延 (' + kind + ')', function () {
      var raw = netsim.runRaw(3, 1);
      var r = runner(kind, {
        count: 3, seed: 1, guests: 2, peerYourIds: [[1], [2]], syncMode: 'strict',
        faultScript: function (netFrame, env, ctx) {
          if (netFrame === 0) {
            for (var i = 0; i < ctx.clients.length; i++) {
              env.setDelay(i, 'both', 2);
            }
          }
        }
      });
      check(JSON.stringify(pickResult(r)) === JSON.stringify(pickResult(raw)), prefix + 'D-2 結果が raw と一致 (' + kind + ')');
      check(r.timedOut === false, prefix + 'D-2 timedOut===false (' + kind + ')');
      check(r.frame > 0 && allSyncAppliedOk(r), prefix + 'D-2 frame>0 && syncApplied>0 (' + kind + ')');
      check(r.host.stats.pingSamples > 0, prefix + 'D-2 pingSamples>0 (' + kind + ') (実際=' + r.host.stats.pingSamples + ')');
      check(r.host.stats.waitFrames > 0, prefix + 'D-2 waitFrames>0 (' + kind + ') (実際=' + r.host.stats.waitFrames + ')');
    });
  });

  // D-3 キック
  ['loopback', 'peer'].forEach(function (kind) {
    countGroup(prefix + 'D-3 キック (' + kind + ')', function () {
      var raw = netsim.runRaw(3, 1);
      var r = runner(kind, {
        count: 3, seed: 1, guests: 2, peerYourIds: [[1], [2]], syncMode: 'strict',
        faultScript: function (netFrame, env, ctx) {
          if (ctx.host.state.playFrame > 90) {
            env.silenceUp(0);
          }
        }
      });

      check(r.timedOut === false, prefix + 'D-3 timedOut===false (' + kind + ')');
      check(r.frame > 0 && allSyncAppliedOk(r), prefix + 'D-3 frame>0 && syncApplied>0 (' + kind + ')');
      check(r.host.stats.kicks === 1, prefix + 'D-3 host.stats.kicks===1 (' + kind + ') (実際=' + r.host.stats.kicks + ')');
      check(r.kicks.length === 1 && r.kicks[0].peerId === 1 && JSON.stringify(r.kicks[0].ids) === JSON.stringify([1]), prefix + 'D-3 kicks 配列 peerId=1 ids=[1] (' + kind + ')');
      check(r.host.state.players[1].kicked === true, prefix + 'D-3 host.state.players[1].kicked===true (' + kind + ')');
      check(r.ended === true, prefix + 'D-3 ended===true (' + kind + ')');
      var g0hist = r.linkHistory[0];
      var hasKicked = false;
      for (var i = 0; i < g0hist.length; i++) { if (g0hist[i] === 'kicked') hasKicked = true; }
      check(hasKicked, prefix + 'D-3 ゲスト0 linkHistory に kicked が含まれる (' + kind + ') (実際=' + JSON.stringify(g0hist) + ')');
      var g1hist = r.linkHistory[1];
      var g1bad = false;
      for (var i = 0; i < g1hist.length; i++) { if (g1hist[i] === 'lost' || g1hist[i] === 'kicked') g1bad = true; }
      check(!g1bad, prefix + 'D-3 ゲスト1 linkHistory に lost/kicked が含まれない (' + kind + ') (実際=' + JSON.stringify(g1hist) + ')');
    });
  });

  (function () {
    var kickFault = function (netFrame, env, ctx) {
      if (ctx.host.state.playFrame > 90) env.silenceUp(0);
    };
    var rL = runner('loopback', { count: 3, seed: 1, guests: 2, peerYourIds: [[1], [2]], syncMode: 'strict', faultScript: kickFault });
    var rP = runner('peer', { count: 3, seed: 1, guests: 2, peerYourIds: [[1], [2]], syncMode: 'strict', faultScript: kickFault });
    check(rL.host.stats.kicks === rP.host.stats.kicks, prefix + 'D-3 loopback/peer kicks 一致 (loopback=' + rL.host.stats.kicks + ' peer=' + rP.host.stats.kicks + ')');
    check(rL.ended === rP.ended, prefix + 'D-3 loopback/peer ended 一致');
    check(rL.frame === rP.frame, prefix + 'D-3 loopback/peer frame 一致 (loopback=' + rL.frame + ' peer=' + rP.frame + ')');
    check(rL.winner === rP.winner, prefix + 'D-3 loopback/peer winner 一致');
  })();

  // D-4 ホスト断
  ['loopback', 'peer'].forEach(function (kind) {
    countGroup(prefix + 'D-4 ホスト断 (' + kind + ')', function () {
      var raw = netsim.runRaw(3, 1);
      var r = runner(kind, {
        count: 3, seed: 1, guests: 2, peerYourIds: [[1], [2]], syncMode: 'strict',
        faultScript: function (netFrame, env, ctx) {
          if (ctx.host.state.playFrame > 90) {
            env.disconnect(0);
          }
        }
      });

      check(r.timedOut === false, prefix + 'D-4 timedOut===false (' + kind + ')');
      check(r.frame > 0 && allSyncAppliedOk(r), prefix + 'D-4 frame>0 && syncApplied>0 (' + kind + ')');
      check(r.ended === true, prefix + 'D-4 ended===true (' + kind + ')');
      check(r.hostLostCalls[0] === 1, prefix + 'D-4 hostLostCalls[0]===1 (' + kind + ') (実際=' + r.hostLostCalls[0] + ')');
      var g0hist = r.linkHistory[0];
      var g1hist = r.linkHistory[1];
      var g1hasHostDead = false;
      for (var i = 0; i < g1hist.length; i++) { if (g1hist[i] === 'hostDead') g1hasHostDead = true; }
      check(!g1hasHostDead, prefix + 'D-4 ゲスト1 linkHistory に hostDead が含まれない (' + kind + ') (実際=' + JSON.stringify(g1hist) + ')');
      check(g0hist.length > 0, prefix + 'D-4 ゲスト0 linkHistory 非空 (' + kind + ') (実際=' + JSON.stringify(g0hist) + ')');
      check(g0hist[0] === 'hostDead', prefix + 'D-4 ゲスト0 linkHistory[0]===' + String.fromCharCode(39) + 'hostDead' + String.fromCharCode(39) + ' (' + kind + ') (実際=' + JSON.stringify(g0hist) + ')');
    });
  });
}

// ============================================================
// テスト実行
// ============================================================
['loopback', 'peer'].forEach(function (kind) {
  runContract(kind);
});
runMemLink();
runPeerSpecific();


runMatches();



// ==== (E) getRoute (経路/RTT 取得) ====
countGroup('(E) getRoute', function () {
  function makeFakeConn(getRoute) {
    return {
      send: function (data) {},
      close: function () {},
      onData: function (cb) {},
      onClose: function (cb) {},
      getRoute: getRoute
    };
  }
  function makeHostWithConn(conn) {
    var host = { onConnection: function (cb) { host._cb = cb; } };
    host.inject = function () { if (host._cb) { host._cb(conn); } };
    return host;
  }

  // E-1 接続が無い → null 1回
  (function () {
    var p = newPeer();
    var calls = [];
    p.hostT.getRoute(9999, function (info) { calls.push(info); });
    check(calls.length === 1, '(E-1) 接続なし cb 1回 (実際=' + calls.length + '回)');
    check(calls[0] && calls[0].route === null && calls[0].rttMs === null, '(E-1) null');
  })();

  // E-2 conn.getRoute が無い (memlink の conn) → null 1回
  (function () {
    var p = newPeer();
    var c = connectClient(p);
    p.ml.pump();
    var peerId = p.hostT.peers()[0];
    var calls = [];
    p.hostT.getRoute(peerId, function (info) { calls.push(info); });
    check(calls.length === 1, '(E-2) getRoute 無し cb 1回 (実際=' + calls.length + '回)');
    check(calls[0] && calls[0].route === null && calls[0].rttMs === null, '(E-2) null');
  })();

  // E-3 conn.getRoute に委譲
  (function () {
    var pending = null;
    var fakeConn = makeFakeConn(function (cb) { pending = { cb: cb }; });
    var host = makeHostWithConn(fakeConn);
    var hostT = LTS.peertransport.createHostTransport({ host: host, firstPeerId: 10 });
    host.inject();
    var peerId = hostT.peers()[0];
    var calls = [];
    hostT.getRoute(peerId, function (info) { calls.push(info); });
    check(peerId === 10, '(E-3) peerId=10 (実際=' + peerId + ')');
    check(calls.length === 0, '(E-3) 委譲中 cb 未呼出');
    pending.cb({ route: 'relay', rttMs: 123 });
    check(calls.length === 1, '(E-3) 委譲結果 cb 1回 (実際=' + calls.length + '回)');
    check(calls[0] && calls[0].route === 'relay' && calls[0].rttMs === 123,
      '(E-3) route/rttMs 一致 (実際=' + JSON.stringify(calls[0]) + ')');
  })();

  // E-4 cb 例外 → 握りつぶし + callbackErrors++
  (function () {
    var pending = null;
    var fakeConn = makeFakeConn(function (cb) { pending = { cb: cb }; });
    var host = makeHostWithConn(fakeConn);
    var hostT = LTS.peertransport.createHostTransport({ host: host, firstPeerId: 10 });
    host.inject();
    var peerId = hostT.peers()[0];
    var before = hostT.stats().callbackErrors;
    hostT.getRoute(peerId, function () { throw new Error('x'); });
    pending.cb({ route: 'direct', rttMs: 10 });
    var after = hostT.stats().callbackErrors;
    check(after === before + 1, '(E-4) callbackErrors 増 (before=' + before + ' after=' + after + ')');
  })();

  // E-5 完了前の切断 → null
  (function () {
    var pending = null;
    var fakeConn = makeFakeConn(function (cb) { pending = { cb: cb }; });
    var host = makeHostWithConn(fakeConn);
    var hostT = LTS.peertransport.createHostTransport({ host: host, firstPeerId: 10 });
    host.inject();
    var peerId = hostT.peers()[0];
    var calls = [];
    hostT.getRoute(peerId, function (info) { calls.push(info); });
    check(calls.length === 0, '(E-5) 委譲中 cb 未呼出');
    hostT.closePeer(peerId);
    pending.cb({ route: 'direct', rttMs: 50 });
    check(calls.length === 1 && calls[0].route === null && calls[0].rttMs === null,
      '(E-5) 完了前切断 → null (実際=' + JSON.stringify(calls[0]) + ')');
  })();
});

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
