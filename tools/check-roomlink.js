'use strict';
const path = require('path');
const OUT_DIR = path.join(__dirname, '..', 'js');
globalThis.window = globalThis;
globalThis.LTS = {};
const FILES = ['config.js', 'protocol.js', 'transport.js', 'roomlink.js'];
for (const f of FILES) {
  require(path.join(OUT_DIR, f));
}

let clock = 0;
var hub;
function now() {
  return clock;
}

let violations = 0;
let comparisons = 0;
function fail(msg) {
  if (violations < 20) {
    console.log('✘ ' + msg);
  }
  violations++;
}
function ok(cond, msg) {
  comparisons++;
  if (!cond) {
    fail(msg);
  }
}
function makeHub() {
  return LTS.transport.createLoopbackHub();
}
function runTick(host, guest) {
  clock += 100;
  if (host) {
    host.tick();
  }
  if (guest) {
    guest.tick();
  }
  hub.pump();
}
function runTick2(host, g1, g2) {
  clock += 100;
  host.tick();
  g1.tick();
  g2.tick();
  hub.pump();
}
function wrapHostSend(h) {
  var sents = [];
  var orig = h.host.send;
  h.host.send = function(peerId, msg) {
    if (msg.type === 'keepAlive') {
      sents.push({ seq: msg.seq, at: clock, peerId: peerId });
    }
    return orig.call(h.host, peerId, msg);
  };
  return sents;
}
function createGuestWithDelay(conn, delayMs) {
  var guest = LTS.roomlink.createGuest({ transport: conn.transport, now: now, onHostLost: function() { } });
  var delayed = [];
  var origSend = conn.transport.send;
  conn.transport.send = function(msg) {
    if (msg.type === 'keepAliveAck') {
      delayed.push({ msg: msg, deliverAt: clock + delayMs });
    } else {
      origSend.call(conn.transport, msg);
    }
  };
  return { guest: guest, transport: conn.transport, delayed: delayed, origSend: origSend };
}
function flushDelayed(gObj) {
  var i = 0;
  while (i < gObj.delayed.length) {
    if (gObj.delayed[i].deliverAt <= clock) {
      var entry = gObj.delayed.splice(i, 1)[0];
      gObj.origSend.call(gObj.transport, entry.msg);
    } else {
      i++;
    }
  }
  hub.pump();
}

function caseA() {
  clock = 0;
  hub = makeHub();
  var conn = hub.connect();
  var host = LTS.roomlink.createHost({ transport: hub.host, now: now, onKick: function(pid) { } });
  var guest = LTS.roomlink.createGuest({ transport: conn.transport, now: now, onHostLost: function() { } });
  var sents = wrapHostSend(hub);
  host.addPeer(conn.peerId);
  for (var i = 0; i < 101; i++) {
    runTick(host, guest);
  }
  var kaCount = sents.length;
  ok(kaCount >= 10 && kaCount <= 11, '(a) count ' + kaCount);
  ok(kaCount > 0, '(a) empty');
  var seqs = sents.map(function(x) { return x.seq; });
  var seqOk = true;
  for (var i = 0; i < seqs.length; i++) {
    if (seqs[i] !== i + 1) {
      seqOk = false;
    }
  }
  ok(seqOk, '(a) seq');
  var ints = [];
  for (var i = 1; i < sents.length; i++) {
    ints.push(sents[i].at - sents[i - 1].at);
  }
  var intOk = true;
  for (var i = 0; i < ints.length; i++) {
    if (Math.abs(ints[i] - 1000) > 100) {
      intOk = false;
    }
  }
  ok(intOk, '(a) interval');
  host.destroy();
  guest.destroy();
  hub = undefined;
}

function caseB() {
  clock = 0;
  hub = makeHub();
  var conn = hub.connect();
  var kickCount = 0;
  var host = LTS.roomlink.createHost({ transport: hub.host, now: now, onKick: function(pid) { kickCount++; } });
  var gObj = createGuestWithDelay(conn, 4900);
  var guest = gObj.guest;
  var sents = wrapHostSend(hub);
  host.addPeer(conn.peerId);
  for (var i = 0; i < 49; i++) {
    runTick(host, guest);
    flushDelayed(gObj);
  }
  ok(kickCount === 0, '(b) no kick at 4900ms');
  ok(sents.length > 0, '(b) empty');
  host.destroy();
  guest.destroy();
  hub = undefined;
}

