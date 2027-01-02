// tools/check-netlobby.js — src/netlobby.ts（段階5-10b-2a）の契約テスト（偽 PeerJS ネットワーク上）
// 使い方: node tools/check-netlobby.js
// src / js / index.html / 他の tools は変更しない。tools/check-netlobby.js のみ変更。
'use strict';

const path = require('path');
const netsim = require('./netsim');
netsim.loadLTS();
require(path.join(__dirname, '..', 'js', 'peerlink.js'));
require(path.join(__dirname, '..', 'js', 'peertransport.js'));
require(path.join(__dirname, '..', 'js', 'netjoin.js'));
require(path.join(__dirname, '..', 'js', 'netmux.js'));
require(path.join(__dirname, '..', 'js', 'netsession.js'));
require(path.join(__dirname, '..', 'js', 'netlobby.js'));
const fakepeer = require('./fakepeer');
const { mulberry32 } = netsim;

var FakePeer = fakepeer.FakePeer;
var FakeDC = fakepeer.FakeDC;
var pump = fakepeer.pump;
var dropSignaling = fakepeer.dropSignaling;

// 5-12d-2: シグナリング再接続テスト用ヘルパー

// FakePeer.reconnect のラッパー。host 側の reconnect() 呼び出し回数を数える。
// 返す関数で現在の呼び出し回数を取得する。使用後は endReconnectCount() で元に戻すこと。
var origFakePeerReconnect = FakePeer.prototype.reconnect;
function beginReconnectCount() {
  var n = 0;
  FakePeer.prototype.reconnect = function () {
    n = n + 1;
    return origFakePeerReconnect.apply(this, arguments);
  };
  return function () { return n; };
}
function endReconnectCount() {
  FakePeer.prototype.reconnect = origFakePeerReconnect;
}

// signalingDown 下でホストのシグナリングを切断し、再接続を 8 回失敗させて failed('signaling-disconnected') にする。
// C.SIGNALING_RETRY_DELAYS_SEC = [1,2,4,8,15,30,30,30] の間隔だけ clk を「前進の差分だけ」進め、
// 各 tick で reconnect() を 1 回ずつ試行し、8 回目の失敗後の 1 tick で setFailed する。
// 呼び出し側は fakepeer.net.signalingDown = true を事前に設定し、使用後は false に戻すこと。
function failSignaling8(lobby, clk) {
  var hostPeer = fakepeer.net.peers[lobby.state().roomId];
  dropSignaling(hostPeer, { releaseId: true });
  pump();
  var delays = C.SIGNALING_RETRY_DELAYS_SEC;
  var i = 0;
  while (i < delays.length) {
    clk.v = clk.v + delays[i] * 1000;
    lobby.tick();
    pump();
    i = i + 1;
  }
  // 8 回目の失敗後の 1 tick で setFailed される
  lobby.tick();
}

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
    i = i + 1;
  }
  return { count: count, showPersonality: false, players: players };
}

// sess が null のときは空配列。players の {name, isHuman} のコピー配列を返す（null 参照を避けるため）。
function playersOf(sess) {
  if (sess === null) { return []; }
  return sess.state.players.map(function (p) { return { name: p.name, isHuman: p.isHuman }; });
}

// lobby.state().guests の {peerId, name} コピー配列を返す（null 参照を避けるため）。
function guestsOf(lobby) {
  var s = lobby.state();
  return s.guests.map(function (g) { return { peerId: g.peerId, name: g.name }; });
}

// ゲスト側を接続して join まで完了させる（P-11 パターン：peerlink.connect + createClientTransport + netsession.createGuest）
function connectGuest(lobbyRoomId, clk, name, version) {
  var guestConn = null;
  LTS.peerlink.connect({
    hostId: lobbyRoomId,
    Peer: FakePeer,
    onOpen: function (conn) { guestConn = conn; },
    onError: function (e) { console.log('guest onError ' + String(e)); }
  });
  // peerlink.connect は非同期：onOpen が呼ばれるまで pump を繰り返す
  var wait = 0;
  while (guestConn === null && wait < 50) {
    pump();
    wait = wait + 1;
  }
  var transport = null;
  var session = null;
  var results = [];
  if (guestConn !== null) {
    transport = LTS.peertransport.createClientTransport({ conn: guestConn });
    session = LTS.netsession.createGuest({
      transport: transport,
      name: name,
      version: version !== undefined ? version : C.GAME_VERSION,
      now: function () { return clk.v; },
      onJoinResult: function (r) { results.push(r); },
      onEvent: function () {}
    });
  }
  return { conn: guestConn, transport: transport, session: session, results: results };
}

// ロビーとゲストを step 進める（join フェーズ）
function stepJoinPhase(lobby, guests, clk, maxSteps) {
  var steps = 0;
  while (steps < maxSteps) {
    pump();
    lobby.tick();
    var g = 0;
    while (g < guests.length) {
      if (guests[g].session) { guests[g].session.tick(); }
      g = g + 1;
    }
    pump();
    clk.v = clk.v + 33;
    steps = steps + 1;
    var allOk = true;
    var g2 = 0;
    while (g2 < guests.length) {
      if (guests[g2].results.length === 0 || guests[g2].results[0].ok !== true) { allOk = false; }
      g2 = g2 + 1;
    }
    if (allOk && guests.length > 0) { break; }
  }
  return steps;
}

// ============================================================
// L-2 ID 重複
// ============================================================
countGroup('L-2 ID 重複', function () {
  var clk = { v: 0 };

  // host1 作成前の FakePeer インスタンス数（host1 のピア特定用）
  var instancesBeforeHost1 = fakepeer.net.instances.length;

  var host1 = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(host1.state().status === 'open', 'L-2a host1 open (実際=' + host1.state().status + ')');
  check(host1.state().roomId === 'LTS-AAAA', 'L-2a host1 roomId=LTS-AAAA (実際=' + String(host1.state().roomId) + ')');

  var randVals2 = [0, 0, 0, 0, 0.04, 0.04, 0.04, 0.04];
  var randIdx2 = 0;

  // host2 作成前の FakePeer インスタンス数（重複 ID ピア特定用）
  var instancesBeforeHost2 = fakepeer.net.instances.length;

  var host2 = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () {
      var v = randVals2[randIdx2];
      randIdx2 = randIdx2 + 1;
      return v;
    },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump(); pump();
  check(host2.state().status === 'open', 'L-2b retry 後 status=open (実際=' + host2.state().status + ')');
  check(host2.state().roomId === 'LTS-CCCC', 'L-2b roomId=LTS-CCCC (実際=' + String(host2.state().roomId) + ')');

  // L-2b 追加: host2 の最初の試行で重複した 'LTS-AAAA' ピア（net.peers に登録されなかったもの）が
  // linkHandle.destroy() により destroyed===true になっていること
  var dupPeers = [];
  var ii = instancesBeforeHost2;
  while (ii < fakepeer.net.instances.length) {
    var inst = fakepeer.net.instances[ii];
    if (inst.id === 'LTS-AAAA') { dupPeers.push(inst); }
    ii = ii + 1;
  }
  check(dupPeers.length === 1, 'L-2b 重複 LTS-AAAA ピア件数=1 (実際=' + dupPeers.length + ')');
  check(dupPeers[0].destroyed === true, 'L-2b 重複 LTS-AAAA ピア destroyed===true');

  // host1 のピア（host1 作成前後の instances の差分）
  var host1Peer = null;
  var jj = instancesBeforeHost1;
  while (jj < fakepeer.net.instances.length) {
    if (fakepeer.net.instances[jj].id === 'LTS-AAAA') { host1Peer = fakepeer.net.instances[jj]; break; }
    jj = jj + 1;
  }
  check(host1Peer !== null, 'L-2b host1 ピア特定 (id=LTS-AAAA)');
  check(host1Peer.destroyed === false, 'L-2b host1 ピア destroyed===false');
  check(fakepeer.net.peers['LTS-AAAA'] === host1Peer, 'L-2b net.peers[LTS-AAAA] は host1 のピア');

  // host2 の再試行（重複 ID のリンク破棄）後でも host1（LTS-AAAA）にゲストが参加できること。
  // fakepeer.js の destroy 修正（重複 ID ピアの destroy が先行ピアの登録を消さない）を確認する。
  var h1guest = connectGuest(host1.state().roomId, clk, 'h1guest');
  var h1steps = stepJoinPhase(host1, [h1guest], clk, 200);
  check(h1guest.results.length === 1 && h1guest.results[0].ok === true, 'L-2e host1 ゲスト join 成功 (steps=' + h1steps + ')');
  check(host1.state().guests.length === 1, 'L-2e host1 ゲスト参加後 guests 1件 (実際=' + host1.state().guests.length + ')');

  // ROOM_CODE_CHARS の手計算（26文字：'ACDEFGHJKLMNPQRTUVWXY34679'）。
  // 0   → Math.floor(0   * 26) = 0 → 'A' → LTS-AAAA
  // 0.04 → Math.floor(0.04 * 26) = 1 → 'C' → LTS-CCCC
  // 0.12 → Math.floor(0.12 * 26) = 3 → 'E' → LTS-EEEE
  // 0.16 → Math.floor(0.16 * 26) = 4 → 'F' → LTS-FFFF
  // 0.20 → Math.floor(0.20 * 26) = 5 → 'G' → LTS-GGGG
  // 期待値は実測と一致（console.log での確認は最終版から除去）。

  // 3 つ目のホスト：3 つの異なる重複 ID で 3 回失敗 → failed / unavailable-id
  // 別の ID 群を使うことで、先行ホストの destroy 副作用による ID 空きを避ける
  var blockerE = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0.12; }, // index 3 → 'E' → 'LTS-EEEE'
    Peer: FakePeer,
    onChange: function () {}
  });
  var blockerF = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0.16; }, // index 4 → 'F' → 'LTS-FFFF'
    Peer: FakePeer,
    onChange: function () {}
  });
  var blockerG = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0.20; }, // index 5 → 'G' → 'LTS-GGGG'
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump(); pump();
  check(blockerE.state().status === 'open', 'L-2c blockerE open (実際=' + blockerE.state().status + ')');
  check(blockerF.state().status === 'open', 'L-2c blockerF open (実際=' + blockerF.state().status + ')');
  check(blockerG.state().status === 'open', 'L-2c blockerG open (実際=' + blockerG.state().status + ')');

  // L-2d: ブロッカー(E=EEEE, F=FFFF)が open のうちに、重複 ID を避けて JJJJ で開設
  // 0.12→index3='E'(EEEE=blockerE と重複)、0.16→index4='F'(FFFF=blockerF と重複)、
  // 0.28→index7='J'(JJJJ は未使用) → 3 回目で成功
  // ROOM_CODE_CHARS='ACDEFGHJKLMNPQRTUVWXY34679'(26文字)、ROOM_CODE_LEN=4
  //   0.12: Math.floor(0.12*26)=3 → 'E'
  //   0.16: Math.floor(0.16*26)=4 → 'F'
  //   0.28: Math.floor(0.28*26)=7 → 'J'
  var randVals4 = [0.12, 0.12, 0.12, 0.12, 0.16, 0.16, 0.16, 0.16, 0.28, 0.28, 0.28, 0.28];
  var randIdx4 = 0;
  var host4 = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () {
      var v = randVals4[randIdx4];
      randIdx4 = randIdx4 + 1;
      return v;
    },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump(); pump(); pump(); pump(); pump();
  check(host4.state().status === 'open', 'L-2d retry 後 status=open (実際=' + host4.state().status + ')');
  check(host4.state().roomId === 'LTS-JJJJ', 'L-2d roomId=LTS-JJJJ (実際=' + String(host4.state().roomId) + ')');

  var randVals3 = [0.12, 0.12, 0.12, 0.12, 0.16, 0.16, 0.16, 0.16, 0.20, 0.20, 0.20, 0.20];
  var randIdx3 = 0;
  var host3 = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () {
      var v = randVals3[randIdx3];
      randIdx3 = randIdx3 + 1;
      return v;
    },
    Peer: FakePeer,
    onChange: function () {}
  });
  // 各失敗→リトライ→新規エラー を配送するため複数回 pump
  pump(); pump(); pump(); pump(); pump(); pump();
  check(host3.state().status === 'failed', 'L-2c 3 回失敗後 status=failed (実際=' + host3.state().status + ')');
  check(host3.state().error === 'unavailable-id', 'L-2c error=unavailable-id (実際=' + String(host3.state().error) + ')');
  check(randIdx3 === 12, 'L-2c random 呼び出し回数=12 (実際=' + randIdx3 + ')');

  host1.destroy();
  host2.destroy();
  blockerE.destroy();
  blockerF.destroy();
  blockerG.destroy();
  host3.destroy();
  host4.destroy();
});

// ============================================================
// L-3 参加
// ============================================================
countGroup('L-3 参加', function () {
  var clk = { v: 0 };
  var changeCount = 0;
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () { changeCount = changeCount + 1; }
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'L-3 status=open (実際=' + lobby.state().status + ')');

  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(g0.results.length === 1 && g0.results[0].ok === true, 'L-3 ゲスト0 join 成功 (steps=' + steps + ')');
  check(lobby.state().guests.length === 1, 'L-3 ゲスト0 後 guests 1件 (実際=' + lobby.state().guests.length + ')');
  check(lobby.state().guests[0].peerId === 100 && lobby.state().guests[0].name === 'g0', 'L-3 guests[0]={peerId:100,name:\"g0\"} (実際=' + JSON.stringify(lobby.state().guests[0]) + ')');
  check(changeCount >= 1, 'L-3 onChange 呼ばれた (回数=' + changeCount + ')');

  var g1 = connectGuest(lobby.state().roomId, clk, 'g1');
  steps = stepJoinPhase(lobby, [g0, g1], clk, 200);
  check(g1.results.length === 1 && g1.results[0].ok === true, 'L-3 ゲスト1 join 成功');
  check(lobby.state().guests.length === 2, 'L-3 ゲスト1 後 guests 2件 (実際=' + lobby.state().guests.length + ')');
  check(lobby.state().guests[1].peerId === 101 && lobby.state().guests[1].name === 'g1', 'L-3 guests[1]={peerId:101,name:\"g1\"} (実際=' + JSON.stringify(lobby.state().guests[1]) + ')');
  check(lobby.state().guests[0].name === 'g0' && lobby.state().guests[1].name === 'g1', 'L-3 受理順 g0→g1');

  var clk2 = { v: 0 };
  var lobby2 = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk2.v; },
    random: function () { return 0.04; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g2 = connectGuest(lobby2.state().roomId, clk2, 'g2');
  steps = stepJoinPhase(lobby2, [g2], clk2, 200);
  check(lobby2.state().guests.length === 1, 'L-3 maxGuests=1 ゲスト0 後 guests 1件');

  var g3 = connectGuest(lobby2.state().roomId, clk2, 'g3');
  steps = stepJoinPhase(lobby2, [g2, g3], clk2, 200);
  check(lobby2.state().guests.length === 1, 'L-3 maxGuests=1 ゲスト1 後 guests 1件のまま (実際=' + lobby2.state().guests.length + ')');
  check(g3.results.length === 1 && g3.results[0].ok === false && g3.results[0].reason === 'full', 'L-3 ゲスト1 reason=full (実際=' + JSON.stringify(g3.results[0]) + ')');

  lobby.destroy();
  lobby2.destroy();
});

// ============================================================
// L-3b スナップショット不変
// ============================================================
countGroup('L-3b スナップショット不変', function () {
  var clk = { v: 0 };
  var changeCount = 0;
  var refs = [];   // { ref: object, json: string } の配列
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function (s) {
      changeCount = changeCount + 1;
      refs.push({ ref: s, json: JSON.stringify(s) });
    }
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'L-3b status=open (実際=' + lobby.state().status + ')');

  // g0・g1 を先に両方 connectGuest してから stepJoinPhase（2 人が同じ pump で受理）
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var g1 = connectGuest(lobby.state().roomId, clk, 'g1');
  var steps = stepJoinPhase(lobby, [g0, g1], clk, 200);
  check(g0.results.length === 1 && g0.results[0].ok === true, 'L-3b ゲスト0 join 成功');
  check(g1.results.length === 1 && g1.results[0].ok === true, 'L-3b ゲスト1 join 成功');
  check(lobby.state().guests.length === 2, 'L-3b guests 2件 (実際=' + lobby.state().guests.length + ')');

  // 記録した各参照を再度 JSON.stringify して、記録時と一致すること（全件を 1 つの check で比較）
  var allMatch = true;
  var r = 0;
  while (r < refs.length) {
    if (JSON.stringify(refs[r].ref) !== refs[r].json) { allMatch = false; break; }
    r = r + 1;
  }
  check(allMatch, 'L-3b onChange 引数のオブジェクトは記録時に不変 (全' + refs.length + '件比較)');
  check(refs.length >= 1, 'L-3b onChange 呼び出し件数 1 件以上 (実際=' + refs.length + ')');

  lobby.destroy();
});

// ============================================================
// L-1 開設
// ============================================================
countGroup('L-1 開設', function () {
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  check(lobby.state().status === 'opening', 'L-1 直後 status=opening (実際=' + lobby.state().status + ')');
  check(lobby.state().roomId === null, 'L-1 直後 roomId=null');
  check(lobby.state().error === null, 'L-1 直後 error=null');
  check(lobby.state().guests.length === 0, 'L-1 直後 guests=0');
  pump();
  check(lobby.state().status === 'open', 'L-1 pump 後 status=open (実際=' + lobby.state().status + ')');
  check(lobby.state().roomId === 'LTS-AAAA', 'L-1 roomId=LTS-AAAA (実際=' + String(lobby.state().roomId) + ')');
  // 'LTS-AAAA' との一致が /^LTS-.../ パターンを内包するため、個別のパターン check は削除（L-1a に残す）
  lobby.destroy();
});

countGroup('L-1a 固定 random で ID 決定', function () {
  var clk = { v: 0 };
  var r = mulberry32(1);
  var lobbyA = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return r(); },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump();
  check(lobbyA.state().status === 'open', 'L-1a status=open (実際=' + lobbyA.state().status + ')');
  var roomIdA = lobbyA.state().roomId;
  var prefixOk = roomIdA !== null && roomIdA.indexOf(C.ROOM_CODE_PREFIX) === 0;
  var rest = prefixOk ? roomIdA.slice(C.ROOM_CODE_PREFIX.length) : '';
  var lenOk = rest.length === C.ROOM_CODE_LEN;
  var charsOk = true;
  var ci = 0;
  while (ci < rest.length) {
    if (C.ROOM_CODE_CHARS.indexOf(rest.charAt(ci)) === -1) { charsOk = false; break; }
    ci = ci + 1;
  }
  check(prefixOk && lenOk && charsOk, 'L-1a roomId 定義ベース検証 (実際=' + String(roomIdA) + ')');
  var idA = lobbyA.state().roomId;
  lobbyA.destroy();
  pump(); // destroy の close イベントを配送

  // 同じ seed で再度開設すると同じ ID になる（決定性）
  var r2 = mulberry32(1);
  var lobbyB = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return r2(); },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump();
  check(lobbyB.state().roomId === idA, 'L-1a 同一 seed で同じ ID (期待=' + String(idA) + ' 実際=' + String(lobbyB.state().roomId) + ')');
  lobbyB.destroy();
});

// ============================================================
// L-4 ロビー離脱
// ============================================================
countGroup('L-4 ロビー離脱', function () {
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'L-4 status=open (実際=' + lobby.state().status + ')');

  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(lobby.state().guests.length === 1, 'L-4 参加後 guests 1件');

  g0.conn.close();
  pump();
  lobby.tick();
  pump();

  check(lobby.state().guests.length === 0, 'L-4 切断後 guests 0件 (実際=' + lobby.state().guests.length + ')');

  lobby.destroy();
});

// ============================================================
// L-4c 開始条件エラー後の離脱で error 消去
// ============================================================
countGroup('L-4c 開始条件エラー後の離脱で error 消去', function () {
  var clk = { v: 0 };
  var lastArg = null;
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function (s) { lastArg = s; }
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'L-4c status=open (実際=' + lobby.state().status + ')');

  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var g1 = connectGuest(lobby.state().roomId, clk, 'g1');
  stepJoinPhase(lobby, [g0, g1], clk, 200);
  check(lobby.state().guests.length === 2, 'L-4c guests 2件');

  var sess = lobby.start(makeSettings(2));
  check(sess === null, 'L-4c start null (makeSettings(2) ゲスト2人)');
  check(lobby.state().error === 'too-many-guests', 'L-4c error=too-many-guests (実際=' + String(lobby.state().error) + ')');
  check(lastArg.error === 'too-many-guests', 'L-4c onChange 最後の引数 error=too-many-guests');

  g1.conn.close();
  pump();
  lobby.tick();
  pump();

  check(lobby.state().guests.length === 1, 'L-4c g1 切断後 guests 1件 (実際=' + lobby.state().guests.length + ')');
  check(lobby.state().error === null, 'L-4c g1 切断後 error=null (実際=' + String(lobby.state().error) + ')');
  check(lastArg.error === null, 'L-4c onChange 最後の引数 error=null (実際=' + String(lastArg.error) + ')');

  lobby.destroy();
});

// ============================================================
// L-4d 状態の参照の安定
// ============================================================
countGroup('L-4d 状態の参照の安定', function () {
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'L-4d status=open (実際=' + lobby.state().status + ')');

  var s = lobby.state();
  lobby.tick();
  check(lobby.state() === s, 'L-4d ゲスト0人 tick 後 state() 参照不変');

  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  stepJoinPhase(lobby, [g0], clk, 200);
  check(lobby.state().guests.length === 1, 'L-4d g0 後 guests 1件');
  check(lobby.state() !== s, 'L-4d join 後 state() 別オブジェクト');

  lobby.destroy();
});

// ============================================================
// L-4b maxGuests=1：切断後は別ゲストが参加できる
// ============================================================
countGroup('L-4b maxGuests=1 再参加', function () {
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'L-4b status=open (実際=' + lobby.state().status + ')');

  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(g0.results.length === 1 && g0.results[0].ok === true, 'L-4b ゲスト0 join 成功 (steps=' + steps + ')');
  check(lobby.state().guests.length === 1, 'L-4b ゲスト0 後 guests 1件');

  g0.conn.close();
  pump();
  lobby.tick();
  pump();
  check(lobby.state().guests.length === 0, 'L-4b 切断後 guests 0件 (実際=' + lobby.state().guests.length + ')');

  var g1 = connectGuest(lobby.state().roomId, clk, 'g1');
  steps = stepJoinPhase(lobby, [g1], clk, 200);
  check(g1.results.length === 1 && g1.results[0].ok === true, 'L-4b ゲスト1 join 成功 (steps=' + steps + ')');
  check(lobby.state().guests.length === 1, 'L-4b ゲスト1 後 guests 1件 (実際=' + lobby.state().guests.length + ')');
  check(lobby.state().guests[0].name === 'g1', 'L-4b guests[0].name===g1 (実際=' + String(lobby.state().guests[0].name) + ')');

  lobby.destroy();
});

// ============================================================
// L-5 開始
// ============================================================
countGroup('L-5 開始', function () {
  // LTS.rng を固定（CPU プレイヤーの行動を決定的）。seed は勝者が確定するものを採用（seed=1, winner=0）。
  // 試した seed 1..30 のうち引き分け（winner===null）だったもの: 7, 10, 11, 17, 25, 27, 28。
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'L-5 status=open (実際=' + lobby.state().status + ')');

  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var g1 = connectGuest(lobby.state().roomId, clk, 'g1');
  var steps = stepJoinPhase(lobby, [g0, g1], clk, 200);
  check(g0.results.length === 1 && g0.results[0].ok === true, 'L-5 ゲスト0 join 成功');
  check(g1.results.length === 1 && g1.results[0].ok === true, 'L-5 ゲスト1 join 成功');
  check(lobby.state().guests.length === 2, 'L-5 guests 2件');

  var settings = makeSettings(4);
  var settingsJsonBefore = JSON.stringify(settings);

  var sess = lobby.start(settings);
  check(sess !== null, 'L-5 start セッション非 null');
  if (sess === null) { check(false, 'L-5 start 失敗のため中断'); lobby.destroy(); return; }
  check(lobby.state().status === 'playing', 'L-5 start 後 status=playing (実際=' + lobby.state().status + ')');
  check(JSON.stringify(settings) === settingsJsonBefore, 'L-5 settings 未変更 (呼び出し前後の JSON 一致)');

  pump();

  var maxLoops = 30 * 60 * 20;
  var loops = 0;
  var hostEnded = false;
  var endedExtra = 0;
  var guest0Playing = false;
  var guest1Playing = false;
  while (loops < maxLoops) {
    pump();
    sess.tick();
    pump();
    if (g0.session) { g0.session.tick(); }
    if (g1.session) { g1.session.tick(); }
    pump();
    clk.v = clk.v + 33;
    loops = loops + 1;
    if (g0.session && g0.session.status() === 'playing') { guest0Playing = true; }
    if (g1.session && g1.session.status() === 'playing') { guest1Playing = true; }
    if (sess.state.ended && !hostEnded) { hostEnded = true; endedExtra = 0; }
    if (hostEnded) {
      endedExtra = endedExtra + 1;
      if (endedExtra >= 5) { break; }
    }
  }
  check(loops < maxLoops, 'L-5 timedOut にならない (loops=' + loops + ')');
  check(guest0Playing === true, 'L-5 ゲスト0 playing ステップが存在');
  check(guest1Playing === true, 'L-5 ゲスト1 playing ステップが存在');
  check(g0.session.view() !== null && g0.session.view().ended === true, 'L-5 ゲスト0 view().ended===true');
  check(g1.session.view() !== null && g1.session.view().ended === true, 'L-5 ゲスト1 view().ended===true');
  check(sess.state.winner !== null, 'L-5 ホスト winner !== null (実際=' + JSON.stringify(sess.state.winner ? sess.state.winner.id : null) + ')');
  if (sess.state.winner === null) { sess.destroy(); lobby.destroy(); return; }
  check(g0.session.client().winnerId === sess.state.winner.id, 'L-5 ゲスト0 winnerId===' + sess.state.winner.id + ' (実際=' + g0.session.client().winnerId + ')');
  check(g1.session.client().winnerId === sess.state.winner.id, 'L-5 ゲスト1 winnerId===' + sess.state.winner.id + ' (実際=' + g1.session.client().winnerId + ')');

  check(g0.session.view() !== null, 'L-5 ゲスト0 view 非 null (実際=' + String(g0.session.view()) + ')');
  var v = g0.session.view();
  check(JSON.stringify(g0.session.client().yourIds) === JSON.stringify([1]), 'L-5 ゲスト0 yourIds=[1] (実際=' + JSON.stringify(g0.session.client().yourIds) + ')');
  check(JSON.stringify(g1.session.client().yourIds) === JSON.stringify([2]), 'L-5 ゲスト1 yourIds=[2] (実際=' + JSON.stringify(g1.session.client().yourIds) + ')');
  check(v.players[1].name === 'g0', 'L-5 view.players[1].name===\"g0\" (実際=' + String(v.players[1].name) + ')');
  check(v.players[2].name === 'g1', 'L-5 view.players[2].name===\"g1\" (実際=' + String(v.players[2].name) + ')');
  check(v.players[0].name === 'CPU-1', 'L-5 view.players[0].name===\"CPU-1\" (実際=' + String(v.players[0].name) + ')');
  check(v.players[1].isHuman === true, 'L-5 view.players[1].isHuman===true (実際=' + v.players[1].isHuman + ')');
  check(v.players[2].isHuman === true, 'L-5 view.players[2].isHuman===true (実際=' + v.players[2].isHuman + ')');
  check(v.players[0].isHuman === false, 'L-5 view.players[0].isHuman===false (実際=' + v.players[0].isHuman + ')');
  check(v.players[3].isHuman === false, 'L-5 view.players[3].isHuman===false (実際=' + v.players[3].isHuman + ')');
  check(v.players[3].name === 'CPU-4', 'L-5 view.players[3].name===\"CPU-4\" (実際=' + String(v.players[3].name) + ')');

  lobby.destroy();
});

// ============================================================
// L-6 開始条件
// ============================================================
countGroup('L-6 開始条件', function () {
  var clk = { v: 0 };

  (function () {
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    check(lobby.state().status === 'open', 'L-6a status=open (実際=' + lobby.state().status + ')');
    var sess = lobby.start(makeSettings(4));
    check(sess === null, 'L-6a start null (ゲスト0 人)');
    check(lobby.state().error === 'no-guests', 'L-6a error=no-guests (実際=' + String(lobby.state().error) + ')');
    check(lobby.state().status === 'open', 'L-6a status は open のまま (実際=' + lobby.state().status + ')');
    lobby.destroy();
  })();

  (function () {
    var clk2 = { v: 0 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk2.v; },
      random: function () { return 0.04; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = connectGuest(lobby.state().roomId, clk2, 'g0');
    var g1 = connectGuest(lobby.state().roomId, clk2, 'g1');
    stepJoinPhase(lobby, [g0, g1], clk2, 200);
    check(lobby.state().guests.length === 2, 'L-6b guests 2件');
    var sess = lobby.start(makeSettings(2));
    check(sess === null, 'L-6b start null (count=2 ゲスト2人)');
    check(lobby.state().error === 'too-many-guests', 'L-6b error=too-many-guests (実際=' + String(lobby.state().error) + ')');
    check(lobby.state().status === 'open', 'L-6b status は open のまま (実際=' + lobby.state().status + ')');
    lobby.destroy();
  })();

  (function () {
    var clk3 = { v: 0 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk3.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    lobby.destroy();
    var sess = lobby.start(makeSettings(4));
    check(sess === null, 'L-6c start null (destroy 後)');
    check(lobby.state().error === 'closed', 'L-6c error=closed (実際=' + String(lobby.state().error) + ')');
  })();

  (function () {
    var clk4 = { v: 0 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk4.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = connectGuest(lobby.state().roomId, clk4, 'g0');
    stepJoinPhase(lobby, [g0], clk4, 200);
    check(lobby.state().guests.length === 1, 'L-6d ゲスト0 後 guests 1件');

    LTS.rng.setSource(mulberry32(2));
    var sess = lobby.start(makeSettings(3));
    check(sess !== null, 'L-6d start 成功');
    check(lobby.state().status === 'playing', 'L-6d status=playing');

    // peerT.lock() 後なので新規接続は拒否される（onOpen が呼ばれず guestConn が null のまま）
    var gNewConn = null;
    var gNewErr = null;
    LTS.peerlink.connect({
      hostId: lobby.state().roomId,
      Peer: FakePeer,
      onOpen: function (conn) { gNewConn = conn; },
      onError: function (e) { gNewErr = e; }
    });
    var wait = 0;
    while (gNewConn === null && gNewErr === null && wait < 50) {
      pump();
      wait = wait + 1;
    }
    // guests は 1 件のまま（新しいゲストは受理されない）
    check(lobby.state().guests.length === 1, 'L-6d lock 後 guests は 1 件のまま (実際=' + lobby.state().guests.length + ')');
    check(gNewConn === null, 'L-6d 新規接続 onOpen 未呼出 (gNewConn===' + String(gNewConn === null) + ')');
    check(gNewErr !== null && gNewErr.type === 'connect-failed', 'L-6d 新規接続 onError type=connect-failed (実際=' + JSON.stringify(gNewErr) + ')');

    lobby.destroy();
  })();

  (function () {
    var clk5 = { v: 0 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk5.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    check(lobby.state().status === 'open', 'L-6e status=open (実際=' + lobby.state().status + ')');

    // ゲスト0人で start → error 'no-guests'
    var sess = lobby.start(makeSettings(4));
    check(sess === null, 'L-6e start null (ゲスト0 人)');
    check(lobby.state().error === 'no-guests', 'L-6e error=no-guests (実際=' + String(lobby.state().error) + ')');

    // g0 が join → state().error===null（status 'open'）
    var g0 = connectGuest(lobby.state().roomId, clk5, 'g0');
    var steps = stepJoinPhase(lobby, [g0], clk5, 200);
    check(g0.results.length === 1 && g0.results[0].ok === true, 'L-6e g0 join 成功');
    check(lobby.state().error === null, 'L-6e join 後 error=null (実際=' + String(lobby.state().error) + ')');
    check(lobby.state().status === 'open', 'L-6e join 後 status=open');

    // start(makeSettings(3)) が成功 → status 'playing' かつ state().error===null
    LTS.rng.setSource(mulberry32(5));
    var sess2 = lobby.start(makeSettings(3));
    check(sess2 !== null, 'L-6e start 成功');
    check(lobby.state().status === 'playing', 'L-6e status=playing (実際=' + lobby.state().status + ')');
    check(lobby.state().error === null, 'L-6e start 後 error=null (実際=' + String(lobby.state().error) + ')');

    lobby.destroy();
  })();

  (function () {
    var clk6 = { v: 0 };
    var changeCount = 0;
    var lastArg = null;
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk6.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function (s) { changeCount = changeCount + 1; lastArg = s; }
    });
    pump(); pump();
    check(lobby.state().status === 'open', 'L-6f status=open (実際=' + lobby.state().status + ')');

    // ゲスト0人で start → onChange が 1 回増え、最後の引数の error==='no-guests'
    var countBefore = changeCount;
    lobby.start(makeSettings(4));
    check(changeCount === countBefore + 1, 'L-6f start 失敗で onChange 1回増 (前=' + countBefore + ' 後=' + changeCount + ')');
    check(lastArg.error === 'no-guests', 'L-6f start 失敗時 error=no-guests (実際=' + String(lastArg.error) + ')');

    // g0 が join した後で start 成功 → onChange が増え、最後の引数の status==='playing'
    var g0 = connectGuest(lobby.state().roomId, clk6, 'g0');
    stepJoinPhase(lobby, [g0], clk6, 200);
    check(lobby.state().guests.length === 1, 'L-6f g0 後 guests 1件');

    LTS.rng.setSource(mulberry32(6));
    var sess = lobby.start(makeSettings(3));
    check(sess !== null, 'L-6f start 成功');
    check(lobby.state().status === 'playing', 'L-6f status=playing (実際=' + lobby.state().status + ')');
    check(changeCount > countBefore + 1, 'L-6f start 成功で onChange 増 (回数=' + changeCount + ')');
    check(lastArg.status === 'playing', 'L-6f start 成功時 status=playing (実際=' + lastArg.status + ')');

    // destroy 後に start を呼んでも、onChange の件数が増えない（emitChange の destroyed ガード）
    lobby.destroy();
    var countAtDestroy = changeCount;
    lobby.start(makeSettings(3));
    check(changeCount === countAtDestroy, 'L-6f destroy 後 start でも onChange 件数不変 (回数=' + changeCount + ')');

    lobby.destroy();
  })();
});

// ============================================================
// L-6g 設定変更後の再 start（ゲスト一覧不変）
// ============================================================
countGroup('L-6g 設定変更後の再 start', function () {
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'L-6g status=open (実際=' + lobby.state().status + ')');

  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var g1 = connectGuest(lobby.state().roomId, clk, 'g1');
  var steps = stepJoinPhase(lobby, [g0, g1], clk, 200);
  check(lobby.state().guests.length === 2, 'L-6g guests 2件');

  var sess = lobby.start(makeSettings(2));
  check(sess === null, 'L-6g start null (makeSettings(2) ゲスト2人)');
  check(lobby.state().error === 'too-many-guests', 'L-6g error=too-many-guests (実際=' + String(lobby.state().error) + ')');
  check(lobby.state().status === 'open', 'L-6g status は open のまま (実際=' + lobby.state().status + ')');

  LTS.rng.setSource(mulberry32(7));
  var sess2 = lobby.start(makeSettings(4));
  check(sess2 !== null, 'L-6g start 成功');
  check(lobby.state().status === 'playing', 'L-6g status=playing (実際=' + lobby.state().status + ')');
  check(lobby.state().error === null, 'L-6g start 後 error=null (実際=' + String(lobby.state().error) + ')');

  lobby.destroy();
});

// ============================================================
// L-6h not-open
// ============================================================
countGroup('L-6h not-open', function () {
  var clkA = { v: 0 };
  var lobbyA = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clkA.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  check(lobbyA.state().status === 'opening', 'L-6h(a) status=opening (実際=' + lobbyA.state().status + ')');
  var sessA = lobbyA.start(makeSettings(4));
  check(sessA === null, 'L-6h(a) start null (opening)');
  check(lobbyA.state().error === 'not-open', 'L-6h(a) error=not-open (実際=' + String(lobbyA.state().error) + ')');
  check(lobbyA.state().status === 'opening', 'L-6h(a) status は opening のまま (実際=' + lobbyA.state().status + ')');
  lobbyA.destroy();

  var clkB = { v: 0 };
  var lobbyB = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clkB.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = connectGuest(lobbyB.state().roomId, clkB, 'g0');
  var steps = stepJoinPhase(lobbyB, [g0], clkB, 200);
  LTS.rng.setSource(mulberry32(8));
  var sessB = lobbyB.start(makeSettings(4));
  check(sessB !== null, 'L-6h(b) 1 回目 start 成功');
  check(lobbyB.state().status === 'playing', 'L-6h(b) status=playing (実際=' + lobbyB.state().status + ')');

  var sessB2 = lobbyB.start(makeSettings(4));
  check(sessB2 === null, 'L-6h(b) 2 回目 start null (playing)');
  check(lobbyB.state().error === 'not-open', 'L-6h(b) error=not-open (実際=' + String(lobbyB.state().error) + ')');
  check(lobbyB.state().status === 'playing', 'L-6h(b) status は playing のまま (実際=' + lobbyB.state().status + ')');

  lobbyB.destroy();
});

// ============================================================
// L-6i tick の合間にゲストが抜けた後の start
// ============================================================
countGroup('L-6i tick の合間にゲストが抜けた後の start', function () {
  var clkA = { v: 0 };
  var lobbyA = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clkA.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = connectGuest(lobbyA.state().roomId, clkA, 'g0');
  var g1 = connectGuest(lobbyA.state().roomId, clkA, 'g1');
  var steps = stepJoinPhase(lobbyA, [g0, g1], clkA, 200);
  check(lobbyA.state().guests.length === 2, 'L-6i(a) guests 2件');

  g0.conn.close();
  pump();

  LTS.rng.setSource(mulberry32(9));
  var sessA = lobbyA.start(makeSettings(3));
  check(sessA !== null, 'L-6i(a) start 成功');
  check(lobbyA.state().status === 'playing', 'L-6i(a) status=playing (実際=' + lobbyA.state().status + ')');
  check(lobbyA.state().guests.length === 1, 'L-6i(a) guests 1件 (実際=' + lobbyA.state().guests.length + ')');
  check(lobbyA.state().guests[0].name === 'g1', 'L-6i(a) guests[0].name===g1 (実際=' + String(lobbyA.state().guests[0].name) + ')');
  check(sessA.state.players[1].name === 'g1', 'L-6i(a) players[1].name===g1 (実際=' + String(sessA.state.players[1].name) + ')');
  check(sessA.state.players[2].name === 'CPU-3', 'L-6i(a) players[2].name===CPU-3 (実際=' + String(sessA.state.players[2].name) + ')');

  lobbyA.destroy();

  var clkB = { v: 0 };
  var lobbyB = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clkB.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0b = connectGuest(lobbyB.state().roomId, clkB, 'g0');
  steps = stepJoinPhase(lobbyB, [g0b], clkB, 200);
  check(lobbyB.state().guests.length === 1, 'L-6i(b) guests 1件');

  g0b.conn.close();
  pump();

  var sessB = lobbyB.start(makeSettings(3));
  check(sessB === null, 'L-6i(b) start null');
  check(lobbyB.state().error === 'no-guests', 'L-6i(b) error=no-guests (実際=' + String(lobbyB.state().error) + ')');
  check(lobbyB.state().status === 'open', 'L-6i(b) status は open のまま (実際=' + lobbyB.state().status + ')');

  lobbyB.destroy();
});

// ============================================================
// L-7 destroy
// ============================================================
countGroup('L-7 destroy', function () {
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'L-7 status=open (実際=' + lobby.state().status + ')');

  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var guestCloseCount = 0;
  g0.conn.onClose(function () { guestCloseCount = guestCloseCount + 1; });
  stepJoinPhase(lobby, [g0], clk, 200);
  check(lobby.state().guests.length === 1, 'L-7 参加後 guests 1件');

  lobby.destroy();
  check(lobby.state().status === 'closed', 'L-7 destroy 後 status=closed (実際=' + lobby.state().status + ')');
  pump();
  check(guestCloseCount === 1, 'L-7 ゲスト conn onClose 1回 (実際=' + guestCloseCount + ')');

  var ex = null;
  try { lobby.destroy(); } catch (e) { ex = e; }
  check(ex === null, 'L-7 2 回目の destroy 例外なし');
});

// ============================================================
// L-8 エラー
// ============================================================
countGroup('L-8 エラー', function () {

  (function () {
    var clk = { v: 250000 };  // 5-12d-2: 時計は非ゼロ始点
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    check(lobby.state().status === 'open', 'L-8a status=open (実際=' + lobby.state().status + ')');
    check(lobby.state().signalingLost === false, 'L-8a 切断前 signalingLost===false');

    var hostPeer = fakepeer.net.peers[lobby.state().roomId];
    check(hostPeer !== undefined, 'L-8a hostPeer 非 undefined (roomId=' + String(lobby.state().roomId) + ')');
    dropSignaling(hostPeer, { releaseId: true });
    pump();
    check(lobby.state().status === 'open', 'L-8a 切断後 status=open (実際=' + lobby.state().status + ')');
    check(lobby.state().error === null, 'L-8a 切断後 error=null (実際=' + String(lobby.state().error) + ')');
    check(lobby.state().signalingLost === true, 'L-8a 切断後 signalingLost===true (実際=' + String(lobby.state().signalingLost) + ')');
    check(fakepeer.net.peers[lobby.state().roomId] === undefined, 'L-8a releaseId で net.peers から削除');

    var reconnectCount = beginReconnectCount();
    try {
      // sigNextAt（disconnect 時刻 + 1秒）の 1ms 前では再接続されない
      clk.v = clk.v + 1000 - 1;
      lobby.tick();
      pump();
      check(reconnectCount() === 0, 'L-8a 1ms 前では reconnect 呼び出しなし (回数=' + reconnectCount() + ')');
      check(lobby.state().signalingLost === true, 'L-8a 1ms 前では signalingLost のまま');

      // 1 秒進めて tick → 再接続の試行（reconnect 呼び出し回数 1）
      clk.v = clk.v + 1;
      lobby.tick();
      check(reconnectCount() === 1, 'L-8a 1 秒後 tick で reconnect 1回 (回数=' + reconnectCount() + ')');
      pump();
      // open 再発火 → 復帰（同じ roomId、net.peers に登録）
      check(lobby.state().signalingLost === false, 'L-8a open 再発火後 signalingLost===false (実際=' + String(lobby.state().signalingLost) + ')');
      check(lobby.state().roomId === 'LTS-AAAA', 'L-8a roomId 同じ (実際=' + String(lobby.state().roomId) + ')');
      check(fakepeer.net.peers[lobby.state().roomId] !== undefined, 'L-8a net.peers[roomId] 登録済み');
    } finally {
      endReconnectCount();
    }
    lobby.destroy();
  })();

  (function () {
    var clk2 = { v: 250000 };  // 5-12d-2: 時計は非ゼロ始点
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk2.v; },
      random: function () { return 0.04; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = connectGuest(lobby.state().roomId, clk2, 'g0');
    var g1 = connectGuest(lobby.state().roomId, clk2, 'g1');
    stepJoinPhase(lobby, [g0, g1], clk2, 200);
    check(lobby.state().guests.length === 2, 'L-8b guests 2件');

    LTS.rng.setSource(mulberry32(3));
    var sess = lobby.start(makeSettings(3));
    check(sess !== null, 'L-8b start 成功');
    check(lobby.state().status === 'playing', 'L-8b status=playing');

    var hostPeer2 = fakepeer.net.peers[lobby.state().roomId];
    check(hostPeer2 !== undefined, 'L-8b hostPeer 非 undefined (roomId=' + String(lobby.state().roomId) + ')');
    hostPeer2._emit('disconnected');
    pump();
    check(lobby.state().status === 'playing', 'L-8b playing 中切断後も status=playing (実際=' + lobby.state().status + ')');
    check(lobby.state().signalingLost === true, 'L-8b playing 中切断後 signalingLost===true (実際=' + String(lobby.state().signalingLost) + ')');

    sess.destroy();
    lobby.destroy();
  })();

  // L-8c: 開設中（pump 前）のネットワークエラー
  (function () {
    var clk8c = { v: 0 };
    var keysBefore = Object.keys(fakepeer.net.peers);
    var lobby8c = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk8c.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    var keysAfter = Object.keys(fakepeer.net.peers);
    var newKey = null;
    var k = 0;
    while (k < keysAfter.length) {
      if (keysBefore.indexOf(keysAfter[k]) === -1) { newKey = keysAfter[k]; break; }
      k = k + 1;
    }
    check(newKey !== null, 'L-8c 新規ピアを特定 (鍵数 前=' + keysBefore.length + ' 後=' + keysAfter.length + ')');
    var hostPeer8c = fakepeer.net.peers[newKey];
    check(hostPeer8c !== undefined, 'L-8c hostPeer 非 undefined');
    // pump 前（status==='opening' のうち）にネットワークエラーを送る
    hostPeer8c._emit('error', { type: 'network', message: 'x' });
    pump();
    check(lobby8c.state().status === 'failed', 'L-8c ネットワークエラー後 status=failed (実際=' + lobby8c.state().status + ')');
    check(lobby8c.state().error === 'network', 'L-8c error=network (実際=' + String(lobby8c.state().error) + ')');
    lobby8c.destroy();
  })();
});

// ============================================================
// L-9 hello タイムアウト
// ============================================================
countGroup('L-9 hello タイムアウト', function () {
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'L-9 status=open (実際=' + lobby.state().status + ')');

  // hello を送らないクライアントを接続（netsession.createGuest を呼ばない）
  var guestConn = null;
  var guestCloseCount = 0;
  LTS.peerlink.connect({
    hostId: lobby.state().roomId,
    Peer: FakePeer,
    onOpen: function (conn) { guestConn = conn; conn.onClose(function () { guestCloseCount = guestCloseCount + 1; }); },
    onError: function (e) {}
  });
  // 接続確立まで pump を繰り返す
  var wait = 0;
  while (guestConn === null && wait < 50) {
    pump();
    wait = wait + 1;
  }
  lobby.tick();
  pump();

  var helloTimeoutMs = C.JOIN_HELLO_TIMEOUT_SEC * 1000;
  // 4 秒経過時点では hello タイムアウト前なので onClose はまだ呼ばれていない
  var steps4 = Math.ceil(4000 / 33);
  var i = 0;
  while (i < steps4) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    i = i + 1;
  }
  check(guestCloseCount === 0, 'L-9 4 秒経過で onClose 未呼出 (回数=' + guestCloseCount + ')');

  // 5 秒+余裕 経過後は onClose が 1 回呼ばれる
  var steps5 = Math.ceil(helloTimeoutMs / 33) + 10;
  while (i < steps5) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    i = i + 1;
  }
  check(guestCloseCount === 1, 'L-9 5 秒後 onClose 1回 (回数=' + guestCloseCount + ')');

  check(lobby.state().guests.length === 0, 'L-9 hello 未送信 guests 0 のまま (実際=' + lobby.state().guests.length + ')');

  lobby.destroy();
});

// ============================================================
// L-10 人間枠の整理（段階5-10b-3-3b）
// ============================================================
countGroup('L-10 人間枠の整理', function () {
  // makeSettings は全プレイヤー isHuman=false なので、全員 true にするヘルパ
  function makeAllHuman(count) {
    var s = makeSettings(count);
    var i = 0;
    while (i < s.players.length) {
      s.players[i].isHuman = true;
      i = i + 1;
    }
    return s;
  }

  // ホストロビーを開き、guestCount 人のゲストを join させる（start 前の共通セットアップ）
  function setup(guestCount, maxGuests, seed) {
    LTS.rng.setSource(mulberry32(seed));
    var clk = { v: 0 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: maxGuests,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var guests = [];
    var gi = 0;
    while (gi < guestCount) {
      guests.push(connectGuest(lobby.state().roomId, clk, 'guest' + gi));
      gi = gi + 1;
    }
    stepJoinPhase(lobby, guests, clk, 200);
    check(lobby.state().guests.length === guestCount, 'setup guests=' + guestCount + ' (実際=' + lobby.state().guests.length + ')');
    return { lobby: lobby, clk: clk };
  }

  // ケース a) ゲスト 2 人、全 6 行 true：players[0]=true, [1..2]=true(ゲスト), [3..5]=false(CPU)
  (function () {
    var env = setup(2, 3, 201);
    var settings = makeAllHuman(6);
    var settingsJsonBefore = JSON.stringify(settings);
    var sess = env.lobby.start(settings);
    check(sess !== null, 'a start 非 null');
    if (sess === null) { return; }
    check(sess.state.players[0].isHuman === true, 'a players[0].isHuman===true (実際=' + String(sess.state.players[0].isHuman) + ')');
    check(sess.state.players[1].isHuman === true, 'a players[1].isHuman===true (ゲスト0) (実際=' + String(sess.state.players[1].isHuman) + ')');
    check(sess.state.players[2].isHuman === true, 'a players[2].isHuman===true (ゲスト1) (実際=' + String(sess.state.players[2].isHuman) + ')');
    check(sess.state.players[3].isHuman === false, 'a players[3].isHuman===false (CPU) (実際=' + String(sess.state.players[3].isHuman) + ')');
    check(sess.state.players[4].isHuman === false, 'a players[4].isHuman===false (CPU) (実際=' + String(sess.state.players[4].isHuman) + ')');
    check(sess.state.players[5].isHuman === false, 'a players[5].isHuman===false (CPU) (実際=' + String(sess.state.players[5].isHuman) + ')');
    check(sess.state.players[1].name === 'guest0', 'a players[1].name===guest0 (実際=' + String(sess.state.players[1].name) + ')');
    check(sess.state.players[2].name === 'guest1', 'a players[2].name===guest1 (実際=' + String(sess.state.players[2].name) + ')');
    check(JSON.stringify(settings) === settingsJsonBefore, 'a settings 未変更 (呼び出し前後の JSON 一致)');
    env.lobby.destroy();
  })();

  // ケース b) ゲスト 1 人、全 6 行 true：players[0]=true, [1]=true(ゲスト), [2..5]=false(CPU)
  (function () {
    var env = setup(1, 3, 202);
    var settings = makeAllHuman(6);
    var sess = env.lobby.start(settings);
    check(sess !== null, 'b start 非 null');
    if (sess === null) { return; }
    check(sess.state.players[0].isHuman === true, 'b players[0].isHuman===true (実際=' + String(sess.state.players[0].isHuman) + ')');
    check(sess.state.players[1].isHuman === true, 'b players[1].isHuman===true (ゲスト0) (実際=' + String(sess.state.players[1].isHuman) + ')');
    check(sess.state.players[2].isHuman === false, 'b players[2].isHuman===false (CPU) (実際=' + String(sess.state.players[2].isHuman) + ')');
    check(sess.state.players[3].isHuman === false, 'b players[3].isHuman===false (CPU) (実際=' + String(sess.state.players[3].isHuman) + ')');
    check(sess.state.players[4].isHuman === false, 'b players[4].isHuman===false (CPU) (実際=' + String(sess.state.players[4].isHuman) + ')');
    check(sess.state.players[5].isHuman === false, 'b players[5].isHuman===false (CPU) (実際=' + String(sess.state.players[5].isHuman) + ')');
    env.lobby.destroy();
  })();

  // ケース c) ゲスト 3 人、全 6 行 true（境界）：players[0..3]=true, [4..5]=false(CPU)
  (function () {
    var env = setup(3, 3, 203);
    var settings = makeAllHuman(6);
    var sess = env.lobby.start(settings);
    check(sess !== null, 'c start 非 null');
    if (sess === null) { return; }
    check(sess.state.players[0].isHuman === true, 'c players[0].isHuman===true (実際=' + String(sess.state.players[0].isHuman) + ')');
    check(sess.state.players[1].isHuman === true, 'c players[1].isHuman===true (ゲスト0) (実際=' + String(sess.state.players[1].isHuman) + ')');
    check(sess.state.players[2].isHuman === true, 'c players[2].isHuman===true (ゲスト1) (実際=' + String(sess.state.players[2].isHuman) + ')');
    check(sess.state.players[3].isHuman === true, 'c players[3].isHuman===true (ゲスト2) (実際=' + String(sess.state.players[3].isHuman) + ')');
    check(sess.state.players[4].isHuman === false, 'c players[4].isHuman===false (CPU) (実際=' + String(sess.state.players[4].isHuman) + ')');
    check(sess.state.players[5].isHuman === false, 'c players[5].isHuman===false (CPU) (実際=' + String(sess.state.players[5].isHuman) + ')');
    env.lobby.destroy();
  })();

  // ケース d) プレイヤー 0 が false（ホストが CPU）、ゲスト 2 人：players[0]=false のまま
  (function () {
    var env = setup(2, 3, 204);
    var settings = makeAllHuman(6);
    settings.players[0].isHuman = false;
    var sess = env.lobby.start(settings);
    check(sess !== null, 'd start 非 null');
    if (sess === null) { return; }
    check(sess.state.players[0].isHuman === false, 'd players[0].isHuman===false のまま (実際=' + String(sess.state.players[0].isHuman) + ')');
    check(sess.state.players[1].isHuman === true, 'd players[1].isHuman===true (ゲスト0) (実際=' + String(sess.state.players[1].isHuman) + ')');
    check(sess.state.players[2].isHuman === true, 'd players[2].isHuman===true (ゲスト1) (実際=' + String(sess.state.players[2].isHuman) + ')');
    check(sess.state.players[3].isHuman === false, 'd players[3].isHuman===false (CPU) (実際=' + String(sess.state.players[3].isHuman) + ')');
    check(sess.state.players[4].isHuman === false, 'd players[4].isHuman===false (CPU) (実際=' + String(sess.state.players[4].isHuman) + ')');
    check(sess.state.players[5].isHuman === false, 'd players[5].isHuman===false (CPU) (実際=' + String(sess.state.players[5].isHuman) + ')');
    env.lobby.destroy();
  })();

  // ケース g) players の長さが guests.length+1 より短い（count=3 / players 3 行、ゲスト 2 人）でも例外にならず
  (function () {
    var env = setup(2, 3, 205);
    var settings = makeAllHuman(3);
    var sess = env.lobby.start(settings);
    check(sess !== null, 'g start 非 null');
    if (sess === null) { return; }
    check(sess.state.players[0].isHuman === true, 'g players[0].isHuman===true (実際=' + String(sess.state.players[0].isHuman) + ')');
    check(sess.state.players[1].isHuman === true, 'g players[1].isHuman===true (ゲスト0) (実際=' + String(sess.state.players[1].isHuman) + ')');
    check(sess.state.players[2].isHuman === true, 'g players[2].isHuman===true (ゲスト1) (実際=' + String(sess.state.players[2].isHuman) + ')');
    env.lobby.destroy();
  })();
});

// ============================================================
// L-11 onEvent / onKick の受け渡し
// ============================================================
countGroup('L-11 onEvent / onKick の受け渡し', function () {

  // ---- 共通セットアップ: ゲスト1人、start まで ----
  function setupWithGuest(opts) {
    LTS.rng.setSource(mulberry32(1));
    var clk = { v: 0 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {},
      onEvent: opts.onEvent,
      onKick: opts.onKick
    });
    pump(); pump();
    var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
    var steps = stepJoinPhase(lobby, [g0], clk, 200);
    check(g0.results.length === 1 && g0.results[0].ok === true, 'L-11 ゲスト join 成功 (steps=' + steps + ')');
    check(lobby.state().guests.length === 1, 'L-11 guests 1件');
    return { lobby: lobby, clk: clk, g0: g0 };
  }

  // ---- a) onEvent: 1回以上呼ばれ、ev.type は文字列、frame は数値 >= 0 ----
  (function () {
    var events = [];
    var env = setupWithGuest({
      onEvent: function (ev, frame) { events.push({ ev: ev, frame: frame }); },
      onKick: undefined
    });
    var sess = env.lobby.start(makeSettings(4));
    check(sess !== null, 'L-11a start 非 null');
    if (sess === null) { return; }
    check(env.lobby.state().status === 'playing', 'L-11a status=playing');

    pump();
    var maxLoops = 300;
    var loops = 0;
    while (loops < maxLoops) {
      pump();
      sess.tick();
      pump();
      if (env.g0.session) { env.g0.session.tick(); }
      pump();
      env.clk.v = env.clk.v + 33;
      loops = loops + 1;
      if (sess.state.ended) { break; }
    }
    check(events.length >= 1, 'L-11a onEvent 1回以上呼ばれた (回数=' + events.length + ')');
    var i = 0;
    var allTypesOk = true;
    var allFramesOk = true;
    while (i < events.length) {
      if (typeof events[i].ev.type !== 'string') { allTypesOk = false; }
      if (typeof events[i].frame !== 'number' || events[i].frame < 0) { allFramesOk = false; }
      i = i + 1;
    }
    check(allTypesOk, 'L-11a onEvent の ev.type はすべて文字列');
    check(allFramesOk, 'L-11a onEvent の frame はすべて数値 >= 0');
    var hasBeep = false;
    var k = 0;
    while (k < events.length) {
      if (events[k].ev.type === 'beep') { hasBeep = true; break; }
      k = k + 1;
    }
    check(hasBeep, 'L-11a onEvent に type==="beep" が含まれる');
    env.lobby.destroy();
  })();

  // ---- b) onEvent 未指定: 例外にならず、start が非 null ----
  (function () {
    var env = setupWithGuest({
      onEvent: undefined,
      onKick: undefined
    });
    var sess = env.lobby.start(makeSettings(4));
    check(sess !== null, 'L-11b start 非 null (onEvent 未指定)');
    if (sess === null) { return; }
    check(env.lobby.state().status === 'playing', 'L-11b status=playing');
    // 数フレーム進めても例外にならない
    var loops = 0;
    while (loops < 30) {
      pump();
      sess.tick();
      pump();
      if (env.g0.session) { env.g0.session.tick(); }
      pump();
      env.clk.v = env.clk.v + 33;
      loops = loops + 1;
    }
    // 30フレーム進行後、ホストの試合フレーム（sess.state.frame）は 0 より大きい
    check(sess.state.frame > 0, 'L-11b 30フレーム後 frame>0 (実際=' + sess.state.frame + ')');
    env.lobby.destroy();
  })();

  // ---- c) onKick: ゲストを tick しない（ack なし）、KICK_SEC 超で onKick(100, [1]) ----
  (function () {
    var kickCalls = [];
    var env = setupWithGuest({
      onEvent: undefined,
      onKick: function (peerId, ids) { kickCalls.push({ peerId: peerId, ids: ids }); }
    });
    var sess = env.lobby.start(makeSettings(3));
    check(sess !== null, 'L-11c start 非 null');
    if (sess === null) { return; }
    check(env.lobby.state().status === 'playing', 'L-11c status=playing');

    // ゲストを tick させない（ack なし）。host 側のみ sess.tick() を進める。
    // カウントダウン（COUNT_START_PLAY=90frame）中はキック判定が行わないため、
    // カウントダウン＋KICK_SEC*FPS＋余裕で上限を設定する（キック検知後+60フレーム分を含む）。
    var kickFrames = C.COUNT_START_PLAY + C.KICK_SEC * C.FPS + 90; // 上限つき
    var loops = 0;
    var kickAt = kickFrames; // 未検知時は上限値のまま、検知時はそのループ番号
    while (loops < kickFrames) {
      pump();
      sess.tick();
      pump();
      env.clk.v = env.clk.v + 33;
      loops = loops + 1;
      if (kickAt === kickFrames && kickCalls.length >= 1) {
        kickAt = loops;
      }
      if (kickAt !== kickFrames && loops >= kickAt + 60) {
        break;
      }
    }
    check(kickAt < kickFrames, 'L-11c kickFrames 上限に到達せずキック検知 (kickAt=' + kickAt + ')');
    check(kickCalls.length === 1, 'L-11c onKick 1回呼ばれた (回数=' + kickCalls.length + ')');
    check(kickCalls.length >= 1 && kickCalls[0].peerId === 100, 'L-11c onKick peerId===100 (呼ばれた回数=' + kickCalls.length + ')');
    check(kickCalls.length >= 1 && JSON.stringify(kickCalls[0].ids) === JSON.stringify([1]), 'L-11c onKick ids===[1] (呼ばれた回数=' + kickCalls.length + ')');
    env.lobby.destroy();
  })();

  // ---- d) onKick 未指定でも c と同じ進め方で例外にならない ----
  (function () {
    var kickEvents = [];
    var env = setupWithGuest({
      onEvent: function (ev, frame) {
        if (ev.type === 'kick') { kickEvents.push(ev); }
      },
      onKick: undefined
    });
    var sess = env.lobby.start(makeSettings(3));
    check(sess !== null, 'L-11d start 非 null (onKick 未指定)');
    if (sess === null) { return; }
    check(env.lobby.state().status === 'playing', 'L-11d status=playing');

    // ゲストを tick させない。host 側のみ sess.tick() を進める（c と同じフレーム数）。
    var kickFrames = C.COUNT_START_PLAY + C.KICK_SEC * C.FPS + 90;
    var loops = 0;
    while (loops < kickFrames) {
      pump();
      sess.tick();
      pump();
      env.clk.v = env.clk.v + 33;
      loops = loops + 1;
    }
    check(kickEvents.length === 1, 'L-11d kick イベント 1回 (回数=' + kickEvents.length + ')');
    check(kickEvents.length >= 1 && kickEvents[0].id === 1, 'L-11d kick イベント id===1 (受け取り回数=' + kickEvents.length + ')');
    env.lobby.destroy();
  })();
});

// ============================================================
// R-1〜R-8 部屋維持 / returnToRoom（段階5-11d-1）
// ============================================================

// 共通セットアップ：ゲスト1人 join まで（roomId は random: 0 固定で 'LTS-AAAA'）
function setup1Guest(clk, seed) {
  LTS.rng.setSource(mulberry32(seed));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  stepJoinPhase(lobby, [g0], clk, 200);
  return { lobby: lobby, clk: clk, g0: g0 };
}

// ----- R-1: start() 後、roundsPlayed===1、status==='playing' -----
countGroup('R-1 start() 後 roundsPlayed===1 / status===playing', function () {
  var clk = { v: 0 };
  var env = setup1Guest(clk, 1);
  check(env.lobby.state().guests.length === 1, 'R-1 setup guests 1件');

  var sess = env.lobby.start(makeSettings(2));
  check(sess !== null, 'R-1 start 非 null');
  check(env.lobby.state().status === 'playing', 'R-1 status=playing (実際=' + env.lobby.state().status + ')');
  check(env.lobby.roundsPlayed() === 1, 'R-1 roundsPlayed===1 (実際=' + env.lobby.roundsPlayed() + ')');

  sess.destroy();
  env.lobby.destroy();
});

// ----- R-2: 'playing' 中に returnToRoom() が true を返し、status==='open'、error===null、peerT が新規接続を受け付ける -----
countGroup('R-2 playing 中 returnToRoom → true / open / error null / peerT unlock', function () {
  var clk = { v: 0 };
  var env = setup1Guest(clk, 2);
  var sess = env.lobby.start(makeSettings(2));
  check(sess !== null, 'R-2 start 非 null');

  var ret = env.lobby.returnToRoom();
  check(ret === true, 'R-2 returnToRoom 戻り値===true (実際=' + ret + ')');
  check(env.lobby.state().status === 'open', 'R-2 status=open (実際=' + env.lobby.state().status + ')');
  check(env.lobby.state().error === null, 'R-2 error===null (実際=' + String(env.lobby.state().error) + ')');

  // peerT.unlock により新規接続を受け付ける（onOpen が呼ばれる）
  var gNewConn = null;
  LTS.peerlink.connect({
    hostId: env.lobby.state().roomId,
    Peer: FakePeer,
    onOpen: function (conn) { gNewConn = conn; },
    onError: function (e) {}
  });
  var wait = 0;
  while (gNewConn === null && wait < 50) { pump(); wait = wait + 1; }
  check(gNewConn !== null, 'R-2 unlock 後 新規接続 onOpen 呼出 (gNewConn===' + String(gNewConn !== null) + ')');

  sess.destroy();
  env.lobby.destroy();
});

// ----- R-3: returnToRoom() 後に、別のゲストが参加できる（join.reopen により hello が処理される） -----
countGroup('R-3 returnToRoom 後 別ゲストが参加できる', function () {
  var clk = { v: 0 };
  var env = setup1Guest(clk, 3);
  var sess = env.lobby.start(makeSettings(2));
  check(sess !== null, 'R-3 start 非 null');

  check(env.lobby.returnToRoom() === true, 'R-3 returnToRoom true');

  var g1 = connectGuest(env.lobby.state().roomId, clk, 'g1');
  var steps = stepJoinPhase(env.lobby, [env.g0, g1], clk, 200);
  check(g1.results.length === 1 && g1.results[0].ok === true, 'R-3 新規ゲスト join 成功 (steps=' + steps + ')');
  var names = env.lobby.state().guests.map(function (g) { return g.name; });
  check(JSON.stringify(names) === JSON.stringify(['g0', 'g1']), 'R-3 guests 名前配列=[g0,g1] (実際=' + JSON.stringify(names) + ')');

  sess.destroy();
  env.lobby.destroy();
});

// ----- R-4: returnToRoom() 後に、2 試合目の start() が成功し、roundsPlayed===2、新旧ゲスト両方を含む -----
countGroup('R-4 returnToRoom 後 2 試合目 start / roundsPlayed===2 / 新旧ゲスト両方', function () {
  var clk = { v: 0 };
  var env = setup1Guest(clk, 4);
  var sess1 = env.lobby.start(makeSettings(2));
  check(sess1 !== null, 'R-4 1 回目 start 非 null');
  check(env.lobby.roundsPlayed() === 1, 'R-4 1 回目後 roundsPlayed===1 (実際=' + env.lobby.roundsPlayed() + ')');

  check(env.lobby.returnToRoom() === true, 'R-4 returnToRoom true');

  // 新規ゲスト参加
  var g1 = connectGuest(env.lobby.state().roomId, clk, 'g1');
  stepJoinPhase(env.lobby, [env.g0, g1], clk, 200);
  check(env.lobby.state().guests.length === 2, 'R-4 新規参加後 guests 2件');

  // 2 試合目 start
  LTS.rng.setSource(mulberry32(10));
  var sess2 = env.lobby.start(makeSettings(3));
  check(sess2 !== null, 'R-4 2 回目 start 非 null');
  check(env.lobby.state().status === 'playing', 'R-4 2 回目 status=playing (実際=' + env.lobby.state().status + ')');
  check(env.lobby.roundsPlayed() === 2, 'R-4 2 回目後 roundsPlayed===2 (実際=' + env.lobby.roundsPlayed() + ')');
  var names = env.lobby.state().guests.map(function (g) { return g.name; });
  check(JSON.stringify(names) === JSON.stringify(['g0', 'g1']), 'R-4 guests 名前配列=[g0,g1] (実際=' + JSON.stringify(names) + ')');
  check(sess2.state.players[1].name === 'g0' && sess2.state.players[1].isHuman === true,
    'R-4 2回目 players[1].name===g0 && isHuman===true (実際=' + String(sess2.state.players[1].name) + ',' + String(sess2.state.players[1].isHuman) + ')');
  check(sess2.state.players[2].name === 'g1' && sess2.state.players[2].isHuman === true,
    'R-4 2回目 players[2].name===g1 && isHuman===true (実際=' + String(sess2.state.players[2].name) + ',' + String(sess2.state.players[2].isHuman) + ')');

  sess2.destroy();
  env.lobby.destroy();
});

// ----- R-5: status が 'open' のときの returnToRoom() は false で、状態が変わらない（opening/failed/closed でも false） -----
countGroup('R-5 open/opening/failed/closed では returnToRoom → false で状態不変', function () {

  // open のとき
  (function () {
    var clk = { v: 0 };
    var env = setup1Guest(clk, 5);
    var before = JSON.stringify(env.lobby.state());
    var ret = env.lobby.returnToRoom();
    check(ret === false, 'R-5(a) open 時 returnToRoom===false (実際=' + ret + ')');
    check(JSON.stringify(env.lobby.state()) === before, 'R-5(a) 状態不変');
    env.lobby.destroy();
  })();

  // opening のとき（pump 前）
  (function () {
    var clk = { v: 0 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    check(lobby.state().status === 'opening', 'R-5(b) 直後 status=opening (実際=' + lobby.state().status + ')');
    var ret = lobby.returnToRoom();
    check(ret === false, 'R-5(b) opening 時 returnToRoom===false');
    check(lobby.state().status === 'opening', 'R-5(b) 状態不変 opening');
    lobby.destroy();
  })();

  // failed のとき（シグナリング切断：signalingDown 下で 8 回失敗）
  (function () {
    var clk = { v: 250000 };  // 5-12d-2: 時計は非ゼロ始点
    fakepeer.net.signalingDown = true;
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    check(lobby.state().status === 'open', 'R-5(c) 前提 status=open (実際=' + lobby.state().status + ')');
    var hostPeer = fakepeer.net.peers[lobby.state().roomId];
    check(hostPeer !== undefined, 'R-5(c) hostPeer 非 undefined');
    failSignaling8(lobby, clk);  // signalingDown 下で 8 回失敗させて failed にする
    check(lobby.state().status === 'failed', 'R-5(c) 前提 status=failed (実際=' + lobby.state().status + ')');
    check(lobby.state().error === 'signaling-disconnected', 'R-5(c) error=signaling-disconnected (実際=' + String(lobby.state().error) + ')');
    var ret = lobby.returnToRoom();
    check(ret === false, 'R-5(c) failed 時 returnToRoom===false');
    check(lobby.state().status === 'failed', 'R-5(c) 状態不変 failed');
    fakepeer.net.signalingDown = false;
    lobby.destroy();
  })();

  // closed のとき（destroy 後）
  (function () {
    var clk = { v: 0 };
    var env = setup1Guest(clk, 6);
    env.lobby.destroy();
    check(env.lobby.state().status === 'closed', 'R-5(d) 前提 status=closed (実際=' + env.lobby.state().status + ')');
    var ret = env.lobby.returnToRoom();
    check(ret === false, 'R-5(d) closed 時 returnToRoom===false');
    check(env.lobby.state().status === 'closed', 'R-5(d) 状態不変 closed');
  })();
});

// ----- R-6: returnToRoom() 後に切断したゲストが、guests から消える -----
countGroup('R-6 returnToRoom 後 切断ゲストが guests から消える', function () {
  var clk = { v: 0 };
  var env = setup1Guest(clk, 7);
  var g1 = connectGuest(env.lobby.state().roomId, clk, 'g1');
  stepJoinPhase(env.lobby, [env.g0, g1], clk, 200);
  check(env.lobby.state().guests.length === 2, 'R-6 前提 guests 2件');

  var sess = env.lobby.start(makeSettings(3));
  check(sess !== null, 'R-6 start 非 null');

  // g0 を切断（playing 中）
  env.g0.conn.close();
  pump();
  check(env.lobby.state().guests.length === 2, 'R-6 切断直後はまだ guests 2件');

  check(env.lobby.returnToRoom() === true, 'R-6 returnToRoom true');
  var names = env.lobby.state().guests.map(function (g) { return g.name; });
  check(JSON.stringify(names) === JSON.stringify(['g1']), 'R-6 guests 名前配列=[g1] (実際=' + JSON.stringify(names) + ')');

  if (sess) { sess.destroy(); }
  env.lobby.destroy();
});

// ----- R-7: returnToRoom() 後に destroy して、peerT / join が破棄される（二重破棄の例外が出ない） -----
countGroup('R-7 returnToRoom 後 destroy で二重破棄例外なし', function () {
  var clk = { v: 0 };
  var env = setup1Guest(clk, 8);
  var sess = env.lobby.start(makeSettings(2));
  check(sess !== null, 'R-7 start 非 null');
  check(env.lobby.returnToRoom() === true, 'R-7 returnToRoom true');

  var ex = null;
  try { env.lobby.destroy(); } catch (e) { ex = e; }
  check(ex === null, 'R-7 1 回目の destroy 例外なし');
  check(env.lobby.state().status === 'closed', 'R-7 destroy 後 status=closed (実際=' + env.lobby.state().status + ')');

  // destroy 後に同じ部屋コードへの新規接続は受け付けられない（onOpen 未呼出 または onError）
  var gNewConn2 = null;
  var gNewErr2 = null;
  LTS.peerlink.connect({
    hostId: env.lobby.state().roomId,
    Peer: FakePeer,
    onOpen: function (conn) { gNewConn2 = conn; },
    onError: function (e) { gNewErr2 = e; }
  });
  var wait2 = 0;
  while (gNewConn2 === null && gNewErr2 === null && wait2 < 50) { pump(); wait2 = wait2 + 1; }
  check(gNewConn2 === null, 'R-7 destroy 後 新規接続 onOpen 未呼出 (gNewConn2===' + String(gNewConn2 === null) + ')');
  check(gNewErr2 !== null, 'R-7 destroy 後 新規接続 onError 呼出 (実際=' + JSON.stringify(gNewErr2) + ')');

  ex = null;
  try { env.lobby.destroy(); } catch (e) { ex = e; }
  check(ex === null, 'R-7 2 回目の destroy 例外なし（二重破棄ガード）');

  sess.destroy();
});

// ----- R-8: 試合後の部屋が維持される間、部屋コード(room code)が変わらない -----
countGroup('R-8 部屋コードが returnToRoom 後も同一', function () {
  var clk = { v: 0 };
  var env = setup1Guest(clk, 9);
  var roomId1 = env.lobby.state().roomId;
  check(roomId1 !== null, 'R-8 roomId 非 null');

  var sess = env.lobby.start(makeSettings(2));
  check(sess !== null, 'R-8 start 非 null');
  check(env.lobby.returnToRoom() === true, 'R-8 returnToRoom true');
  check(env.lobby.state().roomId === roomId1, 'R-8 returnToRoom 後 roomId 不変');

  // 再度 start しても roomId 不変
  LTS.rng.setSource(mulberry32(11));
  var sess2 = env.lobby.start(makeSettings(3));
  check(sess2 !== null, 'R-8 2 回目 start 非 null');
  check(env.lobby.state().roomId === roomId1, 'R-8 2 回目 start 後 roomId 不変');

  sess2.destroy();
  env.lobby.destroy();
});

// ============================================================
// R-9 切断ゲスト後の returnToRoom で新規ゲストが参加できる
// ============================================================
countGroup('R-9 切断ゲスト後の returnToRoom で新規ゲスト参加', function () {
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'R-9 status=open (実際=' + lobby.state().status + ')');

  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var g1 = connectGuest(lobby.state().roomId, clk, 'g1');
  var steps = stepJoinPhase(lobby, [g0, g1], clk, 200);
  check(g0.results.length === 1 && g0.results[0].ok === true, 'R-9 ゲスト0 join 成功');
  check(g1.results.length === 1 && g1.results[0].ok === true, 'R-9 ゲスト1 join 成功');
  check(lobby.state().guests.length === 2, 'R-9 前提 guests 2件 (実際=' + lobby.state().guests.length + ')');

  var sess = lobby.start(makeSettings(3));
  check(sess !== null, 'R-9 start 非 null');
  check(lobby.state().status === 'playing', 'R-9 status=playing (実際=' + lobby.state().status + ')');

  // 試合中に g0 が切断
  g0.conn.close();
  pump();
  lobby.tick();
  pump();
  check(lobby.state().guests.length === 2, 'R-9 切断直後はまだ guests 2件 (実際=' + lobby.state().guests.length + ')');

  // returnToRoom で切断済み g0 を guests から外す
  check(lobby.returnToRoom() === true, 'R-9 returnToRoom true');
  check(lobby.state().status === 'open', 'R-9 returnToRoom 後 status=open (実際=' + lobby.state().status + ')');

  // lobby.tick() を進めて netjoin の表から切断済みピアを除去し、新規参加を受付可能にする
  var flush = 0;
  while (flush < 20) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    flush = flush + 1;
  }
  var namesAfterReturn = lobby.state().guests.map(function (g) { return g.name; });
  check(JSON.stringify(namesAfterReturn) === JSON.stringify(['g1']), 'R-9 returnToRoom 後 guests 名前配列=[g1] (実際=' + JSON.stringify(namesAfterReturn) + ')');

  // 新しいゲスト g2 が参加できる（results[0].ok===true）
  var g2 = connectGuest(lobby.state().roomId, clk, 'g2');
  var g2Ok = false;
  var i = 0;
  while (i < 200 && !g2Ok) {
    pump();
    lobby.tick();
    if (g2.session) { g2.session.tick(); }
    pump();
    clk.v = clk.v + 33;
    i = i + 1;
    if (g2.results.length === 1 && g2.results[0].ok === true) { g2Ok = true; }
  }
  check(g2Ok, 'R-9 新規ゲスト g2 join 成功 (results[0].ok===true) (steps=' + i + ')');
  var namesFinal = lobby.state().guests.map(function (g) { return g.name; });
  check(JSON.stringify(namesFinal) === JSON.stringify(['g1', 'g2']), 'R-9 guests 名前配列=[g1,g2] (実際=' + JSON.stringify(namesFinal) + ')');

  if (sess) { sess.destroy(); }
  lobby.destroy();
});

// ============================================================
// 段階5-11d-2: netlobby ホスト → ゲスト roster 送信
// ============================================================

// ゲスト側の低レイヤ接続ヘルパー（S-1〜S-10 用）。
// peerlink.connect で接続し、peertransport.createClientTransport の onMessage で
// すべての受信メッセージを記録する。hello を送って参加要求を出す。
function rawGuest(roomId, clk, name, version) {
  var guestConn = null;
  LTS.peerlink.connect({
    hostId: roomId,
    Peer: FakePeer,
    onOpen: function (conn) { guestConn = conn; },
    onError: function (e) {}
  });
  var wait = 0;
  while (guestConn === null && wait < 50) {
    pump();
    wait = wait + 1;
  }
  var transport = null;
  var received = [];
  if (guestConn !== null) {
    transport = LTS.peertransport.createClientTransport({ conn: guestConn });
    transport.onMessage(function (msg) {
      received.push(msg);
    });
    transport.send({ type: 'hello', version: version !== undefined ? version : C.GAME_VERSION, name: name });
  }
  return { conn: guestConn, transport: transport, received: received };
}

// ロビーとゲストを step 進め、すべてのゲストが roster を 1 通以上受信するまで待つ。
function waitRosters(lobby, guests, clk, maxSteps) {
  var steps = 0;
  while (steps < maxSteps) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    steps = steps + 1;
    var done = true;
    var g = 0;
    while (g < guests.length) {
      var has = false;
      var r = 0;
      while (r < guests[g].received.length) {
        if (guests[g].received[r].type === 'roster') { has = true; break; }
        r = r + 1;
      }
      if (!has) { done = false; break; }
      g = g + 1;
    }
    if (done) { break; }
  }
  return steps;
}

// 受信した roster がすべて validate.checkDown を通ることを検査し、roster 件数を返す。
function assertRostersValid(guests, label) {
  var total = 0;
  var g = 0;
  while (g < guests.length) {
    var r = 0;
    while (r < guests[g].received.length) {
      var msg = guests[g].received[r];
      if (msg.type === 'roster') {
        total = total + 1;
        var bytes = JSON.stringify(msg).length;
        var vr = LTS.validate.checkDown(msg, bytes);
        check(vr.ok, label + ' roster checkDown ok (reason=' + vr.reason + ')');
      }
      r = r + 1;
    }
    g = g + 1;
  }
  return total;
}

function rosterOf(guest) {
  return guest.received.filter(function (m) { return m.type === 'roster'; });
}

function lastRosterNames(guest) {
  var msgs = rosterOf(guest);
  if (msgs.length === 0) { return []; }
  return msgs[msgs.length - 1].names;
}

// ============================================================
// S-1 1 人目の参加後、そのゲストが roster([ホスト名, g0])を受け取る
// ============================================================
countGroup('S-1 1 人目の参加後 roster([ホスト,g0])', function () {
  var clk = { v: 0 };
  LTS.rng.setSource(mulberry32(1));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'S-1 status=open (実際=' + lobby.state().status + ')');

  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  // lobby.tick() は呼ばずに pump のみで onAccept 経由の即時送付を確認する
  var got = false;
  var i = 0;
  while (i < 50 && !got) {
    pump();
    if (rosterOf(g0).length >= 1) { got = true; }
    i = i + 1;
  }
  check(got, 'S-1 g0 roster 受信 (onAccept 即時送付, tick 未使用)');

  var rs = rosterOf(g0);
  var firstNames = rs.map(function (m) { return m.names; });
  check(JSON.stringify(firstNames) === JSON.stringify([['ホスト', 'g0']]), 'S-1 roster 名=[ホスト,g0] (実際=' + JSON.stringify(firstNames) + ')');
  assertRostersValid([g0], 'S-1');
  lobby.destroy();
});

// ============================================================
// S-2 2 人目の参加後、両方のゲストが roster([ホスト, g0, g1])を受け取る。
// 1 人目の受信履歴は、roster が合計 2 回(重複なし)。
// バージョン不一致で拒否された接続は roster を受け取らない。
// ============================================================
countGroup('S-2 2 人目の参加後 roster([ホスト,g0,g1]) / 1人目2回 / 拒否peerはrosterなし', function () {
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRosters(lobby, [g0], clk, 200);
  check(lobby.state().guests.length === 1, 'S-2 g0 後 guests 1件');

  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  waitRosters(lobby, [g0, g1], clk, 200);
  check(lobby.state().guests.length === 2, 'S-2 g1 後 guests 2件 (実際=' + lobby.state().guests.length + ')');

  var r0 = rosterOf(g0);
  var r1 = rosterOf(g1);
  check(JSON.stringify(r0.map(function (m) { return m.names; })) === JSON.stringify([['ホスト', 'g0'], ['ホスト', 'g0', 'g1']]), 'S-2 g0 roster 履歴 (実際=' + JSON.stringify(r0.map(function (m) { return m.names; })) + ')');
  check(JSON.stringify(r1.map(function (m) { return m.names; })) === JSON.stringify([['ホスト', 'g0', 'g1']]), 'S-2 g1 roster 履歴 (実際=' + JSON.stringify(r1.map(function (m) { return m.names; })) + ')');
  assertRostersValid([g0, g1], 'S-2');

  // バージョン不一致の接続は拒否され roster を受け取らない
  var gBad = rawGuest(lobby.state().roomId, clk, 'bad', '9.9.9');
  pump(); pump(); pump();
  var badRs = rosterOf(gBad);
  check(badRs.length === 0, 'S-2 バージョン不一致 peer は roster を受け取らない (受信=' + JSON.stringify(gBad.received.map(function (m) { return m.type; })) + ')');
  lobby.destroy();
});

// ============================================================
// S-3 変化がないまま lobby.tick() を何度も呼んでも、roster は増えない
// ============================================================
countGroup('S-3 変化なし tick 連呼で roster 増えない', function () {
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRosters(lobby, [g0], clk, 200);
  var before = rosterOf(g0).length;
  check(before === 1, 'S-3 初期 roster 1 件 (実際=' + before + ')');

  var i = 0;
  while (i < 10) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    i = i + 1;
  }
  var after = rosterOf(g0).length;
  check(after === before, 'S-3 10 tick 後 roster 件数不変 (前=' + before + ' 後=' + after + ')');
  assertRostersValid([g0], 'S-3');
  lobby.destroy();
});

// ============================================================
// S-4 ゲストが抜けると、残りのゲストが、更新された roster を受け取る
// ============================================================
countGroup('S-4 ゲスト離脱後 残りゲストに更新 roster', function () {
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  waitRosters(lobby, [g0, g1], clk, 200);
  check(lobby.state().guests.length === 2, 'S-4 前提 guests 2件');

  var before1 = rosterOf(g1).length;
  check(before1 === 1, 'S-4 g1 初期 roster 1 件');

  g0.conn.close();
  pump();
  lobby.tick();
  pump();
  clk.v = clk.v + 33;
  check(lobby.state().guests.length === 1, 'S-4 g0 切断後 guests 1件 (実際=' + lobby.state().guests.length + ')');

  var after1 = rosterOf(g1).length;
  check(after1 === before1 + 1, 'S-4 g1 に更新 roster 追加 (前=' + before1 + ' 後=' + after1 + ')');
  check(JSON.stringify(lastRosterNames(g1)) === JSON.stringify(['ホスト', 'g1']), 'S-4 g1 最終 roster 名=[ホスト,g1] (実際=' + JSON.stringify(lastRosterNames(g1)) + ')');
  assertRostersValid([g1], 'S-4');
  lobby.destroy();
});

// ============================================================
// S-5 getHostName が空文字、制御文字入り、長すぎる文字列、例外、非文字列を返す場合は
// 仕様どおりの名前になる。ホスト名が変わると、roster が再送される
// ============================================================
countGroup('S-5 getHostName の整形と変更時再送', function () {
  var clk = { v: 0 };
  var hostName = 'ホストA';
  var throwFlag = false;
  var getHostName = function () {
    if (throwFlag) { throw new Error('hostName error'); }
    return hostName;
  };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    getHostName: getHostName,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRosters(lobby, [g0], clk, 200);
  check(JSON.stringify(lastRosterNames(g0)) === JSON.stringify(['ホストA', 'g0']), 'S-5 初期 [ホストA,g0] (実際=' + JSON.stringify(lastRosterNames(g0)) + ')');

  hostName = '';
  throwFlag = false;
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  check(JSON.stringify(lastRosterNames(g0)) === JSON.stringify(['ホスト', 'g0']), 'S-5 空文字 → ホスト (実際=' + JSON.stringify(lastRosterNames(g0)) + ')');
  check(LTS.validate.checkDown({ type: 'roster', names: lastRosterNames(g0) }, JSON.stringify({ type: 'roster', names: lastRosterNames(g0) }).length).ok, 'S-5 空文字フォールバック roster checkDown ok');

  hostName = 'a\u0001b';
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  check(JSON.stringify(lastRosterNames(g0)) === JSON.stringify(['ホスト', 'g0']), 'S-5 制御文字 → ホスト (実際=' + JSON.stringify(lastRosterNames(g0)) + ')');
  check(LTS.validate.checkDown({ type: 'roster', names: lastRosterNames(g0) }, JSON.stringify({ type: 'roster', names: lastRosterNames(g0) }).length).ok, 'S-5 制御文字フォールバック roster checkDown ok');

  hostName = 'x'.repeat(100);
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  check(JSON.stringify(lastRosterNames(g0)) === JSON.stringify(['ホスト', 'g0']), 'S-5 長すぎ → ホスト (実際=' + JSON.stringify(lastRosterNames(g0)) + ')');
  check(LTS.validate.checkDown({ type: 'roster', names: lastRosterNames(g0) }, JSON.stringify({ type: 'roster', names: lastRosterNames(g0) }).length).ok, 'S-5 長すぎフォールバック roster checkDown ok');

  throwFlag = true;
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  check(JSON.stringify(lastRosterNames(g0)) === JSON.stringify(['ホスト', 'g0']), 'S-5 例外 → ホスト (実際=' + JSON.stringify(lastRosterNames(g0)) + ')');
  check(LTS.validate.checkDown({ type: 'roster', names: lastRosterNames(g0) }, JSON.stringify({ type: 'roster', names: lastRosterNames(g0) }).length).ok, 'S-5 例外フォールバック roster checkDown ok');
  throwFlag = false;

  hostName = 123;
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  check(JSON.stringify(lastRosterNames(g0)) === JSON.stringify(['ホスト', 'g0']), 'S-5 非文字列 → ホスト (実際=' + JSON.stringify(lastRosterNames(g0)) + ')');
  check(LTS.validate.checkDown({ type: 'roster', names: lastRosterNames(g0) }, JSON.stringify({ type: 'roster', names: lastRosterNames(g0) }).length).ok, 'S-5 非文字列フォールバック roster checkDown ok');

  var beforeCount = rosterOf(g0).length;
  hostName = 'ホストB';
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  var afterCount = rosterOf(g0).length;
  check(afterCount === beforeCount + 1, 'S-5 ホスト名変更で再送 (前=' + beforeCount + ' 後=' + afterCount + ')');
  check(JSON.stringify(lastRosterNames(g0)) === JSON.stringify(['ホストB', 'g0']), 'S-5 変更後 [ホストB,g0] (実際=' + JSON.stringify(lastRosterNames(g0)) + ')');

  lobby.destroy();
});

// ============================================================
// S-6 試合中（playing）にホスト名が変わっても roster を送らない
//    returnToRoom 後は新しいホスト名の roster が再送される
//    変異 M-3b（tick 先頭の早期リターンと sendRosters の status ガードを両方外す）で失敗すること
// ============================================================
countGroup('S-6 playing 中は roster を送らない / returnToRoom で再送', function () {
  var clk = { v: 0 };
  var hostName = 'ホストA';
  var getHostName = function () { return hostName; };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    getHostName: getHostName,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRosters(lobby, [g0], clk, 200);
  var before = rosterOf(g0).length;
  check(before === 1, 'S-6 参加後 roster 1 件 (実際=' + before + ')');

  LTS.rng.setSource(mulberry32(1));
  var sess = lobby.start(makeSettings(2));
  check(sess !== null, 'S-6 start 非 null');
  check(lobby.state().status === 'playing', 'S-6 status=playing (実際=' + lobby.state().status + ')');

  // 試合中にホスト名を変え、tick を 10 回回しても roster は増えない
  hostName = 'ホストB';
  var i = 0;
  while (i < 10) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    i = i + 1;
  }
  var after = rosterOf(g0).length;
  check(after === before, 'S-6 playing 中 ホスト名変更後 10 tick roster 件数不変 (前=' + before + ' 後=' + after + ')');

  // returnToRoom 後は新しいホスト名の roster が再送される
  check(lobby.returnToRoom() === true, 'S-6 returnToRoom true');
  check(lobby.state().status === 'open', 'S-6 returnToRoom 後 status=open');
  pump();
  var after2 = rosterOf(g0).length;
  check(after2 === after + 1, 'S-6 returnToRoom で再送 (前=' + after + ' 後=' + after2 + ')');
  check(JSON.stringify(lastRosterNames(g0)) === JSON.stringify(['ホストB', 'g0']), 'S-6 再送後名=[ホストB,g0] (実際=' + JSON.stringify(lastRosterNames(g0)) + ')');

  sess.destroy();
  lobby.destroy();
});

// ============================================================
// S-7 returnToRoom 後、残っている全員に roster が再送される。
// roster の内容は、新しいゲスト参加後に更新される
// ============================================================
countGroup('S-7 returnToRoom 後 全員に再送 / 新規参加で更新', function () {
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  waitRosters(lobby, [g0, g1], clk, 200);
  check(lobby.state().guests.length === 2, 'S-7 前提 guests 2件');

  var g0Rosters0 = rosterOf(g0).length;
  var g1Rosters0 = rosterOf(g1).length;
  // g0 は g0 参加時に ['ホスト,g0]、g1 参加時に ['ホスト,g0,g1] を受け取るため 2 件
  check(g0Rosters0 === 2, 'S-7 g0 初期 roster 2 件 (実際=' + g0Rosters0 + ')');
  check(g1Rosters0 === 1, 'S-7 g1 初期 roster 1 件');

  LTS.rng.setSource(mulberry32(2));
  var sess = lobby.start(makeSettings(3));
  check(sess !== null, 'S-7 start 非 null');
  check(lobby.returnToRoom() === true, 'S-7 returnToRoom true');
  check(lobby.state().status === 'open', 'S-7 returnToRoom 後 status=open');

  pump();
  var g0Rosters1 = rosterOf(g0).length;
  var g1Rosters1 = rosterOf(g1).length;
  check(g0Rosters1 === g0Rosters0 + 1, 'S-7 g0 returnToRoom で再送 (前=' + g0Rosters0 + ' 後=' + g0Rosters1 + ')');
  check(g1Rosters1 === g1Rosters0 + 1, 'S-7 g1 returnToRoom で再送 (前=' + g1Rosters0 + ' 後=' + g1Rosters1 + ')');
  check(JSON.stringify(lastRosterNames(g0)) === JSON.stringify(['ホスト', 'g0', 'g1']), 'S-7 g0 再送後名=[ホスト,g0,g1] (実際=' + JSON.stringify(lastRosterNames(g0)) + ')');

  var g2 = rawGuest(lobby.state().roomId, clk, 'g2');
  waitRosters(lobby, [g0, g1, g2], clk, 200);
  check(lobby.state().guests.length === 3, 'S-7 g2 後 guests 3件 (実際=' + lobby.state().guests.length + ')');
  var g2Rs = rosterOf(g2);
  check(JSON.stringify(g2Rs.map(function (m) { return m.names; })) === JSON.stringify([['ホスト', 'g0', 'g1', 'g2']]), 'S-7 g2 roster 履歴 (実際=' + JSON.stringify(g2Rs.map(function (m) { return m.names; })) + ')');
  assertRostersValid([g0, g1, g2], 'S-7');

  if (sess) { sess.destroy(); }
  lobby.destroy();
});

// ============================================================
// S-9 (R-9 の派生) maxGuests=2、g0/g1 が参加、start、試合中に g0 が切断、
// returnToRoom()、そのあと lobby.tick() を呼ばずに(returnToRoom 内の join.tick だけで)g2 が参加できる
// ============================================================
countGroup('S-9 returnToRoom 内の join.tick だけで新規ゲスト参加', function () {
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'S-9 status=open (実際=' + lobby.state().status + ')');

  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  waitRosters(lobby, [g0, g1], clk, 200);
  check(lobby.state().guests.length === 2, 'S-9 前提 guests 2件 (実際=' + lobby.state().guests.length + ')');

  var sess = lobby.start(makeSettings(3));
  check(sess !== null, 'S-9 start 非 null');
  check(lobby.state().status === 'playing', 'S-9 status=playing (実際=' + lobby.state().status + ')');

  g0.conn.close();
  pump();
  lobby.tick();
  pump();
  clk.v = clk.v + 33;
  check(lobby.state().guests.length === 2, 'S-9 切断直後はまだ guests 2件 (実際=' + lobby.state().guests.length + ')');

  check(lobby.returnToRoom() === true, 'S-9 returnToRoom true');
  check(lobby.state().status === 'open', 'S-9 returnToRoom 後 status=open');
  check(lobby.state().guests.length === 1, 'S-9 returnToRoom 後 guests 1件 (実際=' + lobby.state().guests.length + ')');

  var g2 = rawGuest(lobby.state().roomId, clk, 'g2');
  var g2Ok = false;
  var i = 0;
  while (i < 200 && !g2Ok) {
    pump();
    pump();
    clk.v = clk.v + 33;
    i = i + 1;
    var j = 0;
    while (j < g2.received.length) {
      if (g2.received[j].type === 'welcome') { g2Ok = true; break; }
      j = j + 1;
    }
  }
  check(g2Ok, 'S-9 新規ゲスト g2 join 成功 (welcome 受信) (steps=' + i + ')');
  check(lobby.state().guests.length === 2, 'S-9 g2 後 guests 2件 (実際=' + lobby.state().guests.length + ')');
  var names = lobby.state().guests.map(function (g) { return g.name; });
  check(JSON.stringify(names) === JSON.stringify(['g1', 'g2']), 'S-9 guests 名=[g1,g2] (実際=' + JSON.stringify(names) + ')');

  if (sess) { sess.destroy(); }
  lobby.destroy();
});

// ============================================================
// S-10 getHostName 未指定のとき、roster の先頭は 'ホスト'
// ============================================================
countGroup('S-10 getHostName 未指定で roster 先頭は ホスト', function () {
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRosters(lobby, [g0], clk, 200);
  var rs = rosterOf(g0);
  check(JSON.stringify(rs.map(function (m) { return m.names; })) === JSON.stringify([['ホスト', 'g0']]), 'S-10 roster 履歴 (実際=' + JSON.stringify(rs.map(function (m) { return m.names; })) + ')');
  assertRostersValid([g0], 'S-10');
  lobby.destroy();
});

// ============================================================
// 段階5-11d-3: netlobby ホスト → 開始予告 (requestStart / takeSession / startCountdown)
// 5 秒の開始予告つきの開始。1 試合目の start()（即時）は従来どおり。
// ============================================================

// startNotice の受信履歴を {sec: n} の配列にして返す
function startNoticesOf(guest) {
  return guest.received.filter(function (m) { return m.type === 'startNotice'; }).map(function (m) { return { sec: m.sec }; });
}

// 予告終了（status==='playing'）になるまで tick を回す（startAt 越えで launch される）。
function waitPlaying(clk, lobby, maxSteps) {
  var i = 0;
  while (lobby.state().status !== 'playing' && i < maxSteps) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    i = i + 1;
  }
  return i;
}

// ============================================================
// T-1 requestStart 成功
// ============================================================
countGroup('T-1 requestStart 成功', function () {
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'T-1 status=open');
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g0Joined = false;
  var w = 0;
  while (!g0Joined && w < 50) {
    pump();
    if (lobby.state().guests.length === 1) { g0Joined = true; }
    w = w + 1;
  }
  check(g0Joined, 'T-1 g0 join 処理');
  pump();

  var settings = makeSettings(2);
  var ret = lobby.requestStart(settings);
  check(ret === true, 'T-1 requestStart true');
  pump(); // startNotice 配送
  check(lobby.state().status === 'starting', 'T-1 status=starting (実際=' + lobby.state().status + ')');
  check(lobby.startCountdown() === 5, 'T-1 startCountdown()===5 (実際=' + lobby.startCountdown() + ')');
  check(JSON.stringify(startNoticesOf(g0)) === JSON.stringify([{ sec: 5 }]), 'T-1 g0 startNotice 履歴=[{sec:5}] (実際=' + JSON.stringify(g0.received.filter(function (m) { return m.type === 'startNotice'; })) + ')');
  check(lobby.takeSession() === null, 'T-1 takeSession()===null 予告中');
  // 受信した startNotice は validate.checkDown を通る（T グループ内 1 回。g0.received から実際に受信したメッセージを使用）
  var snRaw = g0.received.filter(function (m) { return m.type === 'startNotice'; });
  check(snRaw.length >= 1, 'T-1 g0 startNotice 受信あり (実際=' + JSON.stringify(snRaw) + ')');
  if (snRaw.length >= 1) {
    var m = snRaw[0];
    var bytes = JSON.stringify(m).length;
    check(LTS.validate.checkDown(m, bytes).ok, 'T-1 startNotice checkDown ok (実受信 sec=' + m.sec + ')');
  }
  // 予告中に別ゲストが参加できる（welcome を受信）
  var g1 = connectGuest(lobby.state().roomId, clk, 'g1');
  var g1Ok = false;
  var i = 0;
  while (i < 60 && !g1Ok) {   // 60 ステップ＝1980ms < 5000ms（予告中）
    pump();
    lobby.tick();
    if (g1.session) { g1.session.tick(); }
    pump();
    clk.v = clk.v + 33;
    i = i + 1;
    if (g1.results.length === 1 && g1.results[0].ok === true) { g1Ok = true; }
  }
  check(g1Ok, 'T-1 予告中 g1 welcome 受信 (steps=' + i + ')');
  lobby.destroy();
});

// ============================================================
// T-2 期限の境界（startAt 1ms 前 / ちょうど）
// ============================================================
countGroup('T-2 期限の境界', function () {
  var clk = { v: 0 };
  LTS.rng.setSource(mulberry32(1));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var w = 0;
  while (lobby.state().guests.length < 1 && w < 50) { pump(); w = w + 1; }
  pump();
  var settings = makeSettings(2);
  check(lobby.requestStart(settings) === true, 'T-2 requestStart true');
  pump();
  check(lobby.state().status === 'starting', 'T-2 status=starting');
  check(lobby.startCountdown() === 5, 'T-2 startCountdown()===5');
  check(lobby.takeSession() === null, 'T-2 takeSession()===null 予告中');
  // startAt の 1ms 前
  clk.v = 4999;
  pump(); lobby.tick(); pump();
  check(lobby.state().status === 'starting', 'T-2 1ms 前 status=starting');
  check(lobby.takeSession() === null, 'T-2 1ms 前 takeSession()===null');
  // startAt ちょうど
  clk.v = 5000;
  pump(); lobby.tick(); pump();
  check(lobby.state().status === 'playing', 'T-2 期限後 status=playing (実際=' + lobby.state().status + ')');
  check(lobby.roundsPlayed() === 1, 'T-2 roundsPlayed===1 (実際=' + lobby.roundsPlayed() + ')');
  var sess = lobby.takeSession();
  check(sess !== null, 'T-2 takeSession() 1 回目非 null');
  check(lobby.takeSession() === null, 'T-2 takeSession() 2 回目 null');
  // launch 後は新規接続が拒否される（lock の確認、R-2 と同様）
  var gNewConn = null;
  var gNewErr = null;
  LTS.peerlink.connect({
    hostId: lobby.state().roomId,
    Peer: FakePeer,
    onOpen: function (conn) { gNewConn = conn; },
    onError: function (e) { gNewErr = e; }
  });
  var wait = 0;
  while (gNewConn === null && gNewErr === null && wait < 50) { pump(); wait = wait + 1; }
  check(gNewConn === null, 'T-2 新規接続 onOpen 未呼出 (gNewConn===' + String(gNewConn === null) + ')');
  check(gNewErr !== null && gNewErr.type === 'connect-failed', 'T-2 新規接続 onError type=connect-failed (実際=' + JSON.stringify(gNewErr) + ')');
  if (sess) { sess.destroy(); }
  lobby.destroy();
});

// ============================================================
// T-3 条件エラー（no-guests / too-many-guests / not-open / closed）
// ============================================================
countGroup('T-3 条件エラー', function () {
  // (a) ゲスト 0 人 → no-guests
  {
    var clk = { v: 0 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var ret = lobby.requestStart(makeSettings(4));
    check(ret === false, 'T-3a requestStart false (ゲスト0人)');
    check(lobby.state().status === 'open', 'T-3a status は open のまま');
    check(lobby.state().error === 'no-guests', 'T-3a error=no-guests (実際=' + String(lobby.state().error) + ')');
    check(lobby.state().guests.length === 0, 'T-3a guests 0 のまま');
    check(lobby.takeSession() === null, 'T-3a takeSession()===null');
    lobby.destroy();
  }
  // (b) ゲスト 1 人で count=1 → too-many-guests
  {
    var clk = { v: 0 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    var w = 0;
    while (lobby.state().guests.length < 1 && w < 50) { pump(); w = w + 1; }
    pump();
    var ret = lobby.requestStart(makeSettings(1));
    check(ret === false, 'T-3b requestStart false (人数不足)');
    check(lobby.state().status === 'open', 'T-3b status は open のまま');
    check(lobby.state().error === 'too-many-guests', 'T-3b error=too-many-guests (実際=' + String(lobby.state().error) + ')');
    check(lobby.state().guests.length === 1, 'T-3b guests 1 のまま');
    check(lobby.takeSession() === null, 'T-3b takeSession()===null');
    check(startNoticesOf(g0).length === 0, 'T-3b startNotice 送信なし');
    lobby.destroy();
  }
  // (c) status!=='open' → not-open（opening 直後と playing 中）
  {
    // opening 直後
    var clk = { v: 0 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    var ret = lobby.requestStart(makeSettings(4));
    check(ret === false, 'T-3c-opening requestStart false');
    check(lobby.state().error === 'not-open', 'T-3c-opening error=not-open (実際=' + String(lobby.state().error) + ')');
    check(lobby.state().status === 'opening', 'T-3c-opening status は opening のまま');
    lobby.destroy();
    // playing 中
    var clk2 = { v: 0 };
    var lobby2 = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk2.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g0b = rawGuest(lobby2.state().roomId, clk2, 'g0');
    var w2 = 0;
    while (lobby2.state().guests.length < 1 && w2 < 50) { pump(); w2 = w2 + 1; }
    pump();
    LTS.rng.setSource(mulberry32(2));
    var sessB = lobby2.start(makeSettings(2));
    check(sessB !== null, 'T-3c-playing start 成功');
    check(lobby2.state().status === 'playing', 'T-3c-playing status=playing');
    var ret2 = lobby2.requestStart(makeSettings(4));
    check(ret2 === false, 'T-3c-playing requestStart false');
    check(lobby2.state().error === 'not-open', 'T-3c-playing error=not-open (実際=' + String(lobby2.state().error) + ')');
    check(lobby2.state().status === 'playing', 'T-3c-playing status は playing のまま');
    check(lobby2.state().guests.length === 1, 'T-3c-playing guests 不変');
    if (sessB) { sessB.destroy(); }
    lobby2.destroy();
  }
  // (d) destroy 後 → closed
  {
    var clk = { v: 0 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g0d = rawGuest(lobby.state().roomId, clk, 'g0');
    var wd = 0;
    while (lobby.state().guests.length < 1 && wd < 50) { pump(); wd = wd + 1; }
    pump();
    lobby.destroy();
    check(lobby.state().status === 'closed', 'T-3d 前提 status=closed');
    var ret = lobby.requestStart(makeSettings(4));
    check(ret === false, 'T-3d requestStart false (destroy 後)');
    check(lobby.state().error === 'closed', 'T-3d error=closed (実際=' + String(lobby.state().error) + ')');
    check(lobby.state().status === 'closed', 'T-3d status は closed のまま');
    check(lobby.state().guests.length === 1, 'T-3d guests 不変');
    check(lobby.takeSession() === null, 'T-3d takeSession()===null');
    lobby.tick();
    pump();
    check(lobby.takeSession() === null, 'T-3d tick 後 takeSession()===null');
    check(lobby.state().status === 'closed', 'T-3d tick 後 状態不変');
  }
});

// ============================================================
// T-4 予告中に参加したゲスト（g1 は 2.5 秒後参加 → startNotice {sec:3}）
// ============================================================
countGroup('T-4 予告中に参加したゲスト', function () {
  var clk = { v: 0 };
  LTS.rng.setSource(mulberry32(3));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var w = 0;
  while (lobby.state().guests.length < 1 && w < 50) { pump(); w = w + 1; }
  pump();
  var settings = makeSettings(3);
  check(lobby.requestStart(settings) === true, 'T-4 requestStart true');
  pump();
  check(JSON.stringify(startNoticesOf(g0)) === JSON.stringify([{ sec: 5 }]), 'T-4 g0 startNotice=[{sec:5}] (実際=' + JSON.stringify(startNoticesOf(g0)) + ')');
  // 2.5 秒後に g1 が参加
  clk.v = 2500;
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  var g1Joined = false;
  w = 0;
  while (!g1Joined && w < 50) {
    pump();
    lobby.tick();
    pump();
    if (lobby.state().guests.length >= 2) { g1Joined = true; }
    w = w + 1;
  }
  check(g1Joined, 'T-4 g1 join 処理');
  pump();
  check(JSON.stringify(startNoticesOf(g1)) === JSON.stringify([{ sec: 3 }]), 'T-4 g1 startNotice=[{sec:3}] (実際=' + JSON.stringify(startNoticesOf(g1)) + ')');
  check(g1.received.filter(function (m) { return m.type === 'roster'; }).length >= 1, 'T-4 g1 roster 受信');
  // g0 は追加の startNotice を受け取らない
  check(JSON.stringify(startNoticesOf(g0)) === JSON.stringify([{ sec: 5 }]), 'T-4 g0 startNotice 追加なし (実際=' + JSON.stringify(startNoticesOf(g0)) + ')');
  // 期限に到達して試合開始
  var steps = waitPlaying(clk, lobby, 1000);
  check(lobby.state().status === 'playing', 'T-4 期限後 status=playing (実際=' + lobby.state().status + ' steps=' + steps + ')');
  var sess = lobby.takeSession();
  check(sess !== null, 'T-4 takeSession() 非 null');
  var p2 = playersOf(sess)[2];
  check(p2 !== undefined && p2.name === 'g1' && p2.isHuman === true, 'T-4 players[2].name===g1 && isHuman===true (実際=' + JSON.stringify(p2) + ')');
  if (sess) { sess.destroy(); }
  lobby.destroy();
});

// ============================================================
// T-5 予告中に 1 人が抜け、1 人が残る
// ============================================================
countGroup('T-5 予告中に 1 人が抜け 1 人が残る', function () {
  var clk = { v: 0 };
  LTS.rng.setSource(mulberry32(4));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  var w = 0;
  while (lobby.state().guests.length < 2 && w < 50) { pump(); w = w + 1; }
  pump();
  var settings = makeSettings(3);
  check(lobby.requestStart(settings) === true, 'T-5 requestStart true');
  pump();
  // g0 が抜ける
  g0.conn.close();
  pump();
  lobby.tick();
  pump();
  check(lobby.state().guests.length === 1, 'T-5 g0 切断後 guests 1件 (実際=' + lobby.state().guests.length + ')');
  check(guestsOf(lobby).length === 1 && guestsOf(lobby)[0].name === 'g1', 'T-5 残りは g1');
  // 期限に到達：残った 1 人で試合開始
  var steps = waitPlaying(clk, lobby, 1000);
  check(lobby.state().status === 'playing', 'T-5 期限後 status=playing (実際=' + lobby.state().status + ' steps=' + steps + ')');
  var sess = lobby.takeSession();
  check(sess !== null, 'T-5 takeSession() 非 null');
  var p1 = playersOf(sess)[1];
  check(p1 !== undefined && p1.name === 'g1' && p1.isHuman === true, 'T-5 players[1].name===g1 && isHuman===true (実際=' + JSON.stringify(p1) + ')');
  if (sess) { sess.destroy(); }
  lobby.destroy();
});

// ============================================================
// T-6 予告中に全員が抜けた場合
// ============================================================
countGroup('T-6 予告中に全員が抜けた場合', function () {
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var w = 0;
  while (lobby.state().guests.length < 1 && w < 50) { pump(); w = w + 1; }
  pump();
  var settings = makeSettings(2);
  check(lobby.requestStart(settings) === true, 'T-6 requestStart true');
  pump();
  g0.conn.close();
  pump();
  lobby.tick();
  pump();
  check(lobby.state().guests.length === 0, 'T-6 guests 0 (実際=' + lobby.state().guests.length + ')');
  var roundsBefore = lobby.roundsPlayed();
  // 期限の tick
  clk.v = 5000;
  pump(); lobby.tick(); pump();
  check(lobby.state().status === 'open', 'T-6 期限後 status=open (実際=' + lobby.state().status + ')');
  check(lobby.state().error === 'no-guests', 'T-6 error=no-guests (実際=' + String(lobby.state().error) + ')');
  check(lobby.takeSession() === null, 'T-6 takeSession()===null');
  check(lobby.roundsPlayed() === roundsBefore, 'T-6 roundsPlayed 変わらず (実際=' + lobby.roundsPlayed() + ')');
  // その後、新しいゲストが参加でき、もう一度 requestStart できる
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  pump();
  var w2 = 0;
  while (lobby.state().guests.length < 1 && w2 < 50) { pump(); lobby.tick(); pump(); w2 = w2 + 1; }
  check(lobby.state().guests.length === 1, 'T-6 新規ゲスト参加後 guests 1');
  pump();
  check(lobby.requestStart(makeSettings(2)) === true, 'T-6 再 requestStart true');
  check(lobby.state().status === 'starting', 'T-6 再 requestStart 後 status=starting');
  lobby.destroy();
});

// ============================================================
// T-7 予告中の requestStart と start() は false/null（not-open）、2 回目の startNotice なし
// ============================================================
countGroup('T-7 予告中の requestStart と start()', function () {
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var w = 0;
  while (lobby.state().guests.length < 1 && w < 50) { pump(); w = w + 1; }
  pump();
  var settings = makeSettings(2);
  check(lobby.requestStart(settings) === true, 'T-7 1回目の requestStart true');
  pump();
  check(lobby.state().status === 'starting', 'T-7 status=starting');
  var snBefore = JSON.stringify(startNoticesOf(g0));
  check(snBefore === JSON.stringify([{ sec: 5 }]), 'T-7 1回目の startNotice=[{sec:5}]');
  // 2 回目の requestStart
  check(lobby.requestStart(settings) === false, 'T-7 2回目の requestStart false');
  check(lobby.state().error === 'not-open', 'T-7 error=not-open (実際=' + String(lobby.state().error) + ')');
  check(lobby.state().status === 'starting', 'T-7 status 起動中のまま');
  // start()
  var sess = lobby.start(settings);
  check(sess === null, 'T-7 start() null');
  check(lobby.state().error === 'not-open', 'T-7 start 後 error=not-open');
  // startNotice 追加なし
  var snAfter = JSON.stringify(startNoticesOf(g0));
  check(snAfter === snBefore, 'T-7 startNotice 2 回目送信なし (履歴一致)');
  lobby.destroy();
});

// ============================================================
// T-8 予告中の destroy（例外なし / その後 tick でも何も起きない）
// ============================================================
countGroup('T-8 予告中の destroy', function () {
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var w = 0;
  while (lobby.state().guests.length < 1 && w < 50) { pump(); w = w + 1; }
  pump();
  check(lobby.requestStart(makeSettings(2)) === true, 'T-8 requestStart true');
  pump();
  var ex = null;
  try { lobby.destroy(); } catch (e) { ex = e; }
  check(ex === null, 'T-8 destroy 例外なし');
  check(lobby.state().status === 'closed', 'T-8 destroy 後 status=closed');
  lobby.tick();
  pump();
  check(lobby.takeSession() === null, 'T-8 takeSession()===null');
  check(lobby.state().status === 'closed', 'T-8 tick 後 状態不変');
});

// ============================================================
// T-9 startCountdown の値（5 / 3 / 1 / null）
// ============================================================
countGroup('T-9 startCountdown の値', function () {
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var w = 0;
  while (lobby.state().guests.length < 1 && w < 50) { pump(); w = w + 1; }
  pump();
  check(lobby.startCountdown() === null, 'T-9 open 時 null');
  check(lobby.requestStart(makeSettings(2)) === true, 'T-9 requestStart true');
  pump();
  check(lobby.startCountdown() === 5, 'T-9 開始直後 5');
  clk.v = 2500;
  pump(); lobby.tick(); pump();
  check(lobby.startCountdown() === 3, 'T-9 2.5 秒後 3');
  clk.v = 4500;
  pump(); lobby.tick(); pump();
  check(lobby.startCountdown() === 1, 'T-9 4.5 秒後 1');
  clk.v = 5000;
  pump(); lobby.tick(); pump();
  check(lobby.state().status === 'playing', 'T-9 期限後 playing');
  check(lobby.startCountdown() === null, 'T-9 playing 時 null');
  var sess = lobby.takeSession();
  check(sess !== null, 'T-9 takeSession() 非 null');
  if (sess) { sess.destroy(); }
  lobby.destroy();
});

// ============================================================
// T-10 start() 直後は takeSession()===null / noticeSec 検証（不正値は 5 / 3 は 3）
// ============================================================
countGroup('T-10 start() 直後 / noticeSec 検証', function () {
  // (a) start() 直後は takeSession() === null
  {
    var clk = { v: 0 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    var w = 0;
    while (lobby.state().guests.length < 1 && w < 50) { pump(); w = w + 1; }
    pump();
    LTS.rng.setSource(mulberry32(5));
    var sess = lobby.start(makeSettings(2));
    check(sess !== null, 'T-10a start 非 null');
    check(lobby.state().status === 'playing', 'T-10a status=playing');
    check(lobby.takeSession() === null, 'T-10a takeSession()===null');
    sess.destroy();
    lobby.destroy();
  }
  // (b) noticeSec の不正値（0, 61, 1.5, NaN, '5'）は既定の 5
  [0, 61, 1.5, NaN, '5'].forEach(function (bad) {
    var clk = { v: 0 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      noticeSec: bad,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    var w = 0;
    while (lobby.state().guests.length < 1 && w < 50) { pump(); w = w + 1; }
    pump();
    check(lobby.requestStart(makeSettings(2)) === true, 'T-10b requestStart true (noticeSec=' + String(bad) + ')');
    pump();
    check(lobby.startCountdown() === 5, 'T-10b startCountdown()===5 (noticeSec=' + String(bad) + ')');
    check(JSON.stringify(startNoticesOf(g0)) === JSON.stringify([{ sec: 5 }]), 'T-10b startNotice sec===5 (noticeSec=' + String(bad) + ') (実際=' + JSON.stringify(startNoticesOf(g0)) + ')');
    lobby.destroy();
  });
  // (c) noticeSec=3
  {
    var clk = { v: 0 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      noticeSec: 3,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    var w = 0;
    while (lobby.state().guests.length < 1 && w < 50) { pump(); w = w + 1; }
    pump();
    check(lobby.requestStart(makeSettings(2)) === true, 'T-10c requestStart true');
    pump();
    check(lobby.startCountdown() === 3, 'T-10c startCountdown()===3');
    check(JSON.stringify(startNoticesOf(g0)) === JSON.stringify([{ sec: 3 }]), 'T-10c startNotice sec===3 (実際=' + JSON.stringify(startNoticesOf(g0)) + ')');
    lobby.destroy();
  }
});

// ============================================================
// T-11 2 試合目（returnToRoom → requestStart → roundsPlayed===2）
// ============================================================
countGroup('T-11 2 試合目', function () {
  var clk = { v: 0 };
  LTS.rng.setSource(mulberry32(6));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var w = 0;
  while (lobby.state().guests.length < 1 && w < 50) { pump(); w = w + 1; }
  pump();
  // 1 試合目
  check(lobby.requestStart(makeSettings(2)) === true, 'T-11 1回目 requestStart true');
  pump();
  var steps = waitPlaying(clk, lobby, 1000);
  check(lobby.state().status === 'playing', 'T-11 1回目 期限後 status=playing (実際=' + lobby.state().status + ' steps=' + steps + ')');
  check(lobby.roundsPlayed() === 1, 'T-11 1回目 roundsPlayed===1');
  var sess1 = lobby.takeSession();
  check(sess1 !== null, 'T-11 1回目 takeSession() 非 null');
  // returnToRoom
  check(lobby.returnToRoom() === true, 'T-11 returnToRoom true');
  check(lobby.state().status === 'open', 'T-11 returnToRoom 後 status=open');
  pump();
  // 2 試合目
  check(lobby.requestStart(makeSettings(2)) === true, 'T-11 2回目 requestStart true');
  pump();
  steps = waitPlaying(clk, lobby, 1000);
  check(lobby.state().status === 'playing', 'T-11 2回目 期限後 status=playing (実際=' + lobby.state().status + ' steps=' + steps + ')');
  check(lobby.roundsPlayed() === 2, 'T-11 2回目 roundsPlayed===2 (実際=' + lobby.roundsPlayed() + ')');
  var sess2 = lobby.takeSession();
  check(sess2 !== null, 'T-11 2回目 takeSession() 非 null');
  if (sess1) { sess1.destroy(); }
  if (sess2) { sess2.destroy(); }
  lobby.destroy();
});

// guest.received の {type:'startNotice',sec} を {sec} 配列に抽出する（null/undefined を参照しない）
function startNoticesOf(guest) {
  var out = [];
  var i = 0;
  while (i < guest.received.length) {
    var m = guest.received[i];
    if (m.type === 'startNotice') { out.push({ sec: m.sec }); }
    i = i + 1;
  }
  return out;
}

// ============================================================
// U-1 skipWhenAllIn 未指定は予告を出す（既存挙動と同一）
// ============================================================
countGroup('U-1 skipWhenAllIn 未指定は予告を出す', function () {
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'U-1 status=open (実際=' + lobby.state().status + ')');
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  var w = 0;
  while (lobby.state().guests.length < 2 && w < 50) { pump(); w = w + 1; }
  pump();
  check(lobby.state().guests.length === 2, 'U-1 guests 2件 (実際=' + lobby.state().guests.length + ')');
  check(lobby.requestStart(makeSettings(3)) === true, 'U-1 requestStart true');
  pump();
  check(lobby.state().status === 'starting', 'U-1 status=starting');
  check(lobby.startCountdown() === 5, 'U-1 startCountdown()===5');
  check(JSON.stringify(startNoticesOf(g0)) === JSON.stringify([{ sec: 5 }]), 'U-1 g0 startNotice=[{sec:5}]');
  check(JSON.stringify(startNoticesOf(g1)) === JSON.stringify([{ sec: 5 }]), 'U-1 g1 startNotice=[{sec:5}]');
  clk.v = 4999;
  pump(); lobby.tick(); pump();
  check(lobby.state().status === 'starting', 'U-1 4999ms 前 status=starting');
  clk.v = 5000;
  pump(); lobby.tick(); pump();
  check(lobby.state().status === 'playing', 'U-1 期限後 status=playing');
  check(!!lobby.takeSession(), 'U-1 takeSession 取得可');
  lobby.destroy();
});

// ============================================================
// U-2 skipWhenAllIn 2試合目（returnToRoom 後、両ゲスト inRoom 送信で即時開始）
// ============================================================
countGroup('U-2 skipWhenAllIn 2試合目即時開始', function () {
  LTS.rng.setSource(mulberry32(2));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  var w = 0;
  while (lobby.state().guests.length < 2 && w < 50) { pump(); w = w + 1; }
  pump();
  check(lobby.requestStart(makeSettings(3)) === true, 'U-2 1回目 requestStart true');
  pump();
  var steps = waitPlaying(clk, lobby, 2000);
  check(lobby.state().status === 'playing', 'U-2 1回目 status=playing (steps=' + steps + ')');
  check(lobby.roundsPlayed() === 1, 'U-2 1回目 roundsPlayed===1');
  var sess1 = lobby.takeSession();
  check(!!sess1, 'U-2 1回目 takeSession 取得可');
  check(lobby.returnToRoom() === true, 'U-2 returnToRoom true');
  check(lobby.state().status === 'open', 'U-2 returnToRoom 後 status=open');
  pump();
  g0.transport.send({ type: 'inRoom' });
  g1.transport.send({ type: 'inRoom' });
  pump(); lobby.tick(); pump();
  check(lobby.requestStart(makeSettings(3), { skipWhenAllIn: true }) === true, 'U-2 2回目 requestStart true');
  check(JSON.stringify(startNoticesOf(g0)) === JSON.stringify([{ sec: 5 }]), 'U-2 g0 2回目 startNotice なし');
  check(JSON.stringify(startNoticesOf(g1)) === JSON.stringify([{ sec: 5 }]), 'U-2 g1 2回目 startNotice なし');
  check(lobby.startCountdown() === null, 'U-2 startCountdown は即時開始 (null)');
  pump(); lobby.tick(); pump();
  check(lobby.state().status === 'playing', 'U-2 次 tick で status=playing');
  check(lobby.roundsPlayed() === 2, 'U-2 roundsPlayed===2');
  var sess2 = lobby.takeSession();
  check(!!sess2, 'U-2 2回目 takeSession 取得可');
  if (sess1) { sess1.destroy(); }
  if (sess2) { sess2.destroy(); }
  lobby.destroy();
});

// ============================================================
// U-3 skipWhenAllIn 全員不在は通常予告（launch 後に returnToRoom し inRoom 未送信のゲストあり）
// ============================================================
countGroup('U-3 skipWhenAllIn 全員inRoomでなければ通常予告', function () {
  LTS.rng.setSource(mulberry32(3));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  var w = 0;
  while (lobby.state().guests.length < 2 && w < 50) { pump(); w = w + 1; }
  pump();
  check(lobby.requestStart(makeSettings(3)) === true, 'U-3 1回目 requestStart true');
  pump();
  waitPlaying(clk, lobby, 2000);
  check(lobby.state().status === 'playing', 'U-3 1回目 status=playing');
  var sess1 = lobby.takeSession();
  check(!!sess1, 'U-3 1回目 takeSession 取得可');
  check(lobby.returnToRoom() === true, 'U-3 returnToRoom true');
  check(lobby.state().status === 'open', 'U-3 returnToRoom 後 status=open');
  pump();
  g0.transport.send({ type: 'inRoom' });
  pump(); lobby.tick(); pump();
  var t0 = clk.v;
  check(lobby.requestStart(makeSettings(3), { skipWhenAllIn: true }) === true, 'U-3 requestStart true');
  pump();
  check(lobby.state().status === 'starting', 'U-3 status=starting');
  check(lobby.startCountdown() === 5, 'U-3 startCountdown()===5');
  check(JSON.stringify(startNoticesOf(g0)) === JSON.stringify([{ sec: 5 }, { sec: 5 }]), 'U-3 g0 startNotice=[{sec:5},{sec:5}]');
  check(JSON.stringify(startNoticesOf(g1)) === JSON.stringify([{ sec: 5 }, { sec: 5 }]), 'U-3 g1 startNotice=[{sec:5},{sec:5}]');
  clk.v = t0 + 4999;
  pump(); lobby.tick(); pump();
  check(lobby.state().status === 'starting', 'U-3 期限前 status=starting');
  clk.v = t0 + 5000;
  pump(); lobby.tick(); pump();
  check(lobby.state().status === 'playing', 'U-3 期限後 status=playing');
  var sess2 = lobby.takeSession();
  check(!!sess2, 'U-3 takeSession 取得可');
  if (sess1) { sess1.destroy(); }
  if (sess2) { sess2.destroy(); }
  lobby.destroy();
});

// ============================================================
// U-4 skipWhenAllIn 予告中に残りの 1 人が inRoom を送ると打ち切り（時計未進行）
// ============================================================
countGroup('U-4 skipWhenAllIn 予告中 inRoom で打ち切り', function () {
  LTS.rng.setSource(mulberry32(4));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  var w = 0;
  while (lobby.state().guests.length < 2 && w < 50) { pump(); w = w + 1; }
  pump();
  check(lobby.requestStart(makeSettings(3)) === true, 'U-4 1回目 requestStart true');
  pump();
  waitPlaying(clk, lobby, 2000);
  check(lobby.state().status === 'playing', 'U-4 1回目 status=playing');
  var sess1 = lobby.takeSession();
  check(!!sess1, 'U-4 1回目 takeSession 取得可');
  check(lobby.returnToRoom() === true, 'U-4 returnToRoom true');
  pump();
  g0.transport.send({ type: 'inRoom' });
  pump(); lobby.tick(); pump();
  var t0 = clk.v;
  check(lobby.requestStart(makeSettings(3), { skipWhenAllIn: true }) === true, 'U-4 requestStart true');
  pump();
  check(lobby.state().status === 'starting', 'U-4 status=starting');
  check(lobby.startCountdown() === 5, 'U-4 startCountdown()===5');
  check(JSON.stringify(startNoticesOf(g0)) === JSON.stringify([{ sec: 5 }, { sec: 5 }]), 'U-4 g0 1通目=[{sec:5},{sec:5}]');
  check(JSON.stringify(startNoticesOf(g1)) === JSON.stringify([{ sec: 5 }, { sec: 5 }]), 'U-4 g1 1通目=[{sec:5},{sec:5}]');
  g1.transport.send({ type: 'inRoom' });
  pump();
  // markInRoom 内の maybeCutNotice で即時開始フラグが立つ（tick より前に startCountdown は null 扱い）
  check(typeof lobby.startCountdown() !== 'number', 'U-4 inRoom 受信後 startCountdown は即時開始');
  lobby.tick();
  pump();
  check(lobby.state().status === 'playing', 'U-4 次 tick で status=playing');
  var sess2 = lobby.takeSession();
  check(!!sess2, 'U-4 takeSession 取得可');
  check(typeof lobby.startCountdown() !== 'number', 'U-4 startCountdown は即時開始');
  check(JSON.stringify(startNoticesOf(g0)) === JSON.stringify([{ sec: 5 }, { sec: 5 }]), 'U-4 g0 追加 startNotice なし');
  check(JSON.stringify(startNoticesOf(g1)) === JSON.stringify([{ sec: 5 }, { sec: 5 }]), 'U-4 g1 追加 startNotice なし');
  if (sess1) { sess1.destroy(); }
  if (sess2) { sess2.destroy(); }
  lobby.destroy();
});

// ============================================================
// U-5 skipWhenAllIn 試合中に inRoom を送り returnToRoom 後もフラグ保持（即時開始）
// ============================================================
countGroup('U-5 skipWhenAllIn 試合中フラグ保持', function () {
  LTS.rng.setSource(mulberry32(6));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  var w = 0;
  while (lobby.state().guests.length < 2 && w < 50) { pump(); w = w + 1; }
  pump();
  check(lobby.requestStart(makeSettings(3)) === true, 'U-5 1回目 requestStart true');
  pump();
  waitPlaying(clk, lobby, 2000);
  check(lobby.state().status === 'playing', 'U-5 1回目 status=playing');
  var sess1 = lobby.takeSession();
  check(!!sess1, 'U-5 1回目 takeSession 取得可');
  g0.transport.send({ type: 'inRoom' });
  g1.transport.send({ type: 'inRoom' });
  pump(); lobby.tick(); pump();
  check(lobby.returnToRoom() === true, 'U-5 returnToRoom true');
  check(lobby.state().status === 'open', 'U-5 returnToRoom 後 status=open');
  pump();
  var n0 = JSON.stringify(startNoticesOf(g0));
  var n1 = JSON.stringify(startNoticesOf(g1));
  check(lobby.requestStart(makeSettings(3), { skipWhenAllIn: true }) === true, 'U-5 2回目 requestStart true');
  check(JSON.stringify(startNoticesOf(g0)) === n0, 'U-5 g0 2回目 startNotice なし');
  check(JSON.stringify(startNoticesOf(g1)) === n1, 'U-5 g1 2回目 startNotice なし');
  check(typeof lobby.startCountdown() !== 'number', 'U-5 startCountdown は即時開始');
  pump(); lobby.tick(); pump();
  check(lobby.state().status === 'playing', 'U-5 次 tick で status=playing');
  check(lobby.roundsPlayed() === 2, 'U-5 roundsPlayed===2');
  var sess2 = lobby.takeSession();
  check(!!sess2, 'U-5 2回目 takeSession 取得可');
  if (sess1) { sess1.destroy(); }
  if (sess2) { sess2.destroy(); }
  lobby.destroy();
});

// ============================================================
// U-6 skipWhenAllIn launch で全員のフラグが戻る（2試合目 launch → returnToRoom → inRoom 未送信で予告）
// ============================================================
countGroup('U-6 skipWhenAllIn launch でフラグクリア', function () {
  LTS.rng.setSource(mulberry32(7));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  var w = 0;
  while (lobby.state().guests.length < 2 && w < 50) { pump(); w = w + 1; }
  pump();
  check(lobby.requestStart(makeSettings(3)) === true, 'U-6 1回目 requestStart true');
  pump();
  waitPlaying(clk, lobby, 2000);
  check(lobby.state().status === 'playing', 'U-6 1回目 status=playing');
  var sess1 = lobby.takeSession();
  check(!!sess1, 'U-6 1回目 takeSession 取得可');
  check(lobby.returnToRoom() === true, 'U-6 returnToRoom 1回目 true');
  pump();
  g0.transport.send({ type: 'inRoom' });
  g1.transport.send({ type: 'inRoom' });
  pump(); lobby.tick(); pump();
  check(lobby.requestStart(makeSettings(3), { skipWhenAllIn: true }) === true, 'U-6 2回目 requestStart true');
  pump(); lobby.tick(); pump();
  check(lobby.state().status === 'playing', 'U-6 2回目 status=playing');
  var sess2 = lobby.takeSession();
  check(!!sess2, 'U-6 2回目 takeSession 取得可');
  check(lobby.returnToRoom() === true, 'U-6 returnToRoom 2回目 true');
  check(lobby.state().status === 'open', 'U-6 returnToRoom 後 status=open');
  pump();
  var t0 = clk.v;
  check(lobby.requestStart(makeSettings(3), { skipWhenAllIn: true }) === true, 'U-6 3回目 requestStart true');
  pump();
  check(lobby.state().status === 'starting', 'U-6 3回目 status=starting');
  check(lobby.startCountdown() === 5, 'U-6 3回目 startCountdown()===5');
  check(JSON.stringify(startNoticesOf(g0)) === JSON.stringify([{ sec: 5 }, { sec: 5 }]), 'U-6 g0 3回目 startNotice=[{sec:5},{sec:5}]');
  pump(); lobby.tick(); pump();
  check(lobby.state().status === 'starting', 'U-6 3回目 1 tick 後も status=starting');
  clk.v = t0 + 5000;
  pump(); lobby.tick(); pump();
  check(lobby.state().status === 'playing', 'U-6 3回目 期限後 status=playing');
  var sess3 = lobby.takeSession();
  check(!!sess3, 'U-6 3回目 takeSession 取得可');
  if (sess1) { sess1.destroy(); }
  if (sess2) { sess2.destroy(); }
  if (sess3) { sess3.destroy(); }
  lobby.destroy();
});

// ============================================================
// U-7 skipWhenAllIn 予告中に参加したゲストは控室にいる扱い（3 人目の inRoom は送らない）
// ============================================================
countGroup('U-7 skipWhenAllIn 予告中参加ゲストは控室扱い', function () {
  LTS.rng.setSource(mulberry32(5));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  var w = 0;
  while (lobby.state().guests.length < 2 && w < 50) { pump(); w = w + 1; }
  pump();
  check(lobby.requestStart(makeSettings(4)) === true, 'U-7 1回目 requestStart true');
  pump();
  waitPlaying(clk, lobby, 2000);
  check(lobby.state().status === 'playing', 'U-7 1回目 status=playing');
  var sess1 = lobby.takeSession();
  check(!!sess1, 'U-7 1回目 takeSession 取得可');
  check(lobby.returnToRoom() === true, 'U-7 returnToRoom true');
  pump();
  g0.transport.send({ type: 'inRoom' });
  pump(); lobby.tick(); pump();
  var t0 = clk.v;
  check(lobby.requestStart(makeSettings(4), { skipWhenAllIn: true }) === true, 'U-7 requestStart true');
  pump();
  check(lobby.state().status === 'starting', 'U-7 status=starting');
  check(lobby.startCountdown() === 5, 'U-7 startCountdown()===5');
  var g2 = rawGuest(lobby.state().roomId, clk, 'g2');
  w = 0;
  while (lobby.state().guests.length < 3 && w < 50) { pump(); lobby.tick(); pump(); w = w + 1; }
  pump();
  check(lobby.state().guests.length === 3, 'U-7 3人目参加後 guests 3件 (実際=' + lobby.state().guests.length + ')');
  g1.transport.send({ type: 'inRoom' });
  pump(); lobby.tick(); pump();
  check(lobby.state().status === 'playing', 'U-7 次 tick で status=playing');
  var sess2 = lobby.takeSession();
  check(!!sess2, 'U-7 takeSession 取得可');
  var players = playersOf(sess2);
  check(players.length === 4 && players[3].name === 'g2' && players[3].isHuman === true, 'U-7 セッションに3人目 g2 が含まれる (isHuman=true)');
  if (sess1) { sess1.destroy(); }
  if (sess2) { sess2.destroy(); }
  lobby.destroy();
});

// ============================================================
// U-8 skipWhenAllIn 離脱による打ち切り（時計未進行、次の tick で launch）
// ============================================================
countGroup('U-8 skipWhenAllIn 離脱で打ち切り', function () {
  LTS.rng.setSource(mulberry32(8));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  var w = 0;
  while (lobby.state().guests.length < 2 && w < 50) { pump(); w = w + 1; }
  pump();
  check(lobby.requestStart(makeSettings(3)) === true, 'U-8 1回目 requestStart true');
  pump();
  waitPlaying(clk, lobby, 2000);
  check(lobby.state().status === 'playing', 'U-8 1回目 status=playing');
  var sess1 = lobby.takeSession();
  check(!!sess1, 'U-8 1回目 takeSession 取得可');
  check(lobby.returnToRoom() === true, 'U-8 returnToRoom true');
  pump();
  g0.transport.send({ type: 'inRoom' });
  pump(); lobby.tick(); pump();
  var t0 = clk.v;
  check(lobby.requestStart(makeSettings(3), { skipWhenAllIn: true }) === true, 'U-8 requestStart true');
  pump();
  check(lobby.state().status === 'starting', 'U-8 status=starting');
  check(lobby.startCountdown() === 5, 'U-8 startCountdown()===5');
  g1.conn.close();
  pump(); lobby.tick(); pump();
  check(lobby.state().status === 'playing', 'U-8 切断後 次 tick で status=playing');
  var sess2 = lobby.takeSession();
  check(!!sess2, 'U-8 takeSession 取得可');
  check(typeof lobby.startCountdown() !== 'number', 'U-8 startCountdown は即時開始');
  if (sess1) { sess1.destroy(); }
  if (sess2) { sess2.destroy(); }
  lobby.destroy();
});

// ============================================================
// U-9 skipWhenAllIn 無視される inRoom（hello 前・未知 peerId・拒否接続）
// ============================================================
countGroup('U-9 skipWhenAllIn 無視される inRoom', function () {
  LTS.rng.setSource(mulberry32(9));
  var clk = { v: 0 };
  var changeCount = 0;
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () { changeCount = changeCount + 1; }
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'U-9 status=open');
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  var w = 0;
  while (lobby.state().guests.length < 2 && w < 50) { pump(); w = w + 1; }
  pump();
  check(lobby.requestStart(makeSettings(3)) === true, 'U-9 1回目 requestStart true');
  pump();
  waitPlaying(clk, lobby, 2000);
  check(lobby.state().status === 'playing', 'U-9 1回目 status=playing');
  var sess1 = lobby.takeSession();
  check(!!sess1, 'U-9 1回目 takeSession 取得可');
  check(lobby.returnToRoom() === true, 'U-9 returnToRoom true');
  pump();
  var changeBefore = changeCount;
  // (a) hello 前の接続（hello 未送信）から inRoom
  var hConn = null;
  LTS.peerlink.connect({
    hostId: lobby.state().roomId,
    Peer: FakePeer,
    onOpen: function (c) { hConn = c; },
    onError: function () {}
  });
  w = 0;
  while (hConn === null && w < 50) { pump(); w = w + 1; }
  var hTransport = null;
  if (hConn !== null) {
    hTransport = LTS.peertransport.createClientTransport({ conn: hConn });
    hTransport.onMessage(function () {});
  }
  pump(); lobby.tick(); pump();
  if (hTransport !== null) { hTransport.send({ type: 'inRoom' }); }
  pump();
  // (b) 拒否された接続（バージョン不一致）から inRoom
  var gBad = rawGuest(lobby.state().roomId, clk, 'bad', '9.9.9');
  pump(); pump(); pump();
  gBad.transport.send({ type: 'inRoom' });
  pump();
  check(changeCount === changeBefore, 'U-9 外部 inRoom で onChange 呼び出しなし (前=' + changeBefore + ' 後=' + changeCount + ')');
  check(lobby.state().guests.length === 2, 'U-9 guests は 2 件のまま (実際=' + lobby.state().guests.length + ')');
  var t0 = clk.v;
  check(lobby.requestStart(makeSettings(3), { skipWhenAllIn: true }) === true, 'U-9 requestStart true');
  pump();
  check(lobby.state().status === 'starting', 'U-9 status=starting');
  check(lobby.startCountdown() === 5, 'U-9 startCountdown()===5');

  // 有効なゲストの inRoom が効くことの正の対照（外部 inRoom は無視されることの反対側）
  g0.transport.send({ type: 'inRoom' }); pump(); lobby.tick(); pump();
  check(lobby.startCountdown() === 5, 'U-9 g0 だけ inRoom ではまだ予告中 startCountdown()===5');

  g1.transport.send({ type: 'inRoom' }); pump();
  check(typeof lobby.startCountdown() !== 'number', 'U-9 g0,g1 全員 inRoom で即時開始扱い');

  lobby.tick(); pump();
  check(lobby.state().status === 'playing', 'U-9 全員 inRoom 後の tick で status=playing (実際=' + lobby.state().status + ')');

  // playing になったら takeSession して destroy（U-4 の後始末の形に合わせる）
  var sess2 = lobby.takeSession();
  if (sess2) { sess2.destroy(); }

  if (sess1) { sess1.destroy(); }
  lobby.destroy();
});

// ============================================================
// U-10 skipWhenAllIn 状態が変わらない inRoom（open 間・2回目以降で onChange 不発）
// ============================================================
countGroup('U-10 skipWhenAllIn 状態が変わらない inRoom', function () {
  var clk = { v: 0 };
  var changeCount = 0;
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () { changeCount = changeCount + 1; }
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var w = 0;
  while (lobby.state().guests.length < 1 && w < 50) { pump(); w = w + 1; }
  pump();
  check(lobby.state().guests.length === 1, 'U-10 g0 参加後 guests 1件');
  var changeBefore = changeCount;
  var refBefore = lobby.state();
  g0.transport.send({ type: 'inRoom' });
  pump();
  check(changeCount === changeBefore, 'U-10 open 時 1 回目 inRoom で onChange 呼び出しなし (回数=' + changeCount + ')');
  check(lobby.state() === refBefore, 'U-10 1 回目 inRoom 後 state() 参照不変');
  g0.transport.send({ type: 'inRoom' });
  pump();
  check(changeCount === changeBefore, 'U-10 open 時 2 回目 inRoom で onChange 呼び出しなし (回数=' + changeCount + ')');
  check(lobby.state() === refBefore, 'U-10 2 回目 inRoom 後 state() 参照不変');
  lobby.destroy();
});

// ============================================================
// U-11 skipWhenAllIn destroy 後に届く inRoom は無視（例外なし）
// ============================================================
countGroup('U-11 skipWhenAllIn destroy 後 inRoom 無視', function () {
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var w = 0;
  while (lobby.state().guests.length < 1 && w < 50) { pump(); w = w + 1; }
  pump();
  check(lobby.state().guests.length === 1, 'U-11 g0 参加後 guests 1件');
  lobby.destroy();
  var ex = null;
  try {
    g0.transport.send({ type: 'inRoom' });
  } catch (e) {
    ex = e;
  }
  check(!ex, 'U-11 destroy 後 inRoom 例外なし');
  pump();
  lobby.destroy();
});

// ============================================================
// 段階5-12g-1: ホスト → ゲスト 定期 keepAlive（heartbeat）
// 時計は偽の now()（clk.v）、乱数は固定。rawGuest でゲストを接続し受信メッセージを記録する。
// ============================================================

// 受信した keepAlive を {seq: n} の配列にして返す（履歴のコピー。参照を返さない）
function keepAlivesOf(guest) {
  return guest.received.filter(function (m) { return m.type === 'keepAlive'; }).map(function (m) { return { seq: m.seq }; });
}

// 全ゲストが join 完了するまで pump+lobby.tick を回す（clk.v は進めない）
function waitJoinAll(lobby, guestCount, maxSteps) {
  var steps = 0;
  while (steps < maxSteps && lobby.state().guests.length < guestCount) {
    pump();
    lobby.tick();
    pump();
    steps = steps + 1;
  }
  return steps;
}

// ----- V-1: 1 秒間隔と seq -----
countGroup('V-1 keepAlive 間隔と seq', function () {
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0.09; },   // 'LTS-DDDD'（既存の LTS-AAAA 等と衝突させない）
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'V-1 status=open (実際=' + lobby.state().status + ')');
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  check(waitJoinAll(lobby, 1, 200) < 200, 'V-1 ゲスト join 完了');
  check(lobby.state().guests.length === 1, 'V-1 guests 1件');

  // 1 回目の heartbeat → keepAlive seq=1 が 1 通届く
  lobby.heartbeat();
  pump();
  check(keepAlivesOf(g0).length === 1, 'V-1 1 回目 keepAlive 1通 (実際=' + keepAlivesOf(g0).length + ')');
  if (keepAlivesOf(g0).length !== 1) { lobby.destroy(); return; }
  check(keepAlivesOf(g0)[0].seq === 1, 'V-1 1 回目 seq===1 (実際=' + String(keepAlivesOf(g0)[0].seq) + ')');

  // 時計を進めずに再度呼んでも送られない
  lobby.heartbeat();
  pump();
  check(keepAlivesOf(g0).length === 1, 'V-1 時計未進捗で追加送信なし');

  // 999ms 進めても送られない
  clk.v = clk.v + 999;
  lobby.heartbeat();
  pump();
  check(keepAlivesOf(g0).length === 1, 'V-1 999ms 進めても追加送信なし');

  // 1000ms 進めて seq=2 が届く
  clk.v = clk.v + 1000;
  lobby.heartbeat();
  pump();
  check(keepAlivesOf(g0).length === 2, 'V-1 1000ms 進めて 2 通目 (実際=' + keepAlivesOf(g0).length + ')');
  check(keepAlivesOf(g0)[1].seq === 2, 'V-1 2 通目 seq===2 (実際=' + String(keepAlivesOf(g0)[1].seq) + ')');

  clk.v = clk.v + 999;
  lobby.heartbeat();
  pump();
  check(keepAlivesOf(g0).length === 2, 'V-1 2通目から999ms 進めても追加送信なし');

  clk.v = clk.v + 1;
  lobby.heartbeat();
  pump();
  if (keepAlivesOf(g0).length !== 3) {
    check(false, 'V-1 ちょうど1000msで3通目 (実際=' + keepAlivesOf(g0).length + ')');
    lobby.destroy();
    return;
  }
  check(keepAlivesOf(g0).length === 3, 'V-1 ちょうど1000msで3通目 (実際=' + keepAlivesOf(g0).length + ')');
  check(keepAlivesOf(g0)[2].seq === 3, 'V-1 3通目 seq===3');

  clk.v = clk.v + 1001;
  lobby.heartbeat();
  pump();
  if (keepAlivesOf(g0).length !== 4) {
    check(false, 'V-1 1001ms後で4通目 (実際=' + keepAlivesOf(g0).length + ')');
    lobby.destroy();
    return;
  }
  check(keepAlivesOf(g0).length === 4, 'V-1 1001ms後で4通目 (実際=' + keepAlivesOf(g0).length + ')');
  check(keepAlivesOf(g0)[3].seq === 4, 'V-1 4通目 seq===4');

  lobby.destroy();
});

// ----- V-2: 対象外の状態（opening / destroy 後 / failed）では何も送らず例外もしない -----
countGroup('V-2 対象外の状態では送信しない', function () {
  // (a) opening: 作成直後（pump 前）は status='opening'、peerT=null
  LTS.rng.setSource(mulberry32(2));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0.24; },   // 'LTS-HHHH'
    Peer: FakePeer,
    onChange: function () {}
  });
  check(lobby.state().status === 'opening', 'V-2a 作成直後 status=opening (実際=' + lobby.state().status + ')');
  var ex = null;
  try { lobby.heartbeat(); } catch (e) { ex = e; }
  check(!ex, 'V-2a opening で heartbeat 例外なし');
  check(lobby.state().status === 'opening', 'V-2a opening 後も status 変更なし');
  lobby.destroy();

  // (b) destroy 後
  var clk2 = { v: 0 };
  var lobby2 = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk2.v; },
    random: function () { return 0.31; },   // 'LTS-KKKK'
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby2.state().status === 'open', 'V-2b status=open (実際=' + lobby2.state().status + ')');
  lobby2.destroy();
  check(lobby2.state().status === 'closed', 'V-2b destroy 後 status=closed (実際=' + lobby2.state().status + ')');
  ex = null;
  try { lobby2.heartbeat(); } catch (e) { ex = e; }
  check(!ex, 'V-2b destroy 後 heartbeat 例外なし');

  // (c) failed 後（シグナリング切断：signalingDown 下で 8 回失敗。ゲスト接続済みでも送信しない）
  var clk3 = { v: 250000 };  // 5-12d-2: 時計は非ゼロ始点
  fakepeer.net.signalingDown = true;
  var lobby3 = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk3.v; },
    random: function () { return 0.35; },   // 'LTS-LLLL'
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby3.state().status === 'open', 'V-2c 開設後 status=open (実際=' + lobby3.state().status + ')');
  var g3 = rawGuest(lobby3.state().roomId, clk3, 'g3');
  check(waitJoinAll(lobby3, 1, 200) < 200, 'V-2c ゲスト join 完了');
  check(lobby3.state().guests.length === 1, 'V-2c guests 1件');
  failSignaling8(lobby3, clk3);  // signalingDown 下で 8 回失敗させて failed にする
  check(lobby3.state().status === 'failed', 'V-2c 切断後 status=failed (実際=' + lobby3.state().status + ')');
  check(lobby3.state().error === 'signaling-disconnected', 'V-2c error=signaling-disconnected');
  lobby3.heartbeat();
  pump();
  check(keepAlivesOf(g3).length === 0, 'V-2c failed 後 keepAlive 送信なし (実際=' + keepAlivesOf(g3).length + ')');
  var ex = null;
  try { lobby3.heartbeat(); } catch (e) { ex = e; }
  check(!ex, 'V-2c failed 後 heartbeat 例外なし');
  fakepeer.net.signalingDown = false;
  lobby3.destroy();
});

// ----- V-3: starting / playing でも送信し seq は増え続ける -----
countGroup('V-3 starting / playing でも送信し seq は増える', function () {
  LTS.rng.setSource(mulberry32(3));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0.39; },   // 'LTS-MMMM'
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  check(waitJoinAll(lobby, 1, 200) < 200, 'V-3 ゲスト join 完了');
  check(lobby.state().guests.length === 1, 'V-3 guests 1件');

  // requestStart → status='starting'
  check(lobby.requestStart(makeSettings(3)) === true, 'V-3 requestStart true');
  check(lobby.state().status === 'starting', 'V-3 status=starting (実際=' + lobby.state().status + ')');

  // starting 中：1000ms 進めて heartbeat → seq=1、さらに 1000ms → seq=2
  clk.v = clk.v + 1000;
  lobby.heartbeat();
  pump();
  check(keepAlivesOf(g0).length === 1, 'V-3 starting 1 通目 (実際=' + keepAlivesOf(g0).length + ')');
  if (keepAlivesOf(g0).length !== 1) { lobby.destroy(); return; }
  check(keepAlivesOf(g0)[0].seq === 1, 'V-3 starting seq===1 (実際=' + String(keepAlivesOf(g0)[0].seq) + ')');
  clk.v = clk.v + 1000;
  lobby.heartbeat();
  pump();
  check(keepAlivesOf(g0).length === 2, 'V-3 starting 2 通目 (実際=' + keepAlivesOf(g0).length + ')');
  if (keepAlivesOf(g0).length !== 2) { lobby.destroy(); return; }
  check(keepAlivesOf(g0)[1].seq === 2, 'V-3 starting seq===2 (実際=' + String(keepAlivesOf(g0)[1].seq) + ')');

  // 予告期限到達で status='playing'（tick 内で launch、heartbeat は tick から呼ばれない）
  waitPlaying(clk, lobby, 2000);
  check(lobby.state().status === 'playing', 'V-3 status=playing (実際=' + lobby.state().status + ')');
  var sess = lobby.takeSession();
  check(!!sess, 'V-3 takeSession 取得可');

  // playing 中：1000ms 進めて heartbeat → seq=3、さらに 1000ms → seq=4
  clk.v = clk.v + 1000;
  lobby.heartbeat();
  pump();
  check(keepAlivesOf(g0).length === 3, 'V-3 playing 3 通目 (実際=' + keepAlivesOf(g0).length + ')');
  if (keepAlivesOf(g0).length !== 3) { if (sess) { sess.destroy(); } lobby.destroy(); return; }
  check(keepAlivesOf(g0)[2].seq === 3, 'V-3 playing seq===3 (実際=' + String(keepAlivesOf(g0)[2].seq) + ')');
  clk.v = clk.v + 1000;
  lobby.heartbeat();
  pump();
  check(keepAlivesOf(g0).length === 4, 'V-3 playing 4 通目 (実際=' + keepAlivesOf(g0).length + ')');
  if (keepAlivesOf(g0).length !== 4) { if (sess) { sess.destroy(); } lobby.destroy(); return; }
  check(keepAlivesOf(g0)[3].seq === 4, 'V-3 playing seq===4 (実際=' + String(keepAlivesOf(g0)[3].seq) + ')');

  if (sess) { sess.destroy(); }
  lobby.destroy();
});

// ----- V-4: 2 ゲストに同じ seq / 1 人切断でももう 1 人に届く -----
countGroup('V-4 2 ゲストに同じ seq / 1 人切断でももう 1 人に届く', function () {
  LTS.rng.setSource(mulberry32(4));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0.43; },   // 'LTS-NNNN'
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  check(waitJoinAll(lobby, 2, 200) < 200, 'V-4 2 ゲスト join 完了');
  check(lobby.state().guests.length === 2, 'V-4 guests 2件 (実際=' + lobby.state().guests.length + ')');

  lobby.heartbeat();
  pump();
  check(keepAlivesOf(g0).length === 1, 'V-4 g0 1 通目 (実際=' + keepAlivesOf(g0).length + ')');
  check(keepAlivesOf(g1).length === 1, 'V-4 g1 1 通目 (実際=' + keepAlivesOf(g1).length + ')');
  if (keepAlivesOf(g0).length !== 1 || keepAlivesOf(g1).length !== 1) { lobby.destroy(); return; }
  check(keepAlivesOf(g0)[0].seq === keepAlivesOf(g1)[0].seq, 'V-4 同じ seq (g0=' + String(keepAlivesOf(g0)[0].seq) + ' g1=' + String(keepAlivesOf(g1)[0].seq) + ')');

  // g1 を切断し、guests から外れるまで処理
  g1.conn.close();
  pump();
  lobby.tick();
  pump();
  check(lobby.state().guests.length === 1, 'V-4 g1 切断後 guests 1件 (実際=' + lobby.state().guests.length + ')');
  check(lobby.state().guests[0].name === 'g0', 'V-4 残るゲストは g0 (実際=' + String(lobby.state().guests[0].name) + ')');

  // 1000ms 進めて heartbeat → g0 に届く、例外なし、g1 には新規追加なし
  var g1Before = keepAlivesOf(g1).length;
  clk.v = clk.v + 1000;
  var ex = null;
  try { lobby.heartbeat(); } catch (e) { ex = e; }
  pump();
  check(!ex, 'V-4 切断後 heartbeat 例外なし');
  check(keepAlivesOf(g0).length === 2, 'V-4 g0 に 2 通目 (実際=' + keepAlivesOf(g0).length + ')');
  if (keepAlivesOf(g0).length !== 2) { lobby.destroy(); return; }
  check(keepAlivesOf(g0)[1].seq === 2, 'V-4 g0 2 通目 seq===2 (実際=' + String(keepAlivesOf(g0)[1].seq) + ')');
  check(keepAlivesOf(g1).length === g1Before, 'V-4 g1 に新規追加なし (前=' + g1Before + ' 後=' + keepAlivesOf(g1).length + ')');

  lobby.destroy();
});

// ----- V-4b: 1人の送信が例外でも他のゲストへ keepAlive が届く -----
countGroup('V-4b 1人の送信が例外でも他のゲストへ keepAlive が届く', function () {
  LTS.rng.setSource(mulberry32(41));
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0.55; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'V-4b status=open (実際=' + lobby.state().status + ')');

  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  check(waitJoinAll(lobby, 2, 200) < 200, 'V-4b waitJoinAll < 200');
  check(lobby.state().guests.length === 2, 'V-4b guests 2件 (実際=' + lobby.state().guests.length + ')');

  // ホスト側の Peer を特定し、g0 に対応するホスト側コネクション(incoming[0])の send を差し替え
  var hostPeer = fakepeer.net.peers[lobby.state().roomId];
  check(hostPeer !== undefined, 'V-4b ホスト Peer 特定');
  var targetConn = hostPeer && hostPeer.incoming && hostPeer.incoming.length >= 1 ? hostPeer.incoming[0] : null;
  check(targetConn !== null, 'V-4b g0 対応のホスト側コネクション 特定 (incoming[0])');
  if (targetConn === null) {
    check(false, 'V-4b targetConn が null のため以降をスキップ');
    lobby.destroy();
    return;
  }

  var throwCount = 0;
  var origSend = targetConn.send;
  targetConn.send = function (data) {
    throwCount = throwCount + 1;
    throw new Error('V-4b send 例外');
  };

  check(throwCount === 0, 'V-4b 差し替え直後 throwCount===0 (実際=' + throwCount + ')');

  clk.v = clk.v + 1000;
  var ex = null;
  try { lobby.heartbeat(); } catch (e) { ex = e; }
  pump();
  check(ex === null, 'V-4b heartbeat 例外なし (ex=' + String(ex) + ')');
  check(keepAlivesOf(g0).length === 0, 'V-4b g0 には keepAlive が届かない (実際=' + keepAlivesOf(g0).length + ')');
  check(keepAlivesOf(g1).length === 1, 'V-4b g1 に keepAlive 1 通届く (実際=' + keepAlivesOf(g1).length + '件)');
  check(throwCount >= 1, 'V-4b 差し替え send が少なくとも 1 回呼ばれ投げた (throwCount=' + throwCount + ')');
  check(lobby.state().guests.length === 2, 'V-4b guests 2件のまま (実際=' + lobby.state().guests.length + ')');

  // 差し替えを元に戻してから destroy
  targetConn.send = origSend;
  lobby.destroy();
});

// ----- V-5: heartbeat は onChange を呼ばず、state() の参照も変えない -----
countGroup('V-5 onChange 不発 / state() 参照不変', function () {
  LTS.rng.setSource(mulberry32(5));
  var clk = { v: 0 };
  var changeCount = 0;
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0.47; },   // 'LTS-PPPP'
    Peer: FakePeer,
    onChange: function () { changeCount = changeCount + 1; }
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  check(waitJoinAll(lobby, 1, 200) < 200, 'V-5 ゲスト join 完了');
  check(lobby.state().guests.length === 1, 'V-5 guests 1件');

  var countBefore = changeCount;
  var refBefore = lobby.state();
  clk.v = clk.v + 1000;
  lobby.heartbeat();
  pump();
  check(changeCount === countBefore, 'V-5 1 回目 heartbeat で onChange 呼び出しなし (前=' + countBefore + ' 後=' + changeCount + ')');
  check(lobby.state() === refBefore, 'V-5 1 回目 heartbeat 後 state() 参照不変');

  // 間隔を満たす 2 回目でも onChange 不発
  clk.v = clk.v + 1000;
  lobby.heartbeat();
  pump();
  check(changeCount === countBefore, 'V-5 2 回目 heartbeat でも onChange 呼び出しなし (回数=' + changeCount + ')');

  lobby.destroy();
});

// ----- V-6: 届いた keepAlive が validate.checkDown を通る（ok:true） -----
countGroup('V-6 keepAlive が checkDown を通る', function () {
  LTS.rng.setSource(mulberry32(6));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0.51; },   // 'LTS-QQQQ'
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  check(waitJoinAll(lobby, 1, 200) < 200, 'V-6 ゲスト join 完了');

  clk.v = clk.v + 1000;
  lobby.heartbeat();
  pump();
  var kms = g0.received.filter(function (m) { return m.type === 'keepAlive'; });
  check(kms.length === 1, 'V-6 keepAlive 1 通届く (実際=' + kms.length + ')');
  if (kms.length !== 1) { lobby.destroy(); return; }
  var msg = kms[0];
  check(msg.type === 'keepAlive' && typeof msg.seq === 'number', 'V-6 メッセージ {type:\"keepAlive\", seq:n}');
  var bytes = JSON.stringify(msg).length;
  var vr = LTS.validate.checkDown(msg, bytes);
  check(vr.ok, 'V-6 checkDown ok:true (reason=' + vr.reason + ')');

  lobby.destroy();
});

// ============================================================
// SG-1 シグナリング切断後の再接続試行時刻（1/2/4/8/15/30/30/30秒後）
// ============================================================
countGroup('SG-1 シグナリング再接続の試行時刻（1/2/4/8/15/30/30/30秒後）', function () {
  var delays = C.SIGNALING_RETRY_DELAYS_SEC;
  var clk = { v: 250000 };  // 非ゼロ始点、前進のみ
  fakepeer.net.signalingDown = true;
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'SG-1 status=open (実際=' + lobby.state().status + ')');
  var hostPeer = fakepeer.net.peers[lobby.state().roomId];
  check(hostPeer !== undefined, 'SG-1 hostPeer 非 undefined');
  dropSignaling(hostPeer, { releaseId: true });
  pump();
  check(lobby.state().signalingLost === true, 'SG-1 切断後 signalingLost===true');
  check(lobby.state().status === 'open', 'SG-1 切断後 status=open');

  var reconnectCount = beginReconnectCount();
  try {
    var i = 0;
    while (i < delays.length) {
      var d = delays[i];
      // 境界の -1ms では試行されない
      var before = reconnectCount();
      clk.v = clk.v + d * 1000 - 1;
      lobby.tick();
      pump();
      check(reconnectCount() === before, 'SG-1 ' + (i + 1) + ' 回目 ' + d + '秒前の -1ms では試行なし (回数=' + reconnectCount() + ')');
      // ちょうどで試行される（boundary inclusive）
      before = reconnectCount();
      clk.v = clk.v + 1;
      lobby.tick();
      check(reconnectCount() === before + 1, 'SG-1 ' + (i + 1) + ' 回目 ちょうど ' + d + '秒後で試行 (回数=' + reconnectCount() + ')');
      pump(); // signalingDown で失敗し、次の sigNextAt が設定される
      i = i + 1;
    }
    check(reconnectCount() === 8, 'SG-1 reconnect 合計 8回 (回数=' + reconnectCount() + ')');
    check(lobby.state().status === 'open', 'SG-1 8 回後も status=open');
    check(lobby.state().signalingLost === true, 'SG-1 8 回後も signalingLost===true');
  } finally {
    endReconnectCount();
  }
  fakepeer.net.signalingDown = false;
  lobby.destroy();
});

// ============================================================
// SG-2 8 回失敗で failed（7 回目までは failed にならない）
// ============================================================
countGroup('SG-2 8 回失敗で failed（7 回目までは failed にならない）', function () {
  var clk = { v: 250000 };
  fakepeer.net.signalingDown = true;
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'SG-2 status=open (実際=' + lobby.state().status + ')');
  var hostPeer = fakepeer.net.peers[lobby.state().roomId];
  check(hostPeer !== undefined, 'SG-2 hostPeer 非 undefined');
  dropSignaling(hostPeer, { releaseId: true });
  pump();
  check(lobby.state().signalingLost === true, 'SG-2 切断後 signalingLost===true');

  var delays = C.SIGNALING_RETRY_DELAYS_SEC;
  var reconnectCount = beginReconnectCount();
  try {
    var i = 0;
    while (i < 7) {
      clk.v = clk.v + delays[i] * 1000;
      lobby.tick(); pump();
      check(lobby.state().status === 'open', 'SG-2 ' + (i + 1) + ' 回目失敗後も status=open（failed にならない）');
      i = i + 1;
    }
    check(lobby.state().status === 'open', 'SG-2 7 回目後 failed にならない');
    clk.v = clk.v + delays[7] * 1000;
    lobby.tick(); pump();
    check(lobby.state().status === 'open', 'SG-2 8 回目失敗直後はまだ open');
    lobby.tick();
    check(lobby.state().status === 'failed', 'SG-2 8 回目の次の tick で failed');
    check(lobby.state().error === 'signaling-disconnected', 'SG-2 error=signaling-disconnected (実際=' + String(lobby.state().error) + ')');
    check(reconnectCount() === 8, 'SG-2 reconnect 合計 8回 (回数=' + reconnectCount() + ')');
  } finally {
    endReconnectCount();
  }
  fakepeer.net.signalingDown = false;
  lobby.destroy();
});

// ============================================================
// SG-3 3 回目で signalingDown を戻すと再接続成功し復帰
// ============================================================
countGroup('SG-3 3 回目で signalingDown を戻すと再接続成功し復帰', function () {
  var clk = { v: 250000 };
  fakepeer.net.signalingDown = true;
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'SG-3 status=open (実際=' + lobby.state().status + ')');
  var hostPeer = fakepeer.net.peers[lobby.state().roomId];
  check(hostPeer !== undefined, 'SG-3 hostPeer 非 undefined');
  dropSignaling(hostPeer, { releaseId: true });
  pump();
  check(lobby.state().signalingLost === true, 'SG-3 切断後 signalingLost===true');

  var reconnectCount = beginReconnectCount();
  try {
    clk.v = clk.v + 1000;
    lobby.tick(); pump();
    check(reconnectCount() === 1, 'SG-3 1 回目 reconnect (回数=' + reconnectCount() + ')');
    check(lobby.state().signalingLost === true, 'SG-3 1 回目後 signalingLost のまま');
    clk.v = clk.v + 2000;
    lobby.tick(); pump();
    check(reconnectCount() === 2, 'SG-3 2 回目 reconnect (回数=' + reconnectCount() + ')');
    check(lobby.state().signalingLost === true, 'SG-3 2 回目後 signalingLost のまま');
    fakepeer.net.signalingDown = false;
    clk.v = clk.v + 4000;
    lobby.tick();
    pump();
    check(reconnectCount() === 3, 'SG-3 3 回目 reconnect（成功） (回数=' + reconnectCount() + ')');
    check(lobby.state().signalingLost === false, 'SG-3 復帰後 signalingLost===false (実際=' + String(lobby.state().signalingLost) + ')');
    check(lobby.state().status === 'open', 'SG-3 復帰後 status=open');
    check(lobby.state().roomId !== null && lobby.state().roomId.indexOf('LTS-') === 0, 'SG-3 復帰後 roomId 維持 (実際=' + String(lobby.state().roomId) + ')');
    check(fakepeer.net.peers[lobby.state().roomId] !== undefined, 'SG-3 net.peers[roomId] 登録済み');
  } finally {
    endReconnectCount();
  }
  lobby.destroy();
});

// ============================================================
// SG-4 再接続試行のタイムアウト（10秒、応答なし）。9.999秒では失敗扱いにならない
// ============================================================
countGroup('SG-4 再接続試行のタイムアウト（10秒）', function () {
  var clk = { v: 250000 };
  fakepeer.net.signalingDown = true;
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'SG-4 status=open (実際=' + lobby.state().status + ')');
  var hostPeer = fakepeer.net.peers[lobby.state().roomId];
  check(hostPeer !== undefined, 'SG-4 hostPeer 非 undefined');
  dropSignaling(hostPeer, { releaseId: true });
  pump();
  check(lobby.state().signalingLost === true, 'SG-4 切断後 signalingLost===true');

  var reconnectCount = beginReconnectCount();
  try {
    // 1. 1 秒進めて tick（試行 1 回、in-flight、pump しない）
    clk.v = clk.v + 1000;
    lobby.tick();
    check(reconnectCount() === 1, 'SG-4 ステップ1 試行 1回 in-flight (回数=' + reconnectCount() + ')');
    check(lobby.state().status === 'open', 'SG-4 ステップ1 status=open');
    check(lobby.state().signalingLost === true, 'SG-4 ステップ1 signalingLost===true');

    // 2. +9.999 秒で tick：回数は 1 のまま
    clk.v = clk.v + 9999;
    lobby.tick();
    check(reconnectCount() === 1, 'SG-4 ステップ2 9.999秒後回数 1 のまま (回数=' + reconnectCount() + ')');
    check(lobby.state().status === 'open', 'SG-4 ステップ2 status=open');

    // 3. +1ms で tick：ちょうど 10 秒でタイムアウト扱い（回数は 1 のまま）
    clk.v = clk.v + 1;
    lobby.tick();
    check(reconnectCount() === 1, 'SG-4 ステップ3 10秒でタイムアウト扱い 回数=1 (回数=' + reconnectCount() + ')');
    check(lobby.state().status === 'open', 'SG-4 ステップ3 status=open');
    check(lobby.state().signalingLost === true, 'SG-4 ステップ3 signalingLost===true');

    // 4. +1.999 秒で tick：失敗扱いの時刻 + 2 秒の 1ms 前、回数 1 のまま
    clk.v = clk.v + 1999;
    lobby.tick();
    check(reconnectCount() === 1, 'SG-4 ステップ4 2秒前の1ms前 回数=1 (回数=' + reconnectCount() + ')');
    check(lobby.state().status === 'open', 'SG-4 ステップ4 status=open');

    // 5. +1ms で tick：ちょうど 2 秒後、回数 2
    clk.v = clk.v + 1;
    lobby.tick();
    check(reconnectCount() === 2, 'SG-4 ステップ5 2秒後 回数=2 (回数=' + reconnectCount() + ')');
    check(lobby.state().status === 'open', 'SG-4 ステップ5 status=open');
  } finally {
    endReconnectCount();
  }
  fakepeer.net.signalingDown = false;
  lobby.destroy();
});

// ============================================================
// SG-5 切断中も heartbeat の keepAlive が届き続け、guests が維持される
// ============================================================
countGroup('SG-5 切断中も keepAlive が届き続け guests が維持される', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'SG-5 status=open (実際=' + lobby.state().status + ')');
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  check(waitJoinAll(lobby, 1, 200) < 200, 'SG-5 ゲスト join 完了');
  check(lobby.state().guests.length === 1, 'SG-5 guests 1件');

  var hostPeer = fakepeer.net.peers[lobby.state().roomId];
  dropSignaling(hostPeer, { releaseId: true });
  pump();
  check(lobby.state().signalingLost === true, 'SG-5 切断後 signalingLost===true');
  check(lobby.state().status === 'open', 'SG-5 切断後 status=open');

  clk.v = clk.v + 500;
  lobby.tick(); pump();
  check(lobby.state().guests.length === 1, 'SG-5 切断後 tick でも guests 1件');
  check(lobby.state().signalingLost === true, 'SG-5 シグナリング切断中');

  clk.v = clk.v + 1000;
  lobby.heartbeat(); pump();
  check(keepAlivesOf(g0).length === 1, 'SG-5 1 通目 keepAlive (実際=' + keepAlivesOf(g0).length + ')');
  clk.v = clk.v + 1000;
  lobby.heartbeat(); pump();
  check(keepAlivesOf(g0).length === 2, 'SG-5 2 通目 keepAlive (実際=' + keepAlivesOf(g0).length + ')');

  check(lobby.state().guests.length === 1, 'SG-5 切断中も guests 維持 (実際=' + lobby.state().guests.length + ')');
  check(lobby.state().status === 'open', 'SG-5 status=open のまま');
  check(lobby.state().signalingLost === true, 'SG-5 signalingLost は解除されない');

  lobby.destroy();
});

// ============================================================
// SG-6 playing 中も再接続試行が続き、failed にならず、returnToRoom 後に failed
// ============================================================
countGroup('SG-6 playing 中も再接続試行が続き failed にならない', function () {
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 250000 };
  fakepeer.net.signalingDown = true;
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'SG-6 status=open (実際=' + lobby.state().status + ')');
  // g0変数は直接参照しないが、rawGuest()の呼び出し副作用でゲストを1人参加させる必要がある（start()のため）
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  check(waitJoinAll(lobby, 1, 200) < 200, 'SG-6 ゲスト join 完了');
  var sess = lobby.start(makeSettings(2));
  check(sess !== null, 'SG-6 start セッション非 null');
  check(lobby.state().status === 'playing', 'SG-6 status=playing');
  var hostPeer = fakepeer.net.peers[lobby.state().roomId];
  dropSignaling(hostPeer, { releaseId: true });
  pump();
  check(lobby.state().status === 'playing', 'SG-6 切断後も status=playing');
  check(lobby.state().signalingLost === true, 'SG-6 切断後 signalingLost===true');

  var delays = C.SIGNALING_RETRY_DELAYS_SEC;
  var reconnectCount = beginReconnectCount();
  try {
    var i = 0;
    while (i < 8) {
      clk.v = clk.v + delays[i] * 1000;
      lobby.tick(); pump();
      check(lobby.state().status === 'playing', 'SG-6 ' + (i + 1) + ' 回目後も playing（failed にならない）');
      i = i + 1;
    }
    check(reconnectCount() === 8, 'SG-6 reconnect 8回 (回数=' + reconnectCount() + ')');
    check(lobby.state().status === 'playing', 'SG-6 8 回後も failed にならず playing');
    clk.v = clk.v + 30000;
    lobby.tick(); pump();
    check(reconnectCount() === 9, 'SG-6 30 秒後 9 回目試行 (回数=' + reconnectCount() + ')');
    check(lobby.state().status === 'playing', 'SG-6 9 回目後も playing');
    check(lobby.returnToRoom() === true, 'SG-6 returnToRoom===true');
    check(lobby.state().status === 'open', 'SG-6 returnToRoom 後 status=open');
    lobby.tick();
    check(lobby.state().status === 'failed', 'SG-6 returnToRoom 後の tick で failed');
    check(lobby.state().error === 'signaling-disconnected', 'SG-6 error=signaling-disconnected (実際=' + String(lobby.state().error) + ')');
  } finally {
    endReconnectCount();
  }
  fakepeer.net.signalingDown = false;
  sess.destroy();
  lobby.destroy();
});

// ============================================================
// SG-7 切断中も既存ゲストのデータチャネル送受信が続く（guests 減らない）
// ============================================================
countGroup('SG-7 切断中もゲストのデータチャネル送受信が続く', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'SG-7 status=open (実際=' + lobby.state().status + ')');
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  check(waitJoinAll(lobby, 1, 200) < 200, 'SG-7 ゲスト join 完了');
  check(lobby.state().guests.length === 1, 'SG-7 guests 1件');

  var hostPeer = fakepeer.net.peers[lobby.state().roomId];
  dropSignaling(hostPeer, { releaseId: true });
  pump();
  check(lobby.state().signalingLost === true, 'SG-7 切断後 signalingLost===true');

  clk.v = clk.v + 500;
  lobby.tick(); pump();
  check(lobby.state().guests.length === 1, 'SG-7 切断後 tick でも guests 1件');

  clk.v = clk.v + 1000;
  lobby.heartbeat(); pump();
  check(keepAlivesOf(g0).length === 1, 'SG-7 切断中も keepAlive 1 通届く');

  var k1 = findKeepAlive(g0.received, 1);
  check(k1 !== null, 'SG-7 切断中 keepAlive 1 通目 seq 取得 (k1=' + JSON.stringify(k1) + ')');
  if (k1 === null) { check(false, 'SG-7 k1 null で中断'); lobby.destroy(); return; }

  clk.v = clk.v + 40;
  var sendOk = false;
  try { g0.transport.send({ type: 'keepAliveAck', seq: 1 }); sendOk = true; } catch (e) { sendOk = false; }
  pump();
  check(sendOk === true, 'SG-7 切断中ゲスト keepAliveAck 送信 例外なし');

  clk.v = clk.v + 1000;
  lobby.heartbeat();
  pump();

  var k2 = findKeepAlive(g0.received, 2);
  check(k2 !== null, 'SG-7 切断中 keepAlive 2 通目届く (k2=' + JSON.stringify(k2) + ')');
  if (k2 === null) { check(false, 'SG-7 k2 null で中断'); lobby.destroy(); return; }

  check(k2.rtt === 40, 'SG-7 切断中でもゲストの ack をホストが処理し rtt===40 が載る (実際=' + JSON.stringify(k2) + ')');
  check(lobby.state().guests.length === 1, 'SG-7 ack 後も guests 1件');

  check(lobby.state().status === 'open', 'SG-7 status=open のまま');
  check(lobby.state().signalingLost === true, 'SG-7 signalingLost のまま');
  lobby.destroy();
});

// ============================================================
// SG-8 destroy 後は reconnect が呼ばれない
// ============================================================
countGroup('SG-8 destroy 後は reconnect が呼ばれない', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'SG-8 status=open (実際=' + lobby.state().status + ')');
  var hostPeer = fakepeer.net.peers[lobby.state().roomId];
  dropSignaling(hostPeer, { releaseId: true });
  pump();
  check(lobby.state().signalingLost === true, 'SG-8 切断後 signalingLost===true');

  var reconnectCount = beginReconnectCount();
  try {
    clk.v = clk.v + 2000;  // sigNextAt を通過
    lobby.destroy();
    check(lobby.state().status === 'closed', 'SG-8 destroy 後 status=closed');
    lobby.tick();  // destroyed なら何もしない
    pump();
    check(reconnectCount() === 0, 'SG-8 destroy 後 reconnect 呼び出しなし (回数=' + reconnectCount() + ')');
  } finally {
    endReconnectCount();
  }
});

// ============================================================
// SG-9 開設中（opening）の disconnected は従来どおり failed
// ============================================================
countGroup('SG-9 開設中（opening）の disconnected は従来どおり failed', function () {
  var clk = { v: 250000 };
  var instancesBefore = fakepeer.net.instances.length;
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  var hostPeer = fakepeer.net.instances[instancesBefore];
  check(hostPeer !== undefined, 'SG-9 hostPeer 非 undefined (作成直後のピア)');
  check(lobby.state().status === 'opening', 'SG-9 直後 status=opening');
  hostPeer._emit('disconnected');
  pump();
  check(lobby.state().status === 'failed', 'SG-9 開設中切断後 status=failed (実際=' + lobby.state().status + ')');
  check(lobby.state().error === 'disconnected', 'SG-9 error=disconnected (実際=' + String(lobby.state().error) + ')');
  lobby.destroy();
});

// ============================================================
// SG-10 開設後の network / unavailable-id / socket-error の error だけでは status も signalingLost も変わらない
// ============================================================
countGroup('SG-10 開設後の error は無視', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'SG-10 status=open (実際=' + lobby.state().status + ')');
  var hostPeer = fakepeer.net.peers[lobby.state().roomId];
  check(hostPeer !== undefined, 'SG-10 hostPeer 非 undefined');
  var types = ['network', 'unavailable-id', 'socket-error'];
  var i = 0;
  while (i < types.length) {
    hostPeer._emit('error', { type: types[i], message: 'test error' });
    pump();
    check(lobby.state().status === 'open', 'SG-10 ' + types[i] + ' 後 status=open (実際=' + lobby.state().status + ')');
    check(lobby.state().signalingLost === false, 'SG-10 ' + types[i] + ' 後 signalingLost===false');
    check(lobby.state().error === null, 'SG-10 ' + types[i] + ' 後 error=null (実際=' + String(lobby.state().error) + ')');
    i = i + 1;
  }
  lobby.destroy();
});

// ============================================================
// SG-11 onChange の発火（切断・復帰・失敗）
// ============================================================
countGroup('SG-11 onChange の発火', function () {
  // ロビー A: 切断 → 再接続試行中（発火なし） → 復帰
  {
    var clk = { v: 250000 };
    fakepeer.net.signalingDown = true;
    var changeCalls = 0;
    var lostValues = [];  // 各発火時の state().signalingLost のコピー
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function (s) {
        changeCalls = changeCalls + 1;
        lostValues.push(s.signalingLost);
      }
    });
    pump(); pump();
    check(lobby.state().status === 'open', 'SG-11a status=open');
    var baseline = changeCalls;
    check(baseline >= 1, 'SG-11a 開設後 onChange 1 回以上 (回数=' + baseline + ')');

    // 切断：dropSignaling + pump で signalingLost=true になり発火 1 回増
    var hostPeer = fakepeer.net.peers[lobby.state().roomId];
    check(hostPeer !== undefined, 'SG-11a hostPeer 非 undefined');
    dropSignaling(hostPeer, { releaseId: true });
    pump();
    check(changeCalls === baseline + 1, 'SG-11a 切断で onChange 1 回増 (前=' + baseline + ' 後=' + changeCalls + ')');
    check(lostValues[lostValues.length - 1] === true, 'SG-11a 切断時 signalingLost===true');
    check(lobby.state().signalingLost === true, 'SG-11a 切断後 state().signalingLost===true');

    // 再接続試行中・失敗中（signalingDown のまま、試行回数を増やす）は発火が増えない
    var reconnectCount = beginReconnectCount();
    try {
      clk.v = clk.v + 1000;
      lobby.tick(); pump();
      check(reconnectCount() === 1, 'SG-11b 1 回目 reconnect (回数=' + reconnectCount() + ')');
      check(changeCalls === baseline + 1, 'SG-11b 試行中 onChange 不変 (回数=' + changeCalls + ')');
      check(lobby.state().signalingLost === true, 'SG-11b 試行中 signalingLost のまま');

      clk.v = clk.v + 2000;
      lobby.tick(); pump();
      check(reconnectCount() === 2, 'SG-11b 2 回目 reconnect (回数=' + reconnectCount() + ')');
      check(changeCalls === baseline + 1, 'SG-11b 2 回目後 onChange 不変 (回数=' + changeCalls + ')');
    } finally {
      endReconnectCount();
    }

    // signalingDown を戻して再接続成功：発火 1 回増、signalingLost===false
    fakepeer.net.signalingDown = false;
    clk.v = clk.v + 4000;
    lobby.tick(); pump();
    check(changeCalls === baseline + 2, 'SG-11c 復帰で onChange 1 回増 (前=' + (baseline + 1) + ' 後=' + changeCalls + ')');
    check(lostValues[lostValues.length - 1] === false, 'SG-11c 復帰時 signalingLost===false');
    check(lobby.state().signalingLost === false, 'SG-11c 復帰後 state().signalingLost===false');
    check(lobby.state().status === 'open', 'SG-11c 復帰後 status=open');
    lobby.destroy();
  }

  // ロビー B: 上限到達で failed へ。failed 遷移で発火 1 回増、status==='failed'、signalingLost===false
  {
    var clkB = { v: 250000 };
    fakepeer.net.signalingDown = true;
    var changeCallsB = 0;
    var lostValuesB = [];
    var lobbyB = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clkB.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function (s) {
        changeCallsB = changeCallsB + 1;
        lostValuesB.push(s.signalingLost);
      }
    });
    pump(); pump();
    var baselineB = changeCallsB;
    var hostPeerB = fakepeer.net.peers[lobbyB.state().roomId];
    dropSignaling(hostPeerB, { releaseId: true });
    pump();
    check(changeCallsB === baselineB + 1, 'SG-11d 切断で onChange 1 回増 (前=' + baselineB + ' 後=' + changeCallsB + ')');

    var reconnectCountB = beginReconnectCount();
    try {
      var delaysB = C.SIGNALING_RETRY_DELAYS_SEC;
      var iB = 0;
      while (iB < delaysB.length) {
        clkB.v = clkB.v + delaysB[iB] * 1000;
        lobbyB.tick(); pump();
        iB = iB + 1;
      }
      // 8 回目の失敗後の 1 tick で setFailed
      lobbyB.tick();
    } finally {
      endReconnectCount();
    }
    check(lobbyB.state().status === 'failed', 'SG-11d 8 回失敗後 status=failed (実際=' + lobbyB.state().status + ')');
    check(lobbyB.state().error === 'signaling-disconnected', 'SG-11d error=signaling-disconnected');
    check(changeCallsB === baselineB + 2, 'SG-11d failed 遷移で onChange 1 回増 (前=' + (baselineB + 1) + ' 後=' + changeCallsB + ')');
    check(lostValuesB[lostValuesB.length - 1] === false, 'SG-11d failed 時 signalingLost===false');
    check(lobbyB.state().signalingLost === false, 'SG-11d failed 後 state().signalingLost===false');
    lobbyB.destroy();
    fakepeer.net.signalingDown = false;
  }
});

// ============================================================
// SG-12 タイムアウト後に遅れて 'open' が来たら復帰する
// ============================================================
countGroup('SG-12 タイムアウト後に遅れて open が来たら復帰', function () {
  var clk = { v: 250000 };
  fakepeer.net.signalingDown = true;
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'SG-12 status=open (実際=' + lobby.state().status + ')');
  var hostPeer = fakepeer.net.peers[lobby.state().roomId];
  check(hostPeer !== undefined, 'SG-12 hostPeer 非 undefined');
  var roomId = lobby.state().roomId;
  dropSignaling(hostPeer, { releaseId: true });
  pump();
  check(lobby.state().signalingLost === true, 'SG-12 切断後 signalingLost===true');

  var reconnectCount = beginReconnectCount();
  try {
    // 1. 1 秒進めて tick（試行 1 回、in-flight、pump しない）
    clk.v = clk.v + 1000;
    lobby.tick();
    check(reconnectCount() === 1, 'SG-12 ステップ1 試行 1回 in-flight (回数=' + reconnectCount() + ')');
    check(lobby.state().signalingLost === true, 'SG-12 ステップ1 signalingLost===true');

    // 2. +10 秒で tick（タイムアウト扱い。signalingLost は true のまま）
    clk.v = clk.v + 10000;
    lobby.tick();
    check(reconnectCount() === 1, 'SG-12 ステップ2 10秒でタイムアウト扱い 回数=1 (回数=' + reconnectCount() + ')');
    check(lobby.state().signalingLost === true, 'SG-12 ステップ2 signalingLost のまま');

    // 3. signalingDown = false に戻して pump（キューにある先の reconnect が成功として解決される）
    fakepeer.net.signalingDown = false;
    pump();

    // 4. 復帰確認
    check(lobby.state().signalingLost === false, 'SG-12 ステップ4 復帰後 signalingLost===false (実際=' + String(lobby.state().signalingLost) + ')');
    check(lobby.state().status === 'open', 'SG-12 ステップ4 復帰後 status=open');
    check(lobby.state().roomId === roomId, 'SG-12 ステップ4 復帰後 roomId 同一 (実際=' + String(lobby.state().roomId) + ')');
    check(fakepeer.net.peers[roomId] !== undefined, 'SG-12 ステップ4 net.peers[roomId] 登録済み');

    // 5. その後の tick で reconnect が呼ばれない（回数が増えない）
    var countAtRecovery = reconnectCount();
    clk.v = clk.v + 5000;
    lobby.tick(); pump();
    check(reconnectCount() === countAtRecovery, 'SG-12 ステップ5 復帰後 reconnect 呼び出しなし (前=' + countAtRecovery + ' 後=' + reconnectCount() + ')');
  } finally {
    endReconnectCount();
  }
  fakepeer.net.signalingDown = false;
  lobby.destroy();
});

// ============================================================
// SG-13 開設後の open 再発火（別idは無視・非切断中は何も起きない）
// ============================================================
countGroup('SG-13 開設後の open 再発火（別idは無視・非切断中は何も起きない）', function () {
  var clk = { v: 250000 };
  var changeCount = 0;
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () { changeCount = changeCount + 1; }
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'SG-13 status=open (実際=' + lobby.state().status + ')');
  var roomId0 = lobby.state().roomId;
  check(roomId0 !== null, 'SG-13 roomId 非 null');
  var hostPeer = fakepeer.net.peers[roomId0];
  check(hostPeer !== undefined, 'SG-13 hostPeer 非 undefined');
  if (hostPeer === undefined) { lobby.destroy(); return; }

  dropSignaling(hostPeer, { releaseId: true });
  pump();
  check(lobby.state().signalingLost === true, 'SG-13 切断後 signalingLost===true');
  var cBefore = changeCount;

  // 別 id の 'open' は無視される
  hostPeer._emit('open', 'LTS-ZZZZ');
  pump();
  check(lobby.state().roomId === roomId0, 'SG-13 別idの open で roomId 不変 (実際=' + String(lobby.state().roomId) + ')');
  check(lobby.state().signalingLost === true, 'SG-13 別idの open で signalingLost のまま');
  check(changeCount === cBefore, 'SG-13 別idの open で onChange 増なし (前=' + cBefore + ' 後=' + changeCount + ')');
  check(lobby.state().status === 'open', 'SG-13 別idの open で status=open のまま');

  // 同じ id の 'open' で復帰
  hostPeer._emit('open', roomId0);
  pump();
  check(lobby.state().signalingLost === false, 'SG-13 同じidの open で signalingLost===false');
  check(changeCount === cBefore + 1, 'SG-13 同じidの open で onChange ちょうど 1 回増 (前=' + cBefore + ' 後=' + changeCount + ')');

  // 非切断中の再発火は何も起きない
  var cAfter = changeCount;
  hostPeer._emit('open', roomId0);
  pump();
  check(changeCount === cAfter, 'SG-13 非切断中の open 再発火で onChange 増なし (前=' + cAfter + ' 後=' + changeCount + ')');
  check(lobby.state().roomId === roomId0 && lobby.state().signalingLost === false, 'SG-13 非切断中の open 再発火で状態不変');

  lobby.destroy();
});

// ============================================================
// SG-14 予告中(starting)のシグナリング断→再接続で復帰
// ============================================================
countGroup('SG-14 予告中(starting)のシグナリング断→再接続で復帰', function () {
  LTS.rng.setSource(mulberry32(141));
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'SG-14 status=open (実際=' + lobby.state().status + ')');

  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  check(waitJoinAll(lobby, 1, 200) < 200, 'SG-14 ゲスト join 完了');
  check(lobby.state().guests.length === 1, 'SG-14 guests 1件');

  check(lobby.requestStart(makeSettings(3)) === true, 'SG-14 requestStart true');
  check(lobby.state().status === 'starting', 'SG-14 status=starting (実際=' + lobby.state().status + ')');
  var tStart = clk.v;

  // 予告期限(5秒)より前に最初の再接続が試行される必要がある
  if (C.SIGNALING_RETRY_DELAYS_SEC[0] * 1000 >= 5000) {
    check(false, 'SG-14 予告期限前に再接続が試行されない (delays[0]*1000=' + String(C.SIGNALING_RETRY_DELAYS_SEC[0] * 1000) + ')');
    lobby.destroy();
    return;
  }

  var hostPeer = fakepeer.net.peers[lobby.state().roomId];
  check(hostPeer !== undefined, 'SG-14 hostPeer 非 undefined');
  if (hostPeer === undefined) { lobby.destroy(); return; }
  dropSignaling(hostPeer, { releaseId: true });
  pump();
  check(lobby.state().signalingLost === true, 'SG-14 切断後 signalingLost===true');
  check(lobby.state().status === 'starting', 'SG-14 切断後 status=starting');

  var reconnectCount = beginReconnectCount();
  try {
    clk.v = tStart + C.SIGNALING_RETRY_DELAYS_SEC[0] * 1000;
    lobby.tick(); pump();
    check(reconnectCount() === 1, 'SG-14 1 回目 reconnect (回数=' + reconnectCount() + ')');
    check(lobby.state().signalingLost === false, 'SG-14 starting 中でも再接続で復帰 (実際=' + String(lobby.state().signalingLost) + ')');
    check(lobby.state().status === 'starting', 'SG-14 復帰後も starting のまま (実際=' + lobby.state().status + ')');
  } finally {
    endReconnectCount();
  }

  waitPlaying(clk, lobby, 2000);
  check(lobby.state().status === 'playing', 'SG-14 期限までに playing (実際=' + lobby.state().status + ')');
  check(lobby.state().signalingLost === false, 'SG-14 playing 後 signalingLost===false');
  check(lobby.state().error === null, 'SG-14 error===null (実際=' + String(lobby.state().error) + ')');

  var sess = lobby.takeSession();
  if (sess) { sess.destroy(); }
  lobby.destroy();
});

// ============================================================
// SG-15 予告中のシグナリング断が続いても failed にならず期限で playing へ
// ============================================================
countGroup('SG-15 予告中のシグナリング断が続いても failed にならず期限で playing へ', function () {
  fakepeer.net.signalingDown = true;
  try {
    var clk = { v: 250000 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    check(lobby.state().status === 'open', 'SG-15 status=open (実際=' + lobby.state().status + ')');

    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    check(waitJoinAll(lobby, 1, 200) < 200, 'SG-15 ゲスト join 完了');
    check(lobby.state().guests.length === 1, 'SG-15 guests 1件');

    check(lobby.requestStart(makeSettings(3)) === true, 'SG-15 requestStart true');
    check(lobby.state().status === 'starting', 'SG-15 status=starting (実際=' + lobby.state().status + ')');
    var tStart = clk.v;

    // 予告期限(5秒)より前に 2 回の再接続が試行される必要がある
    if ((C.SIGNALING_RETRY_DELAYS_SEC[0] + C.SIGNALING_RETRY_DELAYS_SEC[1]) * 1000 >= 5000) {
      check(false, 'SG-15 予告期限前に再接続が試行されない (delays[0]+delays[1]*1000=' + String((C.SIGNALING_RETRY_DELAYS_SEC[0] + C.SIGNALING_RETRY_DELAYS_SEC[1]) * 1000) + ')');
      lobby.destroy();
      return;
    }

    var hostPeer = fakepeer.net.peers[lobby.state().roomId];
    check(hostPeer !== undefined, 'SG-15 hostPeer 非 undefined');
    if (hostPeer === undefined) { lobby.destroy(); return; }
    dropSignaling(hostPeer, { releaseId: true });
    pump();
    check(lobby.state().signalingLost === true, 'SG-15 切断後 signalingLost===true');

    var reconnectCount = beginReconnectCount();
    try {
      clk.v = tStart + C.SIGNALING_RETRY_DELAYS_SEC[0] * 1000;
      lobby.tick(); pump();
      check(reconnectCount() === 1, 'SG-15 1 回目 reconnect (回数=' + reconnectCount() + ')');
      check(lobby.state().signalingLost === true, 'SG-15 1 回目後 signalingLost のまま');
      check(lobby.state().status === 'starting', 'SG-15 1 回目後 status=starting (実際=' + lobby.state().status + ')');

      clk.v = clk.v + C.SIGNALING_RETRY_DELAYS_SEC[1] * 1000;
      lobby.tick(); pump();
      check(reconnectCount() === 2, 'SG-15 2 回目 reconnect (回数=' + reconnectCount() + ')');
      check(lobby.state().signalingLost === true, 'SG-15 2 回目後 signalingLost のまま');
      check(lobby.state().status === 'starting', 'SG-15 2 回目後 status=starting (実際=' + lobby.state().status + ')');
      check(clk.v < tStart + 5000, 'SG-15 2 回目後 clk が予告期限前 (実際=' + String(clk.v) + ')');
    } finally {
      endReconnectCount();
    }

    waitPlaying(clk, lobby, 2000);
    check(lobby.state().status === 'playing', 'SG-15 失敗が続いても期限で playing (実際=' + lobby.state().status + ')');
    check(lobby.state().signalingLost === true, 'SG-15 playing 後 signalingLost===true');
    check(lobby.state().error === null, 'SG-15 failed にならない (実際=' + String(lobby.state().error) + ')');
  } finally {
    fakepeer.net.signalingDown = false;
  }
  var sess = lobby.takeSession();
  if (sess) { sess.destroy(); }
  lobby.destroy();
});

// RT-1..RT-9  RTT 測定（段階5-12e-1a）
//   時計は 250000 始点、前進の差分だけ進める。heartbeat はテスト側から直接呼ぶ。

// ゲストを接続し netjoin の受理まで完了させる。transport / session / results は connectGuest と同じ形。
// welcome 処理完了後に transport.onMessage を recorder にすり替えるのは呼び出し側（join ハンドラを壊さないため）。
function rttConnectGuest(roomId, clk, name) {
  var guestConn = null;
  LTS.peerlink.connect({
    hostId: roomId,
    Peer: FakePeer,
    onOpen: function (conn) { guestConn = conn; },
    onError: function () {}
  });
  var wait = 0;
  while (guestConn === null && wait < 50) {
    pump();
    wait = wait + 1;
  }
  var transport = null;
  var session = null;
  var results = [];
  if (guestConn !== null) {
    transport = LTS.peertransport.createClientTransport({ conn: guestConn });
    session = LTS.netjoin.createGuest({
      transport: transport,
      version: C.GAME_VERSION,
      name: name,
      now: function () { return clk.v; },
      onResult: function (r) { results.push(r); }
    });
  }
  return { conn: guestConn, transport: transport, session: session, results: results };
}

// lobby.heartbeat() を呼び、ゲストへ配送する（keepAlive の送信・受信を伴う）
function lobbyHeartbeat(lobby) {
  lobby.heartbeat();
  pump();
}

// ゲストから keepAliveAck を送信し、ホストへ配送する
function sendAck(guest, seq) {
  guest.transport.send({ type: 'keepAliveAck', seq: seq });
  pump();
}

// received 内で seq が一致する最後の keepAlive を返す（無ければ null）
function findKeepAlive(received, seq) {
  var found = null;
  var i = 0;
  while (i < received.length) {
    var m = received[i];
    if (m !== null && typeof m === 'object' && m.type === 'keepAlive' && m.seq === seq) {
      found = m;
    }
    i = i + 1;
  }
  return found;
}

// RT-1: 最初の keepAlive には rtt が無い。ack を返した後の次の keepAlive に rtt が載る(40 ms の遅延で 40)。
countGroup('RT-1 初回keepAliveにrtt無し／ack後にrtt(40ms→40)', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'RT-1 status=open (実際=' + lobby.state().status + ')');

  var g = rttConnectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g], clk, 200);
  check(g.results.length === 1 && g.results[0].ok === true, 'RT-1 join 成功 (steps=' + steps + ')');
  check(lobby.state().guests.length === 1, 'RT-1 guests 1件');

  // welcome 処理完了後に keepAlive 等を記録する recorder にすり替える
  var received = [];
  g.transport.onMessage(function (msg) { received.push(msg); });

  // 最初の keepAlive: rtt 無し（t=250000, seq=1）
  lobbyHeartbeat(lobby);
  var k1 = findKeepAlive(received, 1);
  check(k1 !== null, 'RT-1 keepAlive seq=1 受信');
  check(k1 !== null && k1.rtt === undefined, 'RT-1 初回 rtt は undefined (実際=' + JSON.stringify(k1) + ')');

  // ゲストが ack を返す（40 ms 後: t=250040）
  clk.v = clk.v + 40;
  sendAck(g, 1);

  // 1 秒間隔を超えて次の keepAlive（t=251040, seq=2）に rtt=40 が載る
  clk.v = clk.v + 1000;
  lobbyHeartbeat(lobby);
  var k2 = findKeepAlive(received, 2);
  check(k2 !== null, 'RT-1 keepAlive seq=2 受信');
  check(k2 !== null && k2.rtt === 40, 'RT-1 2回目 rtt===40 (実際=' + JSON.stringify(k2) + ')');

  g.session.destroy();
  lobby.destroy();
});

// RT-2: 平均(複数サンプル)と、四捨五入。
countGroup('RT-2 平均と四捨五入', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();

  var g = rttConnectGuest(lobby.state().roomId, clk, 'g0');
  stepJoinPhase(lobby, [g], clk, 200);
  check(lobby.state().guests.length === 1, 'RT-2 guests 1件');
  var received = [];
  g.transport.onMessage(function (msg) { received.push(msg); });

  // 1 サンプル目: 10 ms
  lobbyHeartbeat(lobby);            // t=250000 seq=1 (rtt 無し)
  clk.v = clk.v + 10;
  sendAck(g, 1);                    // t=250010 sample=10

  // 2 サンプル目: 1 ms (t=251010 で heartbeat seq=2 → rtt=Math.round(10)=10)
  clk.v = clk.v + 1000;
  lobbyHeartbeat(lobby);            // t=251010 seq=2 rtt=10
  var k2 = findKeepAlive(received, 2);
  check(k2 !== null && k2.rtt === 10, 'RT-2 1サンプル rtt===10 (実際=' + JSON.stringify(k2) + ')');
  clk.v = clk.v + 1;
  sendAck(g, 2);                    // t=251011 sample=1

  // 平均 (10+1)/2 = 5.5 → 四捨五入で 6
  clk.v = clk.v + 1000;
  lobbyHeartbeat(lobby);            // t=252011 seq=3 rtt=Math.round(5.5)=6
  var k3 = findKeepAlive(received, 3);
  check(k3 !== null && k3.rtt === 6, 'RT-2 2サンプル平均四捨五入 rtt===6 (実際=' + JSON.stringify(k3) + ')');

  g.session.destroy();
  lobby.destroy();
});

// RT-3: 最後の ack から 3 秒(ちょうど 3000ms は載る / 超えると載らない)。
countGroup('RT-3 鮮度 3 秒境界', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();

  var g = rttConnectGuest(lobby.state().roomId, clk, 'g0');
  stepJoinPhase(lobby, [g], clk, 200);
  check(lobby.state().guests.length === 1, 'RT-3 guests 1件');
  var received = [];
  g.transport.onMessage(function (msg) { received.push(msg); });

  lobbyHeartbeat(lobby);            // t=250000 seq=1 (rtt 無し)
  clk.v = clk.v + 40;
  sendAck(g, 1);                    // t=250040 sample=40, lastAckAt=250040

  // ちょうど 3000 ms 後: rtt 載る（<= の境界）
  clk.v = clk.v + 3000;             // t=253040
  lobbyHeartbeat(lobby);            // seq=2, t-lastAckAt=3000 <= 3000
  var k2 = findKeepAlive(received, 2);
  check(k2 !== null && k2.rtt === 40, 'RT-3 境界ちょうど3000ms rtt===40 (実際=' + JSON.stringify(k2) + ')');

  // 3000 ms を超えた後の keepAlive: rtt 載らない
  clk.v = clk.v + 1000;             // t=254040, interval も満たす
  lobbyHeartbeat(lobby);            // seq=3, t-lastAckAt=4000 > 3000
  var k3 = findKeepAlive(received, 3);
  check(k3 !== null && k3.rtt === undefined, 'RT-3 3000ms超 rtt は undefined (実際=' + JSON.stringify(k3) + ')');

// 別のロビー：ack 時刻 A から 1000 / 2001 / 3001 ms 後の heartbeat で鮮度境界 3001 ms を検査
// heartbeat の間隔はすべて 1000 ms 以上（C.KEEPALIVE_INTERVAL_SEC=1s のガードを通過する）
  var clkB = { v: 250000 };
  var lobbyB = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clkB.v; },
    // 先行する lobby A（LTS-AAAA）と重複しない部屋ID（0.04 → 'C' → LTS-CCCC）
    random: function () { return 0.04; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var gB = rttConnectGuest(lobbyB.state().roomId, clkB, 'gB');
  stepJoinPhase(lobbyB, [gB], clkB, 200);
  check(lobbyB.state().guests.length === 1, 'RT-3b guests 1件');
  var receivedB = [];
  gB.transport.onMessage(function (msg) { receivedB.push(msg); });

  // A = 250040: ack を受信（sample=40、lastAckAt=A）
  lobbyHeartbeat(lobbyB);          // t=250000 seq=1 (rtt 無し)
  clkB.v = clkB.v + 40;            // t=250040 = A
  sendAck(gB, 1);                  // lastAckAt=250040, sample=40

  // A+1000=251040: 間隔 1040 ms(>=1000) で heartbeat 送信。t-lastAckAt=1000<=3000 で rtt 載る
  clkB.v = clkB.v + 1000;          // t=251040 = A+1000
  lobbyHeartbeat(lobbyB);          // seq=2
  var kB2 = findKeepAlive(receivedB, 2);
  check(kB2 !== null, 'RT-3b seq=2 受信');
  check(kB2 !== null && kB2.rtt === 40, 'RT-3b A+1000 rtt===40 (実際=' + JSON.stringify(kB2) + ')');

  // A+2001=252041: 間隔 1001 ms(>=1000) で heartbeat 送信。t-lastAckAt=2001<=3000 で rtt 載る
  clkB.v = clkB.v + 1001;          // t=252041 = A+2001
  lobbyHeartbeat(lobbyB);          // seq=3
  var kB3 = findKeepAlive(receivedB, 3);
  check(kB3 !== null, 'RT-3b seq=3 受信');
  check(kB3 !== null && kB3.rtt === 40, 'RT-3b A+2001 rtt===40 (実際=' + JSON.stringify(kB3) + ')');

  // A+3001=253041: 間隔 1000 ms(>=1000) で heartbeat 送信。t-lastAckAt=3001>3000 で rtt 載らない
  clkB.v = clkB.v + 1000;          // t=253041 = A+3001
  lobbyHeartbeat(lobbyB);          // seq=4
  var kB4 = findKeepAlive(receivedB, 4);
  check(kB4 !== null, 'RT-3b seq=4 受信');
  check(kB4 !== null && kB4.rtt === undefined, 'RT-3b A+3001 rtt は undefined (3001>3000) (実際=' + JSON.stringify(kB4) + ')');

  gB.session.destroy();
  lobbyB.destroy();

  g.session.destroy();
  lobby.destroy();
});

// RT-4: 覚えていない seq の ack は無視される(rtt が載らない)。
countGroup('RT-4 覚えていないseqのackは無視', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();

  var g = rttConnectGuest(lobby.state().roomId, clk, 'g0');
  stepJoinPhase(lobby, [g], clk, 200);
  check(lobby.state().guests.length === 1, 'RT-4 guests 1件');
  var received = [];
  g.transport.onMessage(function (msg) { received.push(msg); });

  // keepAlive seq=1 を送るが、ゲストはあえて seq=999（覚えていない seq）を ack する
  lobbyHeartbeat(lobby);            // t=250000 seq=1
  clk.v = clk.v + 40;
  sendAck(g, 999);                  // 登録されていない seq → 無視

  // 次の keepAlive に rtt が載ってはならない（サンプルが記録されていないため）
  clk.v = clk.v + 1000;
  lobbyHeartbeat(lobby);            // t=251040 seq=2
  var k2 = findKeepAlive(received, 2);
  check(k2 !== null && k2.rtt === undefined, 'RT-4 登録外seqのack後 rtt は undefined (実際=' + JSON.stringify(k2) + ')');

  g.session.destroy();
  lobby.destroy();
});

// RT-5: ゲストが抜けると averager が捨てられる（古い値が再参加後に出ない）。
// 注: peerId は単調増加で再利用されないため、averager の破棄(netlobby heartbeat の delete)を外しても、このテストは落ちない。
// ここで確認するのは、再参加者が新しい peerId の averager で開始し、離脱前の rtt が持ち越されないこと。
countGroup('RT-5 ゲスト離脱でaverager破棄', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();

  var g0 = rttConnectGuest(lobby.state().roomId, clk, 'g0');
  stepJoinPhase(lobby, [g0], clk, 200);
  check(lobby.state().guests.length === 1, 'RT-5 g0 参加後 guests 1件');
  var received0 = [];
  g0.transport.onMessage(function (msg) { received0.push(msg); });

  // g0 で RTT を確立（rtt=40 を受信）
  lobbyHeartbeat(lobby);            // t=250000 seq=1
  clk.v = clk.v + 40;
  sendAck(g0, 1);                   // t=250040 sample=40
  clk.v = clk.v + 1000;
  lobbyHeartbeat(lobby);            // t=251040 seq=2 rtt=40
  check(findKeepAlive(received0, 2) !== null && findKeepAlive(received0, 2).rtt === 40, 'RT-5 離脱前 rtt===40');

  // g0 が抜ける（guests から外れる → averager 廃棄）
  g0.conn.close();
  pump();
  lobby.tick();
  pump();
  check(lobby.state().guests.length === 0, 'RT-5 g0 離脱後 guests 0件');

  // 同一名前で再参加（peerId は割り当て直後の新しい値）。古い averager は使われてはならない。
  var g1 = rttConnectGuest(lobby.state().roomId, clk, 'g0');
  stepJoinPhase(lobby, [g1], clk, 200);
  check(lobby.state().guests.length === 1, 'RT-5 再参加後 guests 1件');
  var received1 = [];
  g1.transport.onMessage(function (msg) { received1.push(msg); });

  // 再参加直後の keepAlive には rtt が載らない（averager リセット済み）
  clk.v = clk.v + 1100;  // keepAlive 間隔(1000ms)を超過させて送信させる
  lobbyHeartbeat(lobby);            // keepAliveSeq=3 → seq=3
  var k1 = findKeepAlive(received1, 3);
  check(k1 !== null && k1.rtt === undefined, 'RT-5 再参加直後の keepAlive rtt は undefined (実際=' + JSON.stringify(k1) + ')');

  // ack を返すと新たに rtt が載る（古い 40 が持ち越されていないことを別途確認）
  clk.v = clk.v + 25;
  sendAck(g1, 3);
  clk.v = clk.v + 1000;
  lobbyHeartbeat(lobby);            // keepAliveSeq=4 → seq=4
  var k2 = findKeepAlive(received1, 4);
  check(k2 !== null && k2.rtt === 25, 'RT-5 再参加後 ack→rtt===25 (実際=' + JSON.stringify(k2) + ')');

  g1.session.destroy();
  lobby.destroy();
});

// RT-6: returnToRoom でリセット。リセット直後の keepAlive に rtt 無し。2 試合目ロビーで ack→再び rtt 載る。
countGroup('RT-6 returnToRoom でリセット', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();

  var g0 = rttConnectGuest(lobby.state().roomId, clk, 'g0');
  stepJoinPhase(lobby, [g0], clk, 200);
  check(lobby.state().guests.length === 1, 'RT-6 g0 参加後 guests 1件');
  var received0 = [];
  g0.transport.onMessage(function (msg) { received0.push(msg); });

  // 1 試合目ロビーで RTT 確立（rtt=40）
  lobbyHeartbeat(lobby);            // t=250000 seq=1
  clk.v = clk.v + 40;
  sendAck(g0, 1);                   // t=250040 sample=40
  clk.v = clk.v + 1000;
  lobbyHeartbeat(lobby);            // t=251040 seq=2 rtt=40
  check(findKeepAlive(received0, 2) !== null && findKeepAlive(received0, 2).rtt === 40, 'RT-6 1試合目 rtt===40');

  // 試合を開始してすぐに控室に戻る（match は tick させない）
  var sess = lobby.start(makeSettings(2));
  check(sess !== null, 'RT-6 start セッション非 null');
  check(lobby.state().status === 'playing', 'RT-6 status=playing');
  sess.destroy();
  check(lobby.returnToRoom() === true, 'RT-6 returnToRoom 成功');
  check(lobby.state().status === 'open', 'RT-6 status=open');

  // returnToRoom 直後: rtt リセット済み → keepAlive に rtt 無し
  clk.v = clk.v + 1100;  // keepAlive 間隔(1000ms)を超過させて送信させる
  lobbyHeartbeat(lobby);            // seq=3
  var k3 = findKeepAlive(received0, 3);
  check(k3 !== null && k3.rtt === undefined, 'RT-6 リセット直後 rtt は undefined (実際=' + JSON.stringify(k3) + ')');

  // 2 試合目ロビー: ack を返すと再び rtt が載る
  clk.v = clk.v + 30;
  sendAck(g0, 3);
  clk.v = clk.v + 1000;
  lobbyHeartbeat(lobby);            // seq=4 rtt=30
  var k4 = findKeepAlive(received0, 4);
  check(k4 !== null && k4.rtt === 30, 'RT-6 2試合目 rtt===30 (実際=' + JSON.stringify(k4) + ')');

  g0.session.destroy();
  lobby.destroy();
});

// RT-7: 2 ゲストで、それぞれの rtt が別々に載る。
countGroup('RT-7 2 ゲスト別々のrtt', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();

  var g0 = rttConnectGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rttConnectGuest(lobby.state().roomId, clk, 'g1');
  stepJoinPhase(lobby, [g0, g1], clk, 200);
  check(lobby.state().guests.length === 2, 'RT-7 guests 2件');
  var received0 = [];
  var received1 = [];
  g0.transport.onMessage(function (msg) { received0.push(msg); });
  g1.transport.onMessage(function (msg) { received1.push(msg); });

  lobbyHeartbeat(lobby);            // t=250000 seq=1 (両方 rtt 無し)
  clk.v = clk.v + 10;
  sendAck(g0, 1);                   // t=250010 g0 sample=10
  clk.v = clk.v + 20;
  sendAck(g1, 1);                   // t=250030 g1 sample=30

  clk.v = clk.v + 1000;
  lobbyHeartbeat(lobby);            // t=251030 seq=2: g0 rtt=10, g1 rtt=30
  var k0 = findKeepAlive(received0, 2);
  var k1 = findKeepAlive(received1, 2);
  check(k0 !== null && k0.rtt === 10, 'RT-7 g0 rtt===10 (実際=' + JSON.stringify(k0) + ')');
  check(k1 !== null && k1.rtt === 30, 'RT-7 g1 rtt===30 (実際=' + JSON.stringify(k1) + ')');

  g0.session.destroy();
  g1.session.destroy();
  lobby.destroy();
});

// RT-8: ack を返さないゲスト(古い版)がいても、heartbeat が例外を出さず、他のゲストの測定に影響しない。
countGroup('RT-8 ack未返信ゲストがいても他に影響なし', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();

  var g0 = rttConnectGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rttConnectGuest(lobby.state().roomId, clk, 'g1');
  stepJoinPhase(lobby, [g0, g1], clk, 200);
  check(lobby.state().guests.length === 2, 'RT-8 guests 2件');
  var received0 = [];
  var received1 = [];
  g0.transport.onMessage(function (msg) { received0.push(msg); });
  g1.transport.onMessage(function (msg) { received1.push(msg); });

  // g1 は ack を返さない（古い版のゲスト）。g0 のみ ack する。
  lobbyHeartbeat(lobby);            // t=250000 seq=1
  clk.v = clk.v + 40;
  sendAck(g0, 1);                   // g0 のみ
  clk.v = clk.v + 1000;
  var threw = false;
  try {
    lobbyHeartbeat(lobby);          // t=251040 seq=2: g0 に rtt=40、g1 には rtt 無し、例外なし
  } catch (e) {
    threw = true;
  }
  check(threw === false, 'RT-8 heartbeat 例外なし');
  var k0 = findKeepAlive(received0, 2);
  var k1 = findKeepAlive(received1, 2);
  check(k0 !== null && k0.rtt === 40, 'RT-8 g0 rtt===40 (実際=' + JSON.stringify(k0) + ')');
  check(k1 !== null && k1.rtt === undefined, 'RT-8 g1 rtt は undefined (実際=' + JSON.stringify(k1) + ')');

  // 再度 heartbeat しても例外が出ない（継続的な動作）
  clk.v = clk.v + 1000;
  threw = false;
  try {
    lobbyHeartbeat(lobby);          // seq=3
  } catch (e) {
    threw = true;
  }
  check(threw === false, 'RT-8 2 回目 heartbeat 例外なし');

  g0.session.destroy();
  g1.session.destroy();
  lobby.destroy();
});

// RT-9: destroy 後に ack が来ても、例外なし。
countGroup('RT-9 destroy 後のack 例外なし', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();

  var g = rttConnectGuest(lobby.state().roomId, clk, 'g0');
  stepJoinPhase(lobby, [g], clk, 200);
  check(lobby.state().guests.length === 1, 'RT-9 guests 1件');

  lobby.destroy();
  check(lobby.state().status === 'closed', 'RT-9 destroy 後 status=closed');

  // destroy 後に ack を送っても例外を出さない
  var threw = false;
  try {
    g.transport.send({ type: 'keepAliveAck', seq: 1 });
    pump();
  } catch (e) {
    threw = true;
  }
  check(threw === false, 'RT-9 destroy 後のack 例外なし');

  g.session.destroy();
});

// 受信メッセージのうち type === 'room' の最後の1件を返す（無ければ null）
function lastRoomOf(guest) {
  var room = null;
  var r = 0;
  while (r < guest.received.length) {
    if (guest.received[r].type === 'room') { room = guest.received[r]; }
    r = r + 1;
  }
  return room;
}

// 受信メッセージのうち type === 'room' の件数を返す
function roomCountOf(guest) {
  var n = 0;
  var r = 0;
  while (r < guest.received.length) {
    if (guest.received[r].type === 'room') { n = n + 1; }
    r = r + 1;
  }
  return n;
}

// 段階7-B8a: スロット配列の colorIdx に重複がないかを返す（重複があれば false）
function slotsColorsUnique(slots) {
  var seen = {};
  var i = 0;
  while (i < slots.length) {
    if (seen[slots[i].colorIdx] === true) { return false; }
    seen[slots[i].colorIdx] = true;
    i = i + 1;
  }
  return true;
}

// 受信メッセージのうち type === 'welcome' の件数を返す
function welcomeCountOf(guest) {
  var n = 0;
  var r = 0;
  while (r < guest.received.length) {
    if (guest.received[r].type === 'welcome') { n = n + 1; }
    r = r + 1;
  }
  return n;
}

// 最後の welcome メッセージを返す（無ければ null）
function lastWelcomeOf(guest) {
  var wel = null;
  var r = 0;
  while (r < guest.received.length) {
    if (guest.received[r].type === 'welcome') { wel = guest.received[r]; }
    r = r + 1;
  }
  return wel;
}

// 受信メッセージのうち type === 'roster' の件数を返す
function rosterCountOf(guest) {
  var n = 0;
  var r = 0;
  while (r < guest.received.length) {
    if (guest.received[r].type === 'roster') { n = n + 1; }
    r = r + 1;
  }
  return n;
}

// ロビーと raw ゲストを step 進め、ゲストが room を 1 通以上受信するまで待つ
function waitRoom(lobby, guest, clk, maxSteps) {
  var steps = 0;
  while (steps < maxSteps && roomCountOf(guest) === 0) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    steps = steps + 1;
  }
  return steps;
}

// raw ゲストの後始末：接続を閉じ、配送させてからロビーを破棄する
function cleanup(lobby, guest) {
  if (guest !== null && guest.conn !== null) {
    try { guest.conn.close(); } catch (e) {}
    pump();
  }
  lobby.tick();
  pump();
  lobby.destroy();
  pump();
}

// ============================================================
// RM-1〜RM-9 部屋情報 / 確定・解除（段階6-4a）
// ============================================================

countGroup('RM-1 オプション未指定', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(1));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'RM-1 status=open (実際=' + lobby.state().status + ')');

  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var steps = waitRoom(lobby, g0, clk, 200);
  check(g0.conn !== null, 'RM-1 ゲスト接続完了 (g0.conn!==null)');
  check(roomCountOf(g0) === 1, 'RM-1 room は参加直後に 1 通 (実際=' + roomCountOf(g0) + ')');

  var room = lastRoomOf(g0);
  check(room !== null, 'RM-1 room メッセージ存在');
  if (room !== null) {
    check(room.confirmed === false, 'RM-1 confirmed===false (実際=' + room.confirmed + ')');
    check(room.you === 1, 'RM-1 you===1 (実際=' + room.you + ')');
    check(room.pending.length === 0, 'RM-1 pending===[] (実際=' + room.pending.length + ')');
    check(room.swapped === undefined, 'RM-1 swapped は付かない (実際=' + JSON.stringify(room.swapped) + ')');
    check(room.slots.length === 2, 'RM-1 slots 長さ2 (実際=' + room.slots.length + ')');
    if (room.slots.length >= 2) {
      check(room.slots[0].kind === 'host' && room.slots[0].name === 'ホスト' && room.slots[0].control === 'arrows' && room.slots[0].colorIdx === 0 && room.slots[0].ready === true, 'RM-1 slots[0]={kind:host,name:ホスト,control:arrows,colorIdx:0,ready:true} (実際=' + JSON.stringify(room.slots[0]) + ')');
      check(room.slots[1].kind === 'guest' && room.slots[1].name === 'g0' && room.slots[1].control === 'arrows' && room.slots[1].colorIdx === 1 && room.slots[1].ready === false, 'RM-1 slots[1]={kind:guest,name:g0,control:arrows,colorIdx:1,ready:false} (実際=' + JSON.stringify(room.slots[1]) + ')');
    }
  }

  // 状態が変わらない tick を重ねても room が増えない（重複送信抑制）
  var before = roomCountOf(g0);
  var i = 0;
  while (i < 30) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    i = i + 1;
  }
  check(roomCountOf(g0) === before, 'RM-1 変化なし tick 後も room 件数不変 (前=' + before + ' 後=' + roomCountOf(g0) + ')');

  cleanup(lobby, g0);
});

countGroup('RM-2 getHostSlots 指定', function () {

  // ----- (a) 2行指定: colorIdx 0 と 2 → ゲストは colorIdx 1、2人目のゲストは colorIdx 3 -----
  (function () {
    var clk = { v: 250000 };
    LTS.rng.setSource(mulberry32(3));
    var rows = [
      { name: 'ホストA', control: 'arrows', colorIdx: 0 },
      { name: 'ホストB', control: 'arrows', colorIdx: 2 }
    ];
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      getHostSlots: function () { return rows.slice(); },
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
    var steps = 0;
    while (steps < 300 && roomCountOf(g1) === 0) {
      pump();
      lobby.tick();
      pump();
      clk.v = clk.v + 33;
      steps = steps + 1;
    }
    var g0room = lastRoomOf(g0);
    var g1room = lastRoomOf(g1);
    check(g0.conn !== null && g1.conn !== null, 'RM-2(a) ゲスト2名接続完了');
    check(g0room !== null, 'RM-2(a) g0 room 受信');
    check(g1room !== null, 'RM-2(a) g1 room 受信');
    if (g0room !== null) {
      check(g0room.slots.length === 4, 'RM-2(a) g0 slots 長さ4 (実際=' + g0room.slots.length + ')');
      check(g0room.you === 2, 'RM-2(a) g0 you===2 (実際=' + g0room.you + ')');
      check(g0room.slots[0].kind === 'host' && g0room.slots[0].name === 'ホストA' && g0room.slots[0].colorIdx === 0, 'RM-2(a) slots[0]=ホストA colorIdx 0');
      check(g0room.slots[1].kind === 'host' && g0room.slots[1].name === 'ホストB' && g0room.slots[1].colorIdx === 2, 'RM-2(a) slots[1]=ホストB colorIdx 2');
      check(g0room.slots[2].kind === 'guest' && g0room.slots[2].name === 'g0' && g0room.slots[2].colorIdx === 1 && g0room.slots[2].ready === false, 'RM-2(a) g0 スロット colorIdx 1 ready false');
      check(g0room.slots.length >= 4 && g0room.slots[3].kind === 'guest' && g0room.slots[3].name === 'g1' && g0room.slots[3].colorIdx === 3, 'RM-2(a) g1 スロット colorIdx 3 (実際=' + JSON.stringify(g0room.slots) + ')');
    }
    if (g1room !== null) {
      check(g1room.you === 3, 'RM-2(a) g1 you===3 (実際=' + g1room.you + ')');
      check(g1room.slots.length === 4, 'RM-2(a) g1 slots 長さ4');
      check(g1room.slots.length >= 4 && g1room.slots[3].name === 'g1' && g1room.slots[3].colorIdx === 3, 'RM-2(a) g1 自身のスロット colorIdx 3 (実際=' + JSON.stringify(g1room.slots) + ')');
    }
    cleanup(lobby, g0);
    cleanup(lobby, g1);
  })();

  // ----- (b) 不正行の整形: name 不正/control 不正/colorIdx 6(範囲外)/重複 colorIdx -----
  (function () {
    var clk = { v: 250000 };
    LTS.rng.setSource(mulberry32(4));
    var badRows = [
      { name: 123, control: 'a b', colorIdx: 6 },
      { name: '名前OK', control: 'arrows', colorIdx: 0 },
      { name: '重複色', control: 'arrows', colorIdx: 0 }
    ];
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      getHostSlots: function () { return badRows.slice(); },
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    waitRoom(lobby, g0, clk, 200);
    var room = lastRoomOf(g0);
    check(room !== null, 'RM-2(b) room 受信');
    if (room !== null) {
      check(room.slots.length === 4, 'RM-2(b) slots 長さ4 (ホスト3行+ゲスト1行) (実際=' + room.slots.length + ')');
      check(room.slots[0].kind === 'host' && room.slots[0].name === 'ホスト' && room.slots[0].control === 'arrows' && room.slots[0].colorIdx === 0 && room.slots[0].ready === true, 'RM-2(b) slots[0] 既定ホスト行 (実際=' + JSON.stringify(room.slots[0]) + ')');
      check(room.slots[1].kind === 'host' && room.slots[1].name === '名前OK' && room.slots[1].control === 'arrows' && room.slots[1].colorIdx === 1, 'RM-2(b) slots[1] name 採用 colorIdx 重配 (実際=' + JSON.stringify(room.slots[1]) + ')');
      check(room.slots[2].kind === 'host' && room.slots[2].name === '重複色' && room.slots[2].control === 'arrows' && room.slots[2].colorIdx === 2, 'RM-2(b) slots[2] colorIdx 重配 (実際=' + JSON.stringify(room.slots[2]) + ')');
      check(room.slots[3].kind === 'guest' && room.slots[3].name === 'g0' && room.slots[3].control === 'arrows' && room.slots[3].colorIdx === 3 && room.you === 3, 'RM-2(b) ゲスト colorIdx 3 you 3 (実際=' + JSON.stringify(room.slots[3]) + ' you=' + room.you + ')');
    }
    cleanup(lobby, g0);
  })();

  // ----- (c) getHostSlots が例外 / 空配列 / 非配列 のときは既定の 1 行 -----
  (function () {
    var checkDefault = function (getHostSlots, label) {
      var clk = { v: 250000 };
      LTS.rng.setSource(mulberry32(7));
      var lobby = LTS.netlobby.createHostLobby({
        maxGuests: 2,
        now: function () { return clk.v; },
        random: function () { return 0; },
        Peer: FakePeer,
        getHostSlots: getHostSlots,
        onChange: function () {}
      });
      pump(); pump();
      var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
      waitRoom(lobby, g0, clk, 200);
      var room = lastRoomOf(g0);
      check(room !== null && room.slots.length === 2 && room.slots[0].kind === 'host' && room.slots[0].name === 'ホスト' && room.slots[0].colorIdx === 0 && room.slots[1].kind === 'guest' && room.slots[1].name === 'g0' && room.slots[1].colorIdx === 1, label + ' 既定の1行+ゲスト (実際=' + (room !== null ? JSON.stringify(room.slots) : 'null') + ')');
      cleanup(lobby, g0);
    };
    checkDefault(function () { throw new Error('boom'); }, 'RM-2(c) 例外');
    checkDefault(function () { return []; }, 'RM-2(c) 空配列');
    checkDefault(function () { return 'not-array'; }, 'RM-2(c) 非配列');
  })();

  // ----- (d) 行が多すぎる場合は ROOM_MAX_PLAYERS - 1 (=5) に切り詰め -----
  (function () {
    var clk = { v: 250000 };
    LTS.rng.setSource(mulberry32(8));
    var manyRows = [];
    var i = 0;
    while (i < 8) {
      manyRows.push({ name: 'H' + i, control: 'arrows', colorIdx: i % 6 });
      i = i + 1;
    }
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      getHostSlots: function () { return manyRows; },
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    waitRoom(lobby, g0, clk, 200);
    var room = lastRoomOf(g0);
    var hostRows = 0;
    var s = 0;
    if (room !== null) {
      while (s < room.slots.length && room.slots[s].kind === 'host') { hostRows = hostRows + 1; s = s + 1; }
    }
    check(hostRows === 5, 'RM-2(d) ホスト行は ROOM_MAX_PLAYERS-1=5 に切り詰め (実際=' + hostRows + ')');
    cleanup(lobby, g0);
  })();
});

countGroup('RM-3 重複送信抑制', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(5));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var steps = waitRoom(lobby, g0, clk, 200);
  check(g0.conn !== null, 'RM-3 ゲスト接続完了');
  check(roomCountOf(g0) === 1, 'RM-3 参加直後 room は 1 通 (実際=' + roomCountOf(g0) + ')');

  // 状態変化なしの tick を重ねても room は増えない
  var i = 0;
  while (i < 30) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    i = i + 1;
  }
  check(roomCountOf(g0) === 1, 'RM-3 変化なし tick 後も room は 1 通 (実際=' + roomCountOf(g0) + ')');

  // ゲストが増えると、既存ゲストにも更新済みの room が届く（you は変わらず slots が増える）
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  steps = 0;
  while (steps < 300 && roomCountOf(g1) === 0) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    steps = steps + 1;
  }
  var g0room = lastRoomOf(g0);
  var g1room = lastRoomOf(g1);
  check(g1room !== null, 'RM-3 g1 room 受信');
  if (g0room !== null) {
    check(g0room.you === 1, 'RM-3 g0 you 不変=1 (実際=' + g0room.you + ')');
    check(g0room.slots.length === 3, 'RM-3 g0 slots 長さ3 (実際=' + g0room.slots.length + ')');
    check(g0room.slots.length >= 3 && g0room.slots[2].name === 'g1', 'RM-3 g0 slots[2]===g1 (実際=' + (g0room.slots[2] ? g0room.slots[2].name : 'undefined') + ')');
  }
  if (g1room !== null) {
    check(g1room.you === 2, 'RM-3 g1 you===2 (実際=' + g1room.you + ')');
    check(g1room.slots.length === 3, 'RM-3 g1 slots 長さ3');
  }
  cleanup(lobby, g0);
  cleanup(lobby, g1);
});

countGroup('RM-4 confirm', function () {

  // ----- (a) open かつゲスト 1 人以上で true; 全ゲストに confirmed:true の room が届く -----
  (function () {
    var clk = { v: 250000 };
    LTS.rng.setSource(mulberry32(9));
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    waitRoom(lobby, g0, clk, 200);
    var before = roomCountOf(g0);

    var ret = lobby.confirm();
    pump();
    check(ret === true, 'RM-4(a) confirm 戻り値 true (実際=' + ret + ')');
    check(lobby.state().error === null, 'RM-4(a) confirm 後 error===null');
    check(lobby.roomState().confirmed === true, 'RM-4(a) roomState().confirmed===true');

    var confirmedRoom = null;
    var r = 0;
    while (r < g0.received.length) {
      if (g0.received[r].type === 'room' && g0.received[r].confirmed === true) { confirmedRoom = g0.received[r]; break; }
      r = r + 1;
    }
    check(confirmedRoom !== null, 'RM-4(a) ゲストに confirmed:true の room が届く');

    // 二重 confirm: true を返し、追加の room は送られない
    var ret2 = lobby.confirm();
    pump();
    check(ret2 === true, 'RM-4(a) 二重 confirm 戻り値 true');
    check(roomCountOf(g0) === before + 1, 'RM-4(a) 二重 confirm 後も room 件数不変 (前=' + (before + 1) + ' 後=' + roomCountOf(g0) + ')');

    cleanup(lobby, g0);
  })();

  // ----- (b) ゲスト 0 人は false で error==='no-guests' -----
  (function () {
    var clk = { v: 250000 };
    LTS.rng.setSource(mulberry32(10));
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    check(lobby.state().status === 'open', 'RM-4(b) 前提 status=open');
    var ret = lobby.confirm();
    check(ret === false, 'RM-4(b) ゲスト0人 confirm 戻り値 false');
    check(lobby.state().error === 'no-guests', 'RM-4(b) error===no-guests (実際=' + String(lobby.state().error) + ')');
    check(lobby.roomState().confirmed === false, 'RM-4(b) roomState().confirmed===false');
    lobby.destroy();
  })();

  // ----- (c) open でない状態（playing）は false で error==='not-open' -----
  (function () {
    var clk = { v: 250000 };
    LTS.rng.setSource(mulberry32(11));
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    waitRoom(lobby, g0, clk, 200);
    LTS.rng.setSource(mulberry32(12));
    var sess = lobby.start(makeSettings(2));
    check(sess !== null, 'RM-4(c) start 非 null');
    check(lobby.state().status === 'playing', 'RM-4(c) 前提 status=playing');
    var ret = lobby.confirm();
    check(ret === false, 'RM-4(c) playing 中 confirm 戻り値 false');
    check(lobby.state().error === 'not-open', 'RM-4(c) error===not-open (実際=' + String(lobby.state().error) + ')');
    check(lobby.roomState().confirmed === false, 'RM-4(c) roomState().confirmed===false');
    if (sess !== null) { sess.destroy(); }
    cleanup(lobby, g0);
  })();
});

countGroup('RM-5 unconfirm', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(13));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);

  check(lobby.confirm() === true, 'RM-5 前提 confirm 成功');
  check(lobby.roomState().confirmed === true, 'RM-5 前提 confirmed===true');
  var before = roomCountOf(g0);

  lobby.unconfirm();
  pump();
  check(lobby.roomState().confirmed === false, 'RM-5 unconfirm 後 confirmed===false');
  var unconfirmedRoom = null;
  var r = 0;
  while (r < g0.received.length) {
    if (g0.received[r].type === 'room' && g0.received[r].confirmed === false) { unconfirmedRoom = g0.received[r]; }
    r = r + 1;
  }
  check(unconfirmedRoom !== null, 'RM-5 confirmed:false の room が届く');
  check(roomCountOf(g0) === before + 2, 'RM-5 confirm+unconfirm で room 2 通追加 (前=' + before + ' 後=' + roomCountOf(g0) + ')');

  // 未確認での unconfirm は何も送らない
  var before2 = roomCountOf(g0);
  lobby.unconfirm();
  check(roomCountOf(g0) === before2, 'RM-5 未確認での unconfirm は room を送らない (前=' + before2 + ' 後=' + roomCountOf(g0) + ')');

  cleanup(lobby, g0);
});

countGroup('RM-6 確定中にゲストが全員抜けると自動解除', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(14));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.confirm() === true, 'RM-6 前提 confirm 成功');
  check(lobby.roomState().confirmed === true, 'RM-6 前提 confirmed===true');

  // ゲストが抜ける
  g0.conn.close();
  pump();
  lobby.tick();
  pump();

  check(lobby.state().guests.length === 0, 'RM-6 ゲスト切断後 guests 0件 (実際=' + lobby.state().guests.length + ')');
  check(lobby.roomState().confirmed === false, 'RM-6 確定が自動解除され roomState().confirmed===false');
  check(lobby.state().error === null, 'RM-6 エラーはクリアされている');

  lobby.destroy();
  pump();
});

countGroup('RM-7 returnToRoom で確定維持・ready 戻し・room 再送', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(15));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.confirm() === true, 'RM-7 前提 confirm 成功');
  check(lobby.roomState().confirmed === true, 'RM-7 前提 confirmed===true');

  var before = roomCountOf(g0);  // 参加 1 通 + confirm 1 通 = 2 通

  LTS.rng.setSource(mulberry32(16));
  var sess = lobby.start(makeSettings(2));
  check(sess !== null, 'RM-7 start 非 null');
  check(lobby.state().status === 'playing', 'RM-7 前提 status=playing');

  var ret = lobby.returnToRoom();
  check(ret === true, 'RM-7 returnToRoom 戻り値 true (実際=' + ret + ')');
  check(lobby.state().status === 'open', 'RM-7 returnToRoom 後 status=open');
  // 確定は維持される
  check(lobby.roomState().confirmed === true, 'RM-7 returnToRoom 後も confirmed===true');
  // ready は全員 false
  var st = lobby.roomState();
  var guestReadyFalse = true;
  var g = 0;
  while (g < st.slots.length) {
    if (st.slots[g].kind === 'guest' && st.slots[g].ready !== false) { guestReadyFalse = false; }
    g = g + 1;
  }
  check(guestReadyFalse, 'RM-7 returnToRoom 後 ゲストの ready は全員 false');

  // roomLastKey リセットにより room が再送される
  var i = 0;
  var resent = false;
  while (i < 30 && !resent) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    i = i + 1;
    if (roomCountOf(g0) > before) { resent = true; }
  }
  check(resent, 'RM-7 returnToRoom 後 room が再送される (前=' + before + ' 後=' + roomCountOf(g0) + ')');
  var last = lastRoomOf(g0);
  check(last !== null && last.confirmed === true, 'RM-7 再送された room の confirmed===true');

  if (sess !== null) { sess.destroy(); }
  cleanup(lobby, g0);
});

countGroup('RM-8 roomState 不変性と destroy', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(17));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);

  var s1 = lobby.roomState();
  var s2 = lobby.roomState();
  check(s1 !== s2, 'RM-8 roomState は毎回新しいオブジェクト');
  check(JSON.stringify(s1) === JSON.stringify(s2), 'RM-8 2 回の roomState 内容は同一');

  // 戻り値を書き換えても内部に影響しない
  s1.confirmed = true;
  if (s1.slots.length > 0) { s1.slots[0].name = '書き換え'; }
  var s3 = lobby.roomState();
  check(s3.confirmed === false, 'RM-8 書き換え後も内部 confirmed は false');
  check(s3.slots.length > 0 && s3.slots[0].name !== '書き換え', 'RM-8 書き換え後も内部 slots に影響なし');

  // destroy 後も例外を出さず confirmed===false
  var threw = false;
  try { lobby.destroy(); } catch (e) { threw = true; }
  check(threw === false, 'RM-8 destroy 例外なし');
  var s4 = lobby.roomState();
  check(s4.confirmed === false, 'RM-8 destroy 後 roomState().confirmed===false');

  pump(); // destroy の close イベントを配送
});

countGroup('RM-9 既存挙動の不変（roster 件数）', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(18));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var steps = 0;
  var rosterOk = false;
  while (steps < 200 && !rosterOk) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    steps = steps + 1;
    var r = 0;
    while (r < g0.received.length) {
      if (g0.received[r].type === 'roster') { rosterOk = true; break; }
      r = r + 1;
    }
  }
  check(g0.conn !== null, 'RM-9 ゲスト接続完了');
  check(rosterCountOf(g0) === 1, 'RM-9 room 追加後も roster 件数は従来どおり 1 件 (実際=' + rosterCountOf(g0) + ')');
  var names = lobby.state().guests.map(function (g) { return g.name; });
  check(JSON.stringify(names) === JSON.stringify(['g0']), 'RM-9 state().guests はゲストのみ (実際=' + JSON.stringify(names) + ')');

  cleanup(lobby, g0);
});

// ============================================================
// RS-1 control 変更（段階6-4b）
// ============================================================
countGroup('RS-1 control 変更', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(1));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(g0.conn !== null, 'RS-1 ゲスト接続完了');

  check(lobby.roomState().slots[1].control === 'arrows', 'RS-1 初期 control===arrows');

  g0.transport.send({ type: 'roomSet', control: 'wasd' });
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  check(lobby.roomState().slots[1].control === 'wasd', 'RS-1 control===wasd (実際=' + lobby.roomState().slots[1].control + ')');
  check(roomCountOf(g0) >= 2, 'RS-1 g0 room 更新 (件数=' + roomCountOf(g0) + ')');

  g0.transport.send({ type: 'roomSet', control: 'cpu' });
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  check(lobby.roomState().slots[1].control === 'cpu', 'RS-1 control===cpu');

  var beforeInvalid = roomCountOf(g0);
  g0.transport.send({ type: 'roomSet', control: 'a b' });
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  check(lobby.roomState().slots[1].control === 'cpu', 'RS-1 "a b" 不採用');
  check(roomCountOf(g0) === beforeInvalid, 'RS-1 "a b" room 不送信');

  g0.transport.send({ type: 'roomSet', control: 'mouse2' });
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  check(lobby.roomState().slots[1].control === 'cpu', 'RS-1 "mouse2" 不採用');

  g0.transport.send({ type: 'roomSet', control: '' });
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  check(lobby.roomState().slots[1].control === 'cpu', 'RS-1 "" 不採用');

  var controlIds = ['arrows', 'wasd', 'numpad', 'ijkl', 'gamepad', 'mouse', 'touch'];
  var c = 0;
  while (c < controlIds.length) {
    g0.transport.send({ type: 'roomSet', control: controlIds[c] });
    pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
    check(lobby.roomState().slots[1].control === controlIds[c], 'RS-1 control===' + controlIds[c] + ' 採用');
    c = c + 1;
  }

  cleanup(lobby, g0);
});

// ============================================================
// RS-2 色の交換
// ============================================================
countGroup('RS-2 色の交換', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(2));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  waitRoom(lobby, g0, clk, 200);
  waitRoom(lobby, g1, clk, 200);

  check(lobby.roomState().slots[1].colorIdx === 1, 'RS-2 g0 初期 colorIdx 1');
  check(lobby.roomState().slots[2].colorIdx === 2, 'RS-2 g1 初期 colorIdx 2');

  g0.transport.send({ type: 'roomSet', colorIdx: 2 });
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;

  var st = lobby.roomState();
  check(st.slots[1].colorIdx === 2, 'RS-2 g0 colorIdx 2');
  check(st.slots[2].colorIdx === 1, 'RS-2 g1 colorIdx 1');

  var g1room = lastRoomOf(g1);
  check(g1room !== null && g1room.swapped === true, 'RS-2 g1 room swapped===true (実際=' + JSON.stringify(g1room && g1room.swapped) + ')');
  var g0room = lastRoomOf(g0);
  check(g0room !== null && g0room.swapped === undefined, 'RS-2 g0 room swapped 未付与');

  cleanup(lobby, g0);
  cleanup(lobby, g1);
});

// ============================================================
// RS-3 未使用の色
// ============================================================
countGroup('RS-3 未使用の色', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(3));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  waitRoom(lobby, g0, clk, 200);
  waitRoom(lobby, g1, clk, 200);

  check(lobby.roomState().slots[1].colorIdx === 1, 'RS-3 g0 初期 colorIdx 1');
  check(lobby.roomState().slots[2].colorIdx === 2, 'RS-3 g1 初期 colorIdx 2');

  g0.transport.send({ type: 'roomSet', colorIdx: 5 });
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;

  var st = lobby.roomState();
  check(st.slots[1].colorIdx === 5, 'RS-3 g0 colorIdx 5');
  check(st.slots[2].colorIdx === 2, 'RS-3 g1 不変 colorIdx 2');
  var g0room = lastRoomOf(g0);
  check(g0room !== null && g0room.swapped === undefined, 'RS-3 g0 room swapped 未付与');
  var g1room = lastRoomOf(g1);
  check(g1room !== null && g1room.swapped === undefined, 'RS-3 g1 room swapped 未付与');

  cleanup(lobby, g0);
  cleanup(lobby, g1);
});

// ============================================================
// RS-4 同じ色の要求
// ============================================================
countGroup('RS-4 同じ色の要求', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(4));
  var changeCount = 0;
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () { changeCount = changeCount + 1; }
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);

  var before = roomCountOf(g0);
  var beforeChange = changeCount;
  g0.transport.send({ type: 'roomSet', colorIdx: 1 });
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  check(roomCountOf(g0) === before, 'RS-4 同じ色要求で room 不送信 (前=' + before + ' 後=' + roomCountOf(g0) + ')');
  check(lobby.roomState().slots[1].colorIdx === 1, 'RS-4 colorIdx 不変');
  check(changeCount === beforeChange, 'RS-4 同じ色要求で onChange 呼び出しなし (前=' + beforeChange + ' 後=' + changeCount + ')');

  cleanup(lobby, g0);
});

// ============================================================
// RS-5 ホスト行の色の要求
// ============================================================
countGroup('RS-5 ホスト行の色の要求', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(5));
  var rows = [
    { name: 'ホストA', control: 'arrows', colorIdx: 0 },
    { name: 'ホストB', control: 'arrows', colorIdx: 2 }
  ];
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    getHostSlots: function () { return rows.slice(); },
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);

  // 段階7-B8a: ゲストがホスト行の色を要求すると、そのホスト行と色を入れ替える。
  // 1回目: g0(要求前の色1)がホスト行0の色0を要求 → ホスト行0=1、g0=0
  var beforeColor = lobby.roomState().slots[2].colorIdx;
  var otherBefore = lobby.roomState().slots[1].colorIdx;
  var before = roomCountOf(g0);
  g0.transport.send({ type: 'roomSet', colorIdx: 0 });
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  var st1 = lobby.roomState();
  check(st1.slots[0].colorIdx === beforeColor, 'RS-5 ホスト行色0 要求で ホスト行0 が要求前のゲスト色になる (期待=' + beforeColor + ' 実際=' + st1.slots[0].colorIdx + ')');
  check(st1.slots[2].colorIdx === 0, 'RS-5 g0 colorIdx 0 (要求した色) (実際=' + st1.slots[2].colorIdx + ')');
  check(roomCountOf(g0) === before + 1, 'RS-5 ホスト行色0 要求で room 送信 (前=' + before + ' 後=' + roomCountOf(g0) + ')');
  check(slotsColorsUnique(st1.slots), 'RS-5 ホスト行色0 要求後 全スロットの色が重複しない (実際=' + JSON.stringify(st1.slots.map(function (s) { return s.colorIdx; })) + ')');
  check(st1.slots[1].colorIdx === otherBefore, 'RS-5 ホスト行色0 要求で 対象外のホスト行1 の色は不変 (期待=' + otherBefore + ' 実際=' + st1.slots[1].colorIdx + ')');

  // 2回目: g0(要求前の色0)がホスト行1の色2を要求 → ホスト行1=0、g0=2
  var beforeColor2 = lobby.roomState().slots[2].colorIdx;
  var otherBefore2 = lobby.roomState().slots[0].colorIdx;
  var before2 = roomCountOf(g0);
  g0.transport.send({ type: 'roomSet', colorIdx: 2 });
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  var st2 = lobby.roomState();
  check(st2.slots[1].colorIdx === beforeColor2, 'RS-5 ホスト行色2 要求で ホスト行1 が要求前のゲスト色になる (期待=' + beforeColor2 + ' 実際=' + st2.slots[1].colorIdx + ')');
  check(st2.slots[2].colorIdx === 2, 'RS-5 g0 colorIdx 2 (要求した色) (実際=' + st2.slots[2].colorIdx + ')');
  check(roomCountOf(g0) === before2 + 1, 'RS-5 ホスト行色2 要求で room 送信 (前=' + before2 + ' 後=' + roomCountOf(g0) + ')');
  check(slotsColorsUnique(st2.slots), 'RS-5 ホスト行色2 要求後 全スロットの色が重複しない (実際=' + JSON.stringify(st2.slots.map(function (s) { return s.colorIdx; })) + ')');
  check(st2.slots[0].colorIdx === otherBefore2, 'RS-5 ホスト行色2 要求で 対象外のホスト行0 の色は不変 (期待=' + otherBefore2 + ' 実際=' + st2.slots[0].colorIdx + ')');

  // ホスト行が1行(色0)、ゲスト2人(g0=1, g1=2)で、g1 がホスト行色0 を要求
  (function () {
    var clk2 = { v: 250000 };
    LTS.rng.setSource(mulberry32(20));
    var rows2 = [
      { name: 'ホストA', control: 'arrows', colorIdx: 0 }
    ];
    var lobby2 = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk2.v; },
      random: function () { return 0.04; },
      Peer: FakePeer,
      getHostSlots: function () { return rows2.slice(); },
      onChange: function () {}
    });
    pump(); pump();
    var g0b = rawGuest(lobby2.state().roomId, clk2, 'g0');
    var g1b = rawGuest(lobby2.state().roomId, clk2, 'g1');
    waitRoom(lobby2, g0b, clk2, 200);
    waitRoom(lobby2, g1b, clk2, 200);
    pump(); lobby2.tick(); pump(); clk2.v = clk2.v + 33;
    check(lobby2.roomState().slots[1].colorIdx === 1, 'RS-5b g0 初期 colorIdx 1');
    check(lobby2.roomState().slots[2].colorIdx === 2, 'RS-5b g1 初期 colorIdx 2');
    // g0 を未使用色 3 にしてから g1 がホスト行色0 を要求すると、swapColor でホストと入れ替えられる
    // (ゲストの colorIdx がホストの元の色 0、ホストの colorIdx が g1 の元の色 2)。
    // roomSlots の再割り当てで g1 の色が元に戻らない（変異 g で検出）
    var beforeG0 = roomCountOf(g0b);
    g0b.transport.send({ type: 'roomSet', colorIdx: 3 });
    pump(); lobby2.tick(); pump(); clk2.v = clk2.v + 33;
    check(lobby2.roomState().slots[1].colorIdx === 3, 'RS-5b g0 colorIdx 3 (実際=' + lobby2.roomState().slots[1].colorIdx + ')');
    var before1 = roomCountOf(g1b);
    g1b.transport.send({ type: 'roomSet', colorIdx: 0 });
    pump(); lobby2.tick(); pump(); clk2.v = clk2.v + 33;
    check(lobby2.roomState().slots[2].colorIdx === 0, 'RS-5b g1 ホスト行色0 要求で colorIdx 0 に交換 (実際=' + lobby2.roomState().slots[2].colorIdx + ')');
    check(lobby2.roomState().slots[0].colorIdx === 2, 'RS-5b g1 ホスト行色0 要求で ホスト colorIdx 2 に交換 (実際=' + lobby2.roomState().slots[0].colorIdx + ')');
    check(roomCountOf(g1b) === before1 + 1, 'RS-5b g1 ホスト行色0 要求で room 送信 (count=' + roomCountOf(g1b) + ')');
    cleanup(lobby2, g0b);
    cleanup(lobby2, g1b);
  })();

  cleanup(lobby, g0);
});

// ============================================================
// HS-1〜HS-7 ゲストがホストの色を選んだとき交換（段階6-11b-2a）+ hostSwapped/takeSwapped
// ============================================================

// ホスト行1行(getHostSlots の colorIdx=hostColor)のロビーを作り、ゲストが1人参加するまで進める。
function hsLobby(hostColor) {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(1000 + hostColor));
  var rows = [{ name: 'ホストH', control: 'arrows', colorIdx: hostColor }];
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    getHostSlots: function () { return rows.slice(); },
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'HS 前提 status=open (hostColor=' + hostColor + ')');
  return { lobby: lobby, clk: clk };
}

countGroup('HS-1 ゲスト(色1)がホスト色(0)を要求→交換', function () {
  var h = hsLobby(0);
  var lobby = h.lobby;
  var g0 = rawGuest(lobby.state().roomId, h.clk, 'g0');
  waitRoom(lobby, g0, h.clk, 200);
  check(lobby.roomState().slots[0].colorIdx === 0, 'HS-1 初期ホスト colorIdx 0');
  check(lobby.roomState().slots[1].colorIdx === 1, 'HS-1 初期ゲスト0 colorIdx 1');

  // ゲスト0(色1)がホスト色0を要求 → 交換: ゲスト=0(ホストの元の色)、ホスト=1(ゲストの元の色)
  var before = roomCountOf(g0);
  g0.transport.send({ type: 'roomSet', colorIdx: 0 });
  pump(); lobby.tick(); pump(); h.clk.v = h.clk.v + 33;
  check(roomCountOf(g0) === before + 1, 'HS-1 room 送信 (count=' + roomCountOf(g0) + ')');
  var r = lastRoomOf(g0);
  check(r !== null && r.slots[0].colorIdx === 1, 'HS-1 ゲストの room ホスト colorIdx 1 (実際=' + String(r !== null ? r.slots[0].colorIdx : null) + ')');
  check(r !== null && r.slots[1].colorIdx === 0, 'HS-1 ゲストの room ゲスト0 colorIdx 0 (実際=' + String(r !== null ? r.slots[1].colorIdx : null) + ')');
  check(lobby.roomState().slots[0].colorIdx === 1, 'HS-1 roomState ホスト colorIdx 1');
  check(lobby.roomState().slots[1].colorIdx === 0, 'HS-1 roomState ゲスト0 colorIdx 0');
  check(lobby.takeSwapped() === true, 'HS-1 takeSwapped() 1回目 true');
  check(lobby.takeSwapped() === false, 'HS-1 takeSwapped() 2回目 false');

  cleanup(lobby, g0);
});

countGroup('HS-2 ホスト色が0以外(getHostSlots で2)でも交換成立', function () {
  var h = hsLobby(2);
  var lobby = h.lobby;
  var g0 = rawGuest(lobby.state().roomId, h.clk, 'g0');
  waitRoom(lobby, g0, h.clk, 200);
  // 初期: ホスト color 2, ゲスト0 color 0 (最小未使用)
  check(lobby.roomState().slots[0].colorIdx === 2, 'HS-2 初期ホスト colorIdx 2');
  check(lobby.roomState().slots[1].colorIdx === 0, 'HS-2 初期ゲスト0 colorIdx 0');

  // ゲスト0(色0)がホスト色2を要求 → 交換: ホスト=0, ゲスト=2
  g0.transport.send({ type: 'roomSet', colorIdx: 2 });
  pump(); lobby.tick(); pump(); h.clk.v = h.clk.v + 33;
  check(lobby.roomState().slots[0].colorIdx === 0, 'HS-2 交換後ホスト colorIdx 0');
  check(lobby.roomState().slots[1].colorIdx === 2, 'HS-2 交換後ゲスト0 colorIdx 2');
  var r = lastRoomOf(g0);
  check(r !== null && r.slots[1].colorIdx === 2, 'HS-2 ゲストの room ゲスト0 colorIdx 2 (実際=' + String(r !== null ? r.slots[1].colorIdx : null) + ')');
  check(r !== null && r.slots[0].colorIdx === 0, 'HS-2 ゲストの room ホスト colorIdx 0 (実際=' + String(r !== null ? r.slots[0].colorIdx : null) + ')');
  check(lobby.takeSwapped() === true, 'HS-2 takeSwapped() 1回目 true');
  check(lobby.takeSwapped() === false, 'HS-2 takeSwapped() 2回目 false');

  cleanup(lobby, g0);
});

countGroup('HS-3 未使用色への変更では takeSwapped false、ホスト色不変', function () {
  var h = hsLobby(0);
  var lobby = h.lobby;
  var g0 = rawGuest(lobby.state().roomId, h.clk, 'g0');
  waitRoom(lobby, g0, h.clk, 200);
  check(lobby.roomState().slots[0].colorIdx === 0, 'HS-3 初期ホスト colorIdx 0');
  check(lobby.roomState().slots[1].colorIdx === 1, 'HS-3 初期ゲスト0 colorIdx 1');

  // 未使用色 2 への変更：色は変わるがホスト行との交換ではない
  g0.transport.send({ type: 'roomSet', colorIdx: 2 });
  pump(); lobby.tick(); pump(); h.clk.v = h.clk.v + 33;
  check(lobby.takeSwapped() === false, 'HS-3 takeSwapped() false');
  check(lobby.roomState().slots[0].colorIdx === 0, 'HS-3 ホスト colorIdx 不変');
  check(lobby.roomState().slots[1].colorIdx === 2, 'HS-3 ゲスト0 colorIdx 2');

  cleanup(lobby, g0);
});

countGroup('HS-4 ゲスト同士の交換では takeSwapped false、相手ゲストに swapped:true', function () {
  var h = hsLobby(0);
  var lobby = h.lobby;
  var g0 = rawGuest(lobby.state().roomId, h.clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, h.clk, 'g1');
  waitRoom(lobby, g0, h.clk, 200);
  waitRoom(lobby, g1, h.clk, 200);
  pump(); lobby.tick(); pump(); h.clk.v = h.clk.v + 33;
  check(lobby.roomState().slots[1].colorIdx === 1, 'HS-4 g0 初期 colorIdx 1');
  check(lobby.roomState().slots[2].colorIdx === 2, 'HS-4 g1 初期 colorIdx 2');

  var before1 = roomCountOf(g1);
  // g0 が g1 の色 2 を要求 → ゲスト同士で入れ替え (g0=2, g1=1)。takeSwapped は立たない。
  g0.transport.send({ type: 'roomSet', colorIdx: 2 });
  pump(); lobby.tick(); pump(); h.clk.v = h.clk.v + 33;
  check(lobby.takeSwapped() === false, 'HS-4 takeSwapped() false');
  check(lobby.roomState().slots[1].colorIdx === 2, 'HS-4 g0 colorIdx 2');
  check(lobby.roomState().slots[2].colorIdx === 1, 'HS-4 g1 colorIdx 1');
  var r1 = lastRoomOf(g1);
  check(r1 !== null && r1.swapped === true, 'HS-4 g1 の room swapped===true (実際=' + String(r1 !== null ? r1.swapped : null) + ')');
  check(roomCountOf(g1) === before1 + 1, 'HS-4 g1 room 送信 (count=' + roomCountOf(g1) + ')');

  cleanup(lobby, g0);
  cleanup(lobby, g1);
});

countGroup('HS-5 交換後に launch(confirm→start) で players[0].colorIdx が交換後ホスト色', function () {
  var h = hsLobby(0);
  var lobby = h.lobby;
  var g0 = rawGuest(lobby.state().roomId, h.clk, 'g0');
  waitRoom(lobby, g0, h.clk, 200);
  g0.transport.send({ type: 'roomSet', colorIdx: 0 });
  pump(); lobby.tick(); pump(); h.clk.v = h.clk.v + 33;
  check(lobby.roomState().slots[0].colorIdx === 1, 'HS-5 交換後ホスト colorIdx 1');
  check(lobby.takeSwapped() === true, 'HS-5 takeSwapped true');

  check(lobby.confirm() === true, 'HS-5 confirm 成功');
  var sess = lobby.start(makeSettings(2));
  check(sess !== null, 'HS-5 start セッション非 null');
  if (sess !== null) {
    check(sess.state.players[0].colorIdx === 1, 'HS-5 players[0].colorIdx===1 (実際=' + sess.state.players[0].colorIdx + ')');
    sess.destroy();
  }
  cleanup(lobby, g0);
});

countGroup('HS-6 returnToRoom 後もホスト色(hostOwn.colorIdx)が維持される', function () {
  var h = hsLobby(0);
  var lobby = h.lobby;
  var g0 = rawGuest(lobby.state().roomId, h.clk, 'g0');
  waitRoom(lobby, g0, h.clk, 200);
  g0.transport.send({ type: 'roomSet', colorIdx: 0 });
  pump(); lobby.tick(); pump(); h.clk.v = h.clk.v + 33;
  check(lobby.roomState().slots[0].colorIdx === 1, 'HS-6 交換後ホスト colorIdx 1');

  check(lobby.confirm() === true, 'HS-6 confirm 成功');
  var sess = lobby.start(makeSettings(2));
  check(sess !== null, 'HS-6 start セッション非 null');
  if (sess !== null) { sess.destroy(); }
  check(lobby.returnToRoom() === true, 'HS-6 returnToRoom===true');
  check(lobby.state().status === 'open', 'HS-6 status open (実際=' + lobby.state().status + ')');
  check(lobby.roomState().slots[0].colorIdx === 1, 'HS-6 returnToRoom 後ホスト colorIdx 1 (実際=' + lobby.roomState().slots[0].colorIdx + ')');

  cleanup(lobby, g0);
});

countGroup('HS-7 destroy 後は takeSwapped false で例外なし', function () {
  var h = hsLobby(0);
  var lobby = h.lobby;
  var g0 = rawGuest(lobby.state().roomId, h.clk, 'g0');
  waitRoom(lobby, g0, h.clk, 200);
  g0.transport.send({ type: 'roomSet', colorIdx: 0 });
  pump(); lobby.tick(); pump(); h.clk.v = h.clk.v + 33;
  check(lobby.takeSwapped() === true, 'HS-7 交換後 takeSwapped true');

  lobby.destroy();
  var threw = false;
  var v = false;
  try { v = lobby.takeSwapped(); } catch (e) { threw = true; }
  check(threw === false, 'HS-7 destroy 後 takeSwapped 例外なし');
  check(v === false, 'HS-7 destroy 後 takeSwapped false');

  cleanup(lobby, g0);
});

// ============================================================
// RS-6 swapped は1回だけ
// ============================================================
countGroup('RS-6 swapped は1回だけ', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(6));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  waitRoom(lobby, g0, clk, 200);
  waitRoom(lobby, g1, clk, 200);

  // g0 が colorIdx:2 → g1 の room に swapped:true
  g0.transport.send({ type: 'roomSet', colorIdx: 2 });
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  var g1room = lastRoomOf(g1);
  check(g1room !== null && g1room.swapped === true, 'RS-6 交換後 g1 room swapped===true');

  // 続けて g1 が control 変更 → g1 の room には swapped が付かない
  g1.transport.send({ type: 'roomSet', control: 'wasd' });
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  var g1room2 = lastRoomOf(g1);
  check(g1room2 !== null && g1room2.swapped === undefined, 'RS-6 control 変更後 g1 room swapped 未付与 (実際=' + JSON.stringify(g1room2 && g1room2.swapped) + ')');

  cleanup(lobby, g0);
  cleanup(lobby, g1);
});

// ============================================================
// RS-7 受付条件
// ============================================================
countGroup('RS-7 受付条件', function () {
  // open のままでも受け付ける
  (function () {
    var clk = { v: 250000 };
    LTS.rng.setSource(mulberry32(7));
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    waitRoom(lobby, g0, clk, 200);
    check(lobby.state().status === 'open', 'RS-7a 前提 status=open');
    g0.transport.send({ type: 'roomSet', control: 'wasd' });
    pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
    check(lobby.roomState().slots[1].control === 'wasd', 'RS-7a open のまま roomSet 受理');
    cleanup(lobby, g0);
  })();

  // starting 中(requestStart 後)の roomSet は無視される（status ガード）
  (function () {
    var clk = { v: 250000 };
    LTS.rng.setSource(mulberry32(8));
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    waitRoom(lobby, g0, clk, 200);
    check(lobby.state().status === 'open', 'RS-7b 前提 status=open');
    var ret = lobby.requestStart(makeSettings(3));
    check(ret === true, 'RS-7b requestStart 真');
    check(lobby.state().status === 'starting', 'RS-7b 前提 status=starting');
    var before = JSON.stringify(lobby.roomState());
    g0.transport.send({ type: 'roomSet', control: 'wasd' });
    pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
    check(lobby.state().status === 'starting', 'RS-7b まだ starting');
    check(JSON.stringify(lobby.roomState()) === before, 'RS-7b starting 中は roomState 不変');
    cleanup(lobby, g0);
  })();

  // destroy 後も例外が出ない
  (function () {
    var clk = { v: 250000 };
    LTS.rng.setSource(mulberry32(10));
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    waitRoom(lobby, g0, clk, 200);
    var threw = false;
    try {
      lobby.destroy();
    } catch (e) {
      threw = true;
    }
    check(threw === false, 'RS-7c destroy 例外なし');
    // destroy 後の roomSet 送信は例外を出さない（処理されない）
    g0.transport.send({ type: 'roomSet', control: 'wasd' });
    pump();
    check(threw === false, 'RS-7c destroy 後 roomSet 例外なし');
    cleanup(lobby, g0);
  })();
});

// ============================================================
// RS-8 先着の調停
// ============================================================
countGroup('RS-8 先着の調停', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(11));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  waitRoom(lobby, g0, clk, 200);
  waitRoom(lobby, g1, clk, 200);

  // g0=1, g1=2 の状態で、両方が未使用の色 4 を同じ tick に続けて要求
  g0.transport.send({ type: 'roomSet', colorIdx: 4 });
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  g1.transport.send({ type: 'roomSet', colorIdx: 4 });
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;

  var st = lobby.roomState();
  var colors = [];
  var s = 0;
  while (s < st.slots.length) {
    colors.push(st.slots[s].colorIdx);
    s = s + 1;
  }
  // 結果の色集合が重複なし
  var dup = false;
  var i = 0;
  while (i < colors.length) {
    var j = i + 1;
    while (j < colors.length) {
      if (colors[i] === colors[j]) { dup = true; }
      j = j + 1;
    }
    i = i + 1;
  }
  check(dup === false, 'RS-8 結果の色集合に重複なし (実際=' + JSON.stringify(colors) + ')');
  // どちらかが 4 を持ち、もう一方が先着の元の色を持つ
  var has4 = false;
  i = 0;
  while (i < colors.length) {
    if (colors[i] === 4) { has4 = true; }
    i = i + 1;
  }
  check(has4 === true, 'RS-8 色 4 が割り当てられている (実際=' + JSON.stringify(colors) + ')');

  cleanup(lobby, g0);
  cleanup(lobby, g1);
});

// ============================================================
// TL-1 roomApplied なしで start は従来どおり（段階6-4c）
// ============================================================
countGroup('TL-1 roomApplied なしで start は従来どおり', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(100));
  var rows = [
    { name: 'ホストA', control: 'arrows', colorIdx: 3 }  // 非既定色（変異c/d 検出用）
  ];
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    getHostSlots: function () { return rows.slice(); },
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'TL-1 前提 status=open');

  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'TL-1 ゲスト参加後 guests 1件');

  // confirm も roomSet も行わない（roomApplied は false のまま）
  // hostRows() は colorIdx 3 を返すが、roomApplied=false なので players[0].colorIdx は settings の 0 のまま
  LTS.rng.setSource(mulberry32(101));
  var sess = lobby.start(makeSettings(4));
  check(sess !== null, 'TL-1 start セッション非 null');
  if (sess === null) { cleanup(lobby, g0); return; }

  check(sess.state.players[1].name === 'g0', 'TL-1 players[1].name===g0 (実際=' + String(sess.state.players[1].name) + ')');
  check(sess.state.players[1].isHuman === true, 'TL-1 players[1].isHuman===true');
  check(sess.state.players[1].colorIdx === 1, 'TL-1 players[1].colorIdx===1 (従来どおり、実際=' + sess.state.players[1].colorIdx + ')');
  check(sess.state.players[0].colorIdx === 0, 'TL-1 players[0].colorIdx===0 (roomApplied なしでホスト行の色は変更されない、実際=' + sess.state.players[0].colorIdx + ')');
  check(sess.host.remote.has(1) === true, 'TL-1 通常ゲスト remote.has(1)===true (autopilot 未付与)');

  pump();
  var loops = 0;
  var hostEnded = false;
  while (loops < 30 * 60 * 20) {
    pump();
    sess.tick();
    pump();
    if (g0.session) { g0.session.tick(); }
    pump();
    clk.v = clk.v + 33;
    loops++;
    if (sess.state.ended && !hostEnded) { hostEnded = true; }
    if (hostEnded) { break; }
  }
  check(sess.state.ended === true, 'TL-1 試合が終了');
  sess.destroy();

  // returnToRoom 後、confirm のみ（roomSet なし）で roomApplied がセットされるか検証（変異d 検出）
  check(lobby.returnToRoom() === true, 'TL-1 returnToRoom===true');
  check(lobby.state().guests.length === 1, 'TL-1 returnToRoom 後 guests 1件');
  check(lobby.confirm() === true, 'TL-1 confirm 成功（roomSet なし）');

  LTS.rng.setSource(mulberry32(102));
  var sess2 = lobby.start(makeSettings(4));
  check(sess2 !== null, 'TL-1 2 試合目 start セッション非 null');
  if (sess2 === null) { cleanup(lobby, g0); return; }
  // confirm のみで roomApplied=true なので、hostRows() の colorIdx 3 が players[0] に反映される
  check(sess2.state.players[0].colorIdx === 3, 'TL-1 confirm のみで players[0].colorIdx===3 (実際=' + sess2.state.players[0].colorIdx + ')');
  // ゲスト色は roomSet なしなので gslot の初期値（host色3 の次で未使用の 0）のまま
  check(sess2.state.players[1].colorIdx === 0, 'TL-1 2 試合目 players[1].colorIdx===0 (実際=' + sess2.state.players[1].colorIdx + ')');

  sess2.destroy();
  cleanup(lobby, g0);
});

// ============================================================
// TL-2 confirm 後に start で色を反映（段階6-4c）
// ============================================================
countGroup('TL-2 confirm 後に start で色を反映', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(200));
  var rows = [
    { name: 'ホストA', control: 'arrows', colorIdx: 0 }
  ];
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    getHostSlots: function () { return rows.slice(); },
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'TL-2 前提 status=open');

  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'TL-2 ゲスト参加後 guests 1件');

  g0.transport.send({ type: 'roomSet', colorIdx: 4 });
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  check(lobby.roomState().slots[1].colorIdx === 4, 'TL-2 g0 部屋 colorIdx=4');

  check(lobby.confirm() === true, 'TL-2 confirm 成功');
  check(lobby.roomState().confirmed === true, 'TL-2 confirmed===true');

  LTS.rng.setSource(mulberry32(201));
  var sess = lobby.start(makeSettings(3));
  check(sess !== null, 'TL-2 start セッション非 null');
  if (sess === null) { cleanup(lobby, g0); return; }

  check(sess.state.players[0].colorIdx === 0, 'TL-2 players[0].colorIdx===0 (ホスト行) (実際=' + sess.state.players[0].colorIdx + ')');
  check(sess.state.players[1].colorIdx === 4, 'TL-2 players[1].colorIdx===4 (g0 部屋の色) (実際=' + sess.state.players[1].colorIdx + ')');
  check(sess.state.players[1].name === 'g0', 'TL-2 players[1].name===g0');
  check(sess.host.remote.has(1) === true, 'TL-2 通常ゲスト remote.has(1)===true');

  sess.destroy();
  cleanup(lobby, g0);
});

// ============================================================
// TL-3 roomSet で色を交換（段階6-4c）
// ============================================================
countGroup('TL-3 roomSet で色を交換', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(300));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  waitRoom(lobby, g0, clk, 200);
  waitRoom(lobby, g1, clk, 200);
  check(lobby.state().guests.length === 2, 'TL-3 ゲスト 2件');

  g0.transport.send({ type: 'roomSet', colorIdx: 2 });
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  g1.transport.send({ type: 'roomSet', colorIdx: 1 });
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;

  var st = lobby.roomState();
  check(st.slots[1].colorIdx === 2, 'TL-3 g0 部屋 colorIdx=2 (実際=' + st.slots[1].colorIdx + ')');
  check(st.slots[2].colorIdx === 1, 'TL-3 g1 部屋 colorIdx=1 (実際=' + st.slots[2].colorIdx + ')');

  check(lobby.confirm() === true, 'TL-3 confirm 成功');

  LTS.rng.setSource(mulberry32(301));
  var sess = lobby.start(makeSettings(3));
  check(sess !== null, 'TL-3 start セッション非 null');
  if (sess === null) { cleanup(lobby, g0); cleanup(lobby, g1); return; }

  check(sess.state.players[1].colorIdx === 2, 'TL-3 players[1].colorIdx===2 (g0) (実際=' + sess.state.players[1].colorIdx + ')');
  check(sess.state.players[2].colorIdx === 1, 'TL-3 players[2].colorIdx===1 (g1) (実際=' + sess.state.players[2].colorIdx + ')');

  sess.destroy();
  cleanup(lobby, g0);
  cleanup(lobby, g1);
});

// ============================================================
// TL-4 control cpu / wasd（段階6-4c）
// ============================================================
countGroup('TL-4 control cpu / wasd', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(400));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);

  g0.transport.send({ type: 'roomSet', control: 'cpu' });
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  check(lobby.roomState().slots[1].control === 'cpu', 'TL-4 g0 部屋 control=cpu');

  check(lobby.confirm() === true, 'TL-4 confirm 成功');

  LTS.rng.setSource(mulberry32(401));
  var sess = lobby.start(makeSettings(3));
  check(sess !== null, 'TL-4 start セッション非 null');
  if (sess === null) { cleanup(lobby, g0); return; }

  check(sess.state.players[1].isHuman === false, 'TL-4 cpu: players[1].isHuman===false (実際=' + sess.state.players[1].isHuman + ')');
  check(sess.state.players[1].name === 'g0(CPU)', 'TL-4 cpu: players[1].name===g0(CPU) (実際=' + String(sess.state.players[1].name) + ')');
  check(sess.host.remote.has(1) === false, 'TL-4 cpu: remote.has(1)===false (autopilot)');

  sess.destroy();

  var clk2 = { v: 250000 };
  LTS.rng.setSource(mulberry32(402));
  var lobby2 = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk2.v; },
    random: function () { return 0.04; }, // 'LTS-CCCC'（第 1 ロビーと異なる ID）
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0b = rawGuest(lobby2.state().roomId, clk2, 'g0');
  waitRoom(lobby2, g0b, clk2, 200);
  g0b.transport.send({ type: 'roomSet', control: 'wasd' });
  pump(); lobby2.tick(); pump(); clk2.v = clk2.v + 33;
  check(lobby2.roomState().slots[1].control === 'wasd', 'TL-4b g0 部屋 control=wasd');
  check(lobby2.confirm() === true, 'TL-4b confirm 成功');

  LTS.rng.setSource(mulberry32(403));
  var sess2 = lobby2.start(makeSettings(3));
  check(sess2 !== null, 'TL-4b start セッション非 null');
  if (sess2 === null) { cleanup(lobby2, g0b); return; }

  check(sess2.state.players[1].control === 'wasd', 'TL-4b wasd: players[1].control===wasd (実際=' + String(sess2.state.players[1].control) + ')');
  check(sess2.state.players[1].isHuman === true, 'TL-4b wasd: players[1].isHuman===true');
  check(sess2.state.players[1].name === 'g0', 'TL-4b wasd: players[1].name===g0');
  check(sess2.host.remote.has(1) === true, 'TL-4b wasd: remote.has(1)===true');

  sess2.destroy();
  cleanup(lobby2, g0b);
  cleanup(lobby, g0);
});

// ============================================================
// TL-5 CPU 枠の色（未使用色を小さい順に）（段階6-4c）
// ============================================================
countGroup('TL-5 CPU 枠の色（未使用色を小さい順に）', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(500));
  var rows = [
    { name: 'ホストA', control: 'arrows', colorIdx: 0 }
  ];
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    getHostSlots: function () { return rows.slice(); },
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  waitRoom(lobby, g0, clk, 200);
  waitRoom(lobby, g1, clk, 200);
  check(lobby.state().guests.length === 2, 'TL-5 ゲスト 2件');

  check(lobby.roomState().slots[1].colorIdx === 1, 'TL-5 g0 初期 colorIdx=1');
  check(lobby.roomState().slots[2].colorIdx === 2, 'TL-5 g1 初期 colorIdx=2');

  check(lobby.confirm() === true, 'TL-5 confirm 成功');

  LTS.rng.setSource(mulberry32(501));
  var settings = makeSettings(6);
  var sess = lobby.start(settings);
  check(sess !== null, 'TL-5 start セッション非 null');
  if (sess === null) { cleanup(lobby, g0); cleanup(lobby, g1); return; }

  var colors = [];
  var i = 0;
  while (i < sess.state.players.length) {
    colors.push(sess.state.players[i].colorIdx);
    i++;
  }
  var dup = false;
  var a = 0;
  while (a < colors.length) {
    var b = a + 1;
    while (b < colors.length) {
      if (colors[a] === colors[b]) { dup = true; }
      b++;
    }
    a++;
  }
  check(dup === false, 'TL-5 全プレイヤーの色に重複なし (実際=' + JSON.stringify(colors) + ')');
  var cpuColors = [sess.state.players[3].colorIdx, sess.state.players[4].colorIdx, sess.state.players[5].colorIdx];
  var cpuSorted = cpuColors.slice().sort(function (x, y) { return x - y; });
  check(JSON.stringify(cpuSorted) === JSON.stringify([3, 4, 5]), 'TL-5 CPU 枠の色が 3,4,5 (実際=' + JSON.stringify(cpuColors) + ')');
  check(sess.state.players[0].colorIdx === 0, 'TL-5 players[0].colorIdx===0 (ホスト)');
  check(sess.state.players[1].colorIdx === 1, 'TL-5 players[1].colorIdx===1 (g0)');
  check(sess.state.players[2].colorIdx === 2, 'TL-5 players[2].colorIdx===2 (g1)');

  sess.destroy();
  cleanup(lobby, g0);
  cleanup(lobby, g1);
});

// ============================================================
// TL-6 returnToRoom 後の 2 試合目も部屋設定を反映（段階6-4c）
// ============================================================
countGroup('TL-6 returnToRoom 後の 2 試合目も部屋設定を反映', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(600));
  var rows = [
    { name: 'ホストA', control: 'arrows', colorIdx: 0 }
  ];
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0.16; }, // 'LTS-FFFF'（TL-1 と異なる ID）
    Peer: FakePeer,
    getHostSlots: function () { return rows.slice(); },
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  g0.transport.send({ type: 'roomSet', colorIdx: 3 });
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  check(lobby.roomState().slots[1].colorIdx === 3, 'TL-6 g0 部屋 colorIdx=3');
  check(lobby.confirm() === true, 'TL-6 confirm 成功');

  LTS.rng.setSource(mulberry32(601));
  var sess1 = lobby.start(makeSettings(3));
  check(sess1 !== null, 'TL-6 1 試合目 start 非 null');
  if (sess1 === null) { cleanup(lobby, g0); return; }
  check(sess1.state.players[1].colorIdx === 3, 'TL-6 1 試合目 players[1].colorIdx===3 (実際=' + sess1.state.players[1].colorIdx + ')');

  var loops = 0;
  var hostEnded = false;
  while (loops < 30 * 60 * 20) {
    pump();
    sess1.tick();
    pump();
    if (g0.session) { g0.session.tick(); }
    pump();
    clk.v = clk.v + 33;
    loops++;
    if (sess1.state.ended && !hostEnded) { hostEnded = true; }
    if (hostEnded) { break; }
  }
  check(sess1.state.ended === true, 'TL-6 1 試合目 終了');
  sess1.destroy();

  check(lobby.returnToRoom() === true, 'TL-6 returnToRoom===true');
  check(lobby.state().status === 'open', 'TL-6 returnToRoom 後 status=open');
  check(lobby.state().guests.length === 1, 'TL-6 returnToRoom 後 guests 1件 (実際=' + lobby.state().guests.length + ')');

  LTS.rng.setSource(mulberry32(602));
  var sess2 = lobby.start(makeSettings(3));
  check(sess2 !== null, 'TL-6 2 試合目 start 非 null');
  if (sess2 === null) { cleanup(lobby, g0); return; }
  check(sess2.state.players[1].colorIdx === 3, 'TL-6 2 試合目 players[1].colorIdx===3 (実際=' + sess2.state.players[1].colorIdx + ')');
  check(sess2.state.players[0].colorIdx === 0, 'TL-6 2 試合目 players[0].colorIdx===0 (ホスト行)');
  check(sess2.state.players[1].colorIdx === 3, 'TL-6 2 試合目 players[1].colorIdx===3 (実際=' + sess2.state.players[1].colorIdx + ')');
  check(sess2.state.players[0].colorIdx === 0, 'TL-6 2 試合目 players[0].colorIdx===0 (ホスト行)');

  sess2.destroy();
  cleanup(lobby, g0);
});

// ============================================================
// TL-7 autopilot ゲストの peers は remoteControl:false（段階6-4c）
// ============================================================
countGroup('TL-7 autopilot ゲストの peers は remoteControl:false', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(700));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  waitRoom(lobby, g0, clk, 200);
  waitRoom(lobby, g1, clk, 200);
  check(lobby.state().guests.length === 2, 'TL-7 ゲスト 2件');

  g0.transport.send({ type: 'roomSet', control: 'cpu' });
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  check(lobby.roomState().slots[1].control === 'cpu', 'TL-7 g0 control=cpu');

  check(lobby.confirm() === true, 'TL-7 confirm 成功');

  LTS.rng.setSource(mulberry32(701));
  var sess = lobby.start(makeSettings(3));
  check(sess !== null, 'TL-7 start セッション非 null');
  if (sess === null) { cleanup(lobby, g0); cleanup(lobby, g1); return; }

  check(sess.host.remote.has(1) === false, 'TL-7 autopilot ゲスト remote.has(1)===false (実際=' + sess.host.remote.has(1) + ')');
  check(sess.host.remote.has(2) === true, 'TL-7 通常ゲスト remote.has(2)===true (実際=' + sess.host.remote.has(2) + ')');
  check(sess.host.remote.has(0) === false, 'TL-7 ホスト remote.has(0)===false');

  sess.destroy();
  cleanup(lobby, g0);
  cleanup(lobby, g1);
});

// ============================================================
// KG-1〜KG-8 kickGuest（ホスト: 段階6-4d-1b）
// ============================================================

countGroup('KG-1 kickGuest 成功', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(1000));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'KG-1 status=open (実際=' + lobby.state().status + ')');

  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  waitRoom(lobby, g0, clk, 200);
  waitRoom(lobby, g1, clk, 200);
  check(lobby.state().guests.length === 2, 'KG-1 前提 guests 2件 (実際=' + lobby.state().guests.length + ')');
  var g0peer = lobby.state().guests[0].peerId;
  var g1peer = lobby.state().guests[1].peerId;
  var g0Closed = false;
  g0.conn.onClose(function () { g0Closed = true; });

  var g1RoomsBefore = roomCountOf(g1);

  var ret = lobby.kickGuest(g0peer);
  check(ret === true, 'KG-1 kickGuest 戻り値 true (実際=' + ret + ')');
  pump();

  var kickMsgs = g0.received.filter(function (m) { return m.type === 'roomKick'; });
  check(kickMsgs.length === 1, 'KG-1 g0 roomKick 受信 1件 (実際=' + kickMsgs.length + ')');
  check(kickMsgs.length > 0 && kickMsgs[0].type === 'roomKick', 'KG-1 roomKick 型 (実際=' + JSON.stringify(kickMsgs.length > 0 ? kickMsgs[0] : null) + ')');
  check(g0Closed === false, 'KG-1 kick直後 g0 接続未閉鎖 (closed=' + g0Closed + ')');

  check(lobby.state().guests.length === 1, 'KG-1 guests 1件 (実際=' + lobby.state().guests.length + ')');
  check(lobby.state().guests[0].peerId === g1peer && lobby.state().guests[0].name === 'g1', 'KG-1 残るゲストは g1');

  var st = lobby.roomState();
  check(st.slots.length === 2, 'KG-1 roomState slots 長さ2 (実際=' + st.slots.length + ')');
  check(st.slots[0].kind === 'host', 'KG-1 slots[0] kind=host');
  check(st.slots[1].name === 'g1', 'KG-1 slots[1] name=g1 (実際=' + JSON.stringify(st.slots[1]) + ')');

  pump();
  var g1rooms = g1.received.filter(function (m) { return m.type === 'room'; });
  check(g1rooms.length === g1RoomsBefore + 1, 'KG-1 g1 room 追加受信 (前=' + g1RoomsBefore + ' 後=' + g1rooms.length + ')');
  if (g1rooms.length > 0) {
    var lastG1 = g1rooms[g1rooms.length - 1];
    check(lastG1.you === 1, 'KG-1 g1 room you=1 (前に詰まる) (実際=' + lastG1.you + ')');
    check(lastG1.confirmed === false, 'KG-1 g1 room confirmed===false (実際=' + lastG1.confirmed + ')');
  }

  cleanup(lobby, g0);
  cleanup(lobby, g1);
});

countGroup('KG-2 kickGuest 後の接続閉鎖タイミング', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(1001));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'KG-2 status=open (実際=' + lobby.state().status + ')');

  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'KG-2 前提 guests 1件');
  var g0peer = lobby.state().guests[0].peerId;
  var g0Closed = false;
  g0.conn.onClose(function () { g0Closed = true; });

  check(lobby.kickGuest(g0peer) === true, 'KG-2 kickGuest 戻り値 true');
  pump();
  check(g0Closed === false, 'KG-2 kick直後は接続未閉鎖 (closed=' + g0Closed + ')');

  clk.v = clk.v + (C.JOIN_REJECT_LINGER_MS - 1);
  lobby.tick();
  pump();
  check(g0Closed === false, 'KG-2 LINGER-1 後も接続未閉鎖 (closed=' + g0Closed + ')');

  clk.v = clk.v + 1;
  lobby.tick();
  pump();
  check(g0Closed === true, 'KG-2 LINGER 後に接続閉鎖 (closed=' + g0Closed + ')');
  check(lobby.state().guests.length === 0, 'KG-2 閉鎖後 guests 0件 (実際=' + lobby.state().guests.length + ')');

  lobby.destroy();
});

countGroup('KG-3 kickGuest 失敗', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(1002));

  (function () {
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    waitRoom(lobby, g0, clk, 200);
    check(lobby.state().guests.length === 1, 'KG-3a 前提 guests 1件');
    var roomsBefore = roomCountOf(g0);
    check(lobby.kickGuest(9999) === false, 'KG-3a 存在しない peerId は false');
    pump();
    check(roomCountOf(g0) === roomsBefore, 'KG-3a room 件数不変 (実際=' + roomCountOf(g0) + ')');
    var kicks = g0.received.filter(function (m) { return m.type === 'roomKick'; });
    check(kicks.length === 0, 'KG-3a roomKick 未受信 (実際=' + kicks.length + '件)');
    cleanup(lobby, g0);
    lobby.destroy();
  })();

  (function () {
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
    waitRoom(lobby, g0, clk, 200);
    waitRoom(lobby, g1, clk, 200);
    check(lobby.state().guests.length === 2, 'KG-3b 前提 guests 2件');
    var g0peer = lobby.state().guests[0].peerId;
    var roomsBefore = roomCountOf(g0);
    var kicksBefore = g0.received.filter(function (m) { return m.type === 'roomKick'; }).length;

    check(lobby.requestStart(makeSettings(3)) === true, 'KG-3b requestStart 成功');
    check(lobby.state().status === 'starting', 'KG-3b status=starting');
    check(lobby.kickGuest(g0peer) === false, 'KG-3b starting 中は false');
    pump();
    check(roomCountOf(g0) === roomsBefore, 'KG-3b room 件数不変 (実際=' + roomCountOf(g0) + ')');
    check(g0.received.filter(function (m) { return m.type === 'roomKick'; }).length === kicksBefore, 'KG-3b roomKick 未送信');
    lobby.destroy();
  })();

  (function () {
    LTS.rng.setSource(mulberry32(1003));
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
    waitRoom(lobby, g0, clk, 200);
    waitRoom(lobby, g1, clk, 200);
    check(lobby.state().guests.length === 2, 'KG-3c 前提 guests 2件');
    var g0peer = lobby.state().guests[0].peerId;
    var roomsBefore = roomCountOf(g0);

    var sess = lobby.start(makeSettings(4));
    check(sess !== null, 'KG-3c start 成功');
    if (sess === null) { lobby.destroy(); return; }
    check(lobby.state().status === 'playing', 'KG-3c status=playing');
    check(lobby.kickGuest(g0peer) === false, 'KG-3c playing 中は false');
    pump();
    check(roomCountOf(g0) === roomsBefore, 'KG-3c room 件数不変 (実際=' + roomCountOf(g0) + ')');
    check(g0.received.filter(function (m) { return m.type === 'roomKick'; }).length === 0, 'KG-3c roomKick 未送信');
    sess.destroy();
    lobby.destroy();
  })();

  (function () {
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    waitRoom(lobby, g0, clk, 200);
    check(lobby.state().guests.length === 1, 'KG-3d 前提 guests 1件');
    var g0peer = lobby.state().guests[0].peerId;

    lobby.destroy();
    check(lobby.kickGuest(g0peer) === false, 'KG-3d destroy 後は false');
    var kicks = g0.received.filter(function (m) { return m.type === 'roomKick'; });
    check(kicks.length === 0, 'KG-3d roomKick 未送信 (実際=' + kicks.length + '件)');
    try { g0.conn.close(); } catch (e) {}
    pump();
  })();
});

countGroup('KG-4 確定中のキック', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(1004));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  waitRoom(lobby, g0, clk, 200);
  waitRoom(lobby, g1, clk, 200);
  check(lobby.state().guests.length === 2, 'KG-4 前提 guests 2件');
  var g0peer = lobby.state().guests[0].peerId;
  var g1peer = lobby.state().guests[1].peerId;

  check(lobby.confirm() === true, 'KG-4 confirm 成功');
  check(lobby.kickGuest(g0peer) === true, 'KG-4 kickGuest 戻り値 true');
  pump();
  check(lobby.state().guests.length === 1, 'KG-4 guests 1件 (実際=' + lobby.state().guests.length + ')');
  check(lobby.state().guests[0].peerId === g1peer && lobby.state().guests[0].name === 'g1', 'KG-4 残るゲストは g1');
  check(lobby.roomState().confirmed === true, 'KG-4 confirmed 維持 (実際=' + lobby.roomState().confirmed + ')');

  var g1rooms = g1.received.filter(function (m) { return m.type === 'room'; });
  var last = g1rooms[g1rooms.length - 1];
  check(last !== null && last.confirmed === true, 'KG-4 g1 room confirmed===true (実際=' + (last === null ? 'null' : String(last.confirmed)) + ')');

  cleanup(lobby, g0);
  cleanup(lobby, g1);
});

countGroup('KG-5 最後のゲストキックで confirmed 解除', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(1005));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  waitRoom(lobby, g0, clk, 200);
  waitRoom(lobby, g1, clk, 200);
  check(lobby.state().guests.length === 2, 'KG-5 前提 guests 2件');
  var g0peer = lobby.state().guests[0].peerId;
  var g1peer = lobby.state().guests[1].peerId;

  check(lobby.confirm() === true, 'KG-5 confirm 成功');
  check(lobby.kickGuest(g0peer) === true, 'KG-5 最初のキック true');
  check(lobby.state().guests.length === 1, 'KG-5 1人残れば guests 1件');
  check(lobby.roomState().confirmed === true, 'KG-5 1人残れば confirmed 維持 (実際=' + lobby.roomState().confirmed + ')');

  check(lobby.kickGuest(g1peer) === true, 'KG-5 最後のキック true');
  check(lobby.state().guests.length === 0, 'KG-5 guests 0件 (実際=' + lobby.state().guests.length + ')');
  check(lobby.roomState().confirmed === false, 'KG-5 confirmed===false (実際=' + lobby.roomState().confirmed + ')');

  cleanup(lobby, g0);
  cleanup(lobby, g1);
  lobby.destroy();
});

countGroup('KG-6 キック後の再入室', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(1006));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'KG-6 前提 guests 1件');
  var g0peer = lobby.state().guests[0].peerId;
  var g0Closed = false;
  g0.conn.onClose(function () { g0Closed = true; });

  check(lobby.kickGuest(g0peer) === true, 'KG-6 kickGuest 戻り値 true');

  clk.v = clk.v + C.JOIN_REJECT_LINGER_MS;
  lobby.tick();
  pump();
  check(g0Closed === true, 'KG-6 g0 接続閉鎖 (closed=' + g0Closed + ')');
  check(lobby.state().guests.length === 0, 'KG-6 guests 0件');

  var g2 = rawGuest(lobby.state().roomId, clk, 'g2');
  waitRoom(lobby, g2, clk, 200);
  check(lobby.state().guests.length === 1, 'KG-6 再参加後 guests 1件 (実際=' + lobby.state().guests.length + ')');
  check(lobby.state().guests[0].name === 'g2', 'KG-6 参加者名=g2 (実際=' + lobby.state().guests[0].name + ')');
  check(roomCountOf(g2) >= 1, 'KG-6 g2 room 受信 (実際=' + roomCountOf(g2) + ')');

  cleanup(lobby, g0);
  cleanup(lobby, g2);
});

countGroup('KG-7 閉じ待ち中の無効化', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(1007));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  waitRoom(lobby, g0, clk, 200);
  waitRoom(lobby, g1, clk, 200);
  check(lobby.state().guests.length === 2, 'KG-7 前提 guests 2件');
  var g0peer = lobby.state().guests[0].peerId;

  check(lobby.kickGuest(g0peer) === true, 'KG-7 kickGuest 戻り値 true');
  var stBefore = JSON.stringify(lobby.roomState());

  var threw = false;
  try { g0.transport.send({ type: 'roomSet', colorIdx: 9 }); } catch (e) { threw = true; }
  check(threw === false, 'KG-7 roomSet 送信 例外なし');
  pump();
  lobby.tick();
  pump();
  var stAfter = JSON.stringify(lobby.roomState());
  check(stBefore === stAfter, 'KG-7 roomSet 後 roomState 不変');

  threw = false;
  try { g0.transport.send({ type: 'inRoom' }); } catch (e) { threw = true; }
  check(threw === false, 'KG-7 inRoom 送信 例外なし');
  pump();
  lobby.tick();
  pump();

  check(lobby.state().guests.length === 1, 'KG-7 g0 は外れたまま (実際=' + lobby.state().guests.length + ')');
  check(lobby.state().guests[0].name === 'g1', 'KG-7 残るゲストは g1');

  cleanup(lobby, g0);
  cleanup(lobby, g1);
});

countGroup('KG-8 destroy で例外なし', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(1008));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'KG-8 前提 guests 1件');
  var g0peer = lobby.state().guests[0].peerId;

  check(lobby.kickGuest(g0peer) === true, 'KG-8 kickGuest 戻り値 true');

  var threw = false;
  try { lobby.destroy(); } catch (e) { threw = true; }
  check(threw === false, 'KG-8 猶予時間中の destroy 例外なし');
  check(lobby.state().status === 'closed', 'KG-8 destroy 後 status=closed (実際=' + lobby.state().status + ')');

  try { g0.conn.close(); } catch (e) {}
  pump();
});

// ============================================================
// PD-1 pendingMode 未指定: confirm 後は従来どおり受理
// ============================================================
countGroup('PD-1 pendingMode 未指定: confirm 後は従来どおり受理', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(11));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'PD-1 status=open (実際=' + lobby.state().status + ')');
  check(lobby.pendingList().length === 0, 'PD-1 pendingList 空 (初期)');
  
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'PD-1 g0 受理 guests 1件 (実際=' + lobby.state().guests.length + '件)');
  check(lobby.pendingList().length === 0, 'PD-1 pendingList 空 (g0受理後)');
  
  var g0room = lastRoomOf(g0);
  check(g0room !== null && g0room.pending.length === 0, 'PD-1 g0 room pending===[] (実際=' + JSON.stringify(g0room && g0room.pending) + ')');
  
  check(lobby.confirm() === true, 'PD-1 confirm 成功');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  waitRoom(lobby, g1, clk, 200);
  check(lobby.state().guests.length === 2, 'PD-1 confirm 後 g1 受理 guests 2件 (実際=' + lobby.state().guests.length + '件)');
  check(lobby.pendingList().length === 0, 'PD-1 pendingList 空 (confirm後)');
  
  var g1room = lastRoomOf(g1);
  check(g1room !== null && g1room.pending.length === 0, 'PD-1 g1 room pending===[] (実際=' + JSON.stringify(g1room && g1room.pending) + ')');
  
  try { g0.conn.close(); } catch (e) {}
  try { g1.conn.close(); } catch (e) {}
  pump();
  lobby.tick();
  pump();
  lobby.destroy();
  pump();
});

// ============================================================
// PD-2 pendingMode=true 確定中: 新規ゲストは保留
// ============================================================
countGroup('PD-2 pendingMode=true 確定中: 新規ゲストは保留', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(12));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    pendingMode: true,
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'PD-2 status=open (実際=' + lobby.state().status + ')');
  
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'PD-2 g0 受理 guests 1件 (実際=' + lobby.state().guests.length + '件)');
  check(lobby.pendingList().length === 0, 'PD-2 pendingList 空 (g0受理後)');
  
  check(lobby.confirm() === true, 'PD-2 confirm 成功');
  
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  var waited = 0;
  while (waited < 200 && welcomeCountOf(g1) === 0) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    waited = waited + 1;
  }
  check(welcomeCountOf(g1) === 1, 'PD-2 g1 welcome 1通 (実際=' + welcomeCountOf(g1) + '通)');
  var wel = lastWelcomeOf(g1);
  check(wel !== null && wel.pending === true && wel.name === 'g1', 'PD-2 welcome={pending:true,name:\"g1\"} (実際=' + JSON.stringify(wel) + ')');
  check(wel !== null && wel.pending === true, 'PD-2 空振り防念(wel)');
  check(lobby.state().guests.length === 1, 'PD-2 guests は増えない (実際=' + lobby.state().guests.length + '件)');
  check(lobby.pendingList().length === 1, 'PD-2 pendingList 1件 (実際=' + lobby.pendingList().length + '件)');
  check(lobby.pendingList()[0].name === 'g1', 'PD-2 pendingList[0].name===g1 (実際=' + JSON.stringify(lobby.pendingList()[0]) + ')');
  
  waited = 0;
  while (waited < 200 && roomCountOf(g1) === 0) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    waited = waited + 1;
  }
  var g1room = lastRoomOf(g1);
  check(g1room !== null, 'PD-2 g1 room 受信');
  if (g1room !== null) {
    check(g1room.you === -1, 'PD-2 g1 you===-1 (実際=' + g1room.you + ')');
    check(g1room.pending.length === 1, 'PD-2 g1 pending 長1 (実際=' + g1room.pending.length + ')');
    check(g1room.pending[0].name === 'g1', 'PD-2 g1 pending[0].name===g1');
  }
  
  waited = 0;
  while (waited < 200 && roomCountOf(g0) < 2) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    waited = waited + 1;
  }
  var g0room = lastRoomOf(g0);
  check(g0room !== null, 'PD-2 g0 room 再送');
  if (g0room !== null) {
    check(g0room.pending.length === 1, 'PD-2 g0 pending 長1 (実際=' + g0room.pending.length + ')');
    check(g0room.pending[0].name === 'g1', 'PD-2 g0 pending[0].name===g1');
  }
  
  try { g0.conn.close(); } catch (e) {}
  try { g1.conn.close(); } catch (e) {}
  pump();
  lobby.tick();
  pump();
  lobby.destroy();
  pump();
});
// ============================================================
// PD-3 pendingMode=true 未確定 open: 新規ゲストは従来どおり受理
// ============================================================
countGroup('PD-3 pendingMode=true 未確定 open: 新規ゲストは従来どおり受理', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(13));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    pendingMode: true,
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'PD-3 status=open');
  
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'PD-3 g0 受理 guests 1件 (実際=' + lobby.state().guests.length + '件)');
  check(lobby.pendingList().length === 0, 'PD-3 pendingList 空 (未確定なので保留にならない)');
  
  var g0room = lastRoomOf(g0);
  check(g0room !== null && g0room.pending.length === 0, 'PD-3 g0 room pending===[]');
  
  try { g0.conn.close(); } catch (e) {}
  pump();
  lobby.tick();
  pump();
  lobby.destroy();
  pump();
});

// ============================================================
// PD-4 保留の定員
// ============================================================
countGroup('PD-4 保留の定員', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(14));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    pendingMode: true,
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  
  // --- ケースA: guests 1人 + 保留1件 → 新規接続は full ---
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'PD-4A g0 受理 guests 1件');
  check(lobby.confirm() === true, 'PD-4A confirm 成功');
  
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  var waited = 0;
  while (waited < 200 && welcomeCountOf(g1) === 0) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    waited = waited + 1;
  }
  check(welcomeCountOf(g1) === 1, 'PD-4A g1 welcome 1通 (pending)');
  check(lobby.pendingList().length === 1, 'PD-4A pendingList 1件');
  
  var g2results = [];
  var g2conn = null;
  LTS.peerlink.connect({
    hostId: lobby.state().roomId,
    Peer: FakePeer,
    onOpen: function (conn) { g2conn = conn; },
    onError: function (e) {}
  });
  var w2 = 0;
  while (g2conn === null && w2 < 50) { pump(); w2 = w2 + 1; }
  if (g2conn !== null) {
    var g2t = LTS.peertransport.createClientTransport({ conn: g2conn });
    g2t.onMessage(function (msg) { g2results.push(msg); });
    g2t.send({ type: 'hello', version: C.GAME_VERSION, name: 'g2' });
  }
  waited = 0;
  while (waited < 100 && g2results.length === 0) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    waited = waited + 1;
  }
  var g2rej = null;
  var r2 = 0;
  while (r2 < g2results.length) { if (g2results[r2].type === 'reject') { g2rej = g2results[r2]; break; } r2 = r2 + 1; }
  check(g2rej !== null && g2rej.reason === 'full', 'PD-4A g2 reject full (実際=' + JSON.stringify(g2rej) + ')');
  check(lobby.pendingList().length === 1, 'PD-4A g2 拒否後も pendingList 1件');
  
  try { g2conn !== null && g2conn.close(); } catch (e) {}
  pump();
  
  // --- ケースB: guests 2人 → 最初の保留要求は full ---
  lobby.destroy();
  pump();
  
  var lobbyB = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    pendingMode: true,
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  
  var h0 = rawGuest(lobbyB.state().roomId, clk, 'h0');
  waitRoom(lobbyB, h0, clk, 200);
  check(lobbyB.state().guests.length === 1, 'PD-4B h0 受理 guests 1件');
  
  var h1 = rawGuest(lobbyB.state().roomId, clk, 'h1');
  waitRoom(lobbyB, h1, clk, 200);
  check(lobbyB.state().guests.length === 2, 'PD-4B h1 受理 guests 2件');
  
  check(lobbyB.confirm() === true, 'PD-4B confirm 成功');
  
  // guests=2 なので holdFullWhen=isRoomFull(2,0,2)=true → h2 は即 full 拒否
  var h2results = [];
  var h2conn = null;
  LTS.peerlink.connect({
    hostId: lobbyB.state().roomId,
    Peer: FakePeer,
    onOpen: function (conn) { h2conn = conn; },
    onError: function (e) {}
  });
  w2 = 0;
  while (h2conn === null && w2 < 50) { pump(); w2 = w2 + 1; }
  if (h2conn !== null) {
    var h2t = LTS.peertransport.createClientTransport({ conn: h2conn });
    h2t.onMessage(function (msg) { h2results.push(msg); });
    h2t.send({ type: 'hello', version: C.GAME_VERSION, name: 'h2' });
  }
  waited = 0;
  while (waited < 100 && h2results.length === 0) {
    pump();
    lobbyB.tick();
    pump();
    clk.v = clk.v + 33;
    waited = waited + 1;
  }
  var h2rej = null;
  var r2b = 0;
  while (r2b < h2results.length) { if (h2results[r2b].type === 'reject') { h2rej = h2results[r2b]; break; } r2b = r2b + 1; }
  check(h2rej !== null && h2rej.reason === 'full', 'PD-4B h2 reject full (guests=2 → 最初の保留要求から full) (実際=' + JSON.stringify(h2rej) + ')');
  
  try { h0.conn.close(); } catch (e) {}
  try { h1.conn.close(); } catch (e) {}
  if (h2conn !== null) { try { h2conn.close(); } catch (e) {} }
  pump();
  lobbyB.tick();
  pump();
  lobbyB.destroy();
  pump();
});

// ============================================================
// PD-5 保留の切断
// ============================================================
countGroup('PD-5 保留の切断: pendingList 空になり room 再送', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(15));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    pendingMode: true,
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'PD-5 g0 受理 guests 1件');
  check(lobby.confirm() === true, 'PD-5 confirm 成功');
  
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  var waited = 0;
  while (waited < 200 && welcomeCountOf(g1) === 0) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    waited = waited + 1;
  }
  check(welcomeCountOf(g1) === 1, 'PD-5 g1 welcome 1通 (pending)');
  check(lobby.pendingList().length === 1, 'PD-5 pendingList 1件');
  
  try { g1.conn.close(); } catch (e) {}
  pump();
  
  var waited2 = 0;
  while (waited2 < 200 && lobby.pendingList().length !== 0) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    waited2 = waited2 + 1;
  }
  check(lobby.pendingList().length === 0, 'PD-5 tick 後 pendingList 空 (実際=' + lobby.pendingList().length + '件)');
  
  waited2 = 0;
  while (waited2 < 200 && roomCountOf(g0) < 2) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    waited2 = waited2 + 1;
  }
  var g0room = lastRoomOf(g0);
  check(g0room !== null, 'PD-5 g0 room 再送');
  if (g0room !== null) {
    check(g0room.pending.length === 0, 'PD-5 g0 room pending===[] (実際=' + g0room.pending.length + '件)');
  }
  
  try { g0.conn.close(); } catch (e) {}
  pump();
  lobby.tick();
  pump();
  lobby.destroy();
  pump();
});

// ============================================================
// PD-6 名前の重複: 保留中は usedNames に含まれない
// ============================================================
countGroup('PD-6 名前の重複: 保留中は usedNames に含まれない', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(16));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 4,
    now: function () { return clk.v; },
    random: function () { return 0; },
    pendingMode: true,
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'PD-6 g0 受理 guests 1件');
  check(lobby.confirm() === true, 'PD-6 confirm 成功');
  
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  var waited = 0;
  while (waited < 200 && welcomeCountOf(g1) === 0) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    waited = waited + 1;
  }
  check(welcomeCountOf(g1) === 1, 'PD-6 g1 welcome 1通 (pending)');
  check(lobby.pendingList().length === 1, 'PD-6 pendingList 1件');
  
  var g2 = rawGuest(lobby.state().roomId, clk, 'g1');
  waited = 0;
  while (waited < 200 && welcomeCountOf(g2) === 0) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    waited = waited + 1;
  }
  check(welcomeCountOf(g2) === 1, 'PD-6 g2 同名でも welcome 1通 (pending)');
  check(lobby.pendingList().length === 2, 'PD-6 pendingList 2件 (同名でも保留に入る)');
  
  var g3 = rawGuest(lobby.state().roomId, clk, 'g0');
  waited = 0;
  while (waited < 200 && welcomeCountOf(g3) === 0) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    waited = waited + 1;
  }
  check(welcomeCountOf(g3) === 1, 'PD-6 g3 guests 名と同名でも welcome 1通 (pending)');
  check(lobby.pendingList().length === 3, 'PD-6 pendingList 3件');
  
  try { g0.conn.close(); } catch (e) {}
  try { g1.conn.close(); } catch (e) {}
  try { g2.conn.close(); } catch (e) {}
  try { g3.conn.close(); } catch (e) {}
  pump();
  lobby.tick();
  pump();
  lobby.destroy();
  pump();
});

// ============================================================
// PD-7 playing 中: pendingMode=true なら新規ゲストは保留（welcome{pending:true}）・接続は閉じられない
// ============================================================
countGroup('PD-7 playing 中: 新規ゲストは保留（welcome{pending:true}）', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(17));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    pendingMode: true,
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'PD-7 g0 受理 guests 1件');
  
  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ]};
  LTS.rng.setSource(mulberry32(20));
  var sess = lobby.start(settings);
  check(sess !== null, 'PD-7 start 成功');
  check(lobby.state().status === 'playing', 'PD-7 status=playing (実際=' + lobby.state().status + ')');
  
  var g1results = [];
  var g1conn = null;
  LTS.peerlink.connect({
    hostId: lobby.state().roomId,
    Peer: FakePeer,
    onOpen: function (conn) { g1conn = conn; },
    onError: function (e) {}
  });
  var w7 = 0;
  while (g1conn === null && w7 < 50) { pump(); w7 = w7 + 1; }
  if (g1conn !== null) {
    var g1t = LTS.peertransport.createClientTransport({ conn: g1conn });
    g1t.onMessage(function (msg) { g1results.push(msg); });
    g1t.send({ type: 'hello', version: C.GAME_VERSION, name: 'g1' });
  }
  var waited = 0;
  while (waited < 100 && g1results.length === 0 && g1conn !== null) {
    pump();
    if (sess) { sess.tick(); }
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    waited = waited + 1;
  }
  // 接続は閉じられず、welcome{pending:true,name:'g1'} を受信する
  check(g1conn !== null, 'PD-7 接続が閉じられない (g1conn!==null)');
  var g1wel = null;
  var r7 = 0;
  while (r7 < g1results.length) { if (g1results[r7].type === 'welcome') { g1wel = g1results[r7]; break; } r7 = r7 + 1; }
  check(g1wel !== null && g1wel.pending === true && g1wel.name === 'g1', 'PD-7 welcome={pending:true,name:\\\"g1\\\"} (実際=' + JSON.stringify(g1wel) + ')');
  check(g1wel !== null && g1wel.pending === true, 'PD-7 空振り防止(wel)');
  check(lobby.state().guests.length === 1, 'PD-7 guests は増えない (実際=' + lobby.state().guests.length + '件)');
  
  try { g0.conn.close(); } catch (e) {}
  if (g1conn !== null) { try { g1conn.close(); } catch (e) {} }
  pump();
  if (sess) { sess.destroy(); }
  lobby.tick();
  pump();
  lobby.destroy();
  pump();
});

// ============================================================
// PD-8 pendingMode=true 未確定 open: 通常フローが従来どおり
// ============================================================
countGroup('PD-8 pendingMode=true 未確定 open: 通常フローが従来どおり', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(18));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    pendingMode: true,
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'PD-8 status=open');
  
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'PD-8 g0 受理 guests 1件 (実際=' + lobby.state().guests.length + '件)');
  check(lobby.pendingList().length === 0, 'PD-8 pendingList 空 (未確定なので保留にならない)');
  
  var waited = 0;
  while (waited < 200 && rosterCountOf(g0) === 0) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    waited = waited + 1;
  }
  check(rosterCountOf(g0) >= 1, 'PD-8 g0 roster 受信 (回数=' + rosterCountOf(g0) + ')');
  
  var g0room = lastRoomOf(g0);
  check(g0room !== null, 'PD-8 g0 room 受信');
  if (g0room !== null) {
    check(g0room.pending.length === 0, 'PD-8 g0 room pending===[]');
  }
  
  try { g0.conn.close(); } catch (e) {}
  pump();
  lobby.tick();
  pump();
  lobby.destroy();
  pump();
});

// ============================================================
// PL-1 pendingMode:true 試合中の新規ゲストは保留（welcome{pending:true}）・試合は進行
// ============================================================
countGroup('PL-1 pendingMode:true 試合中の新規ゲストは保留', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(31));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    pendingMode: true,
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();

  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'PL-1 g0 受理 guests 1件');

  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ]};
  LTS.rng.setSource(mulberry32(32));
  var sess = lobby.start(settings);
  check(sess !== null, 'PL-1 start 成功');
  check(lobby.state().status === 'playing', 'PL-1 status=playing (実際=' + lobby.state().status + ')');

  // 試合が進行する（sess.tick を数十回呼んで state.frame が増える）
  var frameBefore = sess.state.frame;
  var i = 0;
  while (i < 40) {
    pump();
    if (sess) { sess.tick(); }
    pump();
    clk.v = clk.v + 33;
    i = i + 1;
  }
  check(sess.state.frame > frameBefore, 'PL-1 試合が進行 (frame ' + frameBefore + '→' + sess.state.frame + ')');
  check(sess.state.frame > 0, 'PL-1 空振り防止(frame)');

  // 新規 raw ゲスト g2 が hello → 接続は閉じられず welcome{pending:true,name:'g2'}
  var g2results = [];
  var g2conn = null;
  LTS.peerlink.connect({
    hostId: lobby.state().roomId,
    Peer: FakePeer,
    onOpen: function (conn) { g2conn = conn; },
    onError: function (e) {}
  });
  var w2 = 0;
  while (g2conn === null && w2 < 50) { pump(); w2 = w2 + 1; }
  if (g2conn !== null) {
    var g2t = LTS.peertransport.createClientTransport({ conn: g2conn });
    g2t.onMessage(function (msg) { g2results.push(msg); });
    g2t.send({ type: 'hello', version: C.GAME_VERSION, name: 'g2' });
  }
  var waited = 0;
  while (waited < 100 && g2results.length === 0 && g2conn !== null) {
    pump();
    if (sess) { sess.tick(); }
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    waited = waited + 1;
  }
  check(g2conn !== null, 'PL-1 接続が閉じられない (g2conn!==null)');
  var g2wel = null;
  var r2 = 0;
  while (r2 < g2results.length) { if (g2results[r2].type === 'welcome') { g2wel = g2results[r2]; break; } r2 = r2 + 1; }
  check(g2wel !== null && g2wel.pending === true && g2wel.name === 'g2', 'PL-1 welcome={pending:true,name:g2} (実際=' + JSON.stringify(g2wel) + ')');
  check(g2wel !== null && g2wel.pending === true, 'PL-1 空振り防止(wel)');
  check(lobby.state().guests.length === 1, 'PL-1 guests は増えない (実際=' + lobby.state().guests.length + '件)');
  check(lobby.pendingList().length === 1, 'PL-1 pendingList 1件 (実際=' + lobby.pendingList().length + '件)');
  check(lobby.pendingList()[0].name === 'g2', 'PL-1 pendingList[0].name===g2');

  try { g0.conn.close(); } catch (e) {}
  if (g2conn !== null) { try { g2conn.close(); } catch (e) {} }
  pump();
  if (sess) { sess.destroy(); }
  lobby.tick();
  pump();
  lobby.destroy();
  pump();
});

// ============================================================
// PL-2 pendingMode:true 試合中の既存ゲストは影響を受けない
// ============================================================
countGroup('PL-2 pendingMode:true 試合中の既存ゲストは影響を受けない', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(33));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    pendingMode: true,
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();

  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'PL-2 g0 受理 guests 1件');

  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ]};
  LTS.rng.setSource(mulberry32(34));
  var sess = lobby.start(settings);
  check(sess !== null, 'PL-2 start 成功');
  check(lobby.state().status === 'playing', 'PL-2 status=playing (実際=' + lobby.state().status + ')');

  var rejectedMsgsBefore = sess.host.stats.rejectedMsgs;
  var g0Closed = false;
  g0.conn.onClose(function () { g0Closed = true; });

  // 試合中に新規ゲスト g2 が hello → 保留（g0 には影響しない）
  var g2results = [];
  var g2conn = null;
  LTS.peerlink.connect({
    hostId: lobby.state().roomId,
    Peer: FakePeer,
    onOpen: function (conn) { g2conn = conn; },
    onError: function (e) {}
  });
  var w2 = 0;
  while (g2conn === null && w2 < 50) { pump(); w2 = w2 + 1; }
  if (g2conn !== null) {
    var g2t = LTS.peertransport.createClientTransport({ conn: g2conn });
    g2t.onMessage(function (msg) { g2results.push(msg); });
    g2t.send({ type: 'hello', version: C.GAME_VERSION, name: 'g2' });
  }
  var waited = 0;
  while (waited < 100 && g2results.length === 0 && g2conn !== null) {
    pump();
    if (sess) { sess.tick(); }
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    waited = waited + 1;
  }
  check(welcomePendingCount(g2results) === 1, 'PL-2 g2 welcome{pending:true} 1通 (実際=' + welcomePendingCount(g2results) + '通)');
  check(lobby.pendingList().length === 1, 'PL-2 pendingList 1件 (実際=' + lobby.pendingList().length + '件)');

  // 数 tick 回しても g0 の接続は閉じられず、ホストの rejectedMsgs も増えない
  for (var k = 0; k < 10; k++) {
    pump();
    if (sess) { sess.tick(); }
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
  }

  check(g0Closed === false, 'PL-2 g0 接続が閉じない');
  check(sess.host.stats.rejectedMsgs === rejectedMsgsBefore, 'PL-2 host.stats.rejectedMsgs 増えなし (before=' + rejectedMsgsBefore + ' after=' + sess.host.stats.rejectedMsgs + ')');
  check(lobby.state().guests.length === 1, 'PL-2 guests は 1 件のまま (実際=' + lobby.state().guests.length + '件)');
  check(lobby.pendingList().length === 1, 'PL-2 pendingList 1件 (g2 保留) (実際=' + lobby.pendingList().length + '件)');

  try { g0.conn.close(); } catch (e) {}
  if (g2conn !== null) { try { g2conn.close(); } catch (e) {} }
  pump();
  if (sess) { sess.destroy(); }
  lobby.tick();
  pump();
  lobby.destroy();
  pump();
});

// ============================================================
// PL-3 試合中の保留ゲストが接続を閉じると tick 後に pendingList が空になる
// ============================================================
countGroup('PL-3 試合中の保留ゲスト切断で pendingList が空になる', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(35));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    pendingMode: true,
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();

  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'PL-3 g0 受理 guests 1件');

  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ]};
  LTS.rng.setSource(mulberry32(36));
  var sess = lobby.start(settings);
  check(sess !== null, 'PL-3 start 成功');
  check(lobby.state().status === 'playing', 'PL-3 status=playing (実際=' + lobby.state().status + ')');

  var g1conn = null;
  LTS.peerlink.connect({
    hostId: lobby.state().roomId,
    Peer: FakePeer,
    onOpen: function (conn) { g1conn = conn; },
    onError: function (e) {}
  });
  var w1 = 0;
  while (g1conn === null && w1 < 50) { pump(); w1 = w1 + 1; }
  if (g1conn !== null) {
    var g1t = LTS.peertransport.createClientTransport({ conn: g1conn });
    g1t.onMessage(function (msg) { /* 保留通知を受信 */ });
    g1t.send({ type: 'hello', version: C.GAME_VERSION, name: 'g1' });
  }
  var waited = 0;
  while (waited < 200 && lobby.pendingList().length === 0 && g1conn !== null) {
    pump();
    if (sess) { sess.tick(); }
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    waited = waited + 1;
  }
  check(lobby.pendingList().length === 1, 'PL-3 g1 保留 pendingList 1件 (実際=' + lobby.pendingList().length + '件)');

  try { g1conn.close(); } catch (e) {}
  pump();
  lobby.tick();
  pump();

  check(lobby.pendingList().length === 0, 'PL-3 tick 後 pendingList 空 (実際=' + lobby.pendingList().length + '件)');
  check(lobby.state().guests.length === 1, 'PL-3 guests は 1 件のまま');

  try { g0.conn.close(); } catch (e) {}
  pump();
  if (sess) { sess.destroy(); }
  lobby.tick();
  pump();
  lobby.destroy();
  pump();
});

// ============================================================
// PL-4 試合中の保留は定員を超えると full 拒否
// ============================================================
countGroup('PL-4 試合中の保留は定員超過で full 拒否', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(37));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    pendingMode: true,
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();

  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'PL-4 g0 受理 guests 1件');

  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ]};
  LTS.rng.setSource(mulberry32(38));
  var sess = lobby.start(settings);
  check(sess !== null, 'PL-4 start 成功');
  check(lobby.state().status === 'playing', 'PL-4 status=playing (実際=' + lobby.state().status + ')');

  // g1 が hello → 保留（pendingList 1件）
  var g1conn = null;
  LTS.peerlink.connect({
    hostId: lobby.state().roomId,
    Peer: FakePeer,
    onOpen: function (conn) { g1conn = conn; },
    onError: function (e) {}
  });
  var w1 = 0;
  while (g1conn === null && w1 < 50) { pump(); w1 = w1 + 1; }
  if (g1conn !== null) {
    var g1t = LTS.peertransport.createClientTransport({ conn: g1conn });
    g1t.onMessage(function (msg) { /* 保留通知を受信 */ });
    g1t.send({ type: 'hello', version: C.GAME_VERSION, name: 'g1' });
  }
  var waited = 0;
  while (waited < 100 && lobby.pendingList().length === 0 && g1conn !== null) {
    pump();
    if (sess) { sess.tick(); }
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    waited = waited + 1;
  }
  check(lobby.pendingList().length === 1, 'PL-4 g1 保留 pendingList 1件 (実際=' + lobby.pendingList().length + '件)');

  // g3 が hello → 定員超過で full 拒否
  var g3results = [];
  var g3conn = null;
  LTS.peerlink.connect({
    hostId: lobby.state().roomId,
    Peer: FakePeer,
    onOpen: function (conn) { g3conn = conn; },
    onError: function (e) {}
  });
  var w3 = 0;
  while (g3conn === null && w3 < 50) { pump(); w3 = w3 + 1; }
  if (g3conn !== null) {
    var g3t = LTS.peertransport.createClientTransport({ conn: g3conn });
    g3t.onMessage(function (msg) { g3results.push(msg); });
    g3t.send({ type: 'hello', version: C.GAME_VERSION, name: 'g3' });
  }
  waited = 0;
  while (waited < 100 && g3results.length === 0 && g3conn !== null) {
    pump();
    if (sess) { sess.tick(); }
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    waited = waited + 1;
  }
  var g3rej = null;
  var r3 = 0;
  while (r3 < g3results.length) { if (g3results[r3].type === 'reject') { g3rej = g3results[r3]; break; } r3 = r3 + 1; }
  check(g3rej !== null && g3rej.reason === 'full', 'PL-4 g3 reject full (実際=' + JSON.stringify(g3rej) + ')');
  check(g3rej !== null && g3rej.reason === 'full', 'PL-4 空振り防止(reject full)');
  check(lobby.pendingList().length === 1, 'PL-4 g3 拒否後も pendingList 1件');
  check(lobby.state().guests.length === 1, 'PL-4 guests は 1 件のまま');

  try { g0.conn.close(); } catch (e) {}
  if (g1conn !== null) { try { g1conn.close(); } catch (e) {} }
  if (g3conn !== null) { try { g3conn.close(); } catch (e) {} }
  pump();
  if (sess) { sess.destroy(); }
  lobby.tick();
  pump();
  lobby.destroy();
  pump();
});

// ============================================================
// PL-5 pendingMode 未指定: start 後は従来どおり新規接続を閉じる
// ============================================================
countGroup('PL-5 pendingMode 未指定: start 後は従来どおり新規接続を閉じる', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(39));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'PL-5 status=open');

  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'PL-5 g0 受理 guests 1件');

  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ]};
  LTS.rng.setSource(mulberry32(40));
  var sess = lobby.start(settings);
  check(sess !== null, 'PL-5 start 成功');
  check(lobby.state().status === 'playing', 'PL-5 status=playing (実際=' + lobby.state().status + ')');

  // 新規接続は輸送層で閉じられる（lock が保たれる）
  var gNewConn = null;
  var gNewErr = null;
  LTS.peerlink.connect({
    hostId: lobby.state().roomId,
    Peer: FakePeer,
    onOpen: function (conn) { gNewConn = conn; },
    onError: function (e) { gNewErr = e; }
  });
  var wait = 0;
  while (gNewConn === null && gNewErr === null && wait < 50) { pump(); wait = wait + 1; }
  check(gNewConn === null, 'PL-5 新規接続 onOpen 未呼出 (gNewConn===' + String(gNewConn === null) + ')');
  check(gNewErr !== null && gNewErr.type === 'connect-failed', 'PL-5 新規接続 onError type=connect-failed (実際=' + JSON.stringify(gNewErr) + ')');
  check(lobby.state().guests.length === 1, 'PL-5 guests は 1 件のまま (実際=' + lobby.state().guests.length + '件)');

  try { g0.conn.close(); } catch (e) {}
  if (gNewConn !== null) { try { gNewConn.close(); } catch (e) {} }
  pump();
  if (sess) { sess.destroy(); }
  lobby.tick();
  pump();
  lobby.destroy();
  pump();
});

// ============================================================
// PL-6 試合後の returnToRoom(pendingMode:true)
// ============================================================
countGroup('PL-6 試合後の returnToRoom(pendingMode:true)', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(41));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: function () { return 0; },
    pendingMode: true,
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();

  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'PL-6 g0 受理 guests 1件');

  // 確定せずに開始（confirmed === false のまま）
  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ]};
  LTS.rng.setSource(mulberry32(42));
  var sess = lobby.start(settings);
  check(sess !== null, 'PL-6 start 成功');
  check(lobby.state().status === 'playing', 'PL-6 status=playing (実際=' + lobby.state().status + ')');

  // 試合中に g2 が hello → 保留
  var g2conn = null;
  LTS.peerlink.connect({
    hostId: lobby.state().roomId,
    Peer: FakePeer,
    onOpen: function (conn) { g2conn = conn; },
    onError: function (e) {}
  });
  var w2 = 0;
  while (g2conn === null && w2 < 50) { pump(); w2 = w2 + 1; }
  if (g2conn !== null) {
    var g2t = LTS.peertransport.createClientTransport({ conn: g2conn });
    g2t.onMessage(function (msg) { /* 保留通知を受信 */ });
    g2t.send({ type: 'hello', version: C.GAME_VERSION, name: 'g2' });
  }
  var waited = 0;
  while (waited < 100 && lobby.pendingList().length === 0 && g2conn !== null) {
    pump();
    if (sess) { sess.tick(); }
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    waited = waited + 1;
  }
  check(lobby.pendingList().length === 1, 'PL-6 g2 保留 pendingList 1件 (実際=' + lobby.pendingList().length + '件)');

  // 試合後の returnToRoom
  check(lobby.returnToRoom() === true, 'PL-6 returnToRoom 成功');
  check(lobby.state().status === 'open', 'PL-6 status=open (実際=' + lobby.state().status + ')');
  check(lobby.state().guests.length === 2, 'PL-6 returnToRoom 後 guests 2件 (g2 が加わる) (実際=' + lobby.state().guests.length + '件)');
  check(lobby.pendingList().length === 0, 'PL-6 returnToRoom 後 pendingList 0 (実際=' + lobby.pendingList().length + '件)');

  // 未確定の open なので新規ゲスト g3 は通常どおり受理される
  var g3conn = null;
  LTS.peerlink.connect({
    hostId: lobby.state().roomId,
    Peer: FakePeer,
    onOpen: function (conn) { g3conn = conn; },
    onError: function (e) {}
  });
  var w3 = 0;
  while (g3conn === null && w3 < 50) { pump(); w3 = w3 + 1; }
  var g3results = [];
  if (g3conn !== null) {
    var g3t = LTS.peertransport.createClientTransport({ conn: g3conn });
    g3t.onMessage(function (msg) { g3results.push(msg); });
    g3t.send({ type: 'hello', version: C.GAME_VERSION, name: 'g3' });
  }
  waited = 0;
  while (waited < 100 && g3results.length === 0 && g3conn !== null) {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    waited = waited + 1;
  }
  var g3wel = null;
  var r3b = 0;
  while (r3b < g3results.length) { if (g3results[r3b].type === 'welcome') { g3wel = g3results[r3b]; break; } r3b = r3b + 1; }
  check(g3wel !== null && g3wel.type === 'welcome', 'PL-6 空振り防止(welcome)');
  check(g3wel !== null && g3wel.pending !== true, 'PL-6 g3 welcome（未保留で受理） (実際=' + JSON.stringify(g3wel) + ')');
  check(lobby.state().guests.length === 3, 'PL-6 g3 受理後 guests 3件 (実際=' + lobby.state().guests.length + '件)');
  check(lobby.pendingList().length === 0, 'PL-6 g3 受理後も pendingList 0 (実際=' + lobby.pendingList().length + '件)');

  try { g0.conn.close(); } catch (e) {}
  if (g2conn !== null) { try { g2conn.close(); } catch (e) {} }
  if (g3conn !== null) { try { g3conn.close(); } catch (e) {} }
  pump();
  if (sess) { sess.destroy(); }
  lobby.tick();
  pump();
  lobby.destroy();
  pump();
});

// ============================================================
// PP-1〜PP-8 確定解除などで保留ゲストを到着順に自動追加（段階6-4d-3）
// ============================================================

// ホストに raw 接続し hello を送信するだけ（netsession は作らず、受信メッセージを results に蓄積）。
// pendingMode 下で保留になるゲストの接続に使用する。
function rawHelloGuest(lobbyRoomId, clk, name) {
  var guestConn = null;
  LTS.peerlink.connect({
    hostId: lobbyRoomId,
    Peer: FakePeer,
    onOpen: function (conn) { guestConn = conn; },
    onError: function (e) {}
  });
  var wait = 0;
  while (guestConn === null && wait < 50) {
    pump();
    wait = wait + 1;
  }
  var transport = null;
  var results = [];
  if (guestConn !== null) {
    transport = LTS.peertransport.createClientTransport({ conn: guestConn });
    transport.onMessage(function (msg) { results.push(msg); });
    transport.send({ type: 'hello', version: C.GAME_VERSION, name: name });
  }
  return { conn: guestConn, transport: transport, received: results };
}

// ロビーと raw ゲストを 1 step 進める（clk は 33ms 前進）
function stepRaw(lobby, clk) {
  pump();
  lobby.tick();
  pump();
  clk.v = clk.v + 33;
}

// 保留ゲストが pendingList に minLength 件現れるまで待つ
function waitPending(lobby, clk, minLength) {
  var waited = 0;
  while (waited < 400 && lobby.pendingList().length < minLength) {
    stepRaw(lobby, clk);
    waited = waited + 1;
  }
}

countGroup('PP-1 unconfirm: 保留ゲストを到着順に自動追加', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(21));
  var changeCount = 0;
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: function () { return 0; },
    pendingMode: true,
    Peer: FakePeer,
    onChange: function () { changeCount = changeCount + 1; }
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'PP-1 status=open (実際=' + lobby.state().status + ')');
  check(lobby.pendingList().length === 0, 'PP-1 pendingList 初期 0');

  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(g0.conn !== null, 'PP-1 g0 接続完了');
  check(lobby.state().guests.length === 1, 'PP-1 g0 受理 guests 1件');

  check(lobby.confirm() === true, 'PP-1 confirm 成功');
  check(lobby.roomState().confirmed === true, 'PP-1 confirmed===true');

  var g1 = rawHelloGuest(lobby.state().roomId, clk, 'g1');
  var g2 = rawHelloGuest(lobby.state().roomId, clk, 'g2');
  waitPending(lobby, clk, 2);
  check(welcomeCountOf(g1) === 1, 'PP-1 g1 welcome 1通 (実際=' + welcomeCountOf(g1) + ')');
  check(welcomeCountOf(g2) === 1, 'PP-1 g2 welcome 1通 (実際=' + welcomeCountOf(g2) + ')');
  var wel1 = lastWelcomeOf(g1);
  var wel2 = lastWelcomeOf(g2);
  check(wel1 !== null && wel1.pending === true && wel1.name === 'g1', 'PP-1 g1 welcome={pending:true,name:g1}');
  check(wel2 !== null && wel2.pending === true && wel2.name === 'g2', 'PP-1 g2 welcome={pending:true,name:g2}');
  check(lobby.pendingList().length === 2, 'PP-1 pendingList 2件 (実際=' + lobby.pendingList().length + ')');
  check(lobby.pendingList()[0].name === 'g1' && lobby.pendingList()[1].name === 'g2', 'PP-1 pendingList 到着順 g1,g2');

  var ccBefore = changeCount;
  lobby.unconfirm();
  pump(); lobby.tick(); pump();
  check(changeCount === ccBefore + 4, 'PP-1 unconfirm 時に onChange が 4 回 (実際=' + (changeCount - ccBefore) + '回)');

  var names = lobby.state().guests.map(function (g) { return g.name; });
  check(JSON.stringify(names) === JSON.stringify(['g0', 'g1', 'g2']), 'PP-1 unconfirm 後 guests=g0,g1,g2 (実際=' + JSON.stringify(names) + ')');
  check(lobby.pendingList().length === 0, 'PP-1 pendingList 空');
  check(lobby.roomState().confirmed === false, 'PP-1 confirmed===false');

  var g1room = lastRoomOf(g1);
  var g2room = lastRoomOf(g2);
  check(g1room !== null && g1room.you === 2, 'PP-1 g1 room you===2 (実際=' + (g1room !== null ? String(g1room.you) : 'null') + ')');
  check(g2room !== null && g2room.you === 3, 'PP-1 g2 room you===3 (実際=' + (g2room !== null ? String(g2room.you) : 'null') + ')');
  check(g1room !== null && g1room.confirmed === false, 'PP-1 g1 room confirmed===false');
  check(g2room !== null && g2room.confirmed === false, 'PP-1 g2 room confirmed===false');

  check(welcomeCountOf(g1) === 1, 'PP-1 g1 welcome 再送なし (実際=' + welcomeCountOf(g1) + ')');
  check(welcomeCountOf(g2) === 1, 'PP-1 g2 welcome 再送なし (実際=' + welcomeCountOf(g2) + ')');

  try { g0.conn.close(); } catch (e) {}
  try { g1.conn.close(); } catch (e) {}
  try { g2.conn.close(); } catch (e) {}
  pump();
  lobby.tick();
  pump();
  lobby.destroy();
  pump();
});

countGroup('PP-2 満席: 保留ゲスト1人を加えたら定員まで', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(22));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    pendingMode: true,
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'PP-2 status=open (実際=' + lobby.state().status + ')');

  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'PP-2 g0 受理 guests 1件');
  check(lobby.confirm() === true, 'PP-2 confirm 成功');

  var g1 = rawHelloGuest(lobby.state().roomId, clk, 'g1');
  waitPending(lobby, clk, 1);
  check(lobby.pendingList().length === 1, 'PP-2 g1 保留 pendingList 1件');

  lobby.unconfirm();
  pump(); lobby.tick(); pump();

  var names = lobby.state().guests.map(function (g) { return g.name; });
  check(JSON.stringify(names) === JSON.stringify(['g0', 'g1']), 'PP-2 unconfirm 後 guests=g0,g1 (実際=' + JSON.stringify(names) + ')');
  check(lobby.state().guests.length === 2, 'PP-2 guests 2人 (定員まで) (実際=' + lobby.state().guests.length + ')');
  check(lobby.pendingList().length === 0, 'PP-2 pendingList 空');
  check(lobby.roomState().confirmed === false, 'PP-2 confirmed===false');

  try { g0.conn.close(); } catch (e) {}
  try { g1.conn.close(); } catch (e) {}
  pump();
  lobby.tick();
  pump();
  lobby.destroy();
  pump();
});

countGroup('PP-3 失敗は飛ばす: 重複名の保留は拒否され、次の保留が加わる', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(23));
  var changeCount = 0;
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: function () { return 0; },
    pendingMode: true,
    Peer: FakePeer,
    onChange: function () { changeCount = changeCount + 1; }
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'Taro');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'PP-3 g0 受理 guests 1件');
  check(lobby.confirm() === true, 'PP-3 confirm 成功');

  var p1 = rawHelloGuest(lobby.state().roomId, clk, 'Taro');
  var p2 = rawHelloGuest(lobby.state().roomId, clk, 'Hanako');
  waitPending(lobby, clk, 2);
  check(lobby.pendingList().length === 2, 'PP-3 pendingList 2件 (実際=' + lobby.pendingList().length + ')');
  check(lobby.pendingList()[0].name === 'Taro' && lobby.pendingList()[1].name === 'Hanako', 'PP-3 pendingList 到着順 Taro,Hanako');

  var ccBefore = changeCount;
  var g0RoomBefore = roomCountOf(g0);
  lobby.unconfirm();
  pump(); lobby.tick(); pump();

  var names = lobby.state().guests.map(function (g) { return g.name; });
  check(JSON.stringify(names) === JSON.stringify(['Taro', 'Hanako']), 'PP-3 unconfirm 後 guests=Taro,Hanako (実際=' + JSON.stringify(names) + ')');
  check(lobby.pendingList().length === 0, 'PP-3 pendingList 空 (実際=' + lobby.pendingList().length + '件)');
  check(lobby.roomState().confirmed === false, 'PP-3 confirmed===false');
  check(changeCount > ccBefore, 'PP-3 onChange が呼ばれる (実際=' + (changeCount - ccBefore) + '回)');
  check(roomCountOf(g0) > g0RoomBefore, 'PP-3 他のゲストへ room が送られる (前=' + g0RoomBefore + ' 後=' + roomCountOf(g0) + ')');
  var p1Rejects = 0;
  var p1Reason = null;
  var ri = 0;
  while (ri < p1.received.length) {
    if (p1.received[ri] && p1.received[ri].type === 'reject') {
      p1Rejects = p1Rejects + 1;
      p1Reason = p1.received[ri].reason;
    }
    ri = ri + 1;
  }
  check(p1Rejects === 1, 'PP-3 重複名の保留ゲストへ reject 1通 (実際=' + p1Rejects + '通)');
  check(p1Reason === 'duplicate', 'PP-3 reject reason=duplicate (実際=' + String(p1Reason) + ')');

  try { g0.conn.close(); } catch (e) {}
  try { p1.conn.close(); } catch (e) {}
  try { p2.conn.close(); } catch (e) {}
  pump();
  lobby.tick();
  pump();
  lobby.destroy();
  pump();
});

countGroup('PP-4 ゲスト形式の振り直し: 保留名はゲスト2 に変更', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(24));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: function () { return 0; },
    pendingMode: true,
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'ゲスト1');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'PP-4 g0 受理 guests 1件');
  check(lobby.confirm() === true, 'PP-4 confirm 成功');

  var p1 = rawHelloGuest(lobby.state().roomId, clk, 'ゲスト1');
  waitPending(lobby, clk, 1);
  check(lobby.pendingList().length === 1, 'PP-4 pendingList 1件');

  lobby.unconfirm();
  pump(); lobby.tick(); pump();

  var names = lobby.state().guests.map(function (g) { return g.name; });
  check(JSON.stringify(names) === JSON.stringify(['ゲスト1', 'ゲスト2']), 'PP-4 unconfirm 後 guests=ゲスト1,ゲスト2 (実際=' + JSON.stringify(names) + ')');
  check(lobby.pendingList().length === 0, 'PP-4 pendingList 空');
  check(lobby.roomState().confirmed === false, 'PP-4 confirmed===false');

  try { g0.conn.close(); } catch (e) {}
  try { p1.conn.close(); } catch (e) {}
  pump();
  lobby.tick();
  pump();
  lobby.destroy();
  pump();
});

countGroup('PP-5 自動解除: syncGuests で唯一のゲストが切断 → 保留ゲストを自動追加', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(25));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: function () { return 0; },
    pendingMode: true,
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'PP-5 g0 受理 guests 1件');
  check(lobby.confirm() === true, 'PP-5 confirm 成功');

  var g1 = rawHelloGuest(lobby.state().roomId, clk, 'g1');
  waitPending(lobby, clk, 1);
  check(lobby.pendingList().length === 1, 'PP-5 g1 保留 pendingList 1件');

  g0.conn.close();
  pump(); lobby.tick(); pump();

  check(lobby.state().guests.length === 1, 'PP-5 切断後 guests 1件 (実際=' + lobby.state().guests.length + ')');
  if (lobby.state().guests.length >= 1) { check(lobby.state().guests[0].name === 'g1', 'PP-5 guests[0].name===g1'); }
  check(lobby.roomState().confirmed === false, 'PP-5 confirmed===false');
  check(lobby.pendingList().length === 0, 'PP-5 pendingList 空');

  try { g1.conn.close(); } catch (e) {}
  pump();
  lobby.tick();
  pump();
  lobby.destroy();
  pump();
});

countGroup('PP-6 kickGuest 経由: 唯一のゲストをキック → 保留ゲストを自動追加', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(26));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: function () { return 0; },
    pendingMode: true,
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'PP-6 g0 受理 guests 1件');
  check(lobby.confirm() === true, 'PP-6 confirm 成功');

  var g1 = rawHelloGuest(lobby.state().roomId, clk, 'g1');
  waitPending(lobby, clk, 1);
  check(lobby.pendingList().length === 1, 'PP-6 g1 保留 pendingList 1件');

  var ret = lobby.kickGuest(lobby.state().guests[0].peerId);
  check(ret === true, 'PP-6 kickGuest 戻り値 true (実際=' + ret + ')');
  pump(); lobby.tick(); pump();

  check(lobby.state().guests.length === 1, 'PP-6 キック後 guests 1件 (実際=' + lobby.state().guests.length + ')');
  if (lobby.state().guests.length >= 1) { check(lobby.state().guests[0].name === 'g1', 'PP-6 guests[0].name===g1'); }
  check(lobby.roomState().confirmed === false, 'PP-6 confirmed===false');
  check(lobby.pendingList().length === 0, 'PP-6 pendingList 空');

  try { g1.conn.close(); } catch (e) {}
  pump();
  lobby.tick();
  pump();
  lobby.destroy();
  pump();
});

countGroup('PP-7 returnToRoom: 未確定試合では保留ゲストを加え、確定試合では加わない', function () {
  // ---- (a) 未確定のまま試合 → 試合中に保留 → returnToRoom で加わる ----
  (function () {
    var clk = { v: 250000 };
    LTS.rng.setSource(mulberry32(27));
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 3,
      now: function () { return clk.v; },
      random: function () { return 0; },
      pendingMode: true,
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    check(lobby.state().status === 'open', 'PP-7(a) status=open (実際=' + lobby.state().status + ')');

    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    waitRoom(lobby, g0, clk, 200);
    check(lobby.state().guests.length === 1, 'PP-7(a) g0 受理 guests 1件');

    var settings = { count: 2, showPersonality: false, players: [
      { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: false },
      { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
    ]};
    LTS.rng.setSource(mulberry32(27));
    var sess = lobby.start(settings);
    check(sess !== null, 'PP-7(a) start 非 null');
    check(lobby.state().status === 'playing', 'PP-7(a) status=playing (実際=' + lobby.state().status + ')');

    var g2 = rawHelloGuest(lobby.state().roomId, clk, 'g2');
    waitPending(lobby, clk, 1);
    check(lobby.pendingList().length === 1, 'PP-7(a) g2 保留 pendingList 1件');
    check(lobby.pendingList()[0].name === 'g2', 'PP-7(a) pendingList[0].name===g2');

    check(lobby.returnToRoom() === true, 'PP-7(a) returnToRoom 成功');
    check(lobby.state().status === 'open', 'PP-7(a) status=open (実際=' + lobby.state().status + ')');
    var names = lobby.state().guests.map(function (g) { return g.name; });
    check(JSON.stringify(names) === JSON.stringify(['g0', 'g2']), 'PP-7(a) returnToRoom 後 guests=g0,g2 (実際=' + JSON.stringify(names) + ')');
    check(lobby.pendingList().length === 0, 'PP-7(a) pendingList 空');

    if (sess !== null) { sess.destroy(); }
    try { g0.conn.close(); } catch (e) {}
    try { g2.conn.close(); } catch (e) {}
    pump();
    lobby.tick();
    pump();
    lobby.destroy();
    pump();
  })();

  // ---- (b) 確定のまま試合 → returnToRoom でも加わらず保留継続 ----
  (function () {
    var clk = { v: 250000 };
    LTS.rng.setSource(mulberry32(28));
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 3,
      now: function () { return clk.v; },
      random: function () { return 0; },
      pendingMode: true,
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    waitRoom(lobby, g0, clk, 200);
    check(lobby.state().guests.length === 1, 'PP-7(b) g0 受理 guests 1件');
    check(lobby.confirm() === true, 'PP-7(b) confirm 成功');

    var settings = { count: 2, showPersonality: false, players: [
      { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: false },
      { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
    ]};
    LTS.rng.setSource(mulberry32(28));
    var sess = lobby.start(settings);
    check(sess !== null, 'PP-7(b) start 非 null');
    check(lobby.state().status === 'playing', 'PP-7(b) status=playing (実際=' + lobby.state().status + ')');

    var g2 = rawHelloGuest(lobby.state().roomId, clk, 'g2');
    waitPending(lobby, clk, 1);
    check(lobby.pendingList().length === 1, 'PP-7(b) g2 保留 pendingList 1件');

    check(lobby.returnToRoom() === true, 'PP-7(b) returnToRoom 成功');
    check(lobby.state().status === 'open', 'PP-7(b) status=open (実際=' + lobby.state().status + ')');
    check(lobby.roomState().confirmed === true, 'PP-7(b) confirmed は true のまま');
    check(lobby.state().guests.length === 1 && lobby.state().guests[0].name === 'g0', 'PP-7(b) guests は g0 のみ');
    check(lobby.pendingList().length === 1 && lobby.pendingList()[0].name === 'g2', 'PP-7(b) pendingList は g2 のまま (加わらない)');

    if (sess !== null) { sess.destroy(); }
    try { g0.conn.close(); } catch (e) {}
    try { g2.conn.close(); } catch (e) {}
    pump();
    lobby.tick();
    pump();
    lobby.destroy();
    pump();
  })();
});

countGroup('PP-8 pendingMode:false: 保留は発生せず従来どおり', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(29));
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'PP-8 status=open (実際=' + lobby.state().status + ')');
  check(lobby.pendingList().length === 0, 'PP-8 pendingList 初期 0');

  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'PP-8 g0 受理 guests 1件');
  check(lobby.pendingList().length === 0, 'PP-8 pendingList 0 (g0受理後)');

  check(lobby.confirm() === true, 'PP-8 confirm 成功');
  pump(); lobby.tick(); pump();
  var before = roomCountOf(g0);
  lobby.unconfirm();
  pump(); lobby.tick(); pump();
  check(lobby.state().guests.length === 1, 'PP-8 unconfirm 後 guests 1件のまま (実際=' + lobby.state().guests.length + ')');
  var names = lobby.state().guests.map(function (g) { return g.name; });
  check(JSON.stringify(names) === JSON.stringify(['g0']), 'PP-8 unconfirm 後 guests=[g0] (実際=' + JSON.stringify(names) + ')');
  check(lobby.pendingList().length === 0, 'PP-8 pendingList 0 (unconfirm後)');
  check(roomCountOf(g0) === before + 1, 'PP-8 unconfirm で room 再送 (従来どおり) (前=' + before + ' 後=' + roomCountOf(g0) + ')');
  check(lobby.roomState().confirmed === false, 'PP-8 confirmed===false');

  g0.conn.close();
  pump(); lobby.tick(); pump();
  check(lobby.state().guests.length === 0, 'PP-8 切断後 guests 0件 (実際=' + lobby.state().guests.length + ')');
  check(lobby.roomState().confirmed === false, 'PP-8 confirmed===false (自動解除)');
  check(lobby.pendingList().length === 0, 'PP-8 pendingList 0 (自動解除後)');

  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  waitRoom(lobby, g1, clk, 200);
  check(lobby.state().guests.length === 1, 'PP-8 g1 受理 guests 1件 (実際=' + lobby.state().guests.length + ')');
  check(lobby.state().guests[0].name === 'g1', 'PP-8 guests[0].name===g1');
  check(lobby.pendingList().length === 0, 'PP-8 pendingList 0 (g1受理後)');

  try { g1.conn.close(); } catch (e) {}
  pump();
  lobby.tick();
  pump();
  lobby.destroy();
  pump();
});

// ============================================================
// PP-9 確定解除で重複名の保留ゲストだけが拒否されるときも、通知と room 再送が行われる（段階7-B7）
// ============================================================
countGroup('PP-9 重複名の保留だけが拒否される場合も onChange と room 再送', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(30));
  var changeCount = 0;
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: function () { return 0; },
    pendingMode: true,
    Peer: FakePeer,
    onChange: function () { changeCount = changeCount + 1; }
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'Taro');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'PP-9 g0 受理 guests 1件');
  check(lobby.confirm() === true, 'PP-9 confirm 成功');

  var p1 = rawHelloGuest(lobby.state().roomId, clk, 'Taro');  // 重複名の保留だけ
  waitPending(lobby, clk, 1);
  check(lobby.pendingList().length === 1, 'PP-9 pendingList 1件 (実際=' + lobby.pendingList().length + '件)');

  var ccBefore = changeCount;
  var g0RoomBefore = roomCountOf(g0);
  lobby.unconfirm();
  pump(); lobby.tick(); pump();

  check(lobby.pendingList().length === 0, 'PP-9 pendingList 空 (実際=' + lobby.pendingList().length + '件)');
  check(lobby.state().guests.length === 1, 'PP-9 guests は g0 のみ (実際=' + lobby.state().guests.length + '件)');
  check(lobby.roomState().confirmed === false, 'PP-9 confirmed===false');
  // unconfirm の 1 回 + 保留が減った通知の 1 回
  check(changeCount === ccBefore + 2, 'PP-9 onChange が 2 回 (実際=' + (changeCount - ccBefore) + '回)');
  check(roomCountOf(g0) === g0RoomBefore + 2, 'PP-9 g0 へ room が 2 回送られる (前=' + g0RoomBefore + ' 後=' + roomCountOf(g0) + ')');
  var g0room = lastRoomOf(g0);
  check(g0room !== null && g0room.pending.length === 0, 'PP-9 最後の room の pending が空 (実際=' + JSON.stringify(g0room !== null ? g0room.pending : null) + ')');
  var p1Rejects = 0;
  var ri = 0;
  while (ri < p1.received.length) {
    if (p1.received[ri] && p1.received[ri].type === 'reject') { p1Rejects = p1Rejects + 1; }
    ri = ri + 1;
  }
  check(p1Rejects === 1, 'PP-9 重複名の保留ゲストへ reject 1通 (実際=' + p1Rejects + '通)');

  try { g0.conn.close(); } catch (e) {}
  try { p1.conn.close(); } catch (e) {}
  pump();
  lobby.tick();
  pump();
  lobby.destroy();
  pump();
});

// ============================================================
// RD-1〜RD-8 ready / readyCheck（段階6-5b：netlobby.ts）
// ============================================================

// ロビー作成用の一意 random（FakePeer の net.peers 競合を避けるため）。
var lobbyRandomSeed = 1000;
function lobbyRandom() {
  return mulberry32(lobbyRandomSeed++)();
}

function readyCheckCountOf(guest) {
  var n = 0;
  var r = 0;
  while (r < guest.received.length) {
    if (guest.received[r].type === 'readyCheck') { n = n + 1; }
    r = r + 1;
  }
  return n;
}

function lastReadyCheckOf(guest) {
  var rc = null;
  var r = 0;
  while (r < guest.received.length) {
    if (guest.received[r].type === 'readyCheck') { rc = guest.received[r]; }
    r = r + 1;
  }
  return rc;
}

function setupTwoGuestsConfirmed(clk, lobby) {
  var waited = 0;
  while (waited < 100 && lobby.state().status !== 'open' && lobby.state().status !== 'failed') {
    pump();
    lobby.tick();
    pump();
    clk.v = clk.v + 33;
    waited = waited + 1;
  }
  check(lobby.state().status === 'open', 'セットアップ status=open (実際=' + lobby.state().status + ')');
  check(lobby.state().roomId !== null, 'セットアップ roomId!==null');
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(g0.conn !== null, 'セットアップ g0 接続完了');
  check(lobby.state().guests.length === 1, 'セットアップ g0 後 guests 1件 (実際=' + lobby.state().guests.length + ')');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  waitRoom(lobby, g1, clk, 200);
  check(g1.conn !== null, 'セットアップ g1 接続完了');
  check(lobby.state().guests.length === 2, 'セットアップ guests 2件 (実際=' + lobby.state().guests.length + ')');
  check(lobby.confirm() === true, 'セットアップ confirm 成功');
  check(lobby.roomState().confirmed === true, 'セットアップ confirmed===true');
  return { g0: g0, g1: g1 };
}

countGroup('RD-1 beginReadyCheck: 確定済み・ゲスト2人で readyCheck 送信', function () {
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: lobbyRandom,
    Peer: FakePeer,
    onChange: function () {}
  });
  var gs = setupTwoGuestsConfirmed(clk, lobby);

  var matchId = lobby.beginReadyCheck();
  check(typeof matchId === 'string' && matchId.length === 16, 'RD-1 beginReadyCheck 文字列16文字を返す (実際=' + String(matchId) + ')');
  check(/^[a-z0-9]{16}$/.test(matchId), 'RD-1 matchId 16文字英数小文字 (実際=' + String(matchId) + ')');

  pump();
  check(readyCheckCountOf(gs.g0) === 1, 'RD-1 g0 readyCheck 1通 (実際=' + readyCheckCountOf(gs.g0) + ')');
  check(readyCheckCountOf(gs.g1) === 1, 'RD-1 g1 readyCheck 1通 (実際=' + readyCheckCountOf(gs.g1) + ')');
  var rc0 = lastReadyCheckOf(gs.g0);
  var rc1 = lastReadyCheckOf(gs.g1);
  check(rc0 !== null && rc0.type === 'readyCheck' && rc0.matchId === matchId, 'RD-1 g0 readyCheck.matchId 一致 (実際=' + JSON.stringify(rc0) + ')');
  check(rc1 !== null && rc1.type === 'readyCheck' && rc1.matchId === matchId, 'RD-1 g1 readyCheck.matchId 一致 (実際=' + JSON.stringify(rc1) + ')');

  var rs = lobby.readyState();
  check(rs.matchId === matchId, 'RD-1 readyState().matchId 一致');
  check(JSON.stringify(rs.ready) === JSON.stringify([false, false]), 'RD-1 readyState().ready=[false,false] (実際=' + JSON.stringify(rs.ready) + ')');
  check(rs.allReady === false, 'RD-1 allReady===false');

  try { gs.g0.conn.close(); } catch (e) {}
  try { gs.g1.conn.close(); } catch (e) {}
  pump(); lobby.tick(); pump();
  lobby.destroy(); pump();
});
countGroup('RD-2 beginReadyCheck 失敗: 未確定／ゲスト0人／playing 中／destroy 後は null', function () {
  // 未確定（confirmed===false）
  (function () {
    LTS.rng.setSource(mulberry32(1));
    var clk = { v: 250000 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 3,
      now: function () { return clk.v; },
      random: lobbyRandom,
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    waitRoom(lobby, g0, clk, 200);
    check(lobby.state().guests.length === 1, 'RD-2a guests 1件');

    var matchId = lobby.beginReadyCheck();
    check(matchId === null, 'RD-2a 未確定は null (実際=' + String(matchId) + ')');
    check(readyCheckCountOf(g0) === 0, 'RD-2a readyCheck 未送信');

    try { g0.conn.close(); } catch (e) {}
    pump(); lobby.tick(); pump();
    lobby.destroy(); pump();
  })();

  // ゲスト0人（confirm できないため confirmed===false のまま）
  (function () {
    LTS.rng.setSource(mulberry32(2));
    var clk = { v: 250000 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 3,
      now: function () { return clk.v; },
      random: lobbyRandom,
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();

    var matchId = lobby.beginReadyCheck();
    check(matchId === null, 'RD-2b ゲスト0人は null (実際=' + String(matchId) + ')');

    lobby.destroy(); pump();
  })();

  // playing 中
  (function () {
    LTS.rng.setSource(mulberry32(3));
    var clk = { v: 250000 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    var gs = setupTwoGuestsConfirmed(clk, lobby);
    LTS.rng.setSource(mulberry32(4));
    var sess = lobby.start(makeSettings(4));
    check(sess !== null, 'RD-2c start 成功');
    check(lobby.state().status === 'playing', 'RD-2c status=playing (実際=' + lobby.state().status + ')');

    var matchId = lobby.beginReadyCheck();
    check(matchId === null, 'RD-2c playing 中は null (実際=' + String(matchId) + ')');

    try { gs.g0.conn.close(); } catch (e) {}
    try { gs.g1.conn.close(); } catch (e) {}
    pump(); lobby.tick(); pump();
    lobby.destroy(); pump();
  })();

  // destroy 後
  (function () {
    LTS.rng.setSource(mulberry32(5));
    var clk = { v: 250000 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: lobbyRandom,
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    waitRoom(lobby, g0, clk, 200);
    check(lobby.confirm() === true, 'RD-2d confirm 成功');

    lobby.destroy();
    var matchId = lobby.beginReadyCheck();
    check(matchId === null, 'RD-2d destroy 後は null (実際=' + String(matchId) + ')');

    try { g0.conn.close(); } catch (e) {}
    pump();
  })();
});

countGroup('RD-3 ready 受信: 一致する matchId で ready になり room 更新', function () {
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: lobbyRandom,
    Peer: FakePeer,
    onChange: function () {}
  });
  var gs = setupTwoGuestsConfirmed(clk, lobby);

  var matchId = lobby.beginReadyCheck();
  pump(); // readyCheck 配送

  // g0 が正しい matchId で ready を送信
  gs.g0.transport.send({ type: 'ready', matchId: matchId });
  pump();

  var rs = lobby.readyState();
  check(JSON.stringify(rs.ready) === JSON.stringify([true, false]), 'RD-3 g0 ready 後 ready=[true,false] (実際=' + JSON.stringify(rs.ready) + ')');
  check(rs.allReady === false, 'RD-3 g0 のみ ready では allReady===false');
  var roomState = lobby.roomState();
  var g0Slot = roomState.slots[1]; // ホスト行の次が g0
  check(g0Slot !== undefined && g0Slot.ready === true, 'RD-3 roomState slots[1].ready===true (実際=' + JSON.stringify(g0Slot) + ')');

  // g1 も ready
  gs.g1.transport.send({ type: 'ready', matchId: matchId });
  pump();

  var rs2 = lobby.readyState();
  check(JSON.stringify(rs2.ready) === JSON.stringify([true, true]), 'RD-3 g1 ready 後 ready=[true,true] (実際=' + JSON.stringify(rs2.ready) + ')');
  check(rs2.allReady === true, 'RD-3 allReady===true');

  try { gs.g0.conn.close(); } catch (e) {}
  try { gs.g1.conn.close(); } catch (e) {}
  pump(); lobby.tick(); pump();
  lobby.destroy(); pump();
});

countGroup('RD-4 無視される ready: 古い matchId / 別の文字列 / beginReadyCheck 前 / 重複', function () {
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 250000 };
  var changeCount = 0;
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: lobbyRandom,
    Peer: FakePeer,
    onChange: function () { changeCount = changeCount + 1; }
  });
  var gs = setupTwoGuestsConfirmed(clk, lobby);

  var matchId = lobby.beginReadyCheck();
  pump();
  // g0 の受信 room 件数をベースにする
  var g0RoomBefore = 0;
  var r = 0;
  while (r < gs.g0.received.length) { if (gs.g0.received[r].type === 'room') { g0RoomBefore = g0RoomBefore + 1; } r = r + 1; }

  // 古い matchId（不一致の任意文字列）
  gs.g0.transport.send({ type: 'ready', matchId: 'old-match-id-xyz' });
  pump();
  var g0RoomAfter = 0;
  r = 0;
  while (r < gs.g0.received.length) { if (gs.g0.received[r].type === 'room') { g0RoomAfter = g0RoomAfter + 1; } r = r + 1; }
  check(g0RoomAfter === g0RoomBefore, 'RD-4 古い matchId で room 再送なし (前=' + g0RoomBefore + ' 後=' + g0RoomAfter + ')');
  var rs = lobby.readyState();
  check(JSON.stringify(rs.ready) === JSON.stringify([false, false]), 'RD-4 古い matchId 後 ready=[false,false]');

  // 別の文字列
  gs.g1.transport.send({ type: 'ready', matchId: 'different-match-id' });
  pump();
  var rs2 = lobby.readyState();
  check(JSON.stringify(rs2.ready) === JSON.stringify([false, false]), 'RD-4 別文字列 後 ready=[false,false]');

  // beginReadyCheck 前（readyMatchId===null）
  (function () {
    LTS.rng.setSource(mulberry32(6));
    var clk2 = { v: 250000 };
    var lobby2 = LTS.netlobby.createHostLobby({
      maxGuests: 3,
      now: function () { return clk2.v; },
      random: lobbyRandom,
      Peer: FakePeer,
      onChange: function () {}
    });
    var gs2 = setupTwoGuestsConfirmed(clk2, lobby2);
    gs2.g0.transport.send({ type: 'ready', matchId: 'some-match-id' });
    pump();
    var rs3 = lobby2.readyState();
    check(JSON.stringify(rs3.ready) === JSON.stringify([false, false]), 'RD-4 beginReadyCheck 前 ready=[false,false]');
    check(rs3.matchId === null, 'RD-4 beginReadyCheck 前 matchId===null');
    try { gs2.g0.conn.close(); } catch (e) {}
    try { gs2.g1.conn.close(); } catch (e) {}
    pump(); lobby2.tick(); pump();
    lobby2.destroy(); pump();
  })();

  // 重複 ready（g0 が同じ matchId で ready を2回送る）→ 2回目は room 再送なし
  gs.g0.transport.send({ type: 'ready', matchId: matchId });
  pump();
  var g0RoomAfterFirst = 0;
  r = 0;
  while (r < gs.g0.received.length) { if (gs.g0.received[r].type === 'room') { g0RoomAfterFirst = g0RoomAfterFirst + 1; } r = r + 1; }
  check(g0RoomAfterFirst === g0RoomAfter + 1, 'RD-4 初回 ready で room 再送 1回 (前=' + g0RoomAfter + ' 後=' + g0RoomAfterFirst + ')');
  var rs4 = lobby.readyState();
  check(JSON.stringify(rs4.ready) === JSON.stringify([true, false]), 'RD-4 初回後 ready=[true,false]（g0 のみ ready）');

  var changeBeforeDup = changeCount;
  gs.g0.transport.send({ type: 'ready', matchId: matchId });
  pump();
  var g0RoomAfter2 = 0;
  r = 0;
  while (r < gs.g0.received.length) { if (gs.g0.received[r].type === 'room') { g0RoomAfter2 = g0RoomAfter2 + 1; } r = r + 1; }
  check(g0RoomAfter2 === g0RoomAfterFirst, 'RD-4 重複 ready で room 再送なし (前=' + g0RoomAfterFirst + ' 後=' + g0RoomAfter2 + ')');
  check(changeCount === changeBeforeDup, 'RD-4 重複 ready で onChange が増えない (前=' + changeBeforeDup + ' 後=' + changeCount + ')');
  var rs5 = lobby.readyState();
  check(JSON.stringify(rs5.ready) === JSON.stringify([true, false]), 'RD-4 重複後も ready=[true,false]（変化なし）');

  try { gs.g0.conn.close(); } catch (e) {}
  try { gs.g1.conn.close(); } catch (e) {}
  pump(); lobby.tick(); pump();
  lobby.destroy(); pump();
});

countGroup('RD-5 cancelReadyCheck: ready 戻し・room 再送・matchId null・以後無視', function () {
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: lobbyRandom,
    Peer: FakePeer,
    onChange: function () {}
  });
  var gs = setupTwoGuestsConfirmed(clk, lobby);

  var matchId = lobby.beginReadyCheck();
  pump();

  gs.g0.transport.send({ type: 'ready', matchId: matchId });
  pump();
  var rs = lobby.readyState();
  check(JSON.stringify(rs.ready) === JSON.stringify([true, false]), 'RD-5 ready 後 [true,false]');

  lobby.cancelReadyCheck();
  var rs2 = lobby.readyState();
  check(rs2.matchId === null, 'RD-5 cancel 後 matchId===null');
  check(JSON.stringify(rs2.ready) === JSON.stringify([false, false]), 'RD-5 cancel 後 ready=[false,false]');

  gs.g0.transport.send({ type: 'ready', matchId: matchId });
  pump();
  var rs3 = lobby.readyState();
  check(JSON.stringify(rs3.ready) === JSON.stringify([false, false]), 'RD-5 cancel 後 ready 無視 [false,false]');
  check(rs3.matchId === null, 'RD-5 cancel 後 matchId まだ null');

  try { gs.g0.conn.close(); } catch (e) {}
  try { gs.g1.conn.close(); } catch (e) {}
  pump(); lobby.tick(); pump();
  lobby.destroy(); pump();
});

countGroup('RD-6 自動取消: unconfirm / 最後のゲストキック / returnToRoom で readyMatchId null', function () {
  // unconfirm
  (function () {
    LTS.rng.setSource(mulberry32(1));
    var clk = { v: 250000 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 3,
      now: function () { return clk.v; },
      random: lobbyRandom,
      Peer: FakePeer,
      onChange: function () {}
    });
    var gs = setupTwoGuestsConfirmed(clk, lobby);
    var matchId = lobby.beginReadyCheck();
    pump();
    check(matchId !== null, 'RD-6a beginReadyCheck 成功');

    lobby.unconfirm();
    var rs = lobby.readyState();
    check(rs.matchId === null, 'RD-6a unconfirm 後 matchId===null');
    check(JSON.stringify(rs.ready) === JSON.stringify([false, false]), 'RD-6a unconfirm 後 ready=[false,false]');

    try { gs.g0.conn.close(); } catch (e) {}
    try { gs.g1.conn.close(); } catch (e) {}
    pump(); lobby.tick(); pump();
    lobby.destroy(); pump();
  })();

  // 確定中の最後のゲストのキック → guests 0 で readyMatchId null
  (function () {
    LTS.rng.setSource(mulberry32(7));
    var clk = { v: 250000 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 1,
      now: function () { return clk.v; },
      random: lobbyRandom,
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    waitRoom(lobby, g0, clk, 200);
    check(lobby.state().guests.length === 1, 'RD-6b guests 1件');
    check(lobby.confirm() === true, 'RD-6b confirm 成功');
    var matchId = lobby.beginReadyCheck();
    pump();
    check(matchId !== null, 'RD-6b beginReadyCheck 成功');

    var kickPid = lobby.state().guests[0].peerId;
    lobby.kickGuest(kickPid);
    var rs = lobby.readyState();
    check(rs.matchId === null, 'RD-6b 最後のゲストキック後 matchId===null');

    try { g0.conn.close(); } catch (e) {}
    pump(); lobby.tick(); pump();
    lobby.destroy(); pump();
  })();

  // returnToRoom
  (function () {
    LTS.rng.setSource(mulberry32(8));
    var clk = { v: 250000 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: lobbyRandom,
      Peer: FakePeer,
      onChange: function () {}
    });
    var gs = setupTwoGuestsConfirmed(clk, lobby);
    var matchId = lobby.beginReadyCheck();
    pump();
    gs.g0.transport.send({ type: 'ready', matchId: matchId });
    pump();
    var rsBefore = lobby.readyState();
    check(rsBefore.matchId !== null, 'RD-6c returnToRoom 前 matchId!==null');

    LTS.rng.setSource(mulberry32(9));
    var sess = lobby.start(makeSettings(4));
    check(sess !== null, 'RD-6c start 成功');
    check(lobby.returnToRoom() === true, 'RD-6c returnToRoom 成功');
    var rsAfter = lobby.readyState();
    check(rsAfter.matchId === null, 'RD-6c returnToRoom 後 matchId===null');

    sess.destroy();
    try { gs.g0.conn.close(); } catch (e) {}
    try { gs.g1.conn.close(); } catch (e) {}
    pump(); lobby.tick(); pump();
    lobby.destroy(); pump();
  })();
});

countGroup('RD-7 再度の beginReadyCheck は新しい matchId で ready リセット', function () {
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: lobbyRandom,
    Peer: FakePeer,
    onChange: function () {}
  });
  var gs = setupTwoGuestsConfirmed(clk, lobby);

  var matchId1 = lobby.beginReadyCheck();
  pump();
  gs.g0.transport.send({ type: 'ready', matchId: matchId1 });
  pump();
  var rs1 = lobby.readyState();
  check(JSON.stringify(rs1.ready) === JSON.stringify([true, false]), 'RD-7 1 回目 ready=[true,false]');

  var matchId2 = lobby.beginReadyCheck();
  pump();
  var rs2 = lobby.readyState();
  check(matchId2 !== null, 'RD-7 2 回目 beginReadyCheck 成功');
  check(JSON.stringify(rs2.ready) === JSON.stringify([false, false]), 'RD-7 2 回目後 ready=[false,false]（リセット済み）');

  gs.g0.transport.send({ type: 'ready', matchId: matchId1 });
  pump();
  var rs3 = lobby.readyState();
  check(JSON.stringify(rs3.ready) === JSON.stringify([false, false]), 'RD-7 古い matchId の ready 無視 [false,false]');

  try { gs.g0.conn.close(); } catch (e) {}
  try { gs.g1.conn.close(); } catch (e) {}
  pump(); lobby.tick(); pump();
  lobby.destroy(); pump();
});

countGroup('RD-8 readyState は毎回新しいオブジェクト / destroy 後も例外なし', function () {
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: lobbyRandom,
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.confirm() === true, 'RD-8 confirm 成功');

  var matchId = lobby.beginReadyCheck();
  pump();

  var rs1 = lobby.readyState();
  var rs2 = lobby.readyState();
  check(rs1 !== rs2, 'RD-8 readyState は毎回新しいオブジェクト');
  check(JSON.stringify(rs1.ready) === JSON.stringify(rs2.ready), 'RD-8 中身は同じ');

  rs1.ready[0] = true;
  var rs3 = lobby.readyState();
  check(rs3.ready[0] !== true, 'RD-8 rs1 の書き換えが内部に影響しない (ready[0]=' + rs3.ready[0] + ')');

  lobby.destroy();
  var threw = false;
  try {
    var rs4 = lobby.readyState();
  } catch (e) {
    threw = true;
  }
  check(threw === false, 'RD-8 destroy 後も readyState で例外を出さない');

  try { g0.conn.close(); } catch (e) {}
  pump();
});

countGroup('RS2-1 全員 ready で準備確認つき開始', function () {
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: lobbyRandom,
    Peer: FakePeer,
    pendingMode: true,
    onChange: function () {}
  });
  pump(); pump();
  var gs = setupTwoGuestsConfirmed(clk, lobby);

  var ok = lobby.requestReadyStart(makeSettings(4));
  check(ok === true, 'RS2-1 requestReadyStart 成功 (実際=' + ok + ')');
  check(lobby.state().status === 'starting', 'RS2-1 status=starting (実際=' + lobby.state().status + ')');
  check(lobby.readyStartRemaining() === 30, 'RS2-1 開始直後 残り秒=30 (実際=' + lobby.readyStartRemaining() + ')');

  pump();
  check(readyCheckCountOf(gs.g0) === 1, 'RS2-1 g0 readyCheck 1通 (実際=' + readyCheckCountOf(gs.g0) + ')');
  check(readyCheckCountOf(gs.g1) === 1, 'RS2-1 g1 readyCheck 1通 (実際=' + readyCheckCountOf(gs.g1) + ')');
  var matchId = lobby.readyState().matchId;
  check(typeof matchId === 'string' && matchId.length === 16, 'RS2-1 readyState().matchId 16文字 (実際=' + String(matchId) + ')');
  var rc0 = lastReadyCheckOf(gs.g0);
  check(rc0 !== null && rc0.type === 'readyCheck' && rc0.matchId === matchId, 'RS2-1 g0 readyCheck.matchId 一致 (実際=' + JSON.stringify(rc0) + ')');

  gs.g0.transport.send({ type: 'ready', matchId: matchId });
  gs.g1.transport.send({ type: 'ready', matchId: matchId });
  pump();

  lobby.tick();
  check(lobby.state().status === 'playing', 'RS2-1 tick 後 status=playing (実際=' + lobby.state().status + ')');
  var sess = lobby.takeSession();
  check(sess !== null, 'RS2-1 takeSession() 非 null');
  if (sess !== null) {
    check(sess.state.players[1].kicked !== true, 'RS2-1 g0(players[1]) kicked!==true');
    check(sess.state.players[2].kicked !== true, 'RS2-1 g1(players[2]) kicked!==true');
  }
  check(lobby.readyStartRemaining() === null, 'RS2-1 開始後 readyStartRemaining()===null (実際=' + lobby.readyStartRemaining() + ')');

  try { gs.g0.conn.close(); } catch (e) {}
  try { gs.g1.conn.close(); } catch (e) {}
  pump(); lobby.tick(); pump();
  if (sess !== null) { sess.destroy(); }
  lobby.destroy(); pump();
});

countGroup('RS2-2 タイムアウトで一部キック', function () {
  LTS.rng.setSource(mulberry32(2));
  var clk = { v: 250000 };
  var onKickCalls = [];
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: lobbyRandom,
    Peer: FakePeer,
    pendingMode: true,
    onKick: function (peerId, ids) { onKickCalls.push({ peerId: peerId, ids: ids.slice() }); },
    onChange: function () {}
  });
  pump(); pump();
  var gs = setupTwoGuestsConfirmed(clk, lobby);
  var g1pid = lobby.state().guests[1].peerId;

  check(lobby.requestReadyStart(makeSettings(4)) === true, 'RS2-2 requestReadyStart 成功');
  check(lobby.state().status === 'starting', 'RS2-2 status=starting');

  gs.g0.transport.send({ type: 'ready', matchId: lobby.readyState().matchId });
  pump();

  clk.v = clk.v + 30000;
  lobby.tick();

  check(lobby.state().status === 'playing', 'RS2-2 期限到達後 status=playing (実際=' + lobby.state().status + ')');
  var sess = lobby.takeSession();
  check(sess !== null, 'RS2-2 takeSession() 非 null');
  if (sess !== null) {
    check(sess.state.players[2].kicked === true, 'RS2-2 g1(players[2]) kicked===true');
    check(sess.state.players[1].kicked !== true, 'RS2-2 g0(players[1]) kicked!==true');
  }
  check(lobby.state().guests.length === 2, 'RS2-2 試合後も guests 2件 (実際=' + lobby.state().guests.length + ')');
  check(onKickCalls.length === 1, 'RS2-2 onKick 1回 (実際=' + onKickCalls.length + ')');
  check(onKickCalls.length === 1 && onKickCalls[0].peerId === g1pid && JSON.stringify(onKickCalls[0].ids) === JSON.stringify([2]),
    'RS2-2 onKick(peerId=' + g1pid + ', ids=[2]) (実際=' + JSON.stringify(onKickCalls.length > 0 ? onKickCalls[0] : null) + ')');

  check(lobby.returnToRoom() === true, 'RS2-2 returnToRoom 成功');
  check(lobby.state().status === 'open', 'RS2-2 returnToRoom 後 status=open');
  check(lobby.state().guests.length === 2, 'RS2-2 returnToRoom 後も guests 2件');

  try { gs.g0.conn.close(); } catch (e) {}
  try { gs.g1.conn.close(); } catch (e) {}
  pump(); lobby.tick(); pump();
  if (sess !== null) { sess.destroy(); }
  lobby.destroy(); pump();
});

countGroup('RS2-3 全員タイムアウト', function () {
  LTS.rng.setSource(mulberry32(3));
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: lobbyRandom,
    Peer: FakePeer,
    pendingMode: true,
    onChange: function () {}
  });
  pump(); pump();
  var gs = setupTwoGuestsConfirmed(clk, lobby);

  check(lobby.requestReadyStart(makeSettings(4)) === true, 'RS2-3 requestReadyStart 成功');
  clk.v = clk.v + 30000;
  lobby.tick();

  check(lobby.state().status === 'open', 'RS2-3 全員未 ready タイムアウト後 status=open (実際=' + lobby.state().status + ')');
  check(lobby.roomState().confirmed === true, 'RS2-3 confirmed 維持');
  check(lobby.state().error === 'ready-timeout', 'RS2-3 error=ready-timeout (実際=' + String(lobby.state().error) + ')');
  var rs = lobby.readyState();
  check(rs.matchId === null, 'RS2-3 readyState().matchId===null');
  check(JSON.stringify(rs.ready) === JSON.stringify([false, false]), 'RS2-3 readyState().ready=[false,false] (実際=' + JSON.stringify(rs.ready) + ')');
  check(rs.allReady === false, 'RS2-3 allReady===false');
  check(lobby.takeSession() === null, 'RS2-3 takeSession()===null');

  check(lobby.requestReadyStart(makeSettings(4)) === true, 'RS2-3 再度 requestReadyStart 成功');
  check(lobby.state().status === 'starting', 'RS2-3 再度後 status=starting');
  check(lobby.readyStartRemaining() === 30, 'RS2-3 再度後 残り秒=30 (実際=' + lobby.readyStartRemaining() + ')');

  try { gs.g0.conn.close(); } catch (e) {}
  try { gs.g1.conn.close(); } catch (e) {}
  pump(); lobby.tick(); pump();
  lobby.destroy(); pump();
});

countGroup('RS2-4 期限直前', function () {
  LTS.rng.setSource(mulberry32(4));
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: lobbyRandom,
    Peer: FakePeer,
    pendingMode: true,
    onChange: function () {}
  });
  pump(); pump();
  var gs = setupTwoGuestsConfirmed(clk, lobby);

  check(lobby.requestReadyStart(makeSettings(4)) === true, 'RS2-4 requestReadyStart 成功');
  check(lobby.readyStartRemaining() === 30, 'RS2-4 開始直後 残り秒=30 (実際=' + lobby.readyStartRemaining() + ')');

  gs.g0.transport.send({ type: 'ready', matchId: lobby.readyState().matchId });
  pump();

  clk.v = clk.v + 10000;
  lobby.tick();
  check(lobby.readyStartRemaining() === 20, 'RS2-4 10秒後 残り秒=20 (実際=' + lobby.readyStartRemaining() + ')');
  check(lobby.state().status === 'starting', 'RS2-4 10秒後 status=starting (実際=' + lobby.state().status + ')');

  clk.v = clk.v + 19999;
  lobby.tick();
  check(lobby.readyStartRemaining() === 1, 'RS2-4 期限1ms前 残り秒=1 (実際=' + lobby.readyStartRemaining() + ')');
  check(lobby.state().status === 'starting', 'RS2-4 期限1ms前 status=starting (実際=' + lobby.state().status + ')');

  clk.v = clk.v + 1;
  lobby.tick();
  check(lobby.state().status === 'playing', 'RS2-4 期限到達後 status=playing (g1 キック開始) (実際=' + lobby.state().status + ')');
  var sess = lobby.takeSession();
  check(sess !== null, 'RS2-4 takeSession() 非 null');
  if (sess !== null) {
    check(sess.state.players[2].kicked === true, 'RS2-4 g1(players[2]) kicked===true');
  }

  try { gs.g0.conn.close(); } catch (e) {}
  try { gs.g1.conn.close(); } catch (e) {}
  pump(); lobby.tick(); pump();
  if (sess !== null) { sess.destroy(); }
  lobby.destroy(); pump();
});

countGroup('RS2-5 準備中にゲストが全員切断', function () {
  LTS.rng.setSource(mulberry32(5));
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: lobbyRandom,
    Peer: FakePeer,
    pendingMode: true,
    onChange: function () {}
  });
  pump(); pump();
  var gs = setupTwoGuestsConfirmed(clk, lobby);

  check(lobby.requestReadyStart(makeSettings(4)) === true, 'RS2-5 requestReadyStart 成功');
  check(lobby.state().status === 'starting', 'RS2-5 status=starting');

  gs.g0.conn.close();
  gs.g1.conn.close();
  pump();
  lobby.tick();
  pump();

  check(lobby.state().status === 'open', 'RS2-5 両切断後 tick status=open (実際=' + lobby.state().status + ')');
  check(lobby.state().error === 'no-guests', 'RS2-5 error=no-guests (実際=' + String(lobby.state().error) + ')');
  check(lobby.roomState().confirmed === false, 'RS2-5 confirmed 自動解除');

  pump(); lobby.tick(); pump();
  lobby.destroy(); pump();
});

countGroup('RS2-6 失敗条件', function () {
  (function () {
    LTS.rng.setSource(mulberry32(6));
    var clk = { v: 250000 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 3,
      now: function () { return clk.v; },
      random: lobbyRandom,
      Peer: FakePeer,
      pendingMode: true,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    waitRoom(lobby, g0, clk, 200);
    check(lobby.state().guests.length === 1, 'RS2-6a guests 1件');

    var ok = lobby.requestReadyStart(makeSettings(4));
    check(ok === false, 'RS2-6a 未確定 false');
    check(lobby.state().error === null, 'RS2-6a 未確定 error 変更なし (実際=' + String(lobby.state().error) + ')');
    check(readyCheckCountOf(g0) === 0, 'RS2-6a readyCheck 未送信');

    try { g0.conn.close(); } catch (e) {}
    pump(); lobby.tick(); pump();
    lobby.destroy(); pump();
  })();

  (function () {
    LTS.rng.setSource(mulberry32(7));
    var clk = { v: 250000 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 3,
      now: function () { return clk.v; },
      random: lobbyRandom,
      Peer: FakePeer,
      pendingMode: true,
      onChange: function () {}
    });
    pump(); pump();

    var ok = lobby.requestReadyStart(makeSettings(4));
    check(ok === false, 'RS2-6b ゲスト0人 false');
    check(lobby.state().error === 'no-guests', 'RS2-6b error=no-guests (実際=' + String(lobby.state().error) + ')');

    lobby.destroy(); pump();
  })();

  (function () {
    LTS.rng.setSource(mulberry32(8));
    var clk = { v: 250000 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 3,
      now: function () { return clk.v; },
      random: lobbyRandom,
      Peer: FakePeer,
      pendingMode: true,
      onChange: function () {}
    });
    pump(); pump();
    var gs = setupTwoGuestsConfirmed(clk, lobby);

    var ok = lobby.requestReadyStart(makeSettings(2));
    check(ok === false, 'RS2-6c count不足 false');
    check(lobby.state().error === 'too-many-guests', 'RS2-6c error=too-many-guests (実際=' + String(lobby.state().error) + ')');
    check(readyCheckCountOf(gs.g0) === 0, 'RS2-6c readyCheck 未送信');

    try { gs.g0.conn.close(); } catch (e) {}
    try { gs.g1.conn.close(); } catch (e) {}
    pump(); lobby.tick(); pump();
    lobby.destroy(); pump();
  })();

  (function () {
    LTS.rng.setSource(mulberry32(9));
    var clk = { v: 250000 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      pendingMode: true,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    waitRoom(lobby, g0, clk, 200);
    check(lobby.confirm() === true, 'RS2-6d confirm 成功');

    LTS.rng.setSource(mulberry32(10));
    var startSess = lobby.start(makeSettings(3));
    check(startSess !== null, 'RS2-6d start 成功');
    check(lobby.state().status === 'playing', 'RS2-6d status=playing');

    var ok = lobby.requestReadyStart(makeSettings(4));
    check(ok === false, 'RS2-6d playing中 false');
    check(lobby.state().error === 'not-open', 'RS2-6d error=not-open (実際=' + String(lobby.state().error) + ')');

    try { g0.conn.close(); } catch (e) {}
    pump(); lobby.tick(); pump();
    startSess.destroy();
    lobby.destroy(); pump();
  })();

  (function () {
    LTS.rng.setSource(mulberry32(11));
    var clk = { v: 250000 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 3,
      now: function () { return clk.v; },
      random: lobbyRandom,
      Peer: FakePeer,
      pendingMode: true,
      onChange: function () {}
    });
    pump(); pump();
    var gs = setupTwoGuestsConfirmed(clk, lobby);

    check(lobby.requestReadyStart(makeSettings(4)) === true, 'RS2-6e 1回目 成功');
    check(lobby.state().status === 'starting', 'RS2-6e status=starting');

    var ok2 = lobby.requestReadyStart(makeSettings(4));
    check(ok2 === false, 'RS2-6e 二重呼び出し false');
    check(lobby.state().error === null, 'RS2-6e 二重呼び出し error 変更なし (実際=' + String(lobby.state().error) + ')');
    check(lobby.state().status === 'starting', 'RS2-6e status は starting のまま');
    check(lobby.readyStartRemaining() === 30, 'RS2-6e 準備確認が続く (残り秒=' + lobby.readyStartRemaining() + ')');

    try { gs.g0.conn.close(); } catch (e) {}
    try { gs.g1.conn.close(); } catch (e) {}
    pump(); lobby.tick(); pump();
    lobby.destroy(); pump();
  })();

  (function () {
    LTS.rng.setSource(mulberry32(12));
    var clk = { v: 250000 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 3,
      now: function () { return clk.v; },
      random: lobbyRandom,
      Peer: FakePeer,
      pendingMode: true,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    waitRoom(lobby, g0, clk, 200);
    lobby.destroy();

    var ok = lobby.requestReadyStart(makeSettings(4));
    check(ok === false, 'RS2-6f destroy後 false');
    check(lobby.state().error === 'closed', 'RS2-6f error=closed (実際=' + String(lobby.state().error) + ')');

    try { g0.conn.close(); } catch (e) {}
    pump();
  })();
});

countGroup('RS2-7 starting 中の unconfirm は何もしない', function () {
  LTS.rng.setSource(mulberry32(13));
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: lobbyRandom,
    Peer: FakePeer,
    pendingMode: true,
    onChange: function () {}
  });
  pump(); pump();
  var gs = setupTwoGuestsConfirmed(clk, lobby);

  check(lobby.requestReadyStart(makeSettings(4)) === true, 'RS2-7 requestReadyStart 成功');
  check(lobby.state().status === 'starting', 'RS2-7 status=starting');

  lobby.unconfirm();
  check(lobby.roomState().confirmed === true, 'RS2-7 confirmed は true のまま');
  check(lobby.state().status === 'starting', 'RS2-7 status は starting のまま');
  check(lobby.readyStartRemaining() === 30, 'RS2-7 準備確認が続く (残り秒=' + lobby.readyStartRemaining() + ')');

  try { gs.g0.conn.close(); } catch (e) {}
  try { gs.g1.conn.close(); } catch (e) {}
  pump(); lobby.tick(); pump();
  lobby.destroy(); pump();
});

countGroup('RS2-8 starting 中の新規接続は保留される', function () {
  LTS.rng.setSource(mulberry32(14));
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: lobbyRandom,
    Peer: FakePeer,
    pendingMode: true,
    onChange: function () {}
  });
  pump(); pump();
  var gs = setupTwoGuestsConfirmed(clk, lobby);

  check(lobby.requestReadyStart(makeSettings(4)) === true, 'RS2-8 requestReadyStart 成功');
  check(lobby.state().status === 'starting', 'RS2-8 status=starting');

  var g2 = rawGuest(lobby.state().roomId, clk, 'g2');
  var waited = 0;
  while (waited < 200 && lobby.pendingList().length === 0) {
    pump(); lobby.tick(); pump(); clk.v = clk.v + 33; waited = waited + 1;
  }
  check(lobby.pendingList().length === 1, 'RS2-8 g2 保留 (pendingList=' + lobby.pendingList().length + ')');
  check(lobby.state().guests.length === 2, 'RS2-8 guests は 2 件のまま (実際=' + lobby.state().guests.length + ')');

  gs.g0.transport.send({ type: 'ready', matchId: lobby.readyState().matchId });
  pump();
  clk.v = clk.v + 30000;
  lobby.tick();

  check(lobby.state().status === 'playing', 'RS2-8 期限到達後 status=playing (実際=' + lobby.state().status + ')');
  check(lobby.state().guests.length === 2, 'RS2-8 試合後も guests 数不変 (実際=' + lobby.state().guests.length + ')');
  check(lobby.pendingList().length === 1, 'RS2-8 保留ゲストが pendingList に残る (実際=' + lobby.pendingList().length + ')');

  var sess = lobby.takeSession();
  check(sess !== null, 'RS2-8 takeSession() 非 null');
  if (sess !== null) {
    check(sess.state.players[2].kicked === true, 'RS2-8 g1(players[2]) kicked===true');
  }

  try { gs.g0.conn.close(); } catch (e) {}
  try { gs.g1.conn.close(); } catch (e) {}
  try { g2.conn.close(); } catch (e) {}
  pump(); lobby.tick(); pump();
  if (sess !== null) { sess.destroy(); }
  lobby.destroy(); pump();
});

countGroup('RS2-9 既存の requestStart は従来どおり', function () {
  LTS.rng.setSource(mulberry32(15));
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: lobbyRandom,
    Peer: FakePeer,
    pendingMode: true,
    onChange: function () {}
  });
  pump(); pump();
  var gs = setupTwoGuestsConfirmed(clk, lobby);

  check(lobby.requestStart(makeSettings(4)) === true, 'RS2-9 requestStart 成功');
  check(lobby.state().status === 'starting', 'RS2-9 status=starting (実際=' + lobby.state().status + ')');
  check(lobby.startCountdown() === 5, 'RS2-9 startCountdown()===5 (実際=' + lobby.startCountdown() + ')');
  check(lobby.readyStartRemaining() === null, 'RS2-9 readyStartRemaining()===null (実際=' + lobby.readyStartRemaining() + ')');

  clk.v = clk.v + 5000;
  lobby.tick();
  check(lobby.state().status === 'playing', 'RS2-9 予告後 status=playing (実際=' + lobby.state().status + ')');
  var sess = lobby.takeSession();
  check(sess !== null, 'RS2-9 takeSession() 非 null');

  try { gs.g0.conn.close(); } catch (e) {}
  try { gs.g1.conn.close(); } catch (e) {}
  pump(); lobby.tick(); pump();
  if (sess !== null) { sess.destroy(); }
  lobby.destroy(); pump();
});

function welcomePendingCount(results) {
  var n = 0;
  var r = 0;
  while (r < results.length) {
    if (results[r].type === 'welcome' && results[r].pending === true) { n = n + 1; }
    r = r + 1;
  }
  return n;
}

// ============================================================
// LV-1..LV-8 部屋の生存確認(段階6-6：netlobby.ts の checkRoomLiveness)
// ============================================================

countGroup('LV-1 応答するゲストは heartbeat を長時間続けてもキックされない', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'LV-1 status=open (実際=' + lobby.state().status + ')');
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var steps = waitRoom(lobby, g0, clk, 200);
  check(g0.conn !== null, 'LV-1 g0 接続完了');
  check(lobby.state().guests.length === 1, 'LV-1 guests 1件');

  var i = 0;
  while (i < 60) {
    clk.v = clk.v + 1000;
    lobby.heartbeat();
    pump();
    var k = findKeepAlive(g0.received, i + 1);
    check(k !== null, 'LV-1 keepAlive seq=' + (i + 1) + ' 受信 (i=' + i + ')');
    if (k !== null) {
      sendAck(g0, k.seq);
    }
    lobby.tick();
    pump();
    check(lobby.state().guests.length === 1, 'LV-1 g0 キックされず維持 (i=' + i + ')');
    i = i + 1;
  }
  check(lobby.state().guests.length === 1, 'LV-1 60秒後も guests 1件のまま');
  lobby.destroy(); pump();
});

countGroup('LV-2b 4999ms 未満ではキックされず、5000ms 経過後の tick で接続が閉じられ guests から消える', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  pump(); pump(); lobby.tick(); pump();
  check(lobby.state().guests.length === 2, 'LV-2b guests 2件');

  // g0 は応答して roomSeen を更新し続け、g1 は応答しない。keepAlive は両方に送られる（keepAliveSent 対象となる）
  clk.v = clk.v + 1000;
  lobby.heartbeat(); pump();
  var k0 = findKeepAlive(g0.received, 1);
  if (k0 !== null) { sendAck(g0, k0.seq); }

  // 4999ms 後（clk=254999）：まだキックされない
  clk.v = clk.v + 3999;
  lobby.tick(); pump();
  check(lobby.state().guests.length === 2, 'LV-2b 4999ms では g1 も維持 (実際=' + lobby.state().guests.length + ')');

  // ちょうど 5000ms 後（clk=255000）：g1 がキックされ、g0 は残る
  clk.v = clk.v + 1;
  lobby.heartbeat(); pump();
  k0 = findKeepAlive(g0.received, 2);
  if (k0 !== null) { sendAck(g0, k0.seq); }
  lobby.tick(); pump();
  check(lobby.state().guests.length === 1, 'LV-2b 5000ms 後 guests 1件 (実際=' + lobby.state().guests.length + ')');
  var names = lobby.state().guests.map(function (g) { return g.name; });
  check(names.indexOf('g0') >= 0 && names.indexOf('g1') === -1, 'LV-2b g0 残り g1 消滅 (names=' + JSON.stringify(names) + ')');
  lobby.destroy(); pump();
});

countGroup('LV-3 確定中(confirmed)でもキックされ、最後の1人なら confirmed が自動で false になる', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  pump(); pump(); lobby.tick(); pump();
  check(lobby.state().guests.length === 1, 'LV-3 g0 受理済み');
  check(lobby.confirm() === true, 'LV-3 confirm 成功');
  check(lobby.roomState().confirmed === true, 'LV-3 confirmed===true');

  // keepAlive を送信して g0 を生存確認対象にする（ack は返さない）
  lobby.heartbeat(); pump();

  clk.v = clk.v + 5000;
  lobby.tick(); pump();
  check(lobby.state().guests.length === 0, 'LV-3 confirmed 中でもキックされ guests 0 (実際=' + lobby.state().guests.length + ')');
  check(lobby.roomState().confirmed === false, 'LV-3 最後の1人なので confirmed===false');
  lobby.destroy(); pump();
});

countGroup('LV-4 starting 中に応答しないゲストは 5 秒でキックされ、残りが ready なら開始できる', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  pump(); pump(); lobby.tick(); pump();
  check(lobby.state().guests.length === 2, 'LV-4 guests 2件');
  check(lobby.confirm() === true, 'LV-4 confirm 成功');
  check(lobby.requestReadyStart(makeSettings(3)) === true, 'LV-4 requestReadyStart 成功');
  check(lobby.state().status === 'starting', 'LV-4 status=starting');

  var readyMatchId = lobby.readyState().matchId;
  check(readyMatchId !== null, 'LV-4 readyMatchId 非 null');

  clk.v = clk.v + 1000;
  lobby.heartbeat(); pump();
  var k0 = findKeepAlive(g0.received, 1);
  if (k0 !== null) { sendAck(g0, k0.seq); }
  g0.transport.send({ type: 'ready', matchId: readyMatchId });
  pump();
  lobby.tick(); pump();

  clk.v = clk.v + 4000;
  lobby.tick(); pump();
  check(lobby.state().guests.length === 1, 'LV-4 starting 中でも g1 キック (実際=' + lobby.state().guests.length + ')');

  check(lobby.state().status === 'playing', 'LV-4 全員 ready で status=playing (実際=' + lobby.state().status + ')');
  var sess = lobby.takeSession();
  check(sess !== null, 'LV-4 takeSession() 非 null');
  if (sess !== null) { sess.destroy(); }
  lobby.destroy(); pump();
});

countGroup('LV-5 pendingMode:true 保留ゲストへの生存確認', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    pendingMode: true,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'LV-5 status=open');

  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  pump(); pump(); lobby.tick(); pump();
  check(lobby.state().guests.length === 1, 'LV-5 g0 受理済み');
  check(lobby.confirm() === true, 'LV-5 confirm 成功');

  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  var g2 = rawGuest(lobby.state().roomId, clk, 'g2');
  pump(); pump(); lobby.tick(); pump();
  check(lobby.state().guests.length === 1, 'LV-5 g0 のみ guests (g1,g2 は保留)');
  check(lobby.pendingList().length === 2, 'LV-5 pendingList 2件 (実際=' + lobby.pendingList().length + '件)');

  lobby.heartbeat(); pump();
  var g1recv = g1.received.filter(function (m) { return m.type === 'keepAlive'; });
  var g2recv = g2.received.filter(function (m) { return m.type === 'keepAlive'; });
  check(g1recv.length === 1, 'LV-5 保留 g1 に keepAlive 1通 (実際=' + g1recv.length + '件)');
  check(g1recv.length > 0 && g1recv[0].rtt === undefined, 'LV-5 保留 keepAlive rtt  undefined');
  check(g2recv.length === 1, 'LV-5 保留 g2 に keepAlive 1通 (実際=' + g2recv.length + '件)');
  check(g2recv.length > 0 && g2recv[0].rtt === undefined, 'LV-5 保留 keepAlive g2 rtt  undefined');

  // 4000ms 後：g1・g2 とも保留のまま残る（g0・g2 はここで ack して roomSeen を更新、g1 は ack しない）
  clk.v = clk.v + 4000;
  lobby.heartbeat(); pump();
  var k0b = findKeepAlive(g0.received, 2);
  var k2 = findKeepAlive(g2.received, 2);
  if (k0b !== null) { sendAck(g0, k0b.seq); }
  if (k2 !== null) { sendAck(g2, k2.seq); }
  lobby.tick(); pump();
  check(lobby.pendingList().length === 2, 'LV-5 4000ms 後 pendingList 2件 (実際=' + lobby.pendingList().length + '件)');

  // 5000ms 後：g1 はキックされ、g0・g2 は最近 ack 済みなので残る
  // （join.tick() は checkRoomLiveness より前に回るため、pendingList からの除外は次のティックで反映される）
  clk.v = clk.v + 1000;
  lobby.tick(); pump();
  lobby.tick(); pump();
  check(lobby.pendingList().length === 1, 'LV-5 g1 キック後 pendingList 1件 (実際=' + lobby.pendingList().length + '件)');
  var pendAfter = lobby.pendingList().map(function (p) { return p.name; });
  check(pendAfter.indexOf('g2') >= 0 && pendAfter.indexOf('g1') === -1, 'LV-5 g2 残り g1 消滅 (pending=' + JSON.stringify(pendAfter) + ')');
  lobby.destroy(); pump();
});

countGroup('LV-6 playing 中は部屋の判定をしない。returnToRoom 後は猶予が再開', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  pump(); pump(); lobby.tick(); pump();
  check(lobby.state().guests.length === 2, 'LV-6 guests 2件');
  check(lobby.confirm() === true, 'LV-6 confirm 成功');

  // heartbeat を1回以上走らせ、両ゲストが ack を返す → keepAliveSent を立てておく
  clk.v = clk.v + 1000;
  lobby.heartbeat(); pump();
  var k0 = findKeepAlive(g0.received, 1);
  var k1 = findKeepAlive(g1.received, 1);
  if (k0 !== null) { sendAck(g0, k0.seq); }
  if (k1 !== null) { sendAck(g1, k1.seq); }
  lobby.tick(); pump();

  check(lobby.start(makeSettings(4)) !== null, 'LV-6 start 成功');
  check(lobby.state().status === 'playing', 'LV-6 status=playing');

  // playing 中は応答しない（60秒以上）。lobby.tick だけでキックされないこと（playing 中は部屋の判定をしない）。
  var s = 0;
  while (s < 60) {
    clk.v = clk.v + 1000;
    lobby.tick(); pump();
    s = s + 1;
  }
  check(lobby.state().status === 'playing', 'LV-6 60秒後も playing');
  check(lobby.state().guests.length === 2, 'LV-6 playing 中も guests 2件 (実際=' + lobby.state().guests.length + ')');

  check(lobby.returnToRoom() === true, 'LV-6 returnToRoom 成功');
  check(lobby.state().status === 'open', 'LV-6 returnToRoom 後 status=open');

  // returnToRoom の直後、時計を ROOM_KICK_SEC*1000-1 ms 進めて tick してもキックされない（猶予が再開した証拠）。
  clk.v = clk.v + (C.ROOM_KICK_SEC * 1000 - 1);
  lobby.tick(); pump();
  check(lobby.state().guests.length === 2, 'LV-6 returnToRoom 後ROOM_KICK_SEC-1ms でもキックされない (実際=' + lobby.state().guests.length + ')');

  // g0 は keepAlive に ack し、g1 は応答しない。
  clk.v = clk.v + 1000;
  lobby.heartbeat(); pump();
  var k0b = findKeepAlive(g0.received, 2);
  if (k0b !== null) { sendAck(g0, k0b.seq); }
  // g1 は ack しない（roomSeen は returnToRoom 時点でのまま）

  // さらに 1ms 進めて tick すると応答しないゲスト（g1）はキックされる。
  clk.v = clk.v + 1;
  lobby.tick(); pump();
  check(lobby.state().guests.length === 1, 'LV-6 ROOM_KICK_SEC経過後 guests 1件 (実際=' + lobby.state().guests.length + ')');
  var names = lobby.state().guests.map(function (g) { return g.name; });
  check(names.indexOf('g0') >= 0 && names.indexOf('g1') === -1, 'LV-6 g0 残り g1 消滅 (names=' + JSON.stringify(names) + ')');

  lobby.destroy(); pump();
});

countGroup('LV-7 pendingMode:false 受理済みゲストは 5 秒でキックされる', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    pendingMode: false,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
  pump(); pump(); lobby.tick(); pump();
  check(lobby.state().guests.length === 2, 'LV-7 guests 2件');

  clk.v = clk.v + 1000;
  lobby.heartbeat(); pump();
  var k0 = findKeepAlive(g0.received, 1);
  if (k0 !== null) { sendAck(g0, k0.seq); }
  // 4000ms 後（clk=254000）：両方維持
  clk.v = clk.v + 3000;
  lobby.tick(); pump();
  check(lobby.state().guests.length === 2, 'LV-7 4000ms では両方維持');

  // 5000ms 後（clk=255000）：g1 のみキック
  clk.v = clk.v + 1000;
  lobby.heartbeat(); pump();
  k0 = findKeepAlive(g0.received, 2);
  if (k0 !== null) { sendAck(g0, k0.seq); }
  lobby.tick(); pump();
  check(lobby.state().guests.length === 1, 'LV-7 5000ms 後 guests 1件 (実際=' + lobby.state().guests.length + ')');
  var names = lobby.state().guests.map(function (g) { return g.name; });
  check(names.indexOf('g0') >= 0 && names.indexOf('g1') === -1, 'LV-7 g0 残り g1 消滅');
  lobby.destroy(); pump();
});

countGroup('LV-8 kickGuest 済みゲストは二重処理されず、destroy 後も tick で例外なし', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  pump(); pump(); lobby.tick(); pump();
  check(lobby.state().guests.length === 1, 'LV-8 g0 受理済み');

  var g0peer = lobby.state().guests[0].peerId;
  check(lobby.kickGuest(g0peer) === true, 'LV-8 kickGuest 成功');
  lobby.tick(); pump();
  check(lobby.state().guests.length === 0, 'LV-8 kickGuest 後 guests 0');
  var threw = false;
  try { lobby.tick(); pump(); } catch (e) { threw = true; }
  check(threw === false, 'LV-8 kickGuest 後 tick で例外なし');

  lobby.destroy();
  threw = false;
  try { lobby.tick(); pump(); } catch (e) { threw = true; }
  check(threw === false, 'LV-8 destroy 後 tick で例外なし');
});

// ============================================================
// 段階6-10d: ホスト側ゲスト別 ping(pings())の公開
// ============================================================

// PG-1 ゲスト0人: pings() が []。
countGroup('PG-1 ゲスト0人: pings() は []', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'PG-1 status=open (実際=' + lobby.state().status + ')');
  var p = lobby.pings();
  check(Array.isArray(p) && p.length === 0, 'PG-1 ゲスト0人で pings()=[] (実際=' + JSON.stringify(p) + ')');
  lobby.destroy();
});

// PG-2 未測定: ゲスト参加直後(ack 前)は [null]。
countGroup('PG-2 未測定: ゲスト参加直後(ack 前)は [null]', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g = rttConnectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g], clk, 200);
  check(g.results.length === 1 && g.results[0].ok === true, 'PG-2 join 成功 (steps=' + steps + ')');
  check(lobby.state().guests.length === 1, 'PG-2 guests 1件 (実際=' + lobby.state().guests.length + ')');
  var p = lobby.pings();
  check(p.length === 1 && p[0] === null, 'PG-2 ack 前は [null] (実際=' + JSON.stringify(p) + ')');
  g.session.destroy();
  lobby.destroy();
});

// PG-3 測定あり: keepAlive と keepAliveAck を往復させ(偽時計を進める)、pings()[0] が数値(Math.round 済みの整数)。
countGroup('PG-3 測定あり: keepAlive/Ack 往復後 pings()[0] は数値', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g = rttConnectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g], clk, 200);
  check(g.results.length === 1 && g.results[0].ok === true, 'PG-3 join 成功');
  var received = [];
  g.transport.onMessage(function (msg) { received.push(msg); });
  // 最初の keepAlive: rtt 無し
  lobbyHeartbeat(lobby);
  var k1 = findKeepAlive(received, 1);
  check(k1 !== null && k1.rtt === undefined, 'PG-3 初回 rtt は undefined');
  // ack を返す (40 ms 後)
  clk.v = clk.v + 40;
  sendAck(g, 1);
  // 次の keepAlive (1000 ms 後): rtt=40 が載り pings()[0]===40
  clk.v = clk.v + 1000;
  lobbyHeartbeat(lobby);
  var k2 = findKeepAlive(received, 2);
  check(k2 !== null && k2.rtt === 40, 'PG-3 2回目 rtt===40 (実際=' + JSON.stringify(k2) + ')');
  var p = lobby.pings();
  check(p.length === 1 && typeof p[0] === 'number' && isFinite(p[0]) && Math.floor(p[0]) === p[0] && p[0] === 40, 'PG-3 pings()[0]===40 (整数) (実際=' + JSON.stringify(p) + ')');
  g.session.destroy();
  lobby.destroy();
});

// PG-4 古い値: 最後の ack から LOBBY_PING_STALE_SEC 超過で null に戻る。
countGroup('PG-4 古い値: lastAck から STALE 超過で null に戻る', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g = rttConnectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g], clk, 200);
  check(g.results.length === 1 && g.results[0].ok === true, 'PG-4 join 成功');
  var received = [];
  g.transport.onMessage(function (msg) { received.push(msg); });
  lobbyHeartbeat(lobby);
  clk.v = clk.v + 40;
  sendAck(g, 1);  // lastAckAt
  clk.v = clk.v + 1000;
  lobbyHeartbeat(lobby);  // rtt=40 が載る
  // STALE(3000 ms) を超過 (lastAck から 4001 ms 後)
  clk.v = clk.v + 3001;
  lobbyHeartbeat(lobby);
  var k3 = findKeepAlive(received, 3);
  check(k3 !== null && k3.rtt === undefined, 'PG-4 STALE 超過後 rtt は undefined (実際=' + JSON.stringify(k3) + ')');
  var p = lobby.pings();
  check(p.length === 1 && p[0] === null, 'PG-4 STALE 超過後 pings()[0]===null (実際=' + JSON.stringify(p) + ')');
  g.session.destroy();
  lobby.destroy();
});

// PG-5 ゲスト順: 2 ゲストで guests と同じ並び(片方だけ ack させ [数値, null])。
countGroup('PG-5 ゲスト順: guests と同じ並び(片方 ack で [数値, null])', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rttConnectGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rttConnectGuest(lobby.state().roomId, clk, 'g1');
  var steps = stepJoinPhase(lobby, [g0, g1], clk, 200);
  check(lobby.state().guests.length === 2, 'PG-5 guests 2件 (実際=' + lobby.state().guests.length + ')');
  var received0 = [];
  var received1 = [];
  g0.transport.onMessage(function (msg) { received0.push(msg); });
  g1.transport.onMessage(function (msg) { received1.push(msg); });
  lobbyHeartbeat(lobby);
  clk.v = clk.v + 40;
  sendAck(g0, 1);  // g0 のみ ack
  clk.v = clk.v + 1000;
  lobbyHeartbeat(lobby);
  var p = lobby.pings();
  check(lobby.state().guests[0].name === 'g0' && lobby.state().guests[1].name === 'g1', 'PG-5 受理順 g0→g1');
  check(p.length === 2 && p[0] === 40 && p[1] === null, 'PG-5 pings()=[40,null] (実際=' + JSON.stringify(p) + ')');
  g0.session.destroy();
  g1.session.destroy();
  lobby.destroy();
});

// PG-6 非破壊: 戻り値を書き換えても次回の pings() に影響しない。destroy 後は [] で例外なし。
countGroup('PG-6 非破壊: 戻り値書き換えでも次回不変 / destroy 後 [] で例外なし', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g = rttConnectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g], clk, 200);
  check(g.results.length === 1 && g.results[0].ok === true, 'PG-6 join 成功');
  var received = [];
  g.transport.onMessage(function (msg) { received.push(msg); });
  lobbyHeartbeat(lobby);
  clk.v = clk.v + 40;
  sendAck(g, 1);
  clk.v = clk.v + 1000;
  lobbyHeartbeat(lobby);
  var p1 = lobby.pings();
  p1.push(999);
  p1[0] = 777;
  var p2 = lobby.pings();
  check(p1 !== p2, 'PG-6 毎回新しい配列');
  check(p2[0] === 40, 'PG-6 書き換え後も次回 pings()[0]===40 (実際=' + JSON.stringify(p2) + ')');
  g.session.destroy();
  lobby.destroy();
  var ex = null;
  try { var p3 = lobby.pings(); } catch (e) { ex = e; }
  check(ex === null && Array.isArray(p3) && p3.length === 0, 'PG-6 destroy 後 pings()=[] 例外なし (実際=' + JSON.stringify(p3) + ')');
  var ex2 = null;
  try { lobby.pings(); } catch (e) { ex2 = e; }
  check(ex2 === null, 'PG-6 destroy 後 pings() 再呼び出し 例外なし');
});

// PG-7 keepAlive の rtt: 送信される keepAlive の msg.rtt が従来どおり(pings()[i] と一致)であること。
countGroup('PG-7 keepAlive の rtt: msg.rtt が pings() と一致', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = rttConnectGuest(lobby.state().roomId, clk, 'g0');
  var g1 = rttConnectGuest(lobby.state().roomId, clk, 'g1');
  var steps = stepJoinPhase(lobby, [g0, g1], clk, 200);
  check(lobby.state().guests.length === 2, 'PG-7 guests 2件 (実際=' + lobby.state().guests.length + ')');
  var received0 = [];
  var received1 = [];
  g0.transport.onMessage(function (msg) { received0.push(msg); });
  g1.transport.onMessage(function (msg) { received1.push(msg); });
  lobbyHeartbeat(lobby);
  clk.v = clk.v + 40;
  sendAck(g0, 1);  // g0 のみ ack
  clk.v = clk.v + 1000;
  lobbyHeartbeat(lobby);
  var p = lobby.pings();
  var k0 = findKeepAlive(received0, 2);
  var k1 = findKeepAlive(received1, 2);
  check(k0 !== null && k0.rtt === p[0], 'PG-7 g0 msg.rtt===pings()[0] (実際=' + JSON.stringify(k0) + ' pings=' + JSON.stringify(p) + ')');
  check(k1 !== null && k1.rtt === undefined && p[1] === null, 'PG-7 g1 msg.rtt は undefined / pings()[1]===null');
  g0.session.destroy();
  g1.session.destroy();
  lobby.destroy();
});

// ============================================================
// HO-1〜HO-8: ホスト自身の control/colorIdx 変更（setHostOwn、段階6-10d-2）
// ============================================================

countGroup('HO-1 control 変更: setHostOwn({control:\'wasd\'}) は true で roomState とゲストの room に反映', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'HO-1 status=open (実際=' + lobby.state().status + ')');
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(g0.results.length === 1 && g0.results[0].ok === true, 'HO-1 join 成功 (steps=' + steps + ')');
  check(lobby.state().guests.length === 1, 'HO-1 guests 1件');

  var received = [];
  g0.transport.onMessage(function (msg) { received.push(msg); });
  received.length = 0;

  var ok = lobby.setHostOwn({ control: 'wasd' });
  check(ok === true, 'HO-1 setHostOwn control=true (実際=' + ok + ')');
  check(lobby.roomState().slots[0].control === 'wasd', 'HO-1 roomState slots[0].control=wasd (実際=' + lobby.roomState().slots[0].control + ')');
  pump();
  var rooms = received.filter(function (m) { return m !== null && typeof m === 'object' && m.type === 'room'; });
  check(rooms.length >= 1, 'HO-1 ゲストに room が送られた (実際=' + rooms.length + ')');
  var last = rooms[rooms.length - 1];
  check(last.slots[0].control === 'wasd', 'HO-1 ゲストの room slots[0].control=wasd (実際=' + JSON.stringify(last.slots[0]) + ')');
  g0.session.destroy();
  lobby.destroy();
});

countGroup('HO-2 \'cpu\' / 不正値は拒否: 拒否は不正値のみ', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var before = JSON.stringify(lobby.roomState().slots);
  // 'cpu' は操作タイプとして受理される（isValidControl が true を返すため）
  check(lobby.setHostOwn({ control: 'cpu' }) === true, 'HO-2a control=cpu → true');
  check(lobby.roomState().slots[0].control === 'cpu', 'HO-2a slots[0].control=cpu (実際=' + lobby.roomState().slots[0].control + ')');
  // 不正値は拒否
  var bad = [
    { msg: { control: 'xxx' }, label: 'control=xxx(不正)' },
    { msg: { colorIdx: -1 }, label: 'colorIdx=-1' },
    { msg: { colorIdx: C.ROOM_COLOR_COUNT }, label: 'colorIdx=ROOM_COLOR_COUNT' },
    { msg: { colorIdx: 1.5 }, label: 'colorIdx=1.5' },
    { msg: { colorIdx: '1' }, label: 'colorIdx="1"' },
    { msg: { control: 'wasd', colorIdx: -1 }, label: 'colorIdx 不正でも全体拒否' }
  ];
  var i = 0;
  while (i < bad.length) {
    check(lobby.setHostOwn(bad[i].msg) === false, 'HO-2b ' + bad[i].label + ' → false');
    i++;
  }
  // 拒否後は cpu 設定のまま（wasd 等で上書きされない）
  check(lobby.roomState().slots[0].control === 'cpu', 'HO-2c 不正後も control=cpu のまま (実際=' + lobby.roomState().slots[0].control + ')');
  check(lobby.roomState().slots[0].colorIdx === 0, 'HO-2c 不正後も colorIdx 不変 (実際=' + lobby.roomState().slots[0].colorIdx + ')');
  lobby.destroy();
});

countGroup('HO-3 色の交換: ゲストが使っている色を指定すると入れ替わり、ゲストの次の room に swapped:true', function () {
  var clk = { v: 250000 };
  // ホスト色を 0 以外（2）に固定し、ゲスト色が「最小の空き色」と一致しない状況を作る
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    getHostSlots: function () { return [{ name: 'ホスト', control: 'arrows', colorIdx: 2 }]; },
    onChange: function () {}
  });
  pump(); pump();
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(lobby.state().guests.length === 1, 'HO-3 guests 1件');

  // 初期: ホスト=2、ゲスト加入後は最小空きの 0。
  // ゲストが roomSet で colorIdx=1 に変更し、ゲスト色(1)が最小空き色(0)と不一致の状態にする。
  check(g0.session.sendRoomSet({ colorIdx: 1 }) === true, 'HO-3 ゲスト roomSet colorIdx=1 → true');
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;

  var slots0 = lobby.roomState().slots;
  var h0 = slots0[0].colorIdx;  // setHostOwn 前のホスト色
  var g0color = slots0[1].colorIdx;  // setHostOwn 前のゲスト色
  check(h0 === 2, 'HO-3 記録ホスト色 h0=2 (実際=' + h0 + ')');
  check(g0color === 1, 'HO-3 記録ゲスト色 g0=1 (実際=' + g0color + ')');
  check(g0color !== 0, 'HO-3 ゲスト色が最小空き色(0)と不一致 (実際=' + g0color + ')');

  var received = [];
  g0.transport.onMessage(function (msg) { received.push(msg); });
  received.length = 0;

  var ok = lobby.setHostOwn({ colorIdx: g0color });
  check(ok === true, 'HO-3 setHostOwn colorIdx=g0 → true (g0=' + g0color + ')');
  check(lobby.roomState().slots[0].colorIdx === g0color, 'HO-3 roomState ホスト色===g0 (実際=' + lobby.roomState().slots[0].colorIdx + ')');
  check(lobby.roomState().slots[1].colorIdx === h0, 'HO-3 roomState ゲスト色===h0 (実際=' + lobby.roomState().slots[1].colorIdx + ')');
  pump();
  var rooms = received.filter(function (m) { return m !== null && typeof m === 'object' && m.type === 'room'; });
  check(rooms.length >= 1, 'HO-3 ゲストに room が送られた (実際=' + rooms.length + ')');
  var last = rooms[rooms.length - 1];
  check(last.swapped === true, 'HO-3 ゲストの room swapped=true (実際=' + JSON.stringify(last.swapped) + ')');
  check(last.slots[0].kind === 'host' && last.slots[0].colorIdx === g0color, 'HO-3 ゲストroom ホスト色===g0 (実際=' + JSON.stringify(last.slots[0]) + ')');
  check(last.slots[1].kind === 'guest' && last.slots[1].colorIdx === h0, 'HO-3 ゲストroom ゲスト色===h0 (実際=' + JSON.stringify(last.slots[1]) + ')');
  g0.session.destroy();
  lobby.destroy();
});

countGroup('HO-4 未使用色: 交換なしでホスト色だけ変わり、swapped は付かない', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(lobby.state().guests.length === 1, 'HO-4 guests 1件');

  var received = [];
  g0.transport.onMessage(function (msg) { received.push(msg); });
  received.length = 0;

  var ok = lobby.setHostOwn({ colorIdx: 2 });
  check(ok === true, 'HO-4 setHostOwn colorIdx=2 → true');
  check(lobby.roomState().slots[0].colorIdx === 2, 'HO-4 ホスト色=2 に変更 (実際=' + lobby.roomState().slots[0].colorIdx + ')');
  pump();
  var rooms = received.filter(function (m) { return m !== null && typeof m === 'object' && m.type === 'room'; });
  check(rooms.length >= 1, 'HO-4 ゲストに room が送られた (実際=' + rooms.length + ')');
  var last = rooms[rooms.length - 1];
  check(last.swapped !== true, 'HO-4 swapped は付かない (実際=' + JSON.stringify(last.swapped) + ')');
  var guestRow = last.slots[1];
  check(guestRow.kind === 'guest' && guestRow.colorIdx === 1, 'HO-4 ゲスト色は変更なし (実際=' + JSON.stringify(guestRow) + ')');
  g0.session.destroy();
  lobby.destroy();
});

countGroup('HO-5 status!==\'open\' / 準備確認中 / destroy 後は false', function () {
  // 準備確認中：confirm → requestReadyStart → status='starting'
  {
    var clk = { v: 250000 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 1,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
    var steps = stepJoinPhase(lobby, [g0], clk, 200);
    check(lobby.state().guests.length === 1, 'HO-5a guests 1件');
    check(lobby.confirm() === true, 'HO-5a confirm → true');
    var settingsReady = { count: 2, showPersonality: false, players: [
      { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: false },
      { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
    ] };
    check(lobby.requestReadyStart(settingsReady) === true, 'HO-5a requestReadyStart → true');
    check(lobby.state().status === 'starting', 'HO-5a status=starting (実際=' + lobby.state().status + ')');
    check(lobby.setHostOwn({ control: 'wasd' }) === false, 'HO-5a 準備確認中 setHostOwn → false');
    check(lobby.setHostOwn({ colorIdx: 3 }) === false, 'HO-5a 準備確認中 colorIdx → false');
    check(lobby.roomState().slots[0].control === 'arrows', 'HO-5a 準備確認中も slots 不変');
    lobby.destroy();
    check(lobby.setHostOwn({ control: 'wasd' }) === false, 'HO-5a destroy 後 setHostOwn → false');
  }
  // status!=='open'：requestStart 後は status='starting'（readySettings は null）
  {
    var clk2 = { v: 250000 };
    var lobby2 = LTS.netlobby.createHostLobby({
      maxGuests: 1,
      now: function () { return clk2.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g1 = connectGuest(lobby2.state().roomId, clk2, 'g1');
    var steps2 = stepJoinPhase(lobby2, [g1], clk2, 200);
    check(lobby2.state().guests.length === 1, 'HO-5b guests 1件');
    var settings2 = { count: 2, showPersonality: false, players: [
      { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: false },
      { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
    ] };
    check(lobby2.requestStart(settings2) === true, 'HO-5b requestStart → true');
    check(lobby2.state().status === 'starting', 'HO-5b status=starting (実際=' + lobby2.state().status + ')');
    check(lobby2.setHostOwn({ control: 'wasd' }) === false, 'HO-5b starting 中 setHostOwn → false');
    check(lobby2.roomState().slots[0].control === 'arrows', 'HO-5b starting 中も slots 不変');
    lobby2.destroy();
    check(lobby2.setHostOwn({ control: 'wasd' }) === false, 'HO-5b destroy 後 setHostOwn → false');
  }
});

countGroup('HO-6 launch への反映: confirm 後に開始し players[0].colorIdx / control が setHostOwn の値になる', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(lobby.state().guests.length === 1, 'HO-6 guests 1件');

  var ok = lobby.setHostOwn({ control: 'wasd', colorIdx: 4 });
  check(ok === true, 'HO-6 setHostOwn → true');
  check(lobby.confirm() === true, 'HO-6 confirm → true');

  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ] };
  var sess = lobby.start(settings);
  check(sess !== null, 'HO-6 start → session 非 null');
  if (sess !== null) {
    check(sess.state.players[0].colorIdx === 4, 'HO-6 players[0].colorIdx=4 (実際=' + sess.state.players[0].colorIdx + ')');
    check(sess.state.players[0].control === 'wasd', 'HO-6 players[0].control=wasd (実際=' + sess.state.players[0].control + ')');
    check(sess.state.players[0].isHuman === false, 'HO-6 isHuman は CPU 化しない (実際=' + sess.state.players[0].isHuman + ')');
    sess.destroy();
  }
  lobby.destroy();
});

countGroup('HO-7 returnToRoom 後も hostOwn が維持される', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(lobby.state().guests.length === 1, 'HO-7 guests 1件');

  check(lobby.setHostOwn({ control: 'wasd', colorIdx: 3 }) === true, 'HO-7 setHostOwn → true');
  check(lobby.confirm() === true, 'HO-7 confirm → true');
  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: false },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ] };
  var sess = lobby.start(settings);
  check(sess !== null, 'HO-7 start → session 非 null');
  if (sess !== null) { sess.destroy(); }
  check(lobby.returnToRoom() === true, 'HO-7 returnToRoom → true');
  check(lobby.state().status === 'open', 'HO-7 status=open (実際=' + lobby.state().status + ')');
  check(lobby.roomState().slots[0].control === 'wasd', 'HO-7 returnToRoom 後も control=wasd (実際=' + lobby.roomState().slots[0].control + ')');
  check(lobby.roomState().slots[0].colorIdx === 3, 'HO-7 returnToRoom 後も colorIdx=3 (実際=' + lobby.roomState().slots[0].colorIdx + ')');
  check(lobby.setHostOwn({ control: 'arrows' }) === true, 'HO-7 returnToRoom 後も変更可能');
  check(lobby.roomState().slots[0].control === 'arrows', 'HO-7 control=arrows に変更済み');
  lobby.destroy();
});

countGroup('HO-8 非変化: 同じ値の再設定は true だが room 再送なし(onChange 回数 +0)', function () {
  var clk = { v: 250000 };
  var changeCount = 0;
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () { changeCount = changeCount + 1; }
  });
  pump(); pump();
  var n0 = changeCount;
  check(lobby.setHostOwn({ control: 'wasd', colorIdx: 3 }) === true, 'HO-8 初回 setHostOwn → true');
  var n1 = changeCount;
  check(n1 === n0 + 1, 'HO-8 変更ありで onChange 発火 (前=' + n0 + ' 後=' + n1 + ')');
  check(lobby.setHostOwn({ control: 'wasd', colorIdx: 3 }) === true, 'HO-8 同値再設定 → true');
  var n2 = changeCount;
  check(n2 === n1, 'HO-8 同値再設定で onChange 未発火 (' + n1 + '→' + n2 + ')');
  check(lobby.setHostOwn({ control: 'wasd' }) === true, 'HO-8 colorIdx 未指定で変更なし → true');
  var n3 = changeCount;
  check(n3 === n2, 'HO-8 colorIdx 未指定でも onChange 未発火 (' + n2 + '→' + n3 + ')');
  lobby.destroy();
});
// ============================================================
// HC-1〜HC-7: ホスト CPU 操作タイプ（段階6-10d-3）
// ============================================================

countGroup('HC-1 setHostOwn control=cpu は true で roomState とゲストの room に反映', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'HC-1 status=open (実際=' + lobby.state().status + ')');
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(g0.results.length === 1 && g0.results[0].ok === true, 'HC-1 join 成功 (steps=' + steps + ')');
  check(lobby.state().guests.length === 1, 'HC-1 guests 1件');

  var received = [];
  g0.transport.onMessage(function (msg) { received.push(msg); });
  received.length = 0;

  var ok = lobby.setHostOwn({ control: 'cpu' });
  check(ok === true, 'HC-1 setHostOwn cpu → true (実際=' + ok + ')');
  check(lobby.roomState().slots[0].control === 'cpu', 'HC-1 roomState slots[0].control=cpu (実際=' + lobby.roomState().slots[0].control + ')');
  pump();
  var rooms = received.filter(function (m) { return m !== null && typeof m === 'object' && m.type === 'room'; });
  check(rooms.length >= 1, 'HC-1 ゲストに room が送られた (実際=' + rooms.length + ')');
  var last = rooms[rooms.length - 1];
  check(last.slots[0].control === 'cpu', 'HC-1 ゲストの room slots[0].control=cpu (実際=' + JSON.stringify(last.slots[0]) + ')');
  g0.session.destroy();
  lobby.destroy();
});

countGroup('HC-2 cpu で開始: players[0] は CPU 化、control は元のまま、colorIdx は setHostOwn の値', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'HC-2 status=open (実際=' + lobby.state().status + ')');
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(g0.results.length === 1 && g0.results[0].ok === true, 'HC-2 join 成功 (steps=' + steps + ')');
  check(lobby.state().guests.length === 1, 'HC-2 guests 1件');

  check(lobby.setHostOwn({ control: 'cpu', colorIdx: 3 }) === true, 'HC-2 setHostOwn → true');
  check(lobby.confirm() === true, 'HC-2 confirm → true');

  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ] };
  var sess = lobby.start(settings);
  check(sess !== null, 'HC-2 start → session 非 null');
  if (sess !== null) {
    check(sess.state.players[0].isHuman === false, 'HC-2 players[0].isHuman===false (実際=' + sess.state.players[0].isHuman + ')');
    check(sess.state.players[0].name === 'ホスト(CPU)', 'HC-2 players[0].name 末尾 (CPU) (実際=' + sess.state.players[0].name + ')');
    check(sess.state.players[0].control === 'arrows', 'HC-2 players[0].control 元のまま arrows (実際=' + sess.state.players[0].control + ')');
    check(sess.state.players[0].colorIdx === 3, 'HC-2 players[0].colorIdx=setHostOwn の値 3 (実際=' + sess.state.players[0].colorIdx + ')');
    sess.destroy();
  }
  lobby.destroy();
});

countGroup('HC-3 cpu→非cpu に戻して開始: isHuman=true、name に (CPU) なし、control=wasd', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'HC-3 status=open (実際=' + lobby.state().status + ')');
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(g0.results.length === 1 && g0.results[0].ok === true, 'HC-3 join 成功 (steps=' + steps + ')');
  check(lobby.state().guests.length === 1, 'HC-3 guests 1件');

  check(lobby.setHostOwn({ control: 'cpu' }) === true, 'HC-3 setHostOwn cpu → true');
  check(lobby.setHostOwn({ control: 'wasd' }) === true, 'HC-3 setHostOwn wasd → true');
  check(lobby.confirm() === true, 'HC-3 confirm → true');

  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'wasd', isHuman: true },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ] };
  var sess = lobby.start(settings);
  check(sess !== null, 'HC-3 start → session 非 null');
  if (sess !== null) {
    check(sess.state.players[0].isHuman === true, 'HC-3 players[0].isHuman===true (実際=' + sess.state.players[0].isHuman + ')');
    check(sess.state.players[0].name === 'ホスト', 'HC-3 players[0].name に (CPU) なし (実際=' + sess.state.players[0].name + ')');
    check(sess.state.players[0].control === 'wasd', 'HC-3 players[0].control===wasd (実際=' + sess.state.players[0].control + ')');
    sess.destroy();
  }
  lobby.destroy();
});

countGroup('HC-4 returnToRoom 後も cpu 維持、2戦目でも CPU 化', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'HC-4 status=open (実際=' + lobby.state().status + ')');
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(g0.results.length === 1 && g0.results[0].ok === true, 'HC-4 join 成功 (steps=' + steps + ')');
  check(lobby.state().guests.length === 1, 'HC-4 guests 1件');

  check(lobby.setHostOwn({ control: 'cpu', colorIdx: 1 }) === true, 'HC-4 setHostOwn → true');
  check(lobby.confirm() === true, 'HC-4 confirm → true');
  var settings1 = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ] };
  var sess1 = lobby.start(settings1);
  check(sess1 !== null, 'HC-4 1戦目 start → session 非 null');
  if (sess1 !== null) { sess1.destroy(); }
  check(lobby.returnToRoom() === true, 'HC-4 returnToRoom → true');
  check(lobby.state().status === 'open', 'HC-4 status=open (実際=' + lobby.state().status + ')');
  check(lobby.roomState().slots[0].control === 'cpu', 'HC-4 returnToRoom 後も control=cpu (実際=' + lobby.roomState().slots[0].control + ')');
  check(lobby.roomState().slots[0].colorIdx === 1, 'HC-4 returnToRoom 後も colorIdx=1 (実際=' + lobby.roomState().slots[0].colorIdx + ')');
  // 2戦目
  var settings2 = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ] };
  var sess2 = lobby.start(settings2);
  check(sess2 !== null, 'HC-4 2戦目 start → session 非 null');
  if (sess2 !== null) {
    check(sess2.state.players[0].isHuman === false, 'HC-4 2戦目 players[0].isHuman===false (実際=' + sess2.state.players[0].isHuman + ')');
    check(sess2.state.players[0].name === 'ホスト(CPU)', 'HC-4 2戦目 name 末尾 (CPU) (実際=' + sess2.state.players[0].name + ')');
    sess2.destroy();
  }
  lobby.destroy();
});

countGroup('HC-5 ホスト CPU でも guest の yourIds・autopilot・色は従来どおり', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'HC-5 status=open (実際=' + lobby.state().status + ')');
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(g0.results.length === 1 && g0.results[0].ok === true, 'HC-5 join 成功 (steps=' + steps + ')');
  check(lobby.state().guests.length === 1, 'HC-5 guests 1件');

  check(lobby.setHostOwn({ control: 'cpu', colorIdx: 2 }) === true, 'HC-5 setHostOwn → true');
  check(lobby.confirm() === true, 'HC-5 confirm → true');
  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ] };
  var sess = lobby.start(settings);
  check(sess !== null, 'HC-5 start → session 非 null');
  if (sess !== null) {
    pump();
    sess.tick();
    pump();
    if (g0.session) { g0.session.tick(); }
    pump();
    var cli = g0.session !== null ? g0.session.client() : null;
    check(cli !== null, 'HC-5 guest client 非 null');
    if (cli !== null) {
      check(JSON.stringify(cli.yourIds) === JSON.stringify([1]), 'HC-5 guest yourIds=[1] (実際=' + JSON.stringify(cli.yourIds) + ')');
    }
    check(sess.state.players[1].name === 'g0', 'HC-5 players[1].name===g0 (実際=' + sess.state.players[1].name + ')');
    check(sess.state.players[1].isHuman === true, 'HC-5 players[1].isHuman===true (実際=' + sess.state.players[1].isHuman + ')');
    check(sess.state.players[1].control === 'arrows', 'HC-5 players[1].control===arrows (実際=' + sess.state.players[1].control + ')');
    check(sess.state.players[1].colorIdx === 1, 'HC-5 players[1].colorIdx=1 ゲスト色 host=cpu の影響を受けない (実際=' + sess.state.players[1].colorIdx + ')');
    var ex = null;
    var f = 0;
    while (f < 3) {
      try { sess.tick(); pump(); clk.v = clk.v + 33; } catch (e) { ex = e; break; }
      f = f + 1;
    }
    check(ex === null, 'HC-5 ゲスト通常試合 数フレーム例外なし (実際=' + (ex ? String(ex) : 'なし') + ')');
    sess.destroy();
  }
  lobby.destroy();
});

countGroup('HC-6 ホスト CPU の試合: players[0].isHuman===false、localIds に 0、数フレーム tick 例外なし', function () {
  var clk = { v: 250000 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(lobby.state().status === 'open', 'HC-6 status=open (実際=' + lobby.state().status + ')');
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(g0.results.length === 1 && g0.results[0].ok === true, 'HC-6 join 成功 (steps=' + steps + ')');
  check(lobby.state().guests.length === 1, 'HC-6 guests 1件');

  check(lobby.setHostOwn({ control: 'cpu' }) === true, 'HC-6 setHostOwn → true');
  check(lobby.confirm() === true, 'HC-6 confirm → true');
  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ] };
  var sess = lobby.start(settings);
  check(sess !== null, 'HC-6 start → session 非 null');
  if (sess !== null) {
    check(sess.state.players[0].isHuman === false, 'HC-6 players[0].isHuman===false (実際=' + sess.state.players[0].isHuman + ')');
    check(JSON.stringify(sess.localIds) === JSON.stringify([0]), 'HC-6 localIds=[0] (実際=' + JSON.stringify(sess.localIds) + ')');
    var ex = null;
    var f = 0;
    while (f < 5) {
      try { sess.tick(); pump(); clk.v = clk.v + 33; } catch (e) { ex = e; break; }
      f = f + 1;
    }
    check(ex === null, 'HC-6 数フレーム tick 例外なし (実際=' + (ex ? String(ex) : 'なし') + ')');
    sess.destroy();
  }
  lobby.destroy();
});

countGroup('HC-7 準備確認中 / starting の cpu 変更は false', function () {
  // 準備確認中：confirm → requestReadyStart → status='starting'
  {
    var clk = { v: 250000 };
    var lobby = LTS.netlobby.createHostLobby({
      maxGuests: 1,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
    var steps = stepJoinPhase(lobby, [g0], clk, 200);
    check(lobby.state().guests.length === 1, 'HC-7a guests 1件');
    check(lobby.confirm() === true, 'HC-7a confirm → true');
    var settingsReady = { count: 2, showPersonality: false, players: [
      { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: false },
      { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
    ] };
    check(lobby.requestReadyStart(settingsReady) === true, 'HC-7a requestReadyStart → true');
    check(lobby.state().status === 'starting', 'HC-7a status=starting (実際=' + lobby.state().status + ')');
    check(lobby.setHostOwn({ control: 'cpu' }) === false, 'HC-7a 準備確認中 setHostOwn cpu → false');
    check(lobby.roomState().slots[0].control === 'arrows', 'HC-7a 準備確認中も slots 不変');
    lobby.destroy();
  }
  // starting（requestStart 経路）：setHostOwn も false
  {
    var clk2 = { v: 250000 };
    var lobby2 = LTS.netlobby.createHostLobby({
      maxGuests: 1,
      now: function () { return clk2.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var g1 = connectGuest(lobby2.state().roomId, clk2, 'g1');
    var steps2 = stepJoinPhase(lobby2, [g1], clk2, 200);
    check(lobby2.state().guests.length === 1, 'HC-7b guests 1件');
    var settings2 = { count: 2, showPersonality: false, players: [
      { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: false },
      { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
    ] };
    check(lobby2.requestStart(settings2) === true, 'HC-7b requestStart → true');
    check(lobby2.state().status === 'starting', 'HC-7b status=starting (実際=' + lobby2.state().status + ')');
    check(lobby2.setHostOwn({ control: 'cpu' }) === false, 'HC-7b starting 中 setHostOwn cpu → false');
    check(lobby2.roomState().slots[0].control === 'arrows', 'HC-7b starting 中も slots 不変');
    lobby2.destroy();
  }
});

// ============================================================
// MR- 段階6-13 試合IDと戦績記録（ホスト側ロビー読み取り API）
// ============================================================

// node 環境では input.js が読み込まれないため、human プレイヤーの入力用にスタブを設定する。
// RNG も固定して試合挙動を決定的にする。
LTS.rng.setSource(mulberry32(1));
LTS.input = { sample: function (id, control) { return { dir: 0, turn: 0 }; } };

// 試合を終了まで tick させる（ended になるか maxLoops で打ち切り）。
// 戻り値: { ended: boolean, loops: number }
function tickToEnded(sess, guests, clk, maxLoops) {
  var loops = 0;
  var ended = false;
  while (loops < maxLoops && !sess.state.ended) {
    pump();
    sess.tick();
    pump();
    var g = 0;
    while (g < guests.length) {
      if (guests[g].session) { guests[g].session.tick(); }
      g = g + 1;
    }
    pump();
    clk.v = clk.v + 33;
    if (sess.state.ended) { ended = true; break; }
    loops = loops + 1;
  }
  return { ended: ended, loops: loops };
}

countGroup('MR-1 準備確認経由の開始', function () {
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(g0.results.length === 1 && g0.results[0].ok === true, 'MR-1 ゲスト join 成功 (steps=' + steps + ')');
  check(lobby.state().guests.length === 1, 'MR-1 guests 1件');
  check(lobby.confirm() === true, 'MR-1 confirm → true');
  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ]};
  var matchId = lobby.beginReadyCheck();
  check(matchId !== null, 'MR-1 beginReadyCheck 非 null');
  check(lobby.readyState().matchId === matchId, 'MR-1 readyState().matchId === 返却値');
  pump();  // readyCheck をゲストに届ける
  check(lobby.requestReadyStart(settings) === true, 'MR-1 requestReadyStart → true');
  check(lobby.state().status === 'starting', 'MR-1 status=starting');
  // requestReadyStart で ready フラグが false にリセットされるため、ここで改めて ready を送る
  check(g0.session.notifyReady(matchId) === true, 'MR-1 notifyReady 成功');
  pump();
  lobby.tick();
  pump();
  var started = false;
  var loops = 0;
  var lastStatus = null;
  while (loops < 1000 && !started) {
    pump();
    lobby.tick();
    if (g0.session) { g0.session.tick(); }
    pump();
    clk.v = clk.v + 33;
    lastStatus = lobby.state().status;
    if (lobby.state().status === 'playing') { started = true; }
    loops = loops + 1;
  }
  check(started, 'MR-1 試合開始 (loops=' + loops + ' lastStatus=' + String(lastStatus) + ')');
  var sess = lobby.takeSession();
  check(sess !== null, 'MR-1 takeSession 非 null');
  if (sess !== null) {
    check(lobby.lastMatchId() === matchId, 'MR-1 lastMatchId() === 準備確認 matchId');
    sess.destroy();
  }
  lobby.destroy();
});

countGroup('MR-1b 準備確認 matchId が lastMatchId に反映される（random 連番）', function () {
  // random は呼ぶたびに値が変わる連番とする（launch で makeMatchId を再度呼んでも準備確認 ID とは異なる値になる）。
  LTS.rng.setSource(mulberry32(1));
  var randN = 0;
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () {
      var v = (randN % 50) / 50;
      randN = randN + 1;
      return v;
    },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(g0.results.length === 1 && g0.results[0].ok === true, 'MR-1b ゲスト join 成功');
  check(lobby.state().guests.length === 1, 'MR-1b guests 1件');
  check(lobby.confirm() === true, 'MR-1b confirm → true');
  var midReady = lobby.beginReadyCheck();
  check(midReady !== null, 'MR-1b beginReadyCheck 非 null');
  check(lobby.readyState().matchId === midReady, 'MR-1b readyState().matchId === beginReadyCheck 戻り値');
  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ]};
  var sess = lobby.start(settings);
  check(sess !== null, 'MR-1b start 非 null');
  if (sess !== null) {
    var r = tickToEnded(sess, [g0], clk, 30000);
    check(r.ended, 'MR-1b 試合終了 (loops=' + r.loops + ')');
    var mid = lobby.lastMatchId();
    check(mid !== null, 'MR-1b lastMatchId() 非 null');
    check(mid === midReady, 'MR-1b lastMatchId() === 準備確認 matchId (実際=' + String(mid) + ' 期待=' + String(midReady) + ')');
    sess.destroy();
  }
  check(lobby.returnToRoom() === true, 'MR-1b returnToRoom → true');
  check(lobby.state().status === 'open', 'MR-1b returnToRoom 後 status=open');
  // 準備確認を消費せず start() すれば random で新規 ID が生成され、準備確認時の ID とは異なるはず
  var sess2 = lobby.start(settings);
  check(sess2 !== null, 'MR-1b 2戦目 start 非 null');
  if (sess2 !== null) {
    var mid2 = lobby.lastMatchId();
    check(mid2 !== null, 'MR-1b 2戦目 lastMatchId() 非 null');
    check(mid2 !== midReady, 'MR-1b 2戦目 matchId は準備確認時の ID と異なる (mid2=' + String(mid2) + ' midReady=' + String(midReady) + ')');
    sess2.destroy();
  }
  lobby.destroy();
});

countGroup('MR-2 start() 経由(準備確認なし)', function () {
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(g0.results.length === 1 && g0.results[0].ok === true, 'MR-2 ゲスト join 成功');
  check(lobby.state().guests.length === 1, 'MR-2 guests 1件');
  check(lobby.confirm() === true, 'MR-2 confirm → true');
  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ]};
  var sess = lobby.start(settings);
  check(sess !== null, 'MR-2 start 非 null');
  if (sess !== null) {
    var mid = lobby.lastMatchId();
    check(mid !== null, 'MR-2 lastMatchId() 非 null');
    var re = new RegExp('^[a-z0-9]{' + C.MATCH_ID_LEN + '}$');
    check(re.test(mid), 'MR-2 lastMatchId 形式 MATCH_ID_LEN=' + C.MATCH_ID_LEN + ' (実際=' + String(mid) + ')');
    sess.destroy();
  }
  lobby.destroy();
});

countGroup('MR-3 試合中は buildLastMatchRecord() が null', function () {
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(lobby.state().guests.length === 1, 'MR-3 guests 1件');
  check(lobby.confirm() === true, 'MR-3 confirm → true');
  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ]};
  var sess = lobby.start(settings);
  check(sess !== null, 'MR-3 start 非 null');
  if (sess !== null) {
    var ex = null;
    var f = 0;
    while (f < 10) {
      try { sess.tick(); pump(); clk.v = clk.v + 33; } catch (e) { ex = e; break; }
      if (g0.session) { g0.session.tick(); }
      pump();
      f = f + 1;
    }
    check(ex === null, 'MR-3 数フレーム tick 例外なし');
    check(sess.state.ended !== true, 'MR-3 まだ終了していない');
    check(lobby.buildLastMatchRecord() === null, 'MR-3 途中 buildLastMatchRecord===null');
    sess.destroy();
  }
  lobby.destroy();
});

countGroup('MR-4 終了後レコードの検証', function () {
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(lobby.state().guests.length === 1, 'MR-4 guests 1件');
  check(lobby.confirm() === true, 'MR-4 confirm → true');
  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ]};
  var sess = lobby.start(settings);
  check(sess !== null, 'MR-4 start 非 null');
  if (sess !== null) {
    var mid = lobby.lastMatchId();
    check(mid !== null, 'MR-4 lastMatchId() 非 null');
    var r = tickToEnded(sess, [g0], clk, 30000);
    check(r.ended, 'MR-4 試合終了 (loops=' + r.loops + ')');
    var expWinnerId = sess.state.winner ? sess.state.winner.id : null;
    var record = lobby.buildLastMatchRecord();
    check(record !== null, 'MR-4 record 非 null');
    if (record !== null) {
      check(record.matchId === mid, 'MR-4 record.matchId === lastMatchId()');
      check(record.entries.length === sess.state.players.length, 'MR-4 entries数 === players数 (entries=' + record.entries.length + ' players=' + sess.state.players.length + ')');
      check(record.winnerId === expWinnerId, 'MR-4 winnerId === state.winner.id (winnerId=' + String(record.winnerId) + ' exp=' + String(expWinnerId) + ')');
      check(record.recordable === true, 'MR-4 recordable===true (ホスト人間・非ゲスト名)');
    }
    sess.destroy();
  }
  lobby.destroy();
});

countGroup('MR-4b returnToRoom 後も戦績記録が組み立て可能', function () {
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(lobby.state().guests.length === 1, 'MR-4b guests 1件');
  check(lobby.confirm() === true, 'MR-4b confirm → true');
  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ]};
  var sess = lobby.start(settings);
  check(sess !== null, 'MR-4b start 非 null');
  if (sess !== null) {
    var r = tickToEnded(sess, [g0], clk, 30000);
    check(r.ended, 'MR-4b 試合終了 (loops=' + r.loops + ')');
    var midBefore = lobby.lastMatchId();
    var recBefore = lobby.buildLastMatchRecord();
    check(midBefore !== null, 'MR-4b lastMatchId() 非 null (returnToRoom 前)');
    check(recBefore !== null, 'MR-4b buildLastMatchRecord() 非 null (returnToRoom 前)');
    if (recBefore !== null) {
      check(lobby.returnToRoom() === true, 'MR-4b returnToRoom → true');
      check(lobby.state().status === 'open', 'MR-4b returnToRoom 後 status=open');
      var midAfter = lobby.lastMatchId();
      check(midAfter !== null, 'MR-4b returnToRoom 後 lastMatchId 保持');
      check(midAfter === midBefore, 'MR-4b returnToRoom 後 lastMatchId 一致');
      var recAfter = lobby.buildLastMatchRecord();
      check(recAfter !== null, 'MR-4b returnToRoom 後 buildLastMatchRecord() 非 null');
      if (recAfter !== null) {
        check(recAfter.matchId === midBefore, 'MR-4b returnToRoom 後 matchId 一致');
        check(JSON.stringify(recAfter.entries) === JSON.stringify(recBefore.entries), 'MR-4b returnToRoom 後 entries 一致');
        check(recAfter.winnerId === recBefore.winnerId, 'MR-4b returnToRoom 後 winnerId 一致');
        check(recAfter.aborted === recBefore.aborted, 'MR-4b returnToRoom 後 aborted 一致');
      }
    }
    sess.destroy();
  }
  lobby.destroy();
});

countGroup('MR-4c 勝者あり試合の winnerId が record に反映される', function () {
  // seed=1 + count=4 + ゲスト2人 は L-5 で winner !== null が確認済みの構成（aborted ではない）。
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var g1 = connectGuest(lobby.state().roomId, clk, 'g1');
  var steps = stepJoinPhase(lobby, [g0, g1], clk, 200);
  check(g0.results.length === 1 && g0.results[0].ok === true, 'MR-4c ゲスト0 join 成功');
  check(g1.results.length === 1 && g1.results[0].ok === true, 'MR-4c ゲスト1 join 成功');
  check(lobby.state().guests.length === 2, 'MR-4c guests 2件');
  check(lobby.confirm() === true, 'MR-4c confirm → true');
  var settings = { count: 4, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false },
    { name: 'CPU-3', colorIdx: 2, control: 'arrows', isHuman: false },
    { name: 'CPU-4', colorIdx: 3, control: 'arrows', isHuman: false }
  ]};
  var sess = lobby.start(settings);
  check(sess !== null, 'MR-4c start 非 null');
  if (sess !== null) {
    var r = tickToEnded(sess, [g0, g1], clk, 30000);
    check(r.ended, 'MR-4c 試合終了 (loops=' + r.loops + ')');
    check(sess.state.aborted !== true, 'MR-4c aborted ではない');
    check(sess.state.winner !== null, 'MR-4c winner !== null (ガード: seed=1 count=4 ゲスト2人で勝者確定を想定)');
    if (sess.state.winner !== null) {
      var rec = lobby.buildLastMatchRecord();
      check(rec !== null, 'MR-4c record 非 null');
      if (rec !== null) {
        check(rec.winnerId === sess.state.winner.id, 'MR-4c record.winnerId === state.winner.id (winnerId=' + String(rec.winnerId) + ' exp=' + String(sess.state.winner.id) + ')');
        check(rec.winnerId !== null, 'MR-4c record.winnerId 非 null');
        check(rec.matchId === lobby.lastMatchId(), 'MR-4c record.matchId === lastMatchId()');
      }
    }
    sess.destroy();
  }
  lobby.destroy();
});

countGroup('MR-5 ゲスト名/CPU の counted 判定', function () {
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = connectGuest(lobby.state().roomId, clk, 'ゲスト1');
  var g1 = connectGuest(lobby.state().roomId, clk, 'normal');
  var steps = stepJoinPhase(lobby, [g0, g1], clk, 200);
  check(g0.results.length === 1 && g0.results[0].ok === true, 'MR-5 ゲスト0 join');
  check(g1.results.length === 1 && g1.results[0].ok === true, 'MR-5 ゲスト1 join');
  check(lobby.state().guests.length === 2, 'MR-5 guests 2件');
  check(lobby.confirm() === true, 'MR-5 confirm → true');
  var settings = { count: 4, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false },
    { name: 'CPU-3', colorIdx: 2, control: 'arrows', isHuman: false },
    { name: 'CPU-4', colorIdx: 3, control: 'arrows', isHuman: false }
  ]};
  var sess = lobby.start(settings);
  check(sess !== null, 'MR-5 start 非 null');
  if (sess !== null) {
    var r = tickToEnded(sess, [g0, g1], clk, 30000);
    check(r.ended, 'MR-5 試合終了 (loops=' + r.loops + ')');
    var record = lobby.buildLastMatchRecord();
    check(record !== null, 'MR-5 record 非 null');
    if (record !== null) {
      check(record.entries.length === 4, 'MR-5 entries 4');
      check(record.entries[0].counted === true, 'MR-5 ホスト counted=true (人間・非ゲスト名)');
      check(record.entries[1].counted === false, 'MR-5 ゲスト1 counted=false (isGuestAccount /^ゲスト[0-9]+$/)');
      check(record.entries[2].counted === true, 'MR-5 normal counted=true (人間・非ゲスト名)');
      check(record.entries[3].counted === false, 'MR-5 CPU counted=false (isHuman=false)');
    }
    sess.destroy();
  }
  lobby.destroy();
});

countGroup('MR-6 キックされたゲストは counted=false', function () {
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var g1 = connectGuest(lobby.state().roomId, clk, 'g1');
  var steps = stepJoinPhase(lobby, [g0, g1], clk, 200);
  check(lobby.state().guests.length === 2, 'MR-6 guests 2件');
  check(lobby.confirm() === true, 'MR-6 confirm → true');
  var settings = { count: 3, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false },
    { name: 'CPU-3', colorIdx: 2, control: 'arrows', isHuman: false }
  ]};
  var sess = lobby.start(settings);
  check(sess !== null, 'MR-6 start 非 null');
  if (sess !== null) {
    var r = tickToEnded(sess, [g0, g1], clk, 30000);
    check(r.ended, 'MR-6 試合終了 (loops=' + r.loops + ')');
    LTS.game.kickPlayer(sess.state, 1);
    check(sess.state.players[1].kicked === true, 'MR-6 プレイヤー1 kicked=true');
    check(sess.state.ended === true, 'MR-6 ended 維持');
    check(sess.state.aborted !== true, 'MR-6 aborted 維持（生存2人）');
    var record = lobby.buildLastMatchRecord();
    check(record !== null, 'MR-6 record 非 null');
    if (record !== null) {
      check(record.entries.length === 3, 'MR-6 entries 3');
      check(record.entries[0].counted === true, 'MR-6 ホスト counted=true');
      check(record.entries[1].counted === false, 'MR-6 キックゲスト counted=false');
      check(record.entries[2].counted === true, 'MR-6 ゲスト1 counted=true');
    }
    sess.destroy();
  }
  lobby.destroy();
});

countGroup('MR-7 aborted(生存1人以下) は aborted=true / winnerId=null / recordable=false', function () {
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(lobby.state().guests.length === 1, 'MR-7 guests 1件');
  check(lobby.confirm() === true, 'MR-7 confirm → true');
  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ]};
  var sess = lobby.start(settings);
  check(sess !== null, 'MR-7 start 非 null');
  if (sess !== null) {
    LTS.game.kickPlayer(sess.state, 1);
    check(sess.state.ended === true, 'MR-7 ended=true');
    check(sess.state.aborted === true, 'MR-7 aborted=true');
    check(sess.state.winner === null, 'MR-7 winner=null');
    var record = lobby.buildLastMatchRecord();
    check(record !== null, 'MR-7 record 非 null');
    if (record !== null) {
      check(record.aborted === true, 'MR-7 record.aborted===true');
      check(record.winnerId === null, 'MR-7 record.winnerId===null');
      check(record.recordable === false, 'MR-7 record.recordable===false');
    }
    sess.destroy();
  }
  lobby.destroy();
});

countGroup('MR-8 ホスト CPU は counted=false', function () {
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(lobby.state().guests.length === 1, 'MR-8 guests 1件');
  check(lobby.confirm() === true, 'MR-8 confirm → true');
  check(lobby.setHostOwn({ control: 'cpu' }) === true, 'MR-8 setHostOwn cpu → true');
  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ]};
  var sess = lobby.start(settings);
  check(sess !== null, 'MR-8 start 非 null');
  if (sess !== null) {
    check(sess.state.players[0].isHuman === false, 'MR-8 players[0].isHuman===false');
    var r = tickToEnded(sess, [g0], clk, 30000);
    check(r.ended, 'MR-8 試合終了 (loops=' + r.loops + ')');
    var record = lobby.buildLastMatchRecord();
    check(record !== null, 'MR-8 record 非 null');
    if (record !== null) {
      check(record.entries[0].counted === false, 'MR-8 ホストCPU counted=false');
    }
    sess.destroy();
  }
  lobby.destroy();
});

countGroup('MR-9 戻り値不変 / destroy 後 null', function () {
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(lobby.state().guests.length === 1, 'MR-9 guests 1件');
  check(lobby.confirm() === true, 'MR-9 confirm → true');
  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ]};
  var sess = lobby.start(settings);
  check(sess !== null, 'MR-9 start 非 null');
  if (sess !== null) {
    var r = tickToEnded(sess, [g0], clk, 30000);
    check(r.ended, 'MR-9 試合終了 (loops=' + r.loops + ')');
    var record1 = lobby.buildLastMatchRecord();
    check(record1 !== null, 'MR-9 record1 非 null');
    if (record1 !== null) {
      record1.entries[0].counted = false;
      record1.winnerId = 999;
      record1.aborted = true;
      var record2 = lobby.buildLastMatchRecord();
      check(record2 !== null, 'MR-9 record2 非 null');
      if (record2 !== null) {
        check(record2.entries[0].counted !== false, 'MR-9 書き換え後も entries[0].counted は元に戻る');
        check(record2.winnerId !== 999, 'MR-9 書き換え後も winnerId は元に戻る');
        check(record2.aborted !== true, 'MR-9 書き換え後も aborted は元に戻る');
      }
    }
    sess.destroy();
    lobby.destroy();
    var ex1 = null;
    var ex2 = null;
    try { var mid = lobby.lastMatchId(); } catch (e) { ex1 = e; }
    try { var rec = lobby.buildLastMatchRecord(); } catch (e) { ex2 = e; }
    check(ex1 === null, 'MR-9 destroy 後 lastMatchId() 例外なし');
    check(ex2 === null, 'MR-9 destroy 後 buildLastMatchRecord() 例外なし');
    check(lobby.lastMatchId() === null, 'MR-9 destroy 後 lastMatchId()===null');
    check(lobby.buildLastMatchRecord() === null, 'MR-9 destroy 後 buildLastMatchRecord()===null');
  }
  lobby.destroy();
});

countGroup('MR-10 2戦目の launch で lastMatchId() が変更される', function () {
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 0 };
  var randSeq = 0;
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { randSeq = randSeq + 1; return (randSeq % 50) / 50; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(lobby.state().guests.length === 1, 'MR-10 guests 1件');
  check(lobby.confirm() === true, 'MR-10 confirm → true');
  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ]};
  var sess1 = lobby.start(settings);
  check(sess1 !== null, 'MR-10 1戦目 start 非 null');
  if (sess1 !== null) {
    var r1 = tickToEnded(sess1, [g0], clk, 30000);
    check(r1.ended, 'MR-10 1戦目 試合終了 (loops=' + r1.loops + ')');
    var mid1 = lobby.lastMatchId();
    check(mid1 !== null, 'MR-10 1戦目 lastMatchId() 非 null');
    sess1.destroy();
  }
  check(lobby.returnToRoom() === true, 'MR-10 returnToRoom → true');
  check(lobby.state().status === 'open', 'MR-10 returnToRoom 後 status=open');
  var midAfterReturn = lobby.lastMatchId();
  check(midAfterReturn !== null, 'MR-10 returnToRoom 後 lastMatchId 保持');
  var sess2 = lobby.start(settings);
  check(sess2 !== null, 'MR-10 2戦目 start 非 null');
  if (sess2 !== null) {
    var mid2 = lobby.lastMatchId();
    check(mid2 !== null, 'MR-10 2戦目 lastMatchId() 非 null');
    check(mid2 !== midAfterReturn, 'MR-10 2戦目 matchId が 1戦目と異なる (mid2=' + String(mid2) + ' mid1=' + String(midAfterReturn) + ')');
    var r2 = tickToEnded(sess2, [g0], clk, 30000);
    check(r2.ended, 'MR-10 2戦目 試合終了 (loops=' + r2.loops + ')');
    sess2.destroy();
  }
  lobby.destroy();
});

countGroup('MR-11 ゲストが自動操縦(control=cpu) は counted=false', function () {
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 1,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(g0.results.length === 1 && g0.results[0].ok === true, 'MR-11 ゲスト join 成功');
  check(lobby.state().guests.length === 1, 'MR-11 guests 1件');
  check(lobby.confirm() === true, 'MR-11 confirm → true');
  check(g0.session.sendRoomSet({ control: 'cpu' }) === true, 'MR-11 ゲスト sendRoomSet(cpu) → true');
  pump(); lobby.tick(); pump(); clk.v = clk.v + 33;
  check(lobby.roomState().slots[1].control === 'cpu', 'MR-11 スロット control===cpu (実際=' + String(lobby.roomState().slots[1].control) + ')');
  var settings = { count: 2, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false }
  ]};
  var sess = lobby.start(settings);
  check(sess !== null, 'MR-11 start 非 null');
  if (sess !== null) {
    check(sess.state.players[1].isHuman === false, 'MR-11 players[1].isHuman===false (自動操縦)');
    var r = tickToEnded(sess, [g0], clk, 30000);
    check(r.ended, 'MR-11 試合終了 (loops=' + r.loops + ')');
    var record = lobby.buildLastMatchRecord();
    check(record !== null, 'MR-11 record 非 null');
    if (record !== null) {
      check(record.entries[0].counted === true, 'MR-11 ホスト counted=true');
      check(record.entries[1].counted === false, 'MR-11 自動操縦ゲスト counted=false');
    }
    sess.destroy();
  }
  lobby.destroy();
});

countGroup('MR-12 準備確認の期限切れでキックされたゲストは counted=false', function () {
  LTS.rng.setSource(mulberry32(2));
  var clk = { v: 0 };
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: lobbyRandom,
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var g1 = connectGuest(lobby.state().roomId, clk, 'g1');
  var steps = stepJoinPhase(lobby, [g0, g1], clk, 200);
  check(g0.results.length === 1 && g0.results[0].ok === true, 'MR-12 ゲスト0 join 成功');
  check(g1.results.length === 1 && g1.results[0].ok === true, 'MR-12 ゲスト1 join 成功');
  check(lobby.state().guests.length === 2, 'MR-12 guests 2件');
  check(lobby.confirm() === true, 'MR-12 confirm → true');
  var settings = { count: 3, showPersonality: false, players: [
    { name: 'ホスト', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'CPU-2', colorIdx: 1, control: 'arrows', isHuman: false },
    { name: 'CPU-3', colorIdx: 2, control: 'arrows', isHuman: false }
  ]};
  check(lobby.requestReadyStart(settings) === true, 'MR-12 requestReadyStart → true');
  check(lobby.state().status === 'starting', 'MR-12 status=starting');
  pump();  // readyCheck をゲストに届ける
  var readyMid = lobby.readyState().matchId;
  check(typeof readyMid === 'string' && readyMid.length > 0, 'MR-12 readyState().matchId 非空');
  check(g0.session.notifyReady(readyMid) === true, 'MR-12 g0 notifyReady 成功');
  pump();
  // 期限到達まで進める（g1 は ready を送らない）
  var started = false;
  var loops = 0;
  var lastStatus = null;
  while (loops < 1000 && !started) {
    pump();
    lobby.tick();
    lobby.heartbeat();  // main.ts の loop と同じく keepAlive を送り、ゲストの link を維持する
    if (g0.session) { g0.session.tick(); }
    if (g1.session) { g1.session.tick(); }
    pump();
    clk.v = clk.v + 33;
    lastStatus = lobby.state().status;
    if (lobby.state().status === 'playing') { started = true; }
    loops = loops + 1;
  }
  check(started, 'MR-12 試合開始 (loops=' + loops + ' lastStatus=' + String(lastStatus) + ')');
  var sess = lobby.takeSession();
  check(sess !== null, 'MR-12 takeSession() 非 null');
  if (sess !== null) {
    check(sess.state.players[2].kicked === true, 'MR-12 g1(players[2]) kicked===true');
    check(sess.state.players[1].kicked !== true, 'MR-12 g0(players[1]) kicked!==true');
    var r = tickToEnded(sess, [g0, g1], clk, 30000);
    check(r.ended, 'MR-12 試合終了 (loops=' + r.loops + ')');
    check(sess.state.aborted !== true, 'MR-12 aborted ではない');
    var record = lobby.buildLastMatchRecord();
    check(record !== null, 'MR-12 record 非 null');
    if (record !== null) {
      check(record.entries[1].counted === true, 'MR-12 ready したゲスト counted=true');
      check(record.entries[2].counted === false, 'MR-12 期限切れでキックされたゲスト counted=false');
    }
    sess.destroy();
  }
  lobby.destroy();
});

// ============================================================
// L-7b 経路取得（段階7-1b）
// ============================================================
countGroup('L-7b 経路取得（段階7-1b）', function () {
  var origPeerConn = FakeDC.prototype.peerConnection;
  var origDefaultPeerConn = FakeDC.defaultPeerConnection;
  FakeDC.defaultPeerConnection = {};
  FakeDC.prototype.peerConnection = FakeDC.defaultPeerConnection;
  var origGetStats = undefined;
  try {
    function makePending() {
      var res;
      var p = {
        then: function (onOk) { res = onOk; },
        fireOk: function (reports) { if (res) { res(reports); } }
      };
      return p;
    }
    function directReports() {
      return [
        { type: 'transport', selectedCandidatePairId: 'p1' },
        { id: 'p1', type: 'candidate-pair', selected: true, localCandidateId: 'a', remoteCandidateId: 'b', currentRoundTripTime: 0.05 },
        { id: 'a', candidateType: 'host' },
        { id: 'b', candidateType: 'srflx' }
      ];
    }
    function relayReports() {
      return [
        { type: 'transport', selectedCandidatePairId: 'p1' },
        { id: 'p1', type: 'candidate-pair', selected: true, localCandidateId: 'a', remoteCandidateId: 'b' },
        { id: 'a', candidateType: 'relay' },
        { id: 'b', candidateType: 'host' }
      ];
    }
    function nullReports() {
      return [{}];
    }
    function createGuestRouteLobby(hostLobby, clk, name) {
      var roomId = hostLobby.state().roomId;
      return LTS.netlobby.createGuestLobby({
        roomCode: roomId, name: name,
        Peer: FakePeer,
        now: function () { return clk.v; },
        onChange: function () {},
        onEvent: function () {}
      });
    }
    function stepBothRoute(lobby, gl, clk) {
      pump();
      lobby.tick();
      gl.tick();
      pump();
      clk.v = clk.v + 33;
    }
    function waitGuestWaiting(lobby, gl, clk, maxSteps) {
      var steps = 0;
      while (steps < maxSteps) {
        stepBothRoute(lobby, gl, clk);
        steps = steps + 1;
        if (gl.state().status === 'waiting') { break; }
      }
      return steps;
    }

    // ---- L-7b-1 初回取得（heartbeat で即時 getRoute、room に route 反映）----
    (function () {
      var clk = { v: 0 };
      var lobby = LTS.netlobby.createHostLobby({
        maxGuests: 1, now: function () { return clk.v; }, random: function () { return 0; },
        Peer: FakePeer, onChange: function () {}
      });
      pump(); pump();
      check(lobby.state().status === 'open', 'L-7b-1 host open');
      var gl = createGuestRouteLobby(lobby, clk, 'g0');
      var steps = waitGuestWaiting(lobby, gl, clk, 200);
      check(gl.state().status === 'waiting', 'L-7b-1 ゲスト waiting (steps=' + steps + ')');
      check(lobby.state().guests.length === 1, 'L-7b-1 ゲスト参加 1件');

      var getStatsCalls = 0;
      var pendings = [];
      FakeDC.defaultPeerConnection.getStats = function () {
        getStatsCalls++;
        var p = makePending();
        pendings.push(p);
        return p;
      };

      lobby.heartbeat();
      check(getStatsCalls === 1, 'L-7b-1 初回 heartbeat で getRoute 1回 (実際=' + getStatsCalls + ')');

      pendings[0].fireOk(directReports());
      pump();

      var hostSlot = lobby.roomState().slots[1];
      check(hostSlot.route === 'direct', 'L-7b-1 host roomState スロット route=direct (実際=' + JSON.stringify(hostSlot.route) + ')');
      var guestRoom = gl.state().room;
      check(guestRoom !== null && guestRoom.slots.length >= 2 && guestRoom.slots[1].route === 'direct',
        'L-7b-1 ゲスト受信 room スロット route=direct (実際=' + JSON.stringify(guestRoom && guestRoom.slots) + ')');

      var rs = lobby.routes();
      check(rs.length === 1 && rs[0].route === 'direct' && rs[0].rttMs === 50,
        'L-7b-1 routes()=[{direct,50}] (実際=' + JSON.stringify(rs) + ')');

      FakeDC.defaultPeerConnection.getStats = origGetStats;
      lobby.destroy();
      gl.destroy();
    })();

    // ---- L-7b-2 3秒未満は再取得しない ----
    (function () {
      var clk = { v: 0 };
      var lobby = LTS.netlobby.createHostLobby({
        maxGuests: 1, now: function () { return clk.v; }, random: function () { return 0; },
        Peer: FakePeer, onChange: function () {}
      });
      pump(); pump();
      var gl = createGuestRouteLobby(lobby, clk, 'g0');
      waitGuestWaiting(lobby, gl, clk, 200);

      var getStatsCalls = 0;
      var pendings = [];
      FakeDC.defaultPeerConnection.getStats = function () {
        getStatsCalls++;
        var p = makePending();
        pendings.push(p);
        return p;
      };

      lobby.heartbeat();
      pendings[0].fireOk(directReports());
      pump();
      var callsAfterFirst = getStatsCalls;

      clk.v = clk.v + 2000;  // 3秒未満
      lobby.heartbeat();
      check(getStatsCalls === callsAfterFirst, 'L-7b-2 3秒未満は getRoute 再呼出しなし (前=' + callsAfterFirst + ' 後=' + getStatsCalls + ')');

      FakeDC.defaultPeerConnection.getStats = origGetStats;
      lobby.destroy();
      gl.destroy();
    })();

    // ---- L-7b-3 direct/relay の反映 ----
    (function () {
      var clk = { v: 0 };
      var lobby = LTS.netlobby.createHostLobby({
        maxGuests: 1, now: function () { return clk.v; }, random: function () { return 0; },
        Peer: FakePeer, onChange: function () {}
      });
      pump(); pump();
      var gl = createGuestRouteLobby(lobby, clk, 'g0');
      waitGuestWaiting(lobby, gl, clk, 200);

      var pendings = [];
      FakeDC.defaultPeerConnection.getStats = function () {
        var p = makePending();
        pendings.push(p);
        return p;
      };

      lobby.heartbeat();
      pendings[0].fireOk(relayReports());
      pump();

      var hostSlot = lobby.roomState().slots[1];
      check(hostSlot.route === 'relay', 'L-7b-3 host roomState スロット route=relay (実際=' + JSON.stringify(hostSlot.route) + ')');
      var guestRoom = gl.state().room;
      check(guestRoom !== null && guestRoom.slots.length >= 2 && guestRoom.slots[1].route === 'relay',
        'L-7b-3 ゲスト受信 room スロット route=relay (実際=' + JSON.stringify(guestRoom && guestRoom.slots) + ')');

      FakeDC.defaultPeerConnection.getStats = origGetStats;
      lobby.destroy();
      gl.destroy();
    })();

    // ---- L-7b-4 roomState と room 受信内容の一致 ----
    (function () {
      var clk = { v: 0 };
      var lobby = LTS.netlobby.createHostLobby({
        maxGuests: 1, now: function () { return clk.v; }, random: function () { return 0; },
        Peer: FakePeer, onChange: function () {}
      });
      pump(); pump();
      var gl = createGuestRouteLobby(lobby, clk, 'g0');
      waitGuestWaiting(lobby, gl, clk, 200);

      var pendings = [];
      FakeDC.defaultPeerConnection.getStats = function () {
        var p = makePending();
        pendings.push(p);
        return p;
      };

      lobby.heartbeat();
      pendings[0].fireOk(directReports());
      pump();

      var hostRoute = lobby.roomState().slots[1].route;
      var guestRoute = gl.state().room.slots[1].route;
      check(hostRoute === 'direct' && guestRoute === 'direct' && hostRoute === guestRoute,
        'L-7b-4 roomState と room 受信内容が一致 route=' + String(hostRoute));

      FakeDC.defaultPeerConnection.getStats = origGetStats;
      lobby.destroy();
      gl.destroy();
    })();

    // ---- L-7b-5 未判定は route プロパティを付けない ----
    (function () {
      var clk = { v: 0 };
      var lobby = LTS.netlobby.createHostLobby({
        maxGuests: 1, now: function () { return clk.v; }, random: function () { return 0; },
        Peer: FakePeer, onChange: function () {}
      });
      pump(); pump();
      var gl = createGuestRouteLobby(lobby, clk, 'g0');
      waitGuestWaiting(lobby, gl, clk, 200);

      var pendings = [];
      FakeDC.defaultPeerConnection.getStats = function () {
        var p = makePending();
        pendings.push(p);
        return p;
      };

      lobby.heartbeat();
      pendings[0].fireOk(nullReports());
      pump();

      var hostSlot = lobby.roomState().slots[1];
      check(hostSlot.route === undefined && ('route' in hostSlot) === false,
        'L-7b-5 host スロット route プロパティなし (実際=' + JSON.stringify(hostSlot) + ')');
      var guestRoom = gl.state().room;
      var gslot = guestRoom && guestRoom.slots[1];
      check(gslot.route === undefined && ('route' in gslot) === false,
        'L-7b-5 ゲスト受信 room スロット route プロパティなし (実際=' + JSON.stringify(gslot) + ')');

      var rs = lobby.routes();
      check(rs.length === 1 && rs[0].route === null && rs[0].rttMs === null,
        'L-7b-5 routes()=[{null,null}] (実際=' + JSON.stringify(rs) + ')');

      FakeDC.defaultPeerConnection.getStats = origGetStats;
      lobby.destroy();
      gl.destroy();
    })();

    // ---- L-7b-6 null で保持（前の route 値を保持し、rttMs だけ更新）----
    (function () {
      var clk = { v: 0 };
      var lobby = LTS.netlobby.createHostLobby({
        maxGuests: 1, now: function () { return clk.v; }, random: function () { return 0; },
        Peer: FakePeer, onChange: function () {}
      });
      pump(); pump();
      var gl = createGuestRouteLobby(lobby, clk, 'g0');
      waitGuestWaiting(lobby, gl, clk, 200);

      var pendings = [];
      FakeDC.defaultPeerConnection.getStats = function () {
        var p = makePending();
        pendings.push(p);
        return p;
      };

      lobby.heartbeat();
      pendings[0].fireOk(directReports());
      pump();
      check(lobby.roomState().slots[1].route === 'direct', 'L-7b-6 1回目 route=direct');

      clk.v = clk.v + 4000;  // 3秒以上経過
      lobby.heartbeat();
      pendings[1].fireOk(nullReports());
      pump();

      check(lobby.roomState().slots[1].route === 'direct', 'L-7b-6 null 後も route=direct を保持 (実際=' + String(lobby.roomState().slots[1].route) + ')');
      var rs = lobby.routes();
      check(rs.length === 1 && rs[0].route === 'direct' && rs[0].rttMs === null,
        'L-7b-6 routes()=[{direct,null}] (実際=' + JSON.stringify(rs) + ')');

      FakeDC.defaultPeerConnection.getStats = origGetStats;
      lobby.destroy();
      gl.destroy();
    })();

    // ---- L-7b-7 rttMs のみの変化では route 表示は変わらない（rttMs は更新）----
    (function () {
      var clk = { v: 0 };
      var lobby = LTS.netlobby.createHostLobby({
        maxGuests: 1, now: function () { return clk.v; }, random: function () { return 0; },
        Peer: FakePeer, onChange: function () {}
      });
      pump(); pump();
      var gl = createGuestRouteLobby(lobby, clk, 'g0');
      waitGuestWaiting(lobby, gl, clk, 200);

      var pendings = [];
      FakeDC.defaultPeerConnection.getStats = function () {
        var p = makePending();
        pendings.push(p);
        return p;
      };

      var direct90Reports = [
        { type: 'transport', selectedCandidatePairId: 'p1' },
        { id: 'p1', type: 'candidate-pair', selected: true, localCandidateId: 'a', remoteCandidateId: 'b', currentRoundTripTime: 0.09 },
        { id: 'a', candidateType: 'host' },
        { id: 'b', candidateType: 'srflx' }
      ];

      lobby.heartbeat();
      pendings[0].fireOk(directReports());
      pump();
      check(lobby.roomState().slots[1].route === 'direct', 'L-7b-7 1回目 route=direct');

      clk.v = clk.v + 4000;
      lobby.heartbeat();
      pendings[1].fireOk(direct90Reports);
      pump();

      check(lobby.roomState().slots[1].route === 'direct', 'L-7b-7 rttMs 変更後も route=direct (実際=' + String(lobby.roomState().slots[1].route) + ')');
      var rs = lobby.routes();
      check(rs.length === 1 && rs[0].route === 'direct' && rs[0].rttMs === 90,
        'L-7b-7 routes()=[{direct,90}] (実際=' + JSON.stringify(rs) + ')');

      FakeDC.defaultPeerConnection.getStats = origGetStats;
      lobby.destroy();
      gl.destroy();
    })();

    // ---- L-7b-8 変化なしでは再送しない ----
    (function () {
      var clk = { v: 0 };
      var lobby = LTS.netlobby.createHostLobby({
        maxGuests: 1, now: function () { return clk.v; }, random: function () { return 0; },
        Peer: FakePeer, onChange: function () {}
      });
      pump(); pump();
      var gl = createGuestRouteLobby(lobby, clk, 'g0');
      waitGuestWaiting(lobby, gl, clk, 200);

      var pendings = [];
      FakeDC.defaultPeerConnection.getStats = function () {
        var p = makePending();
        pendings.push(p);
        return p;
      };

      lobby.heartbeat();
      pendings[0].fireOk(directReports());
      pump();
      check(lobby.roomState().slots[1].route === 'direct', 'L-7b-8 1回目 route=direct');

      clk.v = clk.v + 4000;
      lobby.heartbeat();
      pendings[1].fireOk(directReports());
      pump();

      var rs = lobby.routes();
      check(rs.length === 1 && rs[0].route === 'direct' && rs[0].rttMs === 50,
        'L-7b-8 変化なし routes()=[{direct,50}] (実際=' + JSON.stringify(rs) + ')');

      FakeDC.defaultPeerConnection.getStats = origGetStats;
      lobby.destroy();
      gl.destroy();
    })();

    // ---- L-7b-9 保留中は対象外（pendingMode で保留ゲストは getRoute 呼出しなし）----
    (function () {
      var clk = { v: 0 };
      var lobby = LTS.netlobby.createHostLobby({
        maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
        Peer: FakePeer, pendingMode: true, onChange: function () {}
      });
      pump(); pump();
      check(lobby.state().status === 'open', 'L-7b-9 host open');

      var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
      var steps = stepJoinPhase(lobby, [g0], clk, 200);
      check(g0.results.length === 1 && g0.results[0].ok === true, 'L-7b-9 g0 join 成功');
      check(lobby.state().guests.length === 1, 'L-7b-9 受理済みゲスト 1件');

      var pendConn = null;
      LTS.peerlink.connect({
        hostId: lobby.state().roomId,
        Peer: FakePeer,
        onOpen: function (conn) { pendConn = conn; },
        onError: function () {}
      });
      var wait = 0;
      while (pendConn === null && wait < 50) { pump(); wait = wait + 1; }

      var getStatsCalls = 0;
      FakeDC.defaultPeerConnection.getStats = function () {
        getStatsCalls++;
        return makePending();
      };

      lobby.heartbeat();
      check(getStatsCalls === 1, 'L-7b-9 保留中ゲストは getRoute 対象外 (呼出し=' + getStatsCalls + ')');

      FakeDC.defaultPeerConnection.getStats = origGetStats;
      if (pendConn) { try { pendConn.close(); } catch (e) {} }
      g0.conn.close();
      pump();
      lobby.tick();
      pump();
      lobby.destroy();
    })();

    // ---- L-7b-10 kick 後の遅い完了を無視 ----
    (function () {
      var clk = { v: 0 };
      var lobby = LTS.netlobby.createHostLobby({
        maxGuests: 1, now: function () { return clk.v; }, random: function () { return 0; },
        Peer: FakePeer, onChange: function () {}
      });
      pump(); pump();
      var gl = createGuestRouteLobby(lobby, clk, 'g0');
      waitGuestWaiting(lobby, gl, clk, 200);

      var pid = lobby.state().guests[0].peerId;

      var pendings = [];
      FakeDC.defaultPeerConnection.getStats = function () {
        var p = makePending();
        pendings.push(p);
        return p;
      };

      lobby.heartbeat();
      check(lobby.state().guests.length === 1, 'L-7b-10 kick 前 guests 1件');

      lobby.kickGuest(pid);
      check(lobby.state().guests.length === 0, 'L-7b-10 kick 後 guests 0件');

      clk.v = clk.v + 4000;
      lobby.heartbeat();

      pendings[0].fireOk(directReports());
      pump();

      var rs = lobby.routes();
      check(rs.length === 0, 'L-7b-10 kick 後 routes() は空 (実際=' + JSON.stringify(rs) + ')');

      FakeDC.defaultPeerConnection.getStats = origGetStats;
      gl.destroy();
      lobby.destroy();
    })();

    // ---- L-7b-11 playing 中に取得して returnToRoom 後の room に載る ----
    (function () {
      LTS.rng.setSource(mulberry32(1));
      var clk = { v: 0 };
      var lobby = LTS.netlobby.createHostLobby({
        maxGuests: 1, now: function () { return clk.v; }, random: function () { return 0; },
        Peer: FakePeer, onChange: function () {}
      });
      pump(); pump();
      var gl = createGuestRouteLobby(lobby, clk, 'g0');
      waitGuestWaiting(lobby, gl, clk, 200);

      var sess = lobby.start(makeSettings(3));
      check(sess !== null, 'L-7b-11 start 成功');
      check(lobby.state().status === 'playing', 'L-7b-11 status=playing');

      var pendings = [];
      FakeDC.defaultPeerConnection.getStats = function () {
        var p = makePending();
        pendings.push(p);
        return p;
      };

      lobby.heartbeat();
      pendings[0].fireOk(directReports());
      pump();

      check(lobby.returnToRoom(), 'L-7b-11 returnToRoom 成功');
      pump();
      gl.tick();

      var guestRoom = gl.state().room;
      check(guestRoom !== null && guestRoom.slots.length >= 2 && guestRoom.slots[1].route === 'direct',
        'L-7b-11 returnToRoom 後 room スロット route=direct (実際=' + JSON.stringify(guestRoom && guestRoom.slots) + ')');

      sess.destroy();
      FakeDC.defaultPeerConnection.getStats = origGetStats;
      lobby.destroy();
      gl.destroy();
    })();

    // ---- L-7b-12 routes() の並びとコピー ----
    (function () {
      var clk = { v: 0 };
      var lobby = LTS.netlobby.createHostLobby({
        maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
        Peer: FakePeer, onChange: function () {}
      });
      pump(); pump();
      var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
      var g1 = connectGuest(lobby.state().roomId, clk, 'g1');
      var steps = stepJoinPhase(lobby, [g0, g1], clk, 200);
      check(lobby.state().guests.length === 2, 'L-7b-12 ゲスト 2件');

      var pendings = [];
      FakeDC.defaultPeerConnection.getStats = function () {
        var p = makePending();
        pendings.push(p);
        return p;
      };

      lobby.heartbeat();
      pendings[0].fireOk(directReports());
      pendings[1].fireOk(relayReports());
      pump();

      var rs = lobby.routes();
      check(rs.length === 2, 'L-7b-12 routes() 長さ=2 (実際=' + rs.length + ')');
      check(rs[0].route === 'direct' && rs[1].route === 'relay',
        'L-7b-12 参加順に route が並ぶ (実際=' + JSON.stringify(rs) + ')');

      rs[0].route = 'relay';
      rs.push({ route: 'direct', rttMs: 1 });
      var rs2 = lobby.routes();
      check(rs2.length === 2 && rs2[0].route === 'direct' && rs2[1].route === 'relay',
        'L-7b-12 書き換え後も内部不変 (実際=' + JSON.stringify(rs2) + ')');

      FakeDC.defaultPeerConnection.getStats = origGetStats;
      g0.conn.close();
      g1.conn.close();
      pump();
      lobby.tick();
      pump();
      lobby.destroy();
    })();

    // ---- L-7b-13 destroy 後 ----
    (function () {
      var clk = { v: 0 };
      var lobby = LTS.netlobby.createHostLobby({
        maxGuests: 1, now: function () { return clk.v; }, random: function () { return 0; },
        Peer: FakePeer, onChange: function () {}
      });
      pump(); pump();
      var gl = createGuestRouteLobby(lobby, clk, 'g0');
      waitGuestWaiting(lobby, gl, clk, 200);

      lobby.destroy();
      check(lobby.routes().length === 0, 'L-7b-13 destroy 後 routes() は空配列 (実際=' + lobby.routes().length + ')');

      gl.destroy();
    })();

  } finally {
    FakeDC.prototype.peerConnection = origPeerConn;
    FakeDC.defaultPeerConnection = origDefaultPeerConn;
  }
});

// ============================================================
// L-7c SYNC_MODE 切り替え（段階7-2a netlobby）
// ============================================================
countGroup('L-7c SYNC_MODE 切り替え', function () {
  var origSyncMode = C.SYNC_MODE;
  var origCreateHost = LTS.netsession.createHost;
  var captured = null;
  LTS.netsession.createHost = function (opts) {
    captured = { syncMode: opts.syncMode, graceCycles: opts.graceCycles };
    return origCreateHost(opts);
  };

  try {
    // (a) 既定は grace（C.SYNC_MODE を変更しない）
    (function () {
      var clk = { v: 0 };
      var lobby = LTS.netlobby.createHostLobby({
        maxGuests: 1, now: function () { return clk.v; }, random: function () { return 0; },
        Peer: FakePeer, onChange: function () {}
      });
      pump(); pump();
      check(lobby.state().status === 'open', 'L-7c(a) status=open (実際=' + lobby.state().status + ')');

      var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
      var steps = stepJoinPhase(lobby, [g0], clk, 200);
      check(g0.results.length === 1 && g0.results[0].ok === true, 'L-7c(a) ゲスト join 成功 (steps=' + steps + ')');

      LTS.rng.setSource(mulberry32(1));
      var sess = lobby.start(makeSettings(2));
      check(sess !== null, 'L-7c(a) start 成功');
      check(captured !== null && captured.syncMode === 'grace', 'L-7c(a) 既定 syncMode=grace (実際=' + String(captured && captured.syncMode) + ')');
      check(captured !== null && captured.graceCycles === C.SYNC_GRACE_CYCLES, 'L-7c(a) graceCycles=' + C.SYNC_GRACE_CYCLES + ' (実際=' + String(captured && captured.graceCycles) + ')');

      sess.destroy();
      lobby.destroy();
    })();

    // (b) 明示的に strict を指定すると strict になる
    C.SYNC_MODE = 'strict';
    (function () {
      var clk = { v: 0 };
      var lobby = LTS.netlobby.createHostLobby({
        maxGuests: 1, now: function () { return clk.v; }, random: function () { return 0; },
        Peer: FakePeer, onChange: function () {}
      });
      pump(); pump();
      check(lobby.state().status === 'open', 'L-7c(b) status=open (実際=' + lobby.state().status + ')');

      var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
      var steps = stepJoinPhase(lobby, [g0], clk, 200);
      check(g0.results.length === 1 && g0.results[0].ok === true, 'L-7c(b) ゲスト join 成功 (steps=' + steps + ')');

      LTS.rng.setSource(mulberry32(3));
      var sess = lobby.start(makeSettings(2));
      check(sess !== null, 'L-7c(b) start 成功');
      check(captured !== null && captured.syncMode === 'strict', 'L-7c(b) 明示 strict syncMode=strict (実際=' + String(captured && captured.syncMode) + ')');
      check(captured !== null && captured.graceCycles === C.SYNC_GRACE_CYCLES, 'L-7c(b) graceCycles=' + C.SYNC_GRACE_CYCLES + ' (実際=' + String(captured && captured.graceCycles) + ')');

      sess.destroy();
      lobby.destroy();
    })();

    // (c) 設定値を grace に戻す
    C.SYNC_MODE = 'grace';
    check(C.SYNC_MODE === 'grace', 'L-7c(c) SYNC_MODE 復元 grace (実際=' + C.SYNC_MODE + ')');

  } finally {
    LTS.netsession.createHost = origCreateHost;
    C.SYNC_MODE = origSyncMode;
  }
});

// ============================================================
// 段階7-B8a: 複数ホスト行(L=2 / L=3)
// ============================================================

// ホスト行 rows のロビーを作り、open になるまで pump を進めて返す。
function multiHostLobby(rows, clk, maxGuests) {
  var lobby = LTS.netlobby.createHostLobby({
    maxGuests: maxGuests,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    getHostSlots: function () { return rows.slice(); },
    onChange: function () {}
  });
  pump(); pump();
  return lobby;
}

countGroup('B8a-1 開始条件の境界(L=2)', function () {
  // L=2、ゲスト1人。count = ゲスト数 + L = 3 は開始できる。その1つ下の count=2 は too-many-guests
  (function () {
    var clk = { v: 250000 };
    LTS.rng.setSource(mulberry32(31));
    var rows = [
      { name: 'ホストA', control: 'arrows', colorIdx: 0 },
      { name: 'ホストB', control: 'wasd', colorIdx: 2 }
    ];
    var lobby = multiHostLobby(rows, clk, 2);
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    waitRoom(lobby, g0, clk, 200);
    check(lobby.state().guests.length === 1, 'B8a-1 前提 guests 1件 (実際=' + lobby.state().guests.length + ')');

    // 1つ下の count=2 は start できない
    var s2 = lobby.start(makeSettings(2));
    check(s2 === null, 'B8a-1a start(count=2) は null');
    check(lobby.state().error === 'too-many-guests', 'B8a-1a start(count=2) error=too-many-guests (実際=' + String(lobby.state().error) + ')');
    check(lobby.state().status === 'open', 'B8a-1a status は open のまま (実際=' + lobby.state().status + ')');

    // 1つ下の count=2 は requestStart できない
    check(lobby.requestStart(makeSettings(2)) === false, 'B8a-1b requestStart(count=2) は false');
    check(lobby.state().error === 'too-many-guests', 'B8a-1b requestStart(count=2) error=too-many-guests (実際=' + String(lobby.state().error) + ')');
    check(lobby.state().status === 'open', 'B8a-1b status は open のまま (実際=' + lobby.state().status + ')');

    // 1つ下の count=2 は requestReadyStart できない（confirm 後）
    check(lobby.confirm() === true, 'B8a-1c confirm → true');
    check(lobby.requestReadyStart(makeSettings(2)) === false, 'B8a-1c requestReadyStart(count=2) は false');
    check(lobby.state().error === 'too-many-guests', 'B8a-1c requestReadyStart(count=2) error=too-many-guests (実際=' + String(lobby.state().error) + ')');
    check(lobby.state().status === 'open', 'B8a-1c status は open のまま (実際=' + lobby.state().status + ')');

    // 境界の count=3 は開始できる
    var s3 = lobby.start(makeSettings(3));
    check(s3 !== null, 'B8a-1d start(count=3) は非 null');
    if (s3 !== null) { s3.destroy(); }
    cleanup(lobby, g0);
  })();

  // L=2、ゲスト1人で requestStart(count=3) 成功後、予告中に2人目のゲストが参加すると
  // 期限到達時の再確認で too-many-guests になり、開始しない
  (function () {
    var clk = { v: 250000 };
    LTS.rng.setSource(mulberry32(32));
    var rows = [
      { name: 'ホストA', control: 'arrows', colorIdx: 0 },
      { name: 'ホストB', control: 'wasd', colorIdx: 2 }
    ];
    var lobby = multiHostLobby(rows, clk, 2);
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    waitRoom(lobby, g0, clk, 200);
    check(lobby.requestStart(makeSettings(3)) === true, 'B8a-1e requestStart(count=3, ゲスト1人) → true');
    check(lobby.state().status === 'starting', 'B8a-1e status=starting (実際=' + lobby.state().status + ')');
    var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
    waitRoom(lobby, g1, clk, 200);
    check(lobby.state().guests.length === 2, 'B8a-1e 予告中にゲスト2人 (実際=' + lobby.state().guests.length + ')');
    // 予告の期限まで進める（noticeSec 既定 5 秒）
    clk.v = clk.v + 5000;
    pump(); lobby.tick(); pump();
    check(lobby.state().status === 'open', 'B8a-1e 期限到達で open に戻る (実際=' + lobby.state().status + ')');
    check(lobby.state().error === 'too-many-guests', 'B8a-1e error=too-many-guests (実際=' + String(lobby.state().error) + ')');
    check(lobby.takeSession() === null, 'B8a-1e session は作られない');
    check(lobby.roundsPlayed() === 0, 'B8a-1e roundsPlayed は 0 のまま (実際=' + lobby.roundsPlayed() + ')');
    cleanup(lobby, g0);
    cleanup(lobby, g1);
  })();
});

countGroup('B8a-2 開始条件の境界(L=3)', function () {
  // L=3、ゲスト1人。count = 3 + 1 = 4 は開始できる。count=3 は too-many-guests
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(33));
  var rows = [
    { name: 'ホストA', control: 'arrows', colorIdx: 0 },
    { name: 'ホストB', control: 'wasd', colorIdx: 1 },
    { name: 'ホストC', control: 'ijkl', colorIdx: 2 }
  ];
  var lobby = multiHostLobby(rows, clk, 2);
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.state().guests.length === 1, 'B8a-2 前提 guests 1件 (実際=' + lobby.state().guests.length + ')');
  check(lobby.roomState().slots.length === 4, 'B8a-2 スロットは ホスト3+ゲスト1 (実際=' + lobby.roomState().slots.length + ')');

  var s3 = lobby.start(makeSettings(3));
  check(s3 === null, 'B8a-2a start(count=3) は null');
  check(lobby.state().error === 'too-many-guests', 'B8a-2a start(count=3) error=too-many-guests (実際=' + String(lobby.state().error) + ')');
  check(lobby.requestStart(makeSettings(3)) === false, 'B8a-2b requestStart(count=3) は false');
  check(lobby.state().error === 'too-many-guests', 'B8a-2b requestStart(count=3) error=too-many-guests (実際=' + String(lobby.state().error) + ')');

  var s4 = lobby.start(makeSettings(4));
  check(s4 !== null, 'B8a-2c start(count=4) は非 null');
  if (s4 !== null) { s4.destroy(); }
  cleanup(lobby, g0);
});

countGroup('B8a-3 launch 反映(L=2): ID ごとの name/isHuman/control/colorIdx とゲストの yourIds', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(41));
  var rows = [
    { name: 'ホストA', control: 'arrows', colorIdx: 0 },
    { name: 'ホストB', control: 'wasd', colorIdx: 2 }
  ];
  var lobby = multiHostLobby(rows, clk, 2);
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(g0.results.length === 1 && g0.results[0].ok === true, 'B8a-3 g0 join 成功 (steps=' + steps + ')');
  check(lobby.roomState().slots.length === 3, 'B8a-3 スロットは ホスト2+ゲスト1 (実際=' + lobby.roomState().slots.length + ')');
  check(lobby.roomState().slots[2].colorIdx === 1, 'B8a-3 前提 g0 の色は未使用最小の1 (実際=' + lobby.roomState().slots[2].colorIdx + ')');
  check(lobby.confirm() === true, 'B8a-3 confirm → true');

  var settings = { count: 3, showPersonality: false, players: [
    { name: 'P0', colorIdx: 5, control: 'arrows', isHuman: true },
    { name: 'P1', colorIdx: 5, control: 'arrows', isHuman: true },
    { name: 'P2', colorIdx: 5, control: 'arrows', isHuman: false }
  ]};
  var sess = lobby.start(settings);
  check(sess !== null, 'B8a-3 start 非 null');
  if (sess !== null) {
    var ps = sess.state.players;
    check(ps.length === 3, 'B8a-3 players 3人 (実際=' + ps.length + ')');
    check(ps[0].name === 'P0', 'B8a-3 ID0 name=P0 (実際=' + ps[0].name + ')');
    check(ps[0].isHuman === true, 'B8a-3 ID0 isHuman=true (実際=' + ps[0].isHuman + ')');
    check(ps[0].control === 'arrows', 'B8a-3 ID0 control=arrows (実際=' + ps[0].control + ')');
    check(ps[0].colorIdx === 0, 'B8a-3 ID0 colorIdx=0 (実際=' + ps[0].colorIdx + ')');
    check(ps[1].name === 'P1', 'B8a-3 ID1 name=P1 (実際=' + ps[1].name + ')');
    check(ps[1].isHuman === true, 'B8a-3 ID1 isHuman=true (実際=' + ps[1].isHuman + ')');
    check(ps[1].control === 'wasd', 'B8a-3 ID1 control=wasd (実際=' + ps[1].control + ')');
    check(ps[1].colorIdx === 2, 'B8a-3 ID1 colorIdx=2 (実際=' + ps[1].colorIdx + ')');
    check(ps[2].name === 'g0', 'B8a-3 ID2 name=g0 (実際=' + ps[2].name + ')');
    check(ps[2].isHuman === true, 'B8a-3 ID2 isHuman=true (実際=' + ps[2].isHuman + ')');
    check(ps[2].control === 'arrows', 'B8a-3 ID2 control=arrows (実際=' + ps[2].control + ')');
    check(ps[2].colorIdx === 1, 'B8a-3 ID2 colorIdx=1 (実際=' + ps[2].colorIdx + ')');
    // yourIds はゲストの init 処理後（client.tick）に確定する
    pump();
    sess.tick();
    pump();
    if (g0.session) { g0.session.tick(); }
    pump();
    check(JSON.stringify(g0.session.client().yourIds) === JSON.stringify([2]), 'B8a-3 ゲスト g0 の yourIds=[2] (実際=' + JSON.stringify(g0.session.client().yourIds) + ')');
    sess.destroy();
  }
  lobby.destroy();
});

countGroup('B8a-4 launch 反映(L=3): ID ごとの name/isHuman/control/colorIdx とゲストの yourIds', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(42));
  var rows = [
    { name: 'ホストA', control: 'arrows', colorIdx: 0 },
    { name: 'ホストB', control: 'wasd', colorIdx: 1 },
    { name: 'ホストC', control: 'ijkl', colorIdx: 3 }
  ];
  var lobby = multiHostLobby(rows, clk, 2);
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(g0.results.length === 1 && g0.results[0].ok === true, 'B8a-4 g0 join 成功 (steps=' + steps + ')');
  check(lobby.roomState().slots.length === 4, 'B8a-4 スロットは ホスト3+ゲスト1 (実際=' + lobby.roomState().slots.length + ')');
  check(lobby.roomState().slots[3].colorIdx === 2, 'B8a-4 前提 g0 の色は未使用最小の2 (実際=' + lobby.roomState().slots[3].colorIdx + ')');
  check(lobby.confirm() === true, 'B8a-4 confirm → true');

  var settings = { count: 4, showPersonality: false, players: [
    { name: 'P0', colorIdx: 5, control: 'arrows', isHuman: true },
    { name: 'P1', colorIdx: 5, control: 'arrows', isHuman: true },
    { name: 'P2', colorIdx: 5, control: 'arrows', isHuman: true },
    { name: 'P3', colorIdx: 5, control: 'arrows', isHuman: false }
  ]};
  var sess = lobby.start(settings);
  check(sess !== null, 'B8a-4 start 非 null');
  if (sess !== null) {
    var ps = sess.state.players;
    check(ps.length === 4, 'B8a-4 players 4人 (実際=' + ps.length + ')');
    check(ps[0].isHuman === true && ps[0].control === 'arrows' && ps[0].colorIdx === 0, 'B8a-4 ID0 isHuman=true control=arrows colorIdx=0 (実際=' + JSON.stringify([ps[0].isHuman, ps[0].control, ps[0].colorIdx]) + ')');
    check(ps[1].isHuman === true && ps[1].control === 'wasd' && ps[1].colorIdx === 1, 'B8a-4 ID1 isHuman=true control=wasd colorIdx=1 (実際=' + JSON.stringify([ps[1].isHuman, ps[1].control, ps[1].colorIdx]) + ')');
    check(ps[2].name === 'P2' && ps[2].isHuman === true && ps[2].control === 'ijkl' && ps[2].colorIdx === 3, 'B8a-4 ID2 name=P2 isHuman=true control=ijkl colorIdx=3 (実際=' + JSON.stringify([ps[2].name, ps[2].isHuman, ps[2].control, ps[2].colorIdx]) + ')');
    check(ps[3].name === 'g0' && ps[3].isHuman === true && ps[3].control === 'arrows' && ps[3].colorIdx === 2, 'B8a-4 ID3 name=g0 isHuman=true control=arrows colorIdx=2 (実際=' + JSON.stringify([ps[3].name, ps[3].isHuman, ps[3].control, ps[3].colorIdx]) + ')');
    // yourIds はゲストの init 処理後（client.tick）に確定する
    pump();
    sess.tick();
    pump();
    if (g0.session) { g0.session.tick(); }
    pump();
    check(JSON.stringify(g0.session.client().yourIds) === JSON.stringify([3]), 'B8a-4 ゲスト g0 の yourIds=[3] (実際=' + JSON.stringify(g0.session.client().yourIds) + ')');
    sess.destroy();
  }
  lobby.destroy();
});

countGroup('B8a-5 setHostOwn の添字(省略/範囲外/非整数)・操作タイプの重複拒否・cpu の複数指定(L=2)', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(51));
  var rows = [
    { name: 'ホストA', control: 'arrows', colorIdx: 0 },
    { name: 'ホストB', control: 'wasd', colorIdx: 2 }
  ];
  var lobby = multiHostLobby(rows, clk, 2);
  check(lobby.state().status === 'open', 'B8a-5 前提 status=open (実際=' + lobby.state().status + ')');

  // 添字の省略は行0
  check(lobby.setHostOwn({ control: 'ijkl' }) === true, 'B8a-5a 添字省略 control=ijkl → true');
  check(lobby.roomState().slots[0].control === 'ijkl', 'B8a-5a 添字省略は行0に反映 (実際=' + lobby.roomState().slots[0].control + ')');
  check(lobby.roomState().slots[1].control === 'wasd', 'B8a-5a 行1は不変 (実際=' + lobby.roomState().slots[1].control + ')');

  // 範囲外・非整数の添字は false で何も変えない
  check(lobby.setHostOwn({ control: 'arrows' }, 2) === false, 'B8a-5b 添字2(範囲外) → false');
  check(lobby.setHostOwn({ control: 'arrows' }, -1) === false, 'B8a-5b 添字-1(範囲外) → false');
  check(lobby.setHostOwn({ control: 'arrows' }, 1.5) === false, 'B8a-5b 添字1.5(非整数) → false');
  check(lobby.setHostOwn({ control: 'arrows' }, NaN) === false, 'B8a-5b 添字NaN(非整数) → false');
  check(lobby.setHostOwn({ control: 'arrows' }, '1') === false, 'B8a-5b 添字"1"(数値でない) → false');
  check(lobby.roomState().slots[0].control === 'ijkl' && lobby.roomState().slots[1].control === 'wasd', 'B8a-5b 拒否後も control 不変 (実際=' + lobby.roomState().slots[0].control + ',' + lobby.roomState().slots[1].control + ')');

  // 操作タイプの重複拒否（cpu 以外は他のホスト行と同じにできない）
  check(lobby.setHostOwn({ control: 'wasd' }, 0) === false, 'B8a-5c 行0に wasd(行1と重複) → false');
  check(lobby.setHostOwn({ control: 'ijkl' }, 1) === false, 'B8a-5c 行1に ijkl(行0と重複) → false');
  check(lobby.roomState().slots[0].control === 'ijkl' && lobby.roomState().slots[1].control === 'wasd', 'B8a-5c 重複拒否後も control 不変 (実際=' + lobby.roomState().slots[0].control + ',' + lobby.roomState().slots[1].control + ')');

  // 'cpu' は複数行に指定できる
  check(lobby.setHostOwn({ control: 'cpu' }, 0) === true, 'B8a-5d 行0に cpu → true');
  check(lobby.setHostOwn({ control: 'cpu' }, 1) === true, 'B8a-5d 行1に cpu(複数指定) → true');
  check(lobby.roomState().slots[0].control === 'cpu' && lobby.roomState().slots[1].control === 'cpu', 'B8a-5d 両行 control=cpu (実際=' + lobby.roomState().slots[0].control + ',' + lobby.roomState().slots[1].control + ')');
  lobby.destroy();
});

countGroup('B8a-6 ホスト行1 の cpu: launch で isHuman=false / name に (CPU) / 試合後の counted(L=2)', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(61));
  var rows = [
    { name: 'ホストA', control: 'arrows', colorIdx: 0 },
    { name: 'ホストB', control: 'wasd', colorIdx: 2 }
  ];
  var lobby = multiHostLobby(rows, clk, 1);
  var g0 = connectGuest(lobby.state().roomId, clk, 'g0');
  var steps = stepJoinPhase(lobby, [g0], clk, 200);
  check(g0.results.length === 1 && g0.results[0].ok === true, 'B8a-6 g0 join 成功 (steps=' + steps + ')');
  check(lobby.setHostOwn({ control: 'cpu' }, 1) === true, 'B8a-6 行1に cpu → true');
  check(lobby.roomState().slots[1].control === 'cpu', 'B8a-6 roomState 行1 control=cpu (実際=' + lobby.roomState().slots[1].control + ')');
  check(lobby.roomState().slots[0].control === 'arrows', 'B8a-6 roomState 行0 control=arrows のまま (実際=' + lobby.roomState().slots[0].control + ')');
  check(lobby.confirm() === true, 'B8a-6 confirm → true');

  var settings = { count: 3, showPersonality: false, players: [
    { name: 'ホストA', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'ホストB', colorIdx: 1, control: 'arrows', isHuman: true },
    { name: 'CPU-3', colorIdx: 2, control: 'arrows', isHuman: false }
  ]};
  var sess = lobby.start(settings);
  check(sess !== null, 'B8a-6 start 非 null');
  if (sess !== null) {
    var ps = sess.state.players;
    check(ps[1].isHuman === false, 'B8a-6 players[1].isHuman===false (実際=' + ps[1].isHuman + ')');
    check(ps[1].name === 'ホストB(CPU)', 'B8a-6 players[1].name に (CPU) (実際=' + ps[1].name + ')');
    check(ps[1].colorIdx === 2, 'B8a-6 players[1].colorIdx=2 (行1の色) (実際=' + ps[1].colorIdx + ')');
    check(ps[0].isHuman === true, 'B8a-6 players[0].isHuman===true (行0は不変) (実際=' + ps[0].isHuman + ')');
    check(ps[0].name === 'ホストA', 'B8a-6 players[0].name は (CPU) なし (実際=' + ps[0].name + ')');
    var r = tickToEnded(sess, [g0], clk, 30000);
    check(r.ended, 'B8a-6 試合終了 (loops=' + r.loops + ')');
    var record = lobby.buildLastMatchRecord();
    check(record !== null, 'B8a-6 record 非 null');
    if (record !== null) {
      check(record.entries.length === 3, 'B8a-6 entries 3 (実際=' + record.entries.length + ')');
      check(record.entries[0].counted === true, 'B8a-6 行0(人間) counted=true (実際=' + record.entries[0].counted + ')');
      check(record.entries[1].counted === false, 'B8a-6 行1(CPU) counted=false (実際=' + record.entries[1].counted + ')');
      check(record.entries[2].counted === true, 'B8a-6 ゲスト0 counted=true (実際=' + record.entries[2].counted + ')');
    }
    sess.destroy();
  }
  lobby.destroy();
});

countGroup('B8a-7 色の入れ替え: ホスト行どうし / ホストとゲスト(L=2)', function () {
  // ホスト行どうし: 行0(色0)が行1の色2を指定 → 行0=2、行1=0。getHostSlots の値(0,2)に戻らない
  (function () {
    var clk = { v: 250000 };
    LTS.rng.setSource(mulberry32(71));
    var rows = [
      { name: 'ホストA', control: 'arrows', colorIdx: 0 },
      { name: 'ホストB', control: 'wasd', colorIdx: 2 }
    ];
    var lobby = multiHostLobby(rows, clk, 1);
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    waitRoom(lobby, g0, clk, 200);
    check(lobby.roomState().slots[2].colorIdx === 1, 'B8a-7a 前提 ゲスト色=1 (実際=' + lobby.roomState().slots[2].colorIdx + ')');
    check(lobby.setHostOwn({ colorIdx: 2 }, 0) === true, 'B8a-7a 行0に色2 → true');
    var st = lobby.roomState();
    check(st.slots[0].colorIdx === 2, 'B8a-7a 行0 colorIdx=2 (実際=' + st.slots[0].colorIdx + ')');
    check(st.slots[1].colorIdx === 0, 'B8a-7a 行1 colorIdx=0 (実際=' + st.slots[1].colorIdx + ')');
    check(st.slots[2].colorIdx === 1, 'B8a-7a ゲスト色 1 は不変 (実際=' + st.slots[2].colorIdx + ')');
    check(slotsColorsUnique(st.slots), 'B8a-7a 全スロットの色が重複しない (実際=' + JSON.stringify(st.slots.map(function (s) { return s.colorIdx; })) + ')');
    // getHostSlots は元の値(0,2)のまま。再取得しても roomState は元に戻らない
    check(JSON.stringify(rows.map(function (r) { return r.colorIdx; })) === JSON.stringify([0, 2]), 'B8a-7a 前提 getHostSlots は元の値(0,2)のまま');
    var st2 = lobby.roomState();
    check(st2.slots[0].colorIdx === 2 && st2.slots[1].colorIdx === 0, 'B8a-7a 再取得しても getHostSlots の値に戻らない (実際=' + st2.slots[0].colorIdx + ',' + st2.slots[1].colorIdx + ')');
    cleanup(lobby, g0);
  })();

  // ホストとゲスト: 行1(色2)にゲストの色1を指定 → 行1=1、ゲスト=2。getHostSlots の値(0,2)に戻らない
  (function () {
    var clk = { v: 250000 };
    LTS.rng.setSource(mulberry32(72));
    var rows = [
      { name: 'ホストA', control: 'arrows', colorIdx: 0 },
      { name: 'ホストB', control: 'wasd', colorIdx: 2 }
    ];
    var lobby = multiHostLobby(rows, clk, 1);
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    waitRoom(lobby, g0, clk, 200);
    check(lobby.roomState().slots[2].colorIdx === 1, 'B8a-7b 前提 ゲスト色=1 (実際=' + lobby.roomState().slots[2].colorIdx + ')');
    check(lobby.setHostOwn({ colorIdx: 1 }, 1) === true, 'B8a-7b 行1にゲストの色1 → true');
    var st = lobby.roomState();
    check(st.slots[1].colorIdx === 1, 'B8a-7b 行1 colorIdx=1 (実際=' + st.slots[1].colorIdx + ')');
    check(st.slots[2].colorIdx === 2, 'B8a-7b ゲスト colorIdx=2 (実際=' + st.slots[2].colorIdx + ')');
    check(st.slots[0].colorIdx === 0, 'B8a-7b 行0 の色は不変 (実際=' + st.slots[0].colorIdx + ')');
    check(slotsColorsUnique(st.slots), 'B8a-7b 全スロットの色が重複しない (実際=' + JSON.stringify(st.slots.map(function (s) { return s.colorIdx; })) + ')');
    var st2 = lobby.roomState();
    check(st2.slots[1].colorIdx === 1 && st2.slots[2].colorIdx === 2, 'B8a-7b 再取得しても getHostSlots の値に戻らない (実際=' + st2.slots[1].colorIdx + ',' + st2.slots[2].colorIdx + ')');
    cleanup(lobby, g0);
  })();
});

countGroup('B8a-8 room の you(L=2/L=3)', function () {
  // L=2: g0 you=2, g1 you=3
  (function () {
    var clk = { v: 250000 };
    LTS.rng.setSource(mulberry32(81));
    var rows = [
      { name: 'ホストA', control: 'arrows', colorIdx: 0 },
      { name: 'ホストB', control: 'wasd', colorIdx: 2 }
    ];
    var lobby = multiHostLobby(rows, clk, 2);
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    var g1 = rawGuest(lobby.state().roomId, clk, 'g1');
    waitRoom(lobby, g0, clk, 200);
    waitRoom(lobby, g1, clk, 200);
    check(lobby.state().guests.length === 2, 'B8a-8 L=2 前提 guests 2件 (実際=' + lobby.state().guests.length + ')');
    var r0 = lastRoomOf(g0);
    var r1 = lastRoomOf(g1);
    check(r0 !== null && r0.you === 2, 'B8a-8 L=2 g0 you=2 (実際=' + String(r0 !== null ? r0.you : null) + ')');
    check(r1 !== null && r1.you === 3, 'B8a-8 L=2 g1 you=3 (実際=' + String(r1 !== null ? r1.you : null) + ')');
    cleanup(lobby, g0);
    cleanup(lobby, g1);
  })();

  // L=3: g0 you=3
  (function () {
    var clk = { v: 250000 };
    LTS.rng.setSource(mulberry32(82));
    var rows = [
      { name: 'ホストA', control: 'arrows', colorIdx: 0 },
      { name: 'ホストB', control: 'wasd', colorIdx: 1 },
      { name: 'ホストC', control: 'ijkl', colorIdx: 2 }
    ];
    var lobby = multiHostLobby(rows, clk, 2);
    var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
    waitRoom(lobby, g0, clk, 200);
    var r0 = lastRoomOf(g0);
    check(r0 !== null && r0.you === 3, 'B8a-8 L=3 g0 you=3 (実際=' + String(r0 !== null ? r0.you : null) + ')');
    check(r0 !== null && r0.slots.length === 4 && r0.slots[3].kind === 'guest' && r0.slots[3].name === 'g0', 'B8a-8 L=3 slots[3] が g0 (実際=' + (r0 !== null ? JSON.stringify(r0.slots[3]) : 'null') + ')');
    cleanup(lobby, g0);
  })();
});

countGroup('B8a-9 部屋に戻っても設定が保たれる(L=2)', function () {
  var clk = { v: 250000 };
  LTS.rng.setSource(mulberry32(91));
  var rows = [
    { name: 'ホストA', control: 'arrows', colorIdx: 0 },
    { name: 'ホストB', control: 'wasd', colorIdx: 2 }
  ];
  var lobby = multiHostLobby(rows, clk, 1);
  var g0 = rawGuest(lobby.state().roomId, clk, 'g0');
  waitRoom(lobby, g0, clk, 200);
  check(lobby.setHostOwn({ control: 'cpu', colorIdx: 3 }, 1) === true, 'B8a-9 行1に control=cpu / colorIdx=3 → true');
  check(lobby.roomState().slots[1].control === 'cpu' && lobby.roomState().slots[1].colorIdx === 3, 'B8a-9 設定直後 行1 control=cpu colorIdx=3 (実際=' + lobby.roomState().slots[1].control + ',' + lobby.roomState().slots[1].colorIdx + ')');
  check(lobby.confirm() === true, 'B8a-9 confirm → true');
  var settings = { count: 3, showPersonality: false, players: [
    { name: 'ホストA', colorIdx: 0, control: 'arrows', isHuman: true },
    { name: 'ホストB', colorIdx: 1, control: 'arrows', isHuman: true },
    { name: 'CPU-3', colorIdx: 2, control: 'arrows', isHuman: false }
  ]};
  var sess = lobby.start(settings);
  check(sess !== null, 'B8a-9 start 非 null');
  if (sess !== null) { sess.destroy(); }
  check(lobby.returnToRoom() === true, 'B8a-9 returnToRoom → true');
  check(lobby.state().status === 'open', 'B8a-9 status=open (実際=' + lobby.state().status + ')');
  var st = lobby.roomState();
  check(st.slots[1].control === 'cpu', 'B8a-9 行1 control=cpu 維持 (実際=' + st.slots[1].control + ')');
  check(st.slots[1].colorIdx === 3, 'B8a-9 行1 colorIdx=3 維持 (実際=' + st.slots[1].colorIdx + ')');
  check(st.slots[0].control === 'arrows' && st.slots[0].colorIdx === 0, 'B8a-9 行0 は不変 (実際=' + st.slots[0].control + ',' + st.slots[0].colorIdx + ')');
  cleanup(lobby, g0);
});

console.log('検証項目数=' + checked + ' 違反=' + violations);
if (violations === 0) {
  console.log('✔ netlobby OK');
} else {
  console.log('✘ 違反あり');
  process.exit(1);
}
