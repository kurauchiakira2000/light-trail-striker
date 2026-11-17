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

// ---- (8) 遅延: setFault(1,'down',{delayFrames:3}) で frameTick なし pump では届かず、frameTick 3回後 pump で届く
{
  const h = LTS.transport.createLoopbackHub({ seed: 1 });
  const c = h.connect();
  const clientReceived = [];
  c.transport.onMessage(function (msg) { clientReceived.push(msg); });
  h.setFault(1, 'down', { delayFrames: 3 });
  h.host.send(1, { type: 'keepAlive', seq: 1 });
  check(h.pending() === 1, '(8) send 後 pending()=1 であること: ' + h.pending());
  const n0 = h.pump();
  check(n0 === 0, '(8) frameTick なし pump では届かないこと: ' + n0);
  check(clientReceived.length === 0, '(8) frameTick なし クライアント未受信であること');
  h.frameTick(); h.pump();
  h.frameTick(); h.pump();
  check(clientReceived.length === 0, '(8) frameTick 2回後も未受信であること');
  h.frameTick();
  const n3 = h.pump();
  check(n3 === 1, '(8) frameTick 3回後 pump で届くこと: ' + n3);
  check(clientReceived.length === 1, '(8) frameTick 3回後 クライアント受信であること');
  check(h.pending() === 0, '(8) 配信後 pending()=0 であること: ' + h.pending());
}

// ---- (9) FIFO(ジッタ): seq 1..100 を送り、受信順が 1..100 昇順であること ---
{
  const h = LTS.transport.createLoopbackHub({ seed: 42 });
  const c = h.connect();
  const received = [];
  c.transport.onMessage(function (msg) { received.push(msg.seq); });
  h.setFault(1, 'down', { delayFrames: 0, jitterFrames: 5 });
  for (let seq = 1; seq <= 100; seq++) {
    h.host.send(1, { type: 'keepAlive', seq: seq });
  }
  let allDelivered = false;
  for (let round = 0; round < 500 && !allDelivered; round++) {
    h.frameTick();
    h.pump();
    if (received.length === 100) { allDelivered = true; }
  }
  check(allDelivered, '(9) 全100件が届くこと (届いた件数=' + received.length + ')');
  let fifoOk = true;
  for (let i = 0; i < received.length; i++) {
    if (received[i] !== i + 1) { fifoOk = false; }
  }
  check(fifoOk, '(9) 受信順が 1..100 の昇順であること（追い越しなし）');
  check(received.length === 100, '(9) 受信件数が 100 であること');
}

// ---- (10) 決定性: 同じ seed で2つの Hub、別 seed では到達タイミングが異なること ---
{
  const runHub = function (seed) {
    const h = LTS.transport.createLoopbackHub({ seed: seed });
    const c = h.connect();
    const received = [];
    c.transport.onMessage(function (msg) { received.push(msg.seq); });
    h.setFault(1, 'down', { delayFrames: 0, jitterFrames: 5 });
    for (let seq = 1; seq <= 50; seq++) {
      h.host.send(1, { type: 'keepAlive', seq: seq });
    }
    // 同一操作を繰り返して、届いた件数の経過を記録
    const counts = [];
    for (let round = 0; round < 100; round++) {
      h.frameTick();
      h.pump();
      counts.push(received.length);
      if (received.length === 50) break;
    }
    return { received, counts };
  };
  const r1 = runHub(7);
  const r2 = runHub(7);
  let sameSeq = true;
  let sameCounts = true;
  for (let i = 0; i < r1.received.length; i++) {
    if (r1.received[i] !== r2.received[i]) { sameSeq = false; }
  }
  for (let i = 0; i < r1.counts.length; i++) {
    if (r1.counts[i] !== r2.counts[i]) { sameCounts = false; }
  }
  check(sameSeq, '(10) 同じ seed で受信seq列が完全一致すること');
  check(sameCounts, '(10) 同じ seed で到達件数の経過も完全一致すること（決定性）');
  const r3 = runHub(8);
  let diffCounts = false;
  for (let i = 0; i < Math.min(r1.counts.length, r3.counts.length); i++) {
    if (r1.counts[i] !== r3.counts[i]) { diffCounts = true; }
  }
  check(diffCounts || r1.counts.length !== r3.counts.length, '(10) 別 seed では到達タイミングが異なること（ジッタ効いている根拠）');
}