function caseC() {
  clock = 0;
  hub = makeHub();
  var conn = hub.connect();
  var kickedPeer = -1;
  var kickTimes = [];
  var kickCount = 0;
  var host = LTS.roomlink.createHost({ transport: hub.host, now: now, onKick: function(pid) { kickedPeer = pid; kickTimes.push(clock); kickCount++; } });
  var guest = LTS.roomlink.createGuest({ transport: conn.transport, now: now, onHostLost: function() { } });
  var sents = wrapHostSend(hub);
  host.addPeer(conn.peerId);
  hub.setFault(1, 'up', { dropRate: 1 });
  for (var i = 0; i < 101; i++) {
    runTick(host, guest);
    hub.pump();
  }
  ok(kickCount === 1, '(c) kick once');
  ok(kickedPeer === 1, '(c) peer');
  ok(kickTimes[0] >= 5000 && kickTimes[0] <= 5100, '(c) timing');
  var pre = sents.filter(function(x) { return x.at < kickTimes[0]; }).length;
  ok(pre > 0, '(c) ka before');
  for (var i = 0; i < 101; i++) {
    runTick(host, guest);
    hub.pump();
  }
  ok(kickCount === 1, '(c) still one');
  var post = sents.filter(function(x) { return x.at >= kickTimes[0]; }).length;
  ok(post === 0, '(c) no ka after');
  host.destroy();
  guest.destroy();
  hub = undefined;
}

function caseD() {
  clock = 0;
  hub = makeHub();
  var c1 = hub.connect();
  var c2 = hub.connect();
  var kickCount = 0;
  var kickedPeers = [];
  var host = LTS.roomlink.createHost({ transport: hub.host, now: now, onKick: function(pid) { kickedPeers.push(pid); kickCount++; } });
  var guest1 = LTS.roomlink.createGuest({ transport: c1.transport, now: now, onHostLost: function() { } });
  var guest2 = LTS.roomlink.createGuest({ transport: c2.transport, now: now, onHostLost: function() { } });
  var sents = wrapHostSend(hub);
  host.addPeer(c1.peerId);
  host.addPeer(c2.peerId);
  hub.setFault(c1.peerId, 'up', { dropRate: 1 });
  for (var i = 0; i < 301; i++) {
    runTick2(host, guest1, guest2);
  }
  ok(kickCount === 1, '(d) kick count');
  ok(kickedPeers[0] === c1.peerId, '(d) kicked peer');
  var g2ka = sents.filter(function(x) { return x.peerId === c2.peerId; }).length;
  ok(g2ka > 0, '(d) g2 ka>0');
  var g2kicked = kickedPeers.filter(function(p) { return p === c2.peerId; }).length;
  ok(g2kicked === 0, '(d) g2 not kicked');
  host.destroy();
  guest1.destroy();
  guest2.destroy();
  hub = undefined;
}

function caseE1() {
  clock = 0;
  hub = makeHub();
  var conn = hub.connect();
  var hostLostCount = 0;
  var guest = LTS.roomlink.createGuest({ transport: conn.transport, now: now, onHostLost: function() { hostLostCount++; } });
  var hostLostTime = -1;
  for (var i = 0; i < 101; i++) {
    clock += 100;
    guest.tick();
    hub.pump();
    if (guest.hostLost() && hostLostTime < 0) {
      hostLostTime = clock;
    }
  }
  ok(guest.hostLost() === true, '(e1) hostLost true');
  ok(hostLostCount === 1, '(e1) hostLost once');
  ok(hostLostTime >= 5000 && hostLostTime <= 5100, '(e1) timing');
  guest.destroy();
  hub = undefined;
}

function caseE2() {
  clock = 0;
  hub = makeHub();
  var conn = hub.connect();
  var hostLostCount = 0;
  var host = LTS.roomlink.createHost({ transport: hub.host, now: now, onKick: function(pid) { } });
  var guest = LTS.roomlink.createGuest({ transport: conn.transport, now: now, onHostLost: function() { hostLostCount++; } });
  var sents = wrapHostSend(hub);
  host.addPeer(conn.peerId);
  for (var i = 0; i < 301; i++) {
    runTick(host, guest);
    hub.pump();
  }
  ok(guest.hostLost() === false, '(e2) no hostLost');
  ok(hostLostCount === 0, '(e2) onHostLost 0');
  ok(sents.length > 0, '(e2) ka sent');
  host.destroy();
  guest.destroy();
  hub = undefined;
}

