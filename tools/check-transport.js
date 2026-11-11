// tools/check-transport.js — 使い方: node tools/check-transport.js
'use strict';
const path = require('path');
const OUT_DIR = path.join(__dirname, '..', 'js');
const FILES = ['config.js', 'protocol.js', 'transport.js'];
globalThis.window = globalThis;
globalThis.LTS = {};
for (const f of FILES) require(path.join(OUT_DIR, f));

let violations = 0, checks = 0;
function check(cond, msg) {
  checks++;
  if (!cond) { if (violations < 20) console.log('✘ ' + msg); violations++; }
}
function fail(msg) { check(false, msg); }

const hub = LTS.transport.createLoopbackHub();

// ---- (1) 順序: 1クライアントが keepAlive(seq=1..50) を連続送信 → pump → ホストが同じ順序で受信 ----
{
  const client = hub.connect();
  const received = [];
  hub.host.onMessage(function (peerId, msg) {
    received.push({ peerId: peerId, seq: msg.seq });
  });
  for (let seq = 1; seq <= 50; seq++) {
    client.transport.send({ type: 'keepAlive', seq: seq });
  }
  const n = hub.pump();
  check(n === 50, '(1) pump 戻り値が 50 であること: ' + n);
  check(received.length === 50, '(1) ホスト受信数が 50 であること: ' + received.length);
  let orderOk = true;
  for (let i = 0; i < received.length; i++) {
    if (received[i].peerId !== client.peerId || received[i].seq !== i + 1) { orderOk = false; }
  }
  check(orderOk, '(1) 受信順序が送信順と一致すること');
  check(client.peerId === 1, '(1) 最初の peerId が 1 であること: ' + client.peerId);
}

// ---- (2) 複製: 送信後に msg.seq を書き換えても、受信値は送信時点の値。別オブジェクト。 ----
{
  const client = hub.connect();
  const receivedMsgs = [];
  hub.host.onMessage(function (peerId, msg) {
    receivedMsgs.push(msg);
  });
  const orig = { type: 'keepAlive', seq: 99 };
  client.transport.send(orig);
  orig.seq = 777;
  hub.pump();
  check(receivedMsgs.length === 1, '(2) 受信数が 1 であること');
  if (receivedMsgs.length >= 1) {
    check(receivedMsgs[0].seq === 99, '(2) 書き換え後も送信時点の値(seq=99)であること: ' + receivedMsgs[0].seq);
    check(receivedMsgs[0] !== orig, '(2) 受信msgが送信msgと別オブジェクトであること');
  }
}

// ---- (3) 再入: ホストの受信コールバック内で broadcast した場合、同じ pump では配信されず、次の pump で届く ----
{
  const h = LTS.transport.createLoopbackHub();
  const c1 = h.connect();
  const c2 = h.connect();
  const hostReceived = [];
  const clientReceived1 = [];
  const clientReceived2 = [];
  h.host.onMessage(function (peerId, msg) {
    hostReceived.push(msg);
    h.host.broadcast({ type: 'keepAliveAck', seq: msg.seq });
  });
  c1.transport.onMessage(function (msg) { clientReceived1.push(msg); });
  c2.transport.onMessage(function (msg) { clientReceived2.push(msg); });

  c1.transport.send({ type: 'keepAlive', seq: 1 });
  const n1 = h.pump();
  check(n1 === 1, '(3) pump1 戻り値が 1 であること: ' + n1);
  check(hostReceived.length === 1, '(3) ホスト受信数が 1 であること');
  check(clientReceived1.length === 0, '(3) pump1 後クライアント1未受信であること');
  check(clientReceived2.length === 0, '(3) pump1 後クライアント2未受信であること');
  check(h.pending() === 2, '(3) pump1 後 pending()=2 であること: ' + h.pending());

  const n2 = h.pump();
  check(n2 === 2, '(3) pump2 戻り値が 2 であること: ' + n2);
  check(clientReceived1.length === 1, '(3) pump2 後クライアント1受信であること');
  check(clientReceived2.length === 1, '(3) pump2 後クライアント2受信であること');
  check(h.pending() === 0, '(3) pump2 後 pending()=0 であること: ' + h.pending());
}