// ---- (11) バースト停止: stall(1,'down',10) 後に seq 1..5 を送り、10frameまで1件も届かず、解除後に5件一斉 ---
{
  const h = LTS.transport.createLoopbackHub({ seed: 1 });
  const c = h.connect();
  const received = [];
  c.transport.onMessage(function (msg) { received.push(msg.seq); });
  h.stall(1, 'down', 10);  // now=0 から10frame間、down方向を保留 (stallUntil=10)
  // now を進めずに5件送る（すべて deliverAt=10 になる）
  for (let seq = 1; seq <= 5; seq++) {
    h.host.send(1, { type: 'keepAlive', seq: seq });
  }
  // 10回 pump (now=0..9) では1件も届かないはず
  let deliveredDuringStall = false;
  for (let round = 0; round < 10; round++) {
    h.pump();
    if (received.length > 0) { deliveredDuringStall = true; }
    h.frameTick();
  }
  check(!deliveredDuringStall, '(11) stall中は1件も届かないこと');
  // now=10 になって初めて pump すると5件一斉に届く
  const n = h.pump();
  check(n === 5, '(11) 解除後 pump で5件一斉に届くこと: ' + n);
  check(received.length === 5, '(11) 受信件数が5件であること');
  let orderOk = true;
  for (let i = 0; i < received.length; i++) {
    if (received[i] !== i + 1) { orderOk = false; }
  }
  check(orderOk, '(11) 解除後受信順が 1..5 であること');
}

// ---- (12) 欠落: dropRate:0.5 で200件送り、受信件数が 50〜150 かつ 200未満。同seedで再実行で一致。 dropRate:1→0件、0→全件 ---
{
  const h1 = LTS.transport.createLoopbackHub({ seed: 99 });
  const c1 = h1.connect();
  const recv1 = [];
  c1.transport.onMessage(function (msg) { recv1.push(msg.seq); });
  h1.setFault(1, 'down', { dropRate: 0.5 });
  for (let seq = 1; seq <= 200; seq++) {
    h1.host.send(1, { type: 'keepAlive', seq: seq });
  }
  h1.frameTick();
  h1.pump();
  check(recv1.length >= 50 && recv1.length < 200, '(12) dropRate=0.5 で受信件数が 50〜199 であること: ' + recv1.length);
  const h2 = LTS.transport.createLoopbackHub({ seed: 99 });
  const c2 = h2.connect();
  const recv2 = [];
  c2.transport.onMessage(function (msg) { recv2.push(msg.seq); });
  h2.setFault(1, 'down', { dropRate: 0.5 });
  for (let seq = 1; seq <= 200; seq++) {
    h2.host.send(1, { type: 'keepAlive', seq: seq });
  }
  h2.frameTick();
  h2.pump();
  let same = recv1.length === recv2.length;
  if (same) { for (let i = 0; i < recv1.length; i++) { if (recv1[i] !== recv2[i]) { same = false; } } }
  check(same, '(12) 同seedで再実行して受信列が一致すること');
  const h3 = LTS.transport.createLoopbackHub({ seed: 1 });
  const c3 = h3.connect();
  const recv3 = [];
  c3.transport.onMessage(function (msg) { recv3.push(msg.seq); });
  h3.setFault(1, 'down', { dropRate: 1 });
  for (let seq = 1; seq <= 10; seq++) { h3.host.send(1, { type: 'keepAlive', seq: seq }); }
  h3.frameTick(); h3.pump();
  check(recv3.length === 0, '(12) dropRate=1 で0件であること: ' + recv3.length);
  const h4 = LTS.transport.createLoopbackHub({ seed: 1 });
  const c4 = h4.connect();
  const recv4 = [];
  c4.transport.onMessage(function (msg) { recv4.push(msg.seq); });
  h4.setFault(1, 'down', { dropRate: 0 });
  for (let seq = 1; seq <= 10; seq++) { h4.host.send(1, { type: 'keepAlive', seq: seq }); }
  h4.frameTick(); h4.pump();
  check(recv4.length === 10, '(12) dropRate=0 で全件届くこと: ' + recv4.length);
}

