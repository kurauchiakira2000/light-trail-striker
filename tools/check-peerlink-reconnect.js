// tools/check-peerlink-reconnect.js — peerlink.createHost の reconnect() 契約テスト（偽 PeerJS ネットワーク tools/fakepeer.js 上）
// 使い方: node tools/check-peerlink-reconnect.js
// src / js / index.html / lib / 他の tools は変更しない。tools/fakepeer.js を拡張し、本ファイルを新規作成。
// netlobby / ui / main は変更しない（この段階では挙動不変）。
// process.exit は使わず、時計も使わない（pump だけで進める）。
'use strict';

const path = require('path');
const netsim = require('./netsim');
netsim.loadLTS();
require(path.join(__dirname, '..', 'js', 'peerlink.js'));
const fake = require('./fakepeer');
const FakePeer = fake.FakePeer;
const net = fake.net;
const pump = fake.pump;
const dropSignaling = fake.dropSignaling;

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

// ============================================================
// R-1 切断（releaseId あり）→ reconnect()===true → pump で onOpen が同じ ID で再度呼ばれ、handle.id() が変わらない
// ============================================================
countGroup('R-1 releaseId あり 切断→再接続 同じIDで open 再発火', function () {
  var hostOpened = [];
  var host = LTS.peerlink.createHost({ id: 'R1-HOST', Peer: FakePeer, onOpen: function (id) { hostOpened.push(id); } });
  pump();
  check(hostOpened.length === 1 && hostOpened[0] === 'R1-HOST', 'R1 初回 onOpen id=R1-HOST (実際=' + JSON.stringify(hostOpened) + ')');
  check(host.id() === 'R1-HOST', 'R1 初回 handle.id()==R1-HOST (実際=' + String(host.id()) + ')');
  dropSignaling(net.peers['R1-HOST'], { releaseId: true });
  pump();
  check(net.peers['R1-HOST'] === undefined, 'R1 releaseId ありで net.peers から削除');
  var reconnected = null;
  var ex = null;
  try { reconnected = host.reconnect(); } catch (e) { ex = e; }
  check(ex === null, 'R1 reconnect() 例外なし');
  check(reconnected === true, 'R1 reconnect()==true (実際=' + String(reconnected) + ')');
  pump();
  check(hostOpened.length === 2 && hostOpened[1] === 'R1-HOST', 'R1 再接続で onOpen 同じID再発火 (実際=' + JSON.stringify(hostOpened) + ')');
  check(host.id() === 'R1-HOST', 'R1 再接続後 handle.id() 不変 (実際=' + String(host.id()) + ')');
  check(net.peers['R1-HOST'] !== undefined, 'R1 再接続後 net.peers に再登録');
});

// ============================================================
// R-2 別のピアが同じ ID を取った状態で reconnect → onError unavailable-id→disconnected、onOpen 未呼出
// （dropSignaling 自身も disconnected を onError に送るため、reconnect で追加される2件を検査）
// ============================================================
countGroup('R-2 同じIDを別ピアが取得→reconnect は unavailable-id→disconnected', function () {
  var hostOpened = [];
  var hostErr = [];
  var host = LTS.peerlink.createHost({ id: 'R2-HOST', Peer: FakePeer, onOpen: function (id) { hostOpened.push(id); }, onError: function (e) { hostErr.push(e); } });
  pump();
  check(hostOpened.length === 1, 'R2 初回 onOpen 1回');
  dropSignaling(net.peers['R2-HOST'], { releaseId: true });
  pump();
  var errBefore = hostErr.length;  // dropSignaling の disconnected が1件入る
  var other = new FakePeer('R2-HOST', FakePeer);
  pump();
  check(net.peers['R2-HOST'] === other, 'R2 別ピアが net.peers[R2-HOST] を取得');
  var reconnected = null;
  var ex = null;
  try { reconnected = host.reconnect(); } catch (e) { ex = e; }
  check(ex === null, 'R2 reconnect() 例外なし');
  check(reconnected === true, 'R2 reconnect()==true (実際=' + String(reconnected) + ')');
  pump();
  check(hostOpened.length === 1, 'R2 再接続で onOpen は追加されない (実際=' + hostOpened.length + '回）');
  check(hostErr.length === errBefore + 2 && hostErr[errBefore].type === 'unavailable-id' && hostErr[errBefore + 1].type === 'disconnected', 'R2 reconnect の onError 順序 unavailable-id→disconnected (実際=' + JSON.stringify(hostErr) + ')');
});