// ---- (4) 複数クライアント: 3クライアントを connect。peerId が 1,2,3。host.peers() が [1,2,3]。 ----
{
  const h = LTS.transport.createLoopbackHub();
  const c1 = h.connect();
  const c2 = h.connect();
  const c3 = h.connect();
  check(c1.peerId === 1 && c2.peerId === 2 && c3.peerId === 3, '(4) peerId が 1,2,3 であること: ' + c1.peerId + ',' + c2.peerId + ',' + c3.peerId);
  const peers = h.host.peers();
  check(peers.length === 3 && peers[0] === 1 && peers[1] === 2 && peers[2] === 3, '(4) host.peers() が [1,2,3] であること');

  const recv1 = [], recv2 = [], recv3 = [];
  c1.transport.onMessage(function (msg) { recv1.push(msg); });
  c2.transport.onMessage(function (msg) { recv2.push(msg); });
  c3.transport.onMessage(function (msg) { recv3.push(msg); });

  h.host.broadcast({ type: 'keepAliveAck', seq: 1 });
  h.pump();
  check(recv1.length === 1 && recv2.length === 1 && recv3.length === 1, '(4) broadcast で全員に1通ずつ届くこと');

  h.host.send(2, { type: 'keepAliveAck', seq: 2 });
  h.pump();
  check(recv1.length === 1, '(4) host.send(2) 後クライアント1は変化なし');
  check(recv2.length === 2, '(4) host.send(2) 後クライアント2に1通追加');
  check(recv3.length === 1, '(4) host.send(2) 後クライアント3は変化なし');

  let threw = false;
  try { h.host.send(99, { type: 'keepAliveAck', seq: 3 }); } catch (e) { threw = true; }
  check(!threw, '(4) 存在しない peerId への send で例外が出ないこと');
  h.pump();
  check(recv1.length === 1 && recv2.length === 2 && recv3.length === 1, '(4) 存在しない peerId への send でメッセージが届かないこと');
}

// ---- (5) なりすまし不可: クライアント1が peerId:2 を入れても、ホストには peerId=1 で届く ----
{
  const h = LTS.transport.createLoopbackHub();
  const c1 = h.connect();
  const hostReceived = [];
  h.host.onMessage(function (peerId, msg) {
    hostReceived.push({ peerId: peerId, msg: msg });
  });
  const fake = { type: 'keepAlive', seq: 1, peerId: 2 };
  c1.transport.send(fake);
  h.pump();
  check(hostReceived.length === 1, '(5) ホスト受信数が 1 であること');
  if (hostReceived.length >= 1) {
    check(hostReceived[0].peerId === c1.peerId, '(5) ホストには実際の peerId(' + c1.peerId + ')で届くこと');
    check(hostReceived[0].peerId !== 2, '(5) なりすましの peerId=2 では届かないこと');
  }
}

// ---- (6) コールバック未設定: onMessage 未設定のクライアントへの送信で例外が出ない。pump の戻り値に数えない。 ----
{
  const h = LTS.transport.createLoopbackHub();
  const c1 = h.connect();
  const c2 = h.connect();
  c2.transport.onMessage(function (msg) { /* 受信 */ });

  h.host.broadcast({ type: 'keepAliveAck', seq: 1 });
  let threw = false;
  let n = 0;
  try { n = h.pump(); } catch (e) { threw = true; }
  check(!threw, '(6) 未設定クライアントへの broadcast で例外が出ないこと');
  check(n === 1, '(6) pump 戻り値が設定済みクライアント分だけ(1)であること: ' + n);
}

// ---- (7) host.peers() が返す配列を書き換えても、ハブ内部に影響しない。 ----
{
  const h = LTS.transport.createLoopbackHub();
  h.connect();
  h.connect();
  const peers = h.host.peers();
  peers.push(999);
  peers[0] = -1;
  const peers2 = h.host.peers();
  check(peers2.length === 2 && peers2[0] === 1 && peers2[1] === 2, '(7) host.peers() 書き換え後も内部に影響しないこと');
}

// 結果表示
console.log('検証項目数=' + checks + ' 違反=' + violations);
console.log(violations === 0 ? '✔ トランスポートOK' : '✘ 違反あり');
process.exit(violations === 0 ? 0 : 1);