// ---- (13) 切断: disconnect(1) で onPeerClose(1) と onClose が各1回だけ呼ばれる ---
{
  const h = LTS.transport.createLoopbackHub({ seed: 1 });
  const c1 = h.connect();
  const c2 = h.connect();
  let peerCloseCalls = 0;
  let clientCloseCalls = 0;
  h.host.onPeerClose(function (peerId) { peerCloseCalls++; });
  c1.transport.onClose(function () { clientCloseCalls++; });
  c1.transport.onMessage(function (msg) { /* 受信 */ });
  c2.transport.onMessage(function (msg) { /* 受信 */ });
  h.host.send(1, { type: 'keepAlive', seq: 1 });
  h.disconnect(1);
  check(peerCloseCalls === 1, '(13) onPeerClose が1回呼ばれること: ' + peerCloseCalls);
  check(clientCloseCalls === 1, '(13) onClose が1回呼ばれること: ' + clientCloseCalls);
  const peers = h.host.peers();
  check(peers.length === 1 && peers[0] === 2, '(13) host.peers() に1が含まれないこと: ' + JSON.stringify(peers));
  c2.transport.send({ type: 'keepAlive', seq: 2 });
  const n = h.pump();
  check(n === 0, '(13) 切断後 pump 戻り値が0であること: ' + n);
  h.disconnect(1);
  check(peerCloseCalls === 1, '(13) 2回目の disconnect で onPeerClose が再通知されないこと');
  check(clientCloseCalls === 1, '(13) 2回目の disconnect で onClose が再通知されないこと');
  const hostRecv = [];
  h.host.onMessage(function (peerId, msg) { hostRecv.push({ peerId: peerId, seq: msg.seq }); });
  c2.transport.send({ type: 'keepAlive', seq: 3 });
  h.pump();
  check(hostRecv.length === 1 && hostRecv[0].peerId === 2, '(13) 別ピア2は通信できること');
}

// ---- (14) up 方向: setFault(1,'up',{delayFrames:2}) がクライアント→ホストにだけ効く ---
{
  const h = LTS.transport.createLoopbackHub({ seed: 1 });
  const c = h.connect();
  const hostRecv = [];
  const clientRecv = [];
  h.host.onMessage(function (peerId, msg) { hostRecv.push(msg); });
  c.transport.onMessage(function (msg) { clientRecv.push(msg); });
  h.setFault(1, 'up', { delayFrames: 2 });
  c.transport.send({ type: 'keepAlive', seq: 1 });
  h.pump();
  check(hostRecv.length === 0, '(14) up遅延中 ホスト未受信であること');
  h.frameTick(); h.frameTick();
  h.pump();
  check(hostRecv.length === 1, '(14) up遅延後 ホスト受信であること');
  h.host.send(1, { type: 'keepAlive', seq: 2 });
  h.pump();
  check(clientRecv.length === 1, '(14) down即時配信 クライアント受信であること');
}

// ---- (15) clearFaults: 設定後に clearFaults() すると以降の send は即時で届く ---
{
  const h = LTS.transport.createLoopbackHub({ seed: 1 });
  const c = h.connect();
  const clientRecv = [];
  c.transport.onMessage(function (msg) { clientRecv.push(msg); });
  h.setFault(1, 'down', { delayFrames: 5 });
  h.clearFaults();
  h.host.send(1, { type: 'keepAlive', seq: 1 });
  h.pump();
  check(clientRecv.length === 1, '(15) clearFaults後 即時で届くこと');
  check(clientRecv[0].seq === 1, '(15) clearFaults後届いたmsg のseq=1であること');
}