// ============================================================
// R-3 net.signalingDown=true で reconnect → onError network→disconnected。戻して再度 reconnect → onOpen
// ============================================================
countGroup('R-3 signalingDown 中→network→disconnected、戻して再接続→open', function () {
  var hostOpened = [];
  var hostErr = [];
  var host = LTS.peerlink.createHost({ id: 'R3-HOST', Peer: FakePeer, onOpen: function (id) { hostOpened.push(id); }, onError: function (e) { hostErr.push(e); } });
  pump();
  dropSignaling(net.peers['R3-HOST']);  // releaseId なし: net.peers は保持
  pump();
  var errBefore = hostErr.length;  // dropSignaling の disconnected が1件入る
  net.signalingDown = true;
  var reconnected = null;
  var ex = null;
  try { reconnected = host.reconnect(); } catch (e) { ex = e; }
  check(ex === null, 'R3 reconnect() 例外なし');
  check(reconnected === true, 'R3 reconnect()==true (実際=' + String(reconnected) + ')');
  pump();
  check(hostErr.length === errBefore + 2 && hostErr[errBefore].type === 'network' && hostErr[errBefore + 1].type === 'disconnected', 'R3 reconnect の onError 順序 network→disconnected (実際=' + JSON.stringify(hostErr) + ')');
  check(hostOpened.length === 1, 'R3 signalingDown 中 onOpen は追加されない');
  check(net.peers['R3-HOST'].disconnected === true, 'R3 エラー後 net.peers[R3-HOST].disconnected===true');
  net.signalingDown = false;
  var reconnected2 = null;
  try { reconnected2 = host.reconnect(); } catch (e) { ex = e; }
  check(ex === null, 'R3 2回目 reconnect() 例外なし');
  check(reconnected2 === true, 'R3 2回目 reconnect()==true (実際=' + String(reconnected2) + ')');
  pump();
  check(hostOpened.length === 2 && hostOpened[1] === 'R3-HOST', 'R3 戻後に onOpen 同じID再発火 (実際=' + JSON.stringify(hostOpened) + ')');
  check(host.id() === 'R3-HOST', 'R3 handle.id() 不変 (実際=' + String(host.id()) + ')');
});

// ============================================================
// R-4 destroy 後の reconnect()===false、例外なし、peer.reconnect 未呼出
// ============================================================
countGroup('R-4 destroy 後 reconnect()==false 例外なし peer.reconnect 未呼出', function () {
  var host = LTS.peerlink.createHost({ id: 'R4-HOST', Peer: FakePeer, onOpen: function () {} });
  pump();
  var peer = net.peers['R4-HOST'];  // 対象ピアインスタンス（destroy 前に取得）
  var reconnectCount = 0;
  var origReconnect = peer.reconnect;
  peer.reconnect = function () { reconnectCount++; return origReconnect.apply(this, arguments); };
  check(reconnectCount === 0, 'R4 destroy 前 peer.reconnect 呼出回数===0 (実際=' + reconnectCount + ')');
  host.destroy();
  var reconnected = null;
  var ex = null;
  try { reconnected = host.reconnect(); } catch (e) { ex = e; }
  check(ex === null, 'R4 destroy 後 reconnect() 例外なし');
  check(reconnected === false, 'R4 destroy 後 reconnect()==false (実際=' + String(reconnected) + ')');
  check(reconnectCount === 0, 'R4 destroy 後 peer.reconnect 呼出回数===0 (実際=' + reconnectCount + ')');
  peer.reconnect = origReconnect;  // 元に戻す（他グループに影響させない）
});

// ============================================================
// R-5 切断していない状態（open のまま）の reconnect()===false、例外なし
// ============================================================
countGroup('R-5 open のまま reconnect()==false 例外なし', function () {
  var host = LTS.peerlink.createHost({ id: 'R5-HOST', Peer: FakePeer, onOpen: function () {} });
  pump();
  check(host.id() === 'R5-HOST', 'R5 初回 open');
  var reconnected = null;
  var ex = null;
  try { reconnected = host.reconnect(); } catch (e) { ex = e; }
  check(ex === null, 'R5 open まま reconnect() 例外なし');
  check(reconnected === false, 'R5 open まま reconnect()==false (実際=' + String(reconnected) + ')');
  check(host.id() === 'R5-HOST', 'R5 handle.id() 不変 (実際=' + String(host.id()) + ')');
});