function caseF() {
  clock = 0;
  hub = makeHub();
  var c1 = hub.connect();
  var c2 = hub.connect();
  var kickCount = 0;
  var kickedPeers = [];
  var kickTimes = [];
  var host = LTS.roomlink.createHost({ transport: hub.host, now: now, onKick: function(pid) { kickedPeers.push(pid); kickTimes.push(clock); kickCount++; } });
  var guest1 = LTS.roomlink.createGuest({ transport: c1.transport, now: now, onHostLost: function() { } });
  var guest2 = LTS.roomlink.createGuest({ transport: c2.transport, now: now, onHostLost: function() { } });
  var sents = wrapHostSend(hub);
  host.addPeer(c1.peerId);
  for (var i = 0; i < 31; i++) {
    runTick2(host, guest1, guest2);
  }
  host.addPeer(c2.peerId);
  var add2time = clock;
  hub.setFault(c2.peerId, 'up', { dropRate: 1 });
  for (var i = 0; i < 51; i++) {
    runTick2(host, guest1, guest2);
  }
  ok(kickCount === 1, '(f) kick once');
  ok(kickedPeers[0] === c2.peerId, '(f) kicked peer');
  ok(kickTimes[0] >= add2time + 5000 && kickTimes[0] <= add2time + 5100, '(f) kick timing');
  var removeTime = clock;
  host.removePeer(c1.peerId);
  for (var i = 0; i < 31; i++) {
    runTick2(host, guest1, guest2);
  }
  var kaAfterRemove = sents.filter(function(x) { return x.peerId === c1.peerId && x.at >= removeTime; }).length;
  ok(kaAfterRemove === 0, '(f) no ka to removed');
  ok(kickCount === 1, '(f) still one kick');
  host.destroy();
  guest1.destroy();
  guest2.destroy();
  hub = undefined;
}

function caseG() {
  clock = 0;
  hub = makeHub();
  var conn = hub.connect();
  var exThrown = false;
  var host = LTS.roomlink.createHost({ transport: hub.host, now: now, onKick: function(pid) { } });
  var guest = LTS.roomlink.createGuest({ transport: conn.transport, now: now, onHostLost: function() { } });
  host.addPeer(conn.peerId);
  try {
    conn.transport.send({ type: 'bogus' });
  } catch(e) {
    exThrown = true;
  }
  try {
    hub.pump();
  } catch(e) {
    exThrown = true;
  }
  ok(!exThrown, '(g) host bogus no ex');
  exThrown = false;
  try {
    conn.transport.send({ type: 'keepAliveAck' });
  } catch(e) {
    exThrown = true;
  }
  try {
    hub.pump();
  } catch(e) {
    exThrown = true;
  }
  ok(!exThrown, '(g) host ack no seq no ex');
  exThrown = false;
  var otherConn = hub.connect();
  try {
    otherConn.transport.send({ type: 'keepAliveAck', seq: 1 });
  } catch(e) {
    exThrown = true;
  }
  try {
    hub.pump();
  } catch(e) {
    exThrown = true;
  }
  ok(!exThrown, '(g) host unknown peer no ex');
  ok(host.peerLastAckAt(otherConn.peerId) === -1, '(g) unknown peer lastAckAt -1');
  var guestReplyCount = 0;
  var origGuestSend = conn.transport.send;
  conn.transport.send = function(msg) {
    if (msg.type === 'keepAliveAck') {
      guestReplyCount++;
    }
    return origGuestSend.call(conn.transport, msg);
  };
  exThrown = false;
  try {
    hub.host.send(conn.peerId, { type: 'keepAlive', seq: 'abc' });
  } catch(e) {
    exThrown = true;
  }
  try {
    hub.pump();
  } catch(e) {
    exThrown = true;
  }
  ok(!exThrown, '(g) guest string seq no ex');
  ok(guestReplyCount === 0, '(g) guest string seq no reply');
  host.destroy();
  guest.destroy();
  hub = undefined;
}

function caseGGuestInvalid() {
  clock = 0;
  var invalidHub = makeHub();
  var invalidConn = invalidHub.connect();
  var invalidGuest = LTS.roomlink.createGuest({ transport: invalidConn.transport, now: now, onHostLost: function() { } });
  var ackToHost = 0;
  var handlerCalls = 0;
  invalidHub.host.onMessage(function(peerId, msg) {
    handlerCalls++;
    if (msg.type === 'keepAliveAck') {
      ackToHost++;
    }
  });
  // 正常な keepAlive にゲストが keepAliveAck で応答し、ホスト側の受信ハンドラが呼ばれることを確認（ハンドラ登録の生存証拠）。
  // pump() はホスト宛(up)→クライアント宛(down) の順で処理するため、ゲストの応答をホストへ届けるには2回 pump() が必要。
  try {
    invalidHub.host.send(invalidConn.peerId, { type: 'keepAlive', seq: 1 });
  } catch(e) {
    ok(false, '(g) guest valid send threw');
  }
  try {
    invalidHub.pump();  // ゲストが keepAlive を受信 → keepAliveAck をupへ積む
    invalidHub.pump();  // ホストが keepAliveAck を受信 → ハンドラが呼ばれる
  } catch(e) {
    ok(false, '(g) guest valid pump threw');
  }
  ok(ackToHost === 1, '(g) guest 正常seq に応答 (ackToHost=' + ackToHost + ')');
  ok(handlerCalls > 0, '(g) 受信ハンドラが実際に呼ばれた回数 > 0');  // ガード: 代入(空走)ではなく登録呼び出しになっていること
  // 不正な seq (文字列) ではゲストが応答しない
  try {
    invalidHub.host.send(invalidConn.peerId, { type: 'keepAlive', seq: 'abc' });
  } catch(e) {
    ok(false, '(g) guest invalid send threw');
  }
  try {
    invalidHub.pump();  // ゲストが keepAlive を受信 → seqが文字列なので応答なし
    invalidHub.pump();  // ホストには何も届かない
  } catch(e) {
    ok(false, '(g) guest invalid pump threw');
  }
  ok(ackToHost === 1, '(g) guest 不正seq では応答しない (ackToHost=' + ackToHost + ')');
  invalidGuest.destroy();
  invalidHub = undefined;
}