// ---- (16) 'all' と接続後設定: setFault('all','both',{delayFrames:2}) 先に呼び、後connectしたピアにも遅延が効く ---
{
  const h = LTS.transport.createLoopbackHub({ seed: 1 });
  h.setFault('all', 'both', { delayFrames: 2 });
  const c = h.connect();
  const hostRecv = [];
  const clientRecv = [];
  h.host.onMessage(function (peerId, msg) { hostRecv.push(msg); });
  c.transport.onMessage(function (msg) { clientRecv.push(msg); });
  c.transport.send({ type: 'keepAlive', seq: 1 });
  h.pump();
  check(hostRecv.length === 0, '(16) all設定後接続ピア up遅延中 ホスト未受信であること');
  h.frameTick(); h.frameTick();
  h.pump();
  check(hostRecv.length === 1, '(16) all設定後接続ピア up遅延後 ホスト受信であること');
  h.host.send(1, { type: 'keepAlive', seq: 2 });
  h.pump();
  check(clientRecv.length === 0, '(16) all設定後接続ピア down遅延中 クライアント未受信であること');
  h.frameTick(); h.frameTick();
  h.pump();
  check(clientRecv.length === 1, '(16) all設定後接続ピア down遅延後 クライアント受信であること');
}

// ---- (18) ピア間独立(down): stall(1,'down',10) 後、ホストから peer1 → peer2 → peer1 → peer2 の順に各2件 send ---
{
  const h = LTS.transport.createLoopbackHub({ seed: 1 });
  const c1 = h.connect();
  const c2 = h.connect();
  const recv1 = [];
  const recv2 = [];
  c1.transport.onMessage(function (msg) { recv1.push(msg.seq); });
  c2.transport.onMessage(function (msg) { recv2.push(msg.seq); });
  h.stall(1, 'down', 10);
  h.host.send(1, { type: 'keepAlive', seq: 1 });
  h.host.send(2, { type: 'keepAlive', seq: 1 });
  h.host.send(1, { type: 'keepAlive', seq: 2 });
  h.host.send(2, { type: 'keepAlive', seq: 2 });
  const n0 = h.pump();
  check(recv2.length === 2, '(18) 最初のpumpで peer2 の2件が届くこと: ' + recv2.length);
  check(recv1.length === 0, '(18) 最初のpumpで peer1 は0件であること: ' + recv1.length);
  check(recv2[0] === 1 && recv2[1] === 2, '(18) peer2 の受信順が送信順であること');
  // 10frame 進めて pump
  for (let i = 0; i < 10; i++) { h.frameTick(); h.pump(); }
  check(recv1.length === 2, '(18) 10frame後 pump で peer1 の2件が届くこと: ' + recv1.length);
  check(recv1[0] === 1 && recv1[1] === 2, '(18) peer1 の受信順が送信順であること');
}