// ============================================================
// R-6 切断中（releaseId あり）にゲストが connect → onError peer-unavailable。
//     reconnect で復帰後、新しいゲストが connect → ゲスト側 onOpen が呼ばれる
// ============================================================
countGroup('R-6 切断中ゲストconnectはpeer-unavailable、復帰後新ゲスト onOpen', function () {
  var hostOpened = [];
  var host = LTS.peerlink.createHost({ id: 'R6-HOST', Peer: FakePeer, onOpen: function (id) { hostOpened.push(id); } });
  host.host.onConnection(function (conn) { /* 新規ゲスト接続を受理してデータチャネルを開いたまま保持 */ });
  pump();
  dropSignaling(net.peers['R6-HOST'], { releaseId: true });
  pump();
  var guestOpen1 = false;
  var guestErr1 = [];
  var guest1 = LTS.peerlink.connect({ hostId: 'R6-HOST', Peer: FakePeer, onOpen: function () { guestOpen1 = true; }, onError: function (e) { guestErr1.push(e); } });
  pump();
  check(guestOpen1 === false, 'R6 切断中 ゲスト onOpen 未呼出');
  check(guestErr1.length === 1 && guestErr1[0].type === 'peer-unavailable', 'R6 切断中 ゲスト onError type=peer-unavailable (実際=' + JSON.stringify(guestErr1) + ')');
  var reconnected = null;
  try { reconnected = host.reconnect(); } catch (e) { reconnected = 'ex:' + String(e); }
  check(reconnected === true, 'R6 host.reconnect()==true (実際=' + String(reconnected) + ')');
  pump();
  check(hostOpened.length === 2 && hostOpened[1] === 'R6-HOST', 'R6 ホスト onOpen 再発火 (実際=' + JSON.stringify(hostOpened) + ')');
  var guestOpen2 = false;
  var guest2 = LTS.peerlink.connect({ hostId: 'R6-HOST', Peer: FakePeer, onOpen: function () { guestOpen2 = true; }, onError: function () {} });
  pump();
  check(guestOpen2 === true, 'R6 復帰後 ゲスト onOpen 呼出');
});

// ============================================================
// R-7 切断前に開いていたデータチャネルは、切断後もホスト→ゲスト、ゲスト→ホストの両方向でデータが届く
//     （releaseId なし・あり どちらでも）
// ============================================================
countGroup('R-7 切断前のデータチャネルは切断後も両方向でデータ届く', function () {
  // シナリオA: releaseId なし
  (function () {
    var hostData = [];
    var host = LTS.peerlink.createHost({ id: 'R7A-HOST', Peer: FakePeer, onOpen: function () {} });
    var hostConn = null;
    host.host.onConnection(function (conn) { hostConn = conn; conn.onData(function (data) { hostData.push(data); }); });
    var guestData = [];
    var guestConn = null;
    var guest = LTS.peerlink.connect({ hostId: 'R7A-HOST', Peer: FakePeer, onOpen: function (conn) { guestConn = conn; conn.onData(function (data) { guestData.push(data); }); }, onError: function () {} });
    pump();
    dropSignaling(net.peers['R7A-HOST']);
    pump();
    hostConn.send('h2g-A');
    guestConn.send('g2h-A');
    pump();
    check(JSON.stringify(guestData) === JSON.stringify(['h2g-A']), 'R7A ゲスト 切断後ホスト→ゲスト (実際=' + JSON.stringify(guestData) + ')');
    check(JSON.stringify(hostData) === JSON.stringify(['g2h-A']), 'R7A ホスト 切断後ゲスト→ホスト (実際=' + JSON.stringify(hostData) + ')');
  })();
  // シナリオB: releaseId あり
  (function () {
    var hostData = [];
    var host = LTS.peerlink.createHost({ id: 'R7B-HOST', Peer: FakePeer, onOpen: function () {} });
    var hostConn = null;
    host.host.onConnection(function (conn) { hostConn = conn; conn.onData(function (data) { hostData.push(data); }); });
    var guestData = [];
    var guestConn = null;
    var guest = LTS.peerlink.connect({ hostId: 'R7B-HOST', Peer: FakePeer, onOpen: function (conn) { guestConn = conn; conn.onData(function (data) { guestData.push(data); }); }, onError: function () {} });
    pump();
    dropSignaling(net.peers['R7B-HOST'], { releaseId: true });
    pump();
    hostConn.send('h2g-B');
    guestConn.send('g2h-B');
    pump();
    check(JSON.stringify(guestData) === JSON.stringify(['h2g-B']), 'R7B ゲスト 切断後ホスト→ゲスト (実際=' + JSON.stringify(guestData) + ')');
    check(JSON.stringify(hostData) === JSON.stringify(['g2h-B']), 'R7B ホスト 切断後ゲスト→ホスト (実際=' + JSON.stringify(hostData) + ')');
  })();
});

// ============================================================
// R-8 dropSignaling(peer)（opts なし）は、従来どおり 'disconnected' だけを発火し、net.peers から削除しない
// ============================================================
countGroup('R-8 dropSignaling optsなし は disconnected だけ発火し net.peers から削除しない', function () {
  var hostErr = [];
  var host = LTS.peerlink.createHost({ id: 'R8-HOST', Peer: FakePeer, onOpen: function () {}, onError: function (e) { hostErr.push(e); } });
  pump();
  dropSignaling(net.peers['R8-HOST']);
  pump();
  check(hostErr.length === 1 && hostErr[0].type === 'disconnected', 'R8 onError type=disconnected 1件 (実際=' + JSON.stringify(hostErr) + ')');
  check(net.peers['R8-HOST'] !== undefined, 'R8 net.peers に残存（削除なし）');
});

// ============================================================
// サマリー
// ============================================================
console.log('検証項目数=' + checked + ' 違反=' + violations);
if (violations === 0) {
  console.log('✔ peerlink-reconnect OK');
} else {
  console.log('✘ 違反あり');
}