function caseH() {
  clock = 0;
  hub = makeHub();
  var conn = hub.connect();
  var sents = wrapHostSend(hub);
  var host = LTS.roomlink.createHost({ transport: hub.host, now: now, onKick: function(pid) { } });
  var guest = LTS.roomlink.createGuest({ transport: conn.transport, now: now, onHostLost: function() { } });
  host.addPeer(conn.peerId);
  for (var i = 0; i < 11; i++) {
    runTick(host, guest);
    hub.pump();
  }
  var kaBeforeDestroy = sents.length;
  ok(kaBeforeDestroy > 0, '(h) ka before destroy');
  var lastAckBefore = host.peerLastAckAt(conn.peerId);
  ok(lastAckBefore > 0, '(h) lastAck before destroy');
  clock += 100;
  try {
    conn.transport.send({ type: 'keepAliveAck', seq: 1 });
  } catch(e) {
    ok(false, '(h) host send ack threw');
  }
  try {
    hub.pump();
  } catch(e) {
    ok(false, '(h) pump ack threw');
  }
  var lastAckAfterAck = host.peerLastAckAt(conn.peerId);
  ok(lastAckAfterAck > lastAckBefore, '(h) ack updates lastAck before destroy');
  // 肯定側対照: destroy 前に guest の send をラップしてカウントし、host の keepAlive に対する guest の応答が1件数えられることを確認
  var guestReplyBeforeDestroy = 0;
  var origGuestSend1 = conn.transport.send;
  conn.transport.send = function(msg) {
    if (msg.type === 'keepAliveAck') {
      guestReplyBeforeDestroy++;
    }
    return origGuestSend1.call(conn.transport, msg);
  };
  try {
    hub.host.send(conn.peerId, { type: 'keepAlive', seq: 2 });
  } catch(e) {
    ok(false, '(h) host send ka before destroy threw');
  }
  try {
    hub.pump();
  } catch(e) {
    ok(false, '(h) pump ka before destroy threw');
  }
  ok(guestReplyBeforeDestroy === 1, '(h) guest keepAliveAck 応答が1件数えられる (count=' + guestReplyBeforeDestroy + ')');
  conn.transport.send = origGuestSend1;  // 元に戻す
  host.destroy();
  guest.destroy();
  try {
    conn.transport.send({ type: 'keepAliveAck', seq: 1 });
  } catch(e) {
    ok(false, '(h) host send ack after destroy threw');
  }
  try {
    hub.pump();
  } catch(e) {
    ok(false, '(h) pump ack after destroy threw');
  }
  var lastAckAfterDestroy = host.peerLastAckAt(conn.peerId);
  ok(lastAckAfterDestroy === lastAckAfterAck, '(h) lastAck unchanged after destroy');
  var guestReplyAfterDestroy = 0;
  var origGuestSend2 = conn.transport.send;
  conn.transport.send = function(msg) {
    if (msg.type === 'keepAliveAck') {
      guestReplyAfterDestroy++;
    }
    return origGuestSend2.call(conn.transport, msg);
  };
  try {
    hub.host.send(conn.peerId, { type: 'keepAlive', seq: 1 });
  } catch(e) {
    ok(false, '(h) host send after destroy threw');
  }
  try {
    hub.pump();
  } catch(e) {
    ok(false, '(h) pump after destroy threw');
  }
  ok(guestReplyAfterDestroy === 0, '(h) guest no reply after destroy');
  host.destroy();
  guest.destroy();
  hub = undefined;
}

caseA();
caseB();
caseC();
caseD();
caseE1();
caseE2();
caseF();
caseG();
caseGGuestInvalid();
caseH();

console.log('検証項目数=' + comparisons + ' 違反=' + violations);
if (violations === 0) {
  console.log('✔ 部屋リンクOK');
  process.exit(0);
} else {
  console.log('✘ 違反あり');
  process.exit(1);
}