// ---- (19) ピア間独立(up): setFault(1,'up',{delayFrames:5}) 後、peer1 と peer2 が交互に3件ずつホスト宛て send ---
{
  const h = LTS.transport.createLoopbackHub({ seed: 1 });
  const c1 = h.connect();
  const c2 = h.connect();
  const hostRecv = [];
  h.host.onMessage(function (peerId, msg) { hostRecv.push({ peerId: peerId, seq: msg.seq }); });
  h.setFault(1, 'up', { delayFrames: 5 });
  c1.transport.send({ type: 'keepAlive', seq: 1 });
  c2.transport.send({ type: 'keepAlive', seq: 1 });
  c1.transport.send({ type: 'keepAlive', seq: 2 });
  c2.transport.send({ type: 'keepAlive', seq: 2 });
  c1.transport.send({ type: 'keepAlive', seq: 3 });
  c2.transport.send({ type: 'keepAlive', seq: 3 });
  const n0 = h.pump();
  let peer2Count = 0;
  let peer1Count = 0;
  for (let i = 0; i < hostRecv.length; i++) {
    if (hostRecv[i].peerId === 2) peer2Count++;
    if (hostRecv[i].peerId === 1) peer1Count++;
  }
  check(peer2Count === 3, '(19) 最初のpumpでホストが受け取るのは peer2 の3件だけであること: ' + peer2Count);
  check(peer1Count === 0, '(19) 最初のpumpで peer1 は0件であること: ' + peer1Count);
  // 5frame 進めて pump
  for (let i = 0; i < 5; i++) { h.frameTick(); h.pump(); }
  check(hostRecv.length === 6, '(19) 5frame後 pump で全6件届くこと: ' + hostRecv.length);
  const p2Seqs = hostRecv.filter(r => r.peerId === 2).map(r => r.seq);
  const p1Seqs = hostRecv.filter(r => r.peerId === 1).map(r => r.seq);
  check(p2Seqs[0] === 1 && p2Seqs[1] === 2 && p2Seqs[2] === 3, '(19) peer2 の受信順が送信順であること');
  check(p1Seqs[0] === 1 && p1Seqs[1] === 2 && p1Seqs[2] === 3, '(19) peer1 の受信順が送信順であること');
}

// ---- (20a) stall の遡及: 積んだ「後」に stall をかけても pump でブロックされる ---
{
  const h = LTS.transport.createLoopbackHub({ seed: 1 });
  const c = h.connect();
  const recv = [];
  c.transport.onMessage(function (msg) { recv.push(msg.seq); });
  // now=0 のまま host.send(1, seq1) と host.send(1, seq2) を行う
  // この時点で deliverAt=0 で配信可能な状態。pump はまだ呼ばない。
  h.host.send(1, { type: 'keepAlive', seq: 1 });
  h.host.send(1, { type: 'keepAlive', seq: 2 });
  // 要素を積んだ「後」に stall する
  h.stall(1, 'down', 5);
  // pump → 受信0件であること
  h.pump();
  check(recv.length === 0, '(20a) stall後の pump では受信0件であること: ' + recv.length);
  // 空振り防止: stall中は pending()===2 であること
  check(h.pending() === 2, '(20a) stall中は pending()===2 であること: ' + h.pending());
  // frameTick+pump を4回 → now=4 でも受信0件
  for (let i = 0; i < 4; i++) { h.frameTick(); h.pump(); }
  check(recv.length === 0, '(20a) now=4 でも受信0件であること: ' + recv.length);
  // frameTick+pump を1回 → now=5 で seq1, seq2 が順序どおり2件届く
  h.frameTick();
  const n = h.pump();
  check(recv.length === 2, '(20a) now=5 で seq1, seq2 が2件届くこと: ' + n);
  check(recv[0] === 1 && recv[1] === 2, '(20a) 到達順序が seq1→seq2 であること');
}

// ---- (20c) stall後にsendするケース: 積んだ要素を配信した後にstallをかけ、その後sendはstall中は即時配信されず保留され、stall解除後に順序どおり届く ---
{
  const h = LTS.transport.createLoopbackHub({ seed: 1 });
  const c = h.connect();
  const recv = [];
  c.transport.onMessage(function (msg) { recv.push(msg.seq); });
  h.host.send(1, { type: 'keepAlive', seq: 1 });
  h.host.send(1, { type: 'keepAlive', seq: 2 });
  // 配信可能(deliverAt<=now)な状態で即時配信
  h.pump();
  check(recv.length === 2, '(20c) stall前の即時配信で2件届くこと: ' + recv.length);
  // そのあと stall をかける
  h.stall(1, 'down', 5);
  h.host.send(1, { type: 'keepAlive', seq: 3 });
  h.pump();
  check(recv.length === 2, '(20c) stall中の pump では追加で届かないこと: ' + recv.length);
  // 空振り防止: stall中は pending()===1 であること
  check(h.pending() === 1, '(20c) stall中は pending()===1 であること: ' + h.pending());
  // 5frame 後に届く
  for (let i = 0; i < 5; i++) { h.frameTick(); h.pump(); }
  check(recv.length === 3, '(20c) 5frame後 pump で seq3 が届くこと: ' + recv.length);
  check(recv[2] === 3, '(20c) 届いた msg の seq=3 であること');
}
// ---- (20b) 乱数の質: dropRate:0.5 で seed 1..5 それぞれ 2000 件 send し、受信件数が 900〜1100 であること ---
{
  for (let seed = 1; seed <= 5; seed++) {
    const h = LTS.transport.createLoopbackHub({ seed: seed });
    const c = h.connect();
    const recv = [];
    c.transport.onMessage(function (msg) { recv.push(msg.seq); });
    h.setFault(1, 'down', { dropRate: 0.5 });
    for (let seq = 1; seq <= 2000; seq++) {
      h.host.send(1, { type: 'keepAlive', seq: seq });
    }
    h.frameTick();
    h.pump();
    check(recv.length >= 900 && recv.length <= 1100, '(20b) seed=' + seed + ' dropRate=0.5 で受信件数が 900〜1100 であること: ' + recv.length);
  }
}

// ---- (21) clearFaults 後の順序: setFault(1,'down',{delayFrames:5}) で seq1 を send → clearFaults() → seq2 を send ---
{
  const h = LTS.transport.createLoopbackHub({ seed: 1 });
  const c = h.connect();
  const recv = [];
  c.transport.onMessage(function (msg) { recv.push(msg.seq); });
  h.setFault(1, 'down', { delayFrames: 5 });
  h.host.send(1, { type: 'keepAlive', seq: 1 });
  h.clearFaults();
  h.host.send(1, { type: 'keepAlive', seq: 2 });
  // frameTick を4回呼んだ時点(now=4)では pump しても届かない
  for (let i = 0; i < 4; i++) { h.frameTick(); h.pump(); }
  check(recv.length === 0, '(21) now=4 でも届かないこと: ' + recv.length);
  // 5回目の frameTick 後(now=5)の pump で seq1, seq2 の順に届く
  h.frameTick();
  const n = h.pump();
  check(recv.length === 2, '(21) now=5 で seq1, seq2 の順に届くこと: ' + recv.length);
  check(recv[0] === 1 && recv[1] === 2, '(21) 到達順序が seq1→seq2 であること');
}

// ---- (17) 旧実装を落とす根拠: (9)(11)は「追い越しを許す/stallを無視する」実装なら失敗 ---
// (9) FIFO: 追い越しを許す実装ではジッタにより到達順序が入れ替わり、1..100 昇順にならない。
// (11) バースト停止: stallを無視する実装では stall中にメッセージが届き、解除後も一斉放出されない。
// (18) ピア間独立(down): ピア単位のFIFOを無視した実装（キュー先頭の1ピアが他ピアの配信をブロックする）では、stall中のpeer1がpeer2の配信も止めてしまう。
// (19) ピア間独立(up): ピア単位のFIFOを無視した実装では、delay中のpeer1が他ピアのupメッセージもブロックしてしまう。
// (20a) stall後の即時配信防止: 積んだ「後」にstallをかけても、stall判定を無視する実装ではpumpで即時配信されてしまう。
// (20c) stall中にsendしたメッセージは即時配信されず保留: 既に積んだ要素がある状態でstallをかけた後、新規sendしたメッセージが即時配信されてしまう実装では検出できない。stall の前に既に配信済みの状態から、stall をかけた後に send したものは保留され、解除後に届く。stall 中の即時配信を許す実装では (20c) が失敗する。
// これらは本実装の deliverAt によるFIFO維持とstallUntilによる保留で防がれる。

console.log('検証項目数=' + checks + ' 違反=' + violations);
console.log(violations === 0 ? '✔ トランスポートOK' : '✘ 違反あり');
process.exit(violations === 0 ? 0 : 1);
