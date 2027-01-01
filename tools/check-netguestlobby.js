// tools/check-netguestlobby.js — src/netlobby.ts createGuestLobby（段階5-10b-2b-1）の契約テスト（偽 PeerJS ネットワーク上）
// 使い方: node tools/check-netguestlobby.js
// src / js / index.html / 他の tools は変更しない。tools/check-netguestlobby.js のみ。GL-9 は match.js と観測ラッパー（netsession.createGuest の差し替え）を使用。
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
require(path.join(__dirname, '..', 'js', 'match.js'));
const fakepeer = require('./fakepeer');
const { mulberry32 } = netsim;

var FakePeer = fakepeer.FakePeer;
var FakeDC = fakepeer.FakeDC;
var pump = fakepeer.pump;
var step = fakepeer.step;
var net = fakepeer.net;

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

function createGuestLobby(roomId, clk, name, version, connectTimeoutSec, onEventCb) {
  var results = [];
  var lobby = LTS.netlobby.createGuestLobby({
    roomCode: roomId,
    name: name,
    version: version !== undefined ? version : C.GAME_VERSION,
    Peer: FakePeer,
    now: function () { return clk.v; },
    connectTimeoutSec: connectTimeoutSec !== undefined ? connectTimeoutSec : 20,
    onChange: function (s) {
      results.push({ status: s.status, error: s.error, roomId: s.roomId });
    },
    onEvent: onEventCb || function () {}
  });
  return { lobby: lobby, results: results };
}

function stepBoth(hostLobby, guestLobbies, clk) {
  pump();
  hostLobby.tick();
  var g = 0;
  while (g < guestLobbies.length) {
    guestLobbies[g].tick();
    g = g + 1;
  }
  pump();
  clk.v = clk.v + 33;
}

function waitUntilWaiting(hostLobby, guestLobby, clk, maxSteps) {
  var steps = 0;
  while (steps < maxSteps) {
    stepBoth(hostLobby, [guestLobby], clk);
    steps = steps + 1;
    if (guestLobby.state().status === 'waiting') { break; }
  }
  return steps;
}

function SilentPeer(idOrOpts, opts) {
  'use strict';
  this.id = (typeof idOrOpts === 'string') ? idOrOpts : (idOrOpts && idOrOpts.id) || ('silent-' + (++SilentPeer.count));
  this._cbs = {};
  this.destroyed = false;
  silentInstances.push(this);
}
SilentPeer.count = 0;
var silentInstances = [];
SilentPeer.prototype.on = function (ev, cb) {
  'use strict';
  this._cbs[ev] = this._cbs[ev] || [];
  this._cbs[ev].push(cb);
};
SilentPeer.prototype.connect = function (id, opts) {
  'use strict';
  return null;
};
SilentPeer.prototype.destroy = function () {
  'use strict';
  this.destroyed = true;
};

function latestGuestPeer() {
  return net.instances[net.instances.length - 1];
}

// ============================================================
// GL-1 成功の流れ
// ============================================================
countGroup('GL-1 成功の流れ', function () {
  var clk = { v: 0 };
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(hostLobby.state().status === 'open', 'GL-1 host open (実際=' + hostLobby.state().status + ')');
  var roomId = hostLobby.state().roomId;
  check(roomId !== null, 'GL-1 host roomId 非 null');

  var gl = createGuestLobby(roomId, clk, 'g0');
  var s0 = gl.lobby.state();
  check(s0.status === 'connecting', 'GL-1 直後 status=connecting (実際=' + s0.status + ')');
  check(s0.roomId === roomId, 'GL-1 直後 roomId=ホストのroomId (実際=' + String(s0.roomId) + ')');
  check(s0.error === null, 'GL-1 直後 error=null');

  var steps = waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
  var fin = gl.lobby.state();
  check(fin.status === 'waiting', 'GL-1 待機後 status=waiting (実際=' + fin.status + ' steps=' + steps + ')');

  var statuses = [];
  var i = 0;
  while (i < gl.results.length) {
    statuses.push(gl.results[i].status);
    i = i + 1;
  }
  // 4 つ目の waiting は、room 受信による通知（6-7b の仕様: roster に続いて room が届き onChange がもう1回発火）。
  check(JSON.stringify(statuses) === JSON.stringify(['joining', 'waiting', 'waiting', 'waiting']),
    'GL-1 onChange 列=[' + JSON.stringify(statuses) + ']');

  check(hostLobby.state().guests.length === 1, 'GL-1 ホスト guests 1件 (実際=' + hostLobby.state().guests.length + ')');
  check(hostLobby.state().guests.length === 1 && hostLobby.state().guests[0].peerId === 100 && hostLobby.state().guests[0].name === 'g0',
    'GL-1 ゲスト0={peerId:100,name:\"g0\"} (実際=' + JSON.stringify(hostLobby.state().guests[0]) + ')');

  hostLobby.destroy();
  gl.lobby.destroy();
});

// ============================================================
// GL-1b 既定 version で参加成功
// ============================================================
countGroup('GL-1b 既定 version で参加成功', function () {
  var clk = { v: 0 };
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(hostLobby.state().status === 'open', 'GL-1b host open (実際=' + hostLobby.state().status + ')');
  var roomId = hostLobby.state().roomId;
  check(roomId !== null, 'GL-1b host roomId 非 null');

  var versionResults = [];
  var gl = LTS.netlobby.createGuestLobby({
    roomCode: roomId,
    name: 'g0',
    Peer: FakePeer,
    now: function () { return clk.v; },
    onChange: function (s) {
      versionResults.push({ status: s.status, error: s.error, roomId: s.roomId });
    },
    onEvent: function () {}
  });
  var s0 = gl.state();
  check(s0.status === 'connecting', 'GL-1b 直後 status=connecting (実際=' + s0.status + ')');
  check(s0.roomId === roomId, 'GL-1b 直後 roomId=ホストのroomId (実際=' + String(s0.roomId) + ')');
  check(s0.error === null, 'GL-1b 直後 error=null');

  var steps = waitUntilWaiting(hostLobby, gl, clk, 200);
  var fin = gl.state();
  check(fin.status === 'waiting', 'GL-1b 待機後 status=waiting (実際=' + fin.status + ' steps=' + steps + ')');
  check(fin.error === null, 'GL-1b 待機後 error=null');

  var statuses = [];
  var i = 0;
  while (i < versionResults.length) {
    statuses.push(versionResults[i].status);
    i = i + 1;
  }
  // 4 つ目の waiting は、room 受信による通知（6-7b の仕様: roster に続いて room が届き onChange がもう1回発火）。
  check(JSON.stringify(statuses) === JSON.stringify(['joining', 'waiting', 'waiting', 'waiting']),
    'GL-1b onChange 列=[' + JSON.stringify(statuses) + ']');

  check(hostLobby.state().guests.length === 1, 'GL-1b ホスト guests 1件 (実際=' + hostLobby.state().guests.length + ')');
  check(hostLobby.state().guests.length === 1 && hostLobby.state().guests[0].name === 'g0',
    'GL-1b ゲスト0.name=g0 (実際=' + JSON.stringify(hostLobby.state().guests) + ')');

  hostLobby.destroy();
  gl.destroy();
});

// ============================================================
// GL-2 入力の検査
// ============================================================
countGroup('GL-2 入力の検査', function () {
  var clk = { v: 0 };

  var invalidRooms = ['', '!!!', 'abc', 'LTS-ABC', 'LTS-ABCD1', 'x'.repeat(33), 'BBBB', 'LTS-BBBB'];
  var k = 0;
  while (k < invalidRooms.length) {
    var instancesBefore = net.instances.length;
    var gl = createGuestLobby(invalidRooms[k], clk, 'g0');
    var s = gl.lobby.state();
    check(s.status === 'failed', 'GL-2a roomCode=' + JSON.stringify(invalidRooms[k]) + ' status=failed (実際=' + s.status + ')');
    check(s.error === 'invalid-room', 'GL-2a roomCode=' + JSON.stringify(invalidRooms[k]) + ' error=invalid-room (実際=' + String(s.error) + ')');
    check(net.instances.length === instancesBefore, 'GL-2a roomCode=' + JSON.stringify(invalidRooms[k]) + ' 接続なし (instances 増加なし)');
    gl.lobby.destroy();
    k = k + 1;
  }

  var instancesBefore2 = net.instances.length;
  var gl2 = createGuestLobby('LTS-AAAA', clk, '');
  var s2 = gl2.lobby.state();
  check(s2.status === 'failed', 'GL-2b 空名前 status=failed (実際=' + s2.status + ')');
  check(s2.error === 'invalid-name', 'GL-2b 空名前 error=invalid-name (実際=' + String(s2.error) + ')');
  check(net.instances.length === instancesBefore2, 'GL-2b 空名前 接続なし (instances 増加なし)');
  gl2.lobby.destroy();

  // 空白だけの名前も checkName で !ok になるはず。ok ならテストを止めて報告する。
  var nameCheckSpace = LTS.netutil.checkName(' ');
  check(nameCheckSpace.ok === false, 'GL-2b-pre checkName(" ") ok=false (実際=' + JSON.stringify(nameCheckSpace) + ')');
  var instancesBefore3 = net.instances.length;
  var gl2b = createGuestLobby('LTS-AAAA', clk, ' ');
  var s2b = gl2b.lobby.state();
  check(s2b.status === 'failed', 'GL-2b2 空白だけ名前 status=failed (実際=' + s2b.status + ')');
  check(s2b.error === 'invalid-name', 'GL-2b2 空白だけ名前 error=invalid-name (実際=' + String(s2b.error) + ')');
  check(net.instances.length === instancesBefore3, 'GL-2b2 空白だけ名前 接続なし (instances 増加なし)');
  gl2b.lobby.destroy();

  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(hostLobby.state().status === 'open', 'GL-2c host open (実際=' + hostLobby.state().status + ')');
  var hostRoomId = hostLobby.state().roomId;

  var hostRoomIdSafe = hostRoomId === null ? '' : hostRoomId;
  var normalizedInput = '  ' + hostRoomIdSafe.toLowerCase().slice(C.ROOM_CODE_PREFIX.length) + '  ';
  var gl3 = createGuestLobby(normalizedInput, clk, 'g3');
  var s3 = gl3.lobby.state();
  check(s3.status === 'connecting', 'GL-2c 正規化後 status=connecting (実際=' + s3.status + ')');
  check(s3.roomId === hostRoomId, 'GL-2c 正規化後 roomId 一致 (実際=' + String(s3.roomId) + ')');

  waitUntilWaiting(hostLobby, gl3.lobby, clk, 200);
  check(gl3.lobby.state().status === 'waiting', 'GL-2c 正規化後 guest waiting');

  hostLobby.destroy();
  gl3.lobby.destroy();
});

// ============================================================
// GL-3 接続の失敗
// ============================================================
countGroup('GL-3 接続の失敗', function () {
  var clk = { v: 0 };

  // (a) 存在しない部屋（形式は正しい）→ pump 後 'failed' / 'peer-unavailable'
  (function () {
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var fakeRoomId = 'LTS-AAAC';

    var instancesBefore = net.instances.length;
    var gl = createGuestLobby(fakeRoomId, clk, 'g0');
    check(net.instances.length === instancesBefore + 1, 'GL-3a FakePeer 作成');

    var waited = 0;
    while (gl.lobby.state().status !== 'failed' && waited < 100) {
      pump();
      gl.lobby.tick();
      pump();
      clk.v = clk.v + 33;
      waited = waited + 1;
    }
    var s = gl.lobby.state();
    check(s.status === 'failed', 'GL-3a 存在しない部屋 status=failed');
    check(s.error === 'peer-unavailable', 'GL-3a エラー=peer-unavailable (実際=' + String(s.error) + ')');

    hostLobby.destroy();
    gl.lobby.destroy();
  })();

  // (b) 版が違う → 'failed' / 'version'
  (function () {
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      version: '1.0.0',
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;

    var gl = createGuestLobby(roomId, clk, 'g0', '2.0.0');
    var waited = 0;
    while (gl.lobby.state().status !== 'failed' && waited < 200) {
      pump();
      hostLobby.tick();
      gl.lobby.tick();
      pump();
      clk.v = clk.v + 33;
      waited = waited + 1;
    }
    var s = gl.lobby.state();
    check(s.status === 'failed', 'GL-3b 版違い status=failed');
    check(s.error === 'version', 'GL-3b エラー=version (実際=' + String(s.error) + ')');

    hostLobby.destroy();
    gl.lobby.destroy();
  })();

  // (c) maxGuests=1 で 2 人目 → 'failed' / 'full'
  (function () {
    var clk2 = { v: 0 };
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 1,
      now: function () { return clk2.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;

    var gl0 = createGuestLobby(roomId, clk2, 'g0');
    waitUntilWaiting(hostLobby, gl0.lobby, clk2, 200);
    check(gl0.lobby.state().status === 'waiting', 'GL-3c 1人目 waiting');

    var gl1 = createGuestLobby(roomId, clk2, 'g1');
    var waited = 0;
    while (gl1.lobby.state().status !== 'failed' && waited < 200) {
      pump();
      hostLobby.tick();
      gl1.lobby.tick();
      pump();
      clk2.v = clk2.v + 33;
      waited = waited + 1;
    }
    var s1 = gl1.lobby.state();
    check(s1.status === 'failed', 'GL-3c 2人目 status=failed (実際=' + s1.status + ' waited=' + waited + ')');
    check(s1.error === 'full', 'GL-3c エラー=full (実際=' + String(s1.error) + ')');

    hostLobby.destroy();
    gl0.lobby.destroy();
    gl1.lobby.destroy();
  })();

  // (d) ホストが start した後（lock 後）の新規ゲスト → 'failed' / 'connect-failed'
  (function () {
    var clk3 = { v: 0 };
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk3.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;

    var gl0 = createGuestLobby(roomId, clk3, 'g0');
    waitUntilWaiting(hostLobby, gl0.lobby, clk3, 200);
    check(gl0.lobby.state().status === 'waiting', 'GL-3d ゲスト0 waiting');

    LTS.rng.setSource(mulberry32(5));
    var sess = hostLobby.start(makeSettings(3));
    check(sess !== null, 'GL-3d host start 成功');
    check(hostLobby.state().status === 'playing', 'GL-3d host status=playing');

    var glNew = createGuestLobby(roomId, clk3, 'gNew');
    var waited = 0;
    while (glNew.lobby.state().status !== 'failed' && waited < 100) {
      pump();
      hostLobby.tick();
      glNew.lobby.tick();
      pump();
      clk3.v = clk3.v + 33;
      waited = waited + 1;
    }
    var sNew = glNew.lobby.state();
    check(sNew.status === 'failed', 'GL-3d 新規ゲスト status=failed (実際=' + sNew.status + ' waited=' + waited + ')');
    check(sNew.error === 'connect-failed', 'GL-3d エラー=connect-failed (実際=' + String(sNew.error) + ')');
    var gp = latestGuestPeer();
    check(gp !== undefined, 'GL-3d ゲストピア 特定');
    check(gp !== undefined && gp.destroyed === true, 'GL-3d glNew Peer destroyed===true (destroyed=' + String(gp && gp.destroyed) + ')');

    sess.destroy();
    hostLobby.destroy();
    gl0.lobby.destroy();
    glNew.lobby.destroy();
  })();
  // (e) ゲスト側の参加タイムアウト（reason 'timeout'）
  // netsession.createGuest の tick() (netjoin.ts 行252-254) で
  // JOIN_WELCOME_TIMEOUT_SEC=10秒経過で finish({ok:false, reason:'timeout'})。
  // ホスト側を tick しないことで welcome を届けず、公開 API だけでタイムアウトを作る。
  (function () {
    var clk6 = { v: 0 };
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk6.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    check(hostLobby.state().status === 'open', 'GL-3e host open');
    var roomId = hostLobby.state().roomId;

    var gl = createGuestLobby(roomId, clk6, 'g0');
    // step 1イベントずつ処理して 'joining' を観測（pump だと welcome まで届いてしまう）
    var reachedJoining = false;
    for (var s = 0; s < 10; s++) {
      step();
      if (gl.lobby.state().status === 'joining') { reachedJoining = true; break; }
    }
    check(reachedJoining, 'GL-3e ゲスト joining (実際=' + gl.lobby.state().status + ')');

    // ホストは tick しない（welcome を届けない）。ゲストだけ tick して偽時計を進める。
    var timedOut = false;
    var i = 0;
    while (i < 500 && !timedOut) {
      gl.lobby.tick();
      clk6.v = clk6.v + 33;
      if (gl.lobby.state().status === 'failed' && gl.lobby.state().error === 'timeout') {
        timedOut = true;
      }
      i = i + 1;
    }
    check(timedOut, 'GL-3e ゲスト タイムアウト status=failed error=timeout (実際=' + gl.lobby.state().status + '/' + String(gl.lobby.state().error) + ' i=' + i + ')');

    hostLobby.destroy();
    gl.lobby.destroy();
  })();
});

// ============================================================
// GL-4 接続タイムアウト（connectTimeoutSec 未指定＝既定値 20 秒）
// ============================================================
countGroup('GL-4 接続タイムアウト', function () {
  var clk = { v: 0 };

  var timeoutResults = [];
  var gl = LTS.netlobby.createGuestLobby({
    roomCode: 'LTS-AAAA',
    name: 'g0',
    Peer: SilentPeer,
    now: function () { return clk.v; },
    onChange: function (s) {
      timeoutResults.push({ status: s.status, error: s.error });
    },
    onEvent: function () {}
  });
  check(silentInstances.length === 1, 'GL-4 SilentPeer 作成 (count=' + silentInstances.length + ')');

  var s0 = gl.state();
  check(s0.status === 'connecting', 'GL-4 作成直後 status=connecting (実際=' + s0.status + ')');
  check(timeoutResults.length === 0, 'GL-4 作成直後 onChange 件数=0 (実際=' + timeoutResults.length + ')');

  clk.v = 19900;
  gl.tick();
  var s1 = gl.state();
  check(s1.status === 'connecting', 'GL-4 19.9秒後 status=connecting (実際=' + s1.status + ')');
  check(timeoutResults.length === 0, 'GL-4 19.9秒後 onChange 件数=0 (実際=' + timeoutResults.length + ')');

  clk.v = 20000;
  gl.tick();
  var s2 = gl.state();
  check(s2.status === 'failed', 'GL-4 20.0秒後 status=failed (実際=' + s2.status + ')');
  check(s2.error === 'connect-timeout', 'GL-4 エラー=connect-timeout (実際=' + String(s2.error) + ')');
  check(timeoutResults.length === 1, 'GL-4 onChange 件数=1 (実際=' + timeoutResults.length + ')');
  check(timeoutResults.length === 1 && timeoutResults[0].status === 'failed' && timeoutResults[0].error === 'connect-timeout',
    'GL-4 onChange 引数={status:failed,error:connect-timeout} (実際=' + JSON.stringify(timeoutResults[0]) + ')');

  var sp = silentInstances[silentInstances.length - 1];
  check(sp !== undefined && sp.destroyed === true, 'GL-4 SilentPeer destroyed===true (sp=' + String(sp) + ')');

  gl.destroy();
});

// ============================================================
// GL-5 失敗時の解放
// ============================================================
countGroup('GL-5 失敗時の解放', function () {
  var clk = { v: 0 };

  // (a) 'full' のゲストで conn が閉じられていること
  (function () {
    var clk2 = { v: 0 };
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 1,
      now: function () { return clk2.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;

    var gl0 = createGuestLobby(roomId, clk2, 'g0');
    waitUntilWaiting(hostLobby, gl0.lobby, clk2, 200);

    var gl1 = createGuestLobby(roomId, clk2, 'g1');
    var waited = 0;
    while (gl1.lobby.state().status !== 'failed' && waited < 200) {
      pump();
      hostLobby.tick();
      gl1.lobby.tick();
      pump();
      clk2.v = clk2.v + 33;
      waited = waited + 1;
    }
    check(gl1.lobby.state().status === 'failed', 'GL-5a 2人目 failed');
    check(gl1.lobby.state().error === 'full', 'GL-5a エラー=full');

    var guestPeer = latestGuestPeer();
    check(guestPeer !== undefined, 'GL-5a ゲストピア 特定');
    var dc = guestPeer && guestPeer.conns[0];
    check(dc !== undefined && dc.closed === true, 'GL-5a ゲスト conn closed===true (closed=' + String(dc && dc.closed) + ')');
    check(guestPeer !== undefined && guestPeer.destroyed === true, 'GL-5a ゲスト Peer destroyed===true (destroyed=' + String(guestPeer && guestPeer.destroyed) + ')');

    var onChangeCountBefore = gl1.results.length;
    var i = 0;
    while (i < 10) {
      pump();
      hostLobby.tick();
      gl1.lobby.tick();
      pump();
      clk2.v = clk2.v + 33;
      i = i + 1;
    }
    check(gl1.results.length === onChangeCountBefore, 'GL-5a 失敗後 onChange 件数不変');

    gl1.lobby.destroy();
    check(gl1.lobby.state().status === 'closed', 'GL-5a destroy 後 status=closed (実際=' + gl1.lobby.state().status + ')');
    check(gl1.lobby.state().error === 'full', 'GL-5a destroy 後 error 残存');

    hostLobby.destroy();
    gl0.lobby.destroy();
  })();

  // (b) 'version' のゲストで conn が閉じられていること
  (function () {
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      version: '1.0.0',
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;

    var gl = createGuestLobby(roomId, clk, 'g0', '2.0.0');
    var waited = 0;
    while (gl.lobby.state().status !== 'failed' && waited < 200) {
      pump();
      hostLobby.tick();
      gl.lobby.tick();
      pump();
      clk.v = clk.v + 33;
      waited = waited + 1;
    }
    check(gl.lobby.state().status === 'failed', 'GL-5b 版違い failed');
    check(gl.lobby.state().error === 'version', 'GL-5b エラー=version');

    var guestPeer = latestGuestPeer();
    check(guestPeer !== undefined, 'GL-5b ゲストピア 特定');
    var dc = guestPeer && guestPeer.conns[0];
    check(dc !== undefined && dc.closed === true, 'GL-5b ゲスト conn closed===true (closed=' + String(dc && dc.closed) + ')');
    check(guestPeer !== undefined && guestPeer.destroyed === true, 'GL-5b ゲスト Peer destroyed===true (destroyed=' + String(guestPeer && guestPeer.destroyed) + ')');

    gl.lobby.destroy();
    check(gl.lobby.state().status === 'closed', 'GL-5b destroy 後 status=closed (実際=' + gl.lobby.state().status + ')');
    check(gl.lobby.state().error === 'version', 'GL-5b destroy 後 error 残存');

    hostLobby.destroy();
  })();
});

// ============================================================
// GL-6 ホスト消失
// ============================================================
countGroup('GL-6 ホスト消失', function () {
  var clk = { v: 0 };
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;
  check(hostLobby.state().status === 'open', 'GL-6 host open');

  var gl = createGuestLobby(roomId, clk, 'g0');
  waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
  check(gl.lobby.state().status === 'waiting', 'GL-6 ゲスト waiting (実際=' + gl.lobby.state().status + ')');

  hostLobby.destroy();
  pump();

  var waited = 0;
  while (gl.lobby.state().status !== 'failed' && waited < 100) {
    pump();
    gl.lobby.tick();
    pump();
    clk.v = clk.v + 33;
    waited = waited + 1;
  }
  var s = gl.lobby.state();
  check(s.status === 'failed', 'GL-6 ホスト消失後 status=failed (実際=' + s.status + ' waited=' + waited + ')');
  check(s.error === 'host-lost', 'GL-6 エラー=host-lost (実際=' + String(s.error) + ')');

  gl.lobby.destroy();
});

// ============================================================
// GL-6b ホスト消失（client.ts の無音検出：試合中、ホスト側 tick を止める）
// ============================================================
countGroup('GL-6b ホスト消失（無音検出）', function () {
  LTS.rng.setSource(mulberry32(7));
  var clk = { v: 0 };
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;
  check(hostLobby.state().status === 'open', 'GL-6b host open');

  var gl = createGuestLobby(roomId, clk, 'g0');
  waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
  check(gl.lobby.state().status === 'waiting', 'GL-6b ゲスト waiting (実際=' + gl.lobby.state().status + ')');

  var sess = hostLobby.start(makeSettings(3));
  check(sess !== null, 'GL-6b host start 成功');
  check(hostLobby.state().status === 'playing', 'GL-6b host status=playing');

  // ゲストが playing になるまで進める
  var played = false;
  var i = 0;
  while (i < 200 && !played) {
    pump();
    hostLobby.tick();
    pump();
    sess.tick();
    pump();
    gl.lobby.tick();
    pump();
    clk.v = clk.v + 33;
    i = i + 1;
    if (gl.lobby.state().status === 'playing') { played = true; }
  }
  check(played === true, 'GL-6b ゲスト status=playing (実際=' + gl.lobby.state().status + ')');

  // ゲスト playing 時点での時刻。この先、ホスト側 tick は呼ばない（client.ts の無音検出経路）。
  var t0 = clk.v;

  // 4.9 秒後（CLIENT_HOST_DEAD_SEC=5 の手前）→ playing のまま
  clk.v = t0 + 4900;
  pump();
  gl.lobby.tick();
  pump();
  check(gl.lobby.state().status === 'playing',
    'GL-6b 4.9秒後 status=playing (実際=' + gl.lobby.state().status + ')');

  // 5.0 秒を超えたら failed/host-lost（client.ts の linkState hostDead 経路、GL-6 の接続切断とは別経路）
  var hostLost = false;
  for (var j2 = 0; j2 < 200; j2++) {
    pump();
    gl.lobby.tick();
    pump();
    clk.v = clk.v + 33;
    if (gl.lobby.state().status === 'failed' && gl.lobby.state().error === 'host-lost') {
      hostLost = true;
      break;
    }
  }
  check(hostLost,
    'GL-6b 5秒超後 status=failed error=host-lost (実際=' + gl.lobby.state().status + '/' + String(gl.lobby.state().error) + ')');

  sess.destroy();
  hostLobby.destroy();
  gl.lobby.destroy();
});

// ============================================================
// GL-7 destroy
// ============================================================
countGroup('GL-7 destroy', function () {
  var clk = { v: 0 };

  // (a) 'connecting' 中の destroy → status 'closed'、フェイク Peer が destroyed===true
  (function () {
    var instancesBefore = net.instances.length;
    var gl = LTS.netlobby.createGuestLobby({
      roomCode: 'LTS-AAAA',
      name: 'g0',
      Peer: FakePeer,
      now: function () { return clk.v; },
      connectTimeoutSec: 20,
      onChange: function () {},
      onEvent: function () {}
    });
    check(gl.state().status === 'connecting', 'GL-7a 直後 status=connecting');
    check(net.instances.length === instancesBefore + 1, 'GL-7a FakePeer 作成');

    var guestPeerBefore = latestGuestPeer();
    gl.destroy();
    check(gl.state().status === 'closed', 'GL-7a destroy 後 status=closed (実際=' + gl.state().status + ')');
    check(gl.state().error === null, 'GL-7a destroy 後 error=null (実際=' + String(gl.state().error) + ')');
    check(guestPeerBefore !== undefined && guestPeerBefore.destroyed === true, 'GL-7a フェイク Peer destroyed===true (guestPeerBefore=' + String(guestPeerBefore) + ')');

    var ex = null;
    try { gl.destroy(); } catch (e) { ex = e; }
    check(ex === null, 'GL-7a 2 回目の destroy 例外なし');
    check(gl.state().status === 'closed', 'GL-7a 2 回 destroy 後も status=closed');
  })();

  // (b) 'waiting' 中の destroy → ホスト側の guests から（tick で）外れる
  (function () {
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;

    var gl = createGuestLobby(roomId, clk, 'g0');
    waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
    check(gl.lobby.state().status === 'waiting', 'GL-7b ゲスト waiting');
    check(hostLobby.state().guests.length === 1, 'GL-7b ホスト guests 1件');

    gl.lobby.destroy();
    pump();
    hostLobby.tick();
    pump();

    check(hostLobby.state().guests.length === 0, 'GL-7b ゲスト destroy 後 ホスト guests 0件 (実際=' + hostLobby.state().guests.length + ')');

    hostLobby.destroy();
  })();

  // (c) 2 回目の destroy が例外にならない（'waiting' 経過後）
  (function () {
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;

    var gl = createGuestLobby(roomId, clk, 'g0');
    waitUntilWaiting(hostLobby, gl.lobby, clk, 200);

    gl.lobby.destroy();
    var ex1 = null;
    try { gl.lobby.destroy(); } catch (e) { ex1 = e; }
    check(ex1 === null, 'GL-7c 2 回目の destroy 例外なし');

    pump();
    hostLobby.tick();
    pump();

    hostLobby.destroy();
  })();

  // (d) destroy 後の遅延イベントで onChange が増えない
  (function () {
    // (i) 'joining' で destroy → ホスト側 tick/pump を回しても onChange 件数不変
    (function () {
      var clk4 = { v: 0 };
      var hostLobby = LTS.netlobby.createHostLobby({
        maxGuests: 2,
        now: function () { return clk4.v; },
        random: function () { return 0; },
        Peer: FakePeer,
        onChange: function () {}
      });
      pump(); pump();
      var roomId = hostLobby.state().roomId;

      var gl = createGuestLobby(roomId, clk4, 'g0');
      // step 1イベントずつ処理して 'joining' を観測（pump だと welcome まで届いてしまう）
      var reachedJoining = false;
      for (var s4 = 0; s4 < 10; s4++) {
        step();
        if (gl.lobby.state().status === 'joining') { reachedJoining = true; break; }
      }
      check(reachedJoining, 'GL-7d(i) ゲスト joining (実際=' + gl.lobby.state().status + ')');

      var onChangeCountBefore = gl.results.length;
      gl.lobby.destroy();

      var j = 0;
      while (j < 5) {
        pump();
        hostLobby.tick();
        gl.lobby.tick();
        pump();
        clk4.v = clk4.v + 33;
        j = j + 1;
      }
      check(gl.results.length === onChangeCountBefore, 'GL-7d(i) destroy 後 onChange 件数不変 (before=' + onChangeCountBefore + ' after=' + gl.results.length + ')');

      hostLobby.destroy();
    })();

    // (ii) 'waiting' で destroy → ホスト側 tick/pump を回しても onChange 件数不変
    (function () {
      var clk5 = { v: 0 };
      var hostLobby = LTS.netlobby.createHostLobby({
        maxGuests: 2,
        now: function () { return clk5.v; },
        random: function () { return 0; },
        Peer: FakePeer,
        onChange: function () {}
      });
      pump(); pump();
      var roomId = hostLobby.state().roomId;

      var gl = createGuestLobby(roomId, clk5, 'g0');
      waitUntilWaiting(hostLobby, gl.lobby, clk5, 200);
      check(gl.lobby.state().status === 'waiting', 'GL-7d(ii) ゲスト waiting (実際=' + gl.lobby.state().status + ')');

      var onChangeCountBefore = gl.results.length;
      gl.lobby.destroy();

      var j = 0;
      while (j < 5) {
        pump();
        hostLobby.tick();
        gl.lobby.tick();
        pump();
        clk5.v = clk5.v + 33;
        j = j + 1;
      }
      check(gl.results.length === onChangeCountBefore, 'GL-7d(ii) destroy 後 onChange 件数不変 (before=' + onChangeCountBefore + ' after=' + gl.results.length + ')');

      hostLobby.destroy();
    })();
  })();
});

// ============================================================
// GL-8 試合開始
// ============================================================
countGroup('GL-8 試合開始', function () {
  LTS.rng.setSource(mulberry32(1));
  var clk = { v: 0 };
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;

  var eventCount = 0;
  var gl = createGuestLobby(roomId, clk, 'g0', undefined, undefined, function (ev, frame) {
    eventCount = eventCount + 1;
  });
  waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
  check(gl.lobby.state().status === 'waiting', 'GL-8 ゲスト waiting (実際=' + gl.lobby.state().status + ')');

  var sess = hostLobby.start(makeSettings(3));
  check(sess !== null, 'GL-8 host start 成功');
  check(hostLobby.state().status === 'playing', 'GL-8 host status=playing');

  var played = false;
  var i = 0;
  while (i < 200 && !played) {
    pump();
    hostLobby.tick();
    pump();
    sess.tick();
    pump();
    gl.lobby.tick();
    pump();
    clk.v = clk.v + 33;
    i = i + 1;
    if (gl.lobby.state().status === 'playing') { played = true; }
  }
  check(played === true, 'GL-8 ゲスト status=playing (実際=' + gl.lobby.state().status + ')');
  check(eventCount >= 1, 'GL-8 onEvent 呼び出し件数>=1 (実際=' + eventCount + ')');

  sess.destroy();
  hostLobby.destroy();
  gl.lobby.destroy();
});

// ============================================================
// GL-9 takeMatch（段階5-10b-2b-2a）
// ============================================================
countGroup('GL-9 takeMatch', function () {
  // 観測用ラッパー：LTS.netsession.createGuest を一時的に差し替え、元の関数を呼んで得た guest の
  // tick / destroy をラップして回数を数える（戻り値のその他のメソッドはそのまま）。
  // 理由：takeMatch 後の二重 tick 防止（GL-9c）と、destroy の二重呼出し安全性（GL-9d）を、
  // ロビー外部から観測可能にするため。グループの最後に必ず元に戻す（差し替えたままにしない）。
  var origCreateGuest = LTS.netsession.createGuest;
  var guestTickCount = 0;
  var guestDestroyCount = 0;
  LTS.netsession.createGuest = function (opts) {
    var guest = origCreateGuest(opts);
    var origTick = guest.tick;
    var origDestroy = guest.destroy;
    guest.tick = function () {
      guestTickCount = guestTickCount + 1;
      origTick();
    };
    guest.destroy = function () {
      guestDestroyCount = guestDestroyCount + 1;
      origDestroy();
    };
    return guest;
  };

  try {
    // ----- GL-9a 状態ごとの拒否 -----
    countGroup('GL-9a 状態ごとの拒否', function () {

      // (a) 'connecting'（作成直後）
      (function () {
        var clk = { v: 0 };
        var gl = createGuestLobby('LTS-AAAA', clk, 'g0');
        var s0 = gl.lobby.state();
        check(s0.status === 'connecting', 'GL-9a connecting 作成直後 status=connecting (実際=' + s0.status + ')');
        var onChangeBefore = gl.results.length;
        var h = gl.lobby.takeMatch(function () { return 0; });
        check(h === null, 'GL-9a connecting takeMatch null');
        check(gl.lobby.state().status === 'connecting', 'GL-9a connecting 状態不変 (実際=' + gl.lobby.state().status + ')');
        check(gl.results.length === onChangeBefore, 'GL-9a connecting onChange 件数不変');
        gl.lobby.destroy();
      })();

      // (b) 'joining'（step() で止める）
      (function () {
        var clk = { v: 0 };
        var hostLobby = LTS.netlobby.createHostLobby({
          maxGuests: 2,
          now: function () { return clk.v; },
          random: function () { return 0; },
          Peer: FakePeer,
          onChange: function () {}
        });
        pump(); pump();
        var roomId = hostLobby.state().roomId;
        check(roomId !== null, 'GL-9a joining host roomId 非 null');

        var gl = createGuestLobby(roomId, clk, 'g0');
        var reachedJoining = false;
        for (var s = 0; s < 10; s++) {
          step();
          if (gl.lobby.state().status === 'joining') { reachedJoining = true; break; }
        }
        check(reachedJoining, 'GL-9a joining ゲスト joining (実際=' + gl.lobby.state().status + ')');
        var onChangeBefore = gl.results.length;
        var h = gl.lobby.takeMatch(function () { return 0; });
        check(h === null, 'GL-9a joining takeMatch null');
        check(gl.lobby.state().status === 'joining', 'GL-9a joining 状態不変 (実際=' + gl.lobby.state().status + ')');
        check(gl.results.length === onChangeBefore, 'GL-9a joining onChange 件数不変');

        hostLobby.destroy();
        gl.lobby.destroy();
      })();

      // (c) 'waiting'
      (function () {
        var clk = { v: 0 };
        var hostLobby = LTS.netlobby.createHostLobby({
          maxGuests: 2,
          now: function () { return clk.v; },
          random: function () { return 0; },
          Peer: FakePeer,
          onChange: function () {}
        });
        pump(); pump();
        var roomId = hostLobby.state().roomId;

        var gl = createGuestLobby(roomId, clk, 'g0');
        waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
        check(gl.lobby.state().status === 'waiting', 'GL-9a waiting ゲスト waiting (実際=' + gl.lobby.state().status + ')');
        var onChangeBefore = gl.results.length;
        var h = gl.lobby.takeMatch(function () { return 0; });
        check(h === null, 'GL-9a waiting takeMatch null');
        check(gl.lobby.state().status === 'waiting', 'GL-9a waiting 状態不変');
        check(gl.results.length === onChangeBefore, 'GL-9a waiting onChange 件数不変');

        hostLobby.destroy();
        gl.lobby.destroy();
      })();

      // (d) 'failed'（存在しない部屋）
      (function () {
        var clk = { v: 0 };
        var gl = createGuestLobby('LTS-AAAC', clk, 'g0'); // 存在しない部屋
        var waited = 0;
        while (gl.lobby.state().status !== 'failed' && waited < 100) {
          pump();
          gl.lobby.tick();
          pump();
          clk.v = clk.v + 33;
          waited = waited + 1;
        }
        check(gl.lobby.state().status === 'failed', 'GL-9a failed 存在しない部屋 status=failed (実際=' + gl.lobby.state().status + ')');
        var onChangeBefore = gl.results.length;
        var h = gl.lobby.takeMatch(function () { return 0; });
        check(h === null, 'GL-9a failed takeMatch null');
        check(gl.lobby.state().status === 'failed', 'GL-9a failed 状態不変');
        check(gl.results.length === onChangeBefore, 'GL-9a failed onChange 件数不変');
        gl.lobby.destroy();
      })();

      // (e) 'closed'（destroy 後）
      (function () {
        var clk = { v: 0 };
        var hostLobby = LTS.netlobby.createHostLobby({
          maxGuests: 2,
          now: function () { return clk.v; },
          random: function () { return 0; },
          Peer: FakePeer,
          onChange: function () {}
        });
        pump(); pump();
        var roomId = hostLobby.state().roomId;

        var gl = createGuestLobby(roomId, clk, 'g0');
        gl.lobby.destroy();
        check(gl.lobby.state().status === 'closed', 'GL-9a closed destroy 後 status=closed (実際=' + gl.lobby.state().status + ')');
        var h = gl.lobby.takeMatch(function () { return 0; });
        check(h === null, 'GL-9a closed takeMatch null');
        check(gl.lobby.state().status === 'closed', 'GL-9a closed 状態不変');

        hostLobby.destroy();
      })();

    });
    // ----- GL-9b 成功 -----
    countGroup('GL-9b 成功', function () {
      LTS.rng.setSource(mulberry32(3));
      var clk = { v: 0 };
      var hostLobby = LTS.netlobby.createHostLobby({
        maxGuests: 2,
        now: function () { return clk.v; },
        random: function () { return 0; },
        Peer: FakePeer,
        onChange: function () {}
      });
      pump(); pump();
      var roomId = hostLobby.state().roomId;

      var gl = createGuestLobby(roomId, clk, 'g0');
      waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
      check(gl.lobby.state().status === 'waiting', 'GL-9b ゲスト waiting');

      var sess = hostLobby.start(makeSettings(3));
      check(sess !== null, 'GL-9b host start 成功');
      check(hostLobby.state().status === 'playing', 'GL-9b host status=playing');

      var played = false;
      var i = 0;
      while (i < 200 && !played) {
        pump();
        hostLobby.tick();
        pump();
        sess.tick();
        pump();
        gl.lobby.tick();
        pump();
        clk.v = clk.v + 33;
        i = i + 1;
        if (gl.lobby.state().status === 'playing') { played = true; }
      }
      check(played === true, 'GL-9b ゲスト status=playing (実際=' + gl.lobby.state().status + ')');

      var handle = gl.lobby.takeMatch(function () { return 0; });
      check(handle !== null, 'GL-9b takeMatch 非 null');
      check(handle !== null && handle.kind === 'guest', 'GL-9b handle.kind=guest (実際=' + String(handle === null ? null : handle.kind) + ')');
      check(handle !== null && gl.lobby.state().status === 'playing', 'GL-9b lobby status=playing のまま (実際=' + gl.lobby.state().status + ')');
      check(handle !== null && gl.lobby.state().error === null, 'GL-9b lobby error=null (実際=' + String(gl.lobby.state().error) + ')');
      var h2 = gl.lobby.takeMatch(function () { return 0; });
      check(h2 === null, 'GL-9b 2 回目 takeMatch null');

      sess.destroy();
      hostLobby.destroy();
      gl.lobby.destroy();
    });

    // ----- GL-9c 二重 tick の防止 -----
    countGroup('GL-9c 二重 tick の防止', function () {
      var clk = { v: 0 };
      var hostLobby = LTS.netlobby.createHostLobby({
        maxGuests: 2,
        now: function () { return clk.v; },
        random: function () { return 0; },
        Peer: FakePeer,
        onChange: function () {}
      });
      pump(); pump();
      var roomId = hostLobby.state().roomId;

      var gl = createGuestLobby(roomId, clk, 'g0');
      waitUntilWaiting(hostLobby, gl.lobby, clk, 200);

      var sess = hostLobby.start(makeSettings(3));
      check(sess !== null, 'GL-9c host start 成功');

      var played = false;
      var i = 0;
      while (i < 200 && !played) {
        pump();
        hostLobby.tick();
        pump();
        sess.tick();
        pump();
        gl.lobby.tick();
        pump();
        clk.v = clk.v + 33;
        i = i + 1;
        if (gl.lobby.state().status === 'playing') { played = true; }
      }
      check(played === true, 'GL-9c ゲスト status=playing (実際=' + gl.lobby.state().status + ')');

      var tickBefore = guestTickCount;
      pump();
      gl.lobby.tick();
      pump();
      check(guestTickCount === tickBefore + 1,
        'GL-9c takeMatch 前 lobby.tick() で guest.tick +1 (前=' + tickBefore + ' 後=' + guestTickCount + ')');

      var handle = gl.lobby.takeMatch(function () { return 0; });
      check(handle !== null, 'GL-9c takeMatch 非 null');

      tickBefore = guestTickCount;
      var j = 0;
      while (j < 10) {
        pump();
        gl.lobby.tick();
        pump();
        clk.v = clk.v + 33;
        j = j + 1;
      }
      check(guestTickCount === tickBefore,
        'GL-9c takeMatch 後 lobby.tick() x10 で guest.tick 増加なし (前=' + tickBefore + ' 後=' + guestTickCount + ')');

      sess.destroy();
      hostLobby.destroy();
      gl.lobby.destroy();
    });

    // ----- GL-9d 破棄 -----
    countGroup('GL-9d 破棄', function () {

      // 順序1: handle.destroy() → lobby.destroy()
      (function () {
        var clk = { v: 0 };
        var hostLobby = LTS.netlobby.createHostLobby({
          maxGuests: 2,
          now: function () { return clk.v; },
          random: function () { return 0; },
          Peer: FakePeer,
          onChange: function () {}
        });
        pump(); pump();
        var roomId = hostLobby.state().roomId;

        var instancesBefore = net.instances.length;
        var gl = createGuestLobby(roomId, clk, 'g0');
        check(net.instances.length === instancesBefore + 1, 'GL-9d-1 ゲスト Peer 作成（instances +1）');
        waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
        var sess = hostLobby.start(makeSettings(3));
        var played = false;
        var i = 0;
        while (i < 200 && !played) {
          pump();
          hostLobby.tick();
          pump();
          sess.tick();
          pump();
          gl.lobby.tick();
          pump();
          clk.v = clk.v + 33;
          i = i + 1;
          if (gl.lobby.state().status === 'playing') { played = true; }
        }
        var handle = gl.lobby.takeMatch(function () { return 0; });
        check(handle !== null, 'GL-9d-1 takeMatch 非 null');

        // ゲスト セッションの destroy は handle.destroy()（match.ts）と lobby.destroy()（releaseResources）の
        // 両方で 1 回ずつ呼ばれるはず（計 2 回）。取得後も lobby.destroy が接続を解放することを見る目的。
        guestDestroyCount = 0;
        var ex = null;
        try { handle.destroy(); } catch (e) { ex = e; }
        check(ex === null, 'GL-9d-1 handle.destroy() 例外なし');
        ex = null;
        try { gl.lobby.destroy(); } catch (e) { ex = e; }
        check(ex === null, 'GL-9d-1 lobby.destroy() 例外なし');
        check(gl.lobby.state().status === 'closed', 'GL-9d-1 lobby.destroy 後 status=closed');
        var gp = latestGuestPeer();
        check(gp !== undefined && gp.destroyed === true, 'GL-9d-1 取得後も lobby.destroy でゲスト Peer destroyed===true (destroyed=' + String(gp && gp.destroyed) + ')');
        check(guestDestroyCount === 2, 'GL-9d-1 guestDestroyCount=2 (実際=' + guestDestroyCount + ')');

        // playing 中の hostLobby.tick() は syncGuests() を呼ばない（status !== 'open' で早期 return、
        // src/netlobby.ts 行210-211）ため、ここで guests が 0 になることは期待しない。
        // 既存仕様（L-8b でも playing 中切断後も status=playing のまま）。

        sess.destroy();
        hostLobby.destroy();
      })();

      // 順序2: lobby.destroy() → handle.destroy()
      (function () {
        var clk = { v: 0 };
        var hostLobby = LTS.netlobby.createHostLobby({
          maxGuests: 2,
          now: function () { return clk.v; },
          random: function () { return 0; },
          Peer: FakePeer,
          onChange: function () {}
        });
        pump(); pump();
        var roomId = hostLobby.state().roomId;

        var instancesBefore = net.instances.length;
        var gl = createGuestLobby(roomId, clk, 'g0');
        check(net.instances.length === instancesBefore + 1, 'GL-9d-2 ゲスト Peer 作成（instances +1）');
        waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
        var sess = hostLobby.start(makeSettings(3));
        var played = false;
        var i = 0;
        while (i < 200 && !played) {
          pump();
          hostLobby.tick();
          pump();
          sess.tick();
          pump();
          gl.lobby.tick();
          pump();
          clk.v = clk.v + 33;
          i = i + 1;
          if (gl.lobby.state().status === 'playing') { played = true; }
        }
        var handle = gl.lobby.takeMatch(function () { return 0; });
        check(handle !== null, 'GL-9d-2 takeMatch 非 null');

        guestDestroyCount = 0;
        var ex = null;
        try { gl.lobby.destroy(); } catch (e) { ex = e; }
        check(ex === null, 'GL-9d-2 lobby.destroy() 例外なし');
        ex = null;
        try { handle.destroy(); } catch (e) { ex = e; }
        check(ex === null, 'GL-9d-2 handle.destroy() 例外なし');
        check(gl.lobby.state().status === 'closed', 'GL-9d-2 lobby.destroy 後 status=closed');
        var gp = latestGuestPeer();
        check(gp !== undefined && gp.destroyed === true, 'GL-9d-2 取得後も lobby.destroy でゲスト Peer destroyed===true (destroyed=' + String(gp && gp.destroyed) + ')');
        check(guestDestroyCount === 2, 'GL-9d-2 guestDestroyCount=2 (実際=' + guestDestroyCount + ')');

        // playing 中の hostLobby.tick() は syncGuests() を呼ばない（status !== 'open' で早期 return、
        // src/netlobby.ts 行210-211）ため、ここで guests が 0 になることは期待しない。
        // 既存仕様（L-8b でも playing 中切断後も status=playing のまま）。

        sess.destroy();
        hostLobby.destroy();
      })();

    });

    // ----- GL-9e 試合が進むこと -----
    countGroup('GL-9e 試合が進むこと', function () {
      LTS.rng.setSource(mulberry32(4));
      var clk = { v: 0 };
      var hostLobby = LTS.netlobby.createHostLobby({
        maxGuests: 2,
        now: function () { return clk.v; },
        random: function () { return 0; },
        Peer: FakePeer,
        onChange: function () {}
      });
      pump(); pump();
      var roomId = hostLobby.state().roomId;

      var eventCount = 0;
      var gl = createGuestLobby(roomId, clk, 'g0', undefined, undefined, function (ev, frame) {
        eventCount = eventCount + 1;
      });
      waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
      var sess = hostLobby.start(makeSettings(3));
      check(sess !== null, 'GL-9e host start 成功');

      var played = false;
      var i = 0;
      while (i < 200 && !played) {
        pump();
        hostLobby.tick();
        pump();
        sess.tick();
        pump();
        gl.lobby.tick();
        pump();
        clk.v = clk.v + 33;
        i = i + 1;
        if (gl.lobby.state().status === 'playing') { played = true; }
      }
      check(played === true, 'GL-9e ゲスト status=playing (実際=' + gl.lobby.state().status + ')');

      var handle = gl.lobby.takeMatch(function () { return 0; });
      check(handle !== null, 'GL-9e takeMatch 非 null');

      var eventBefore = eventCount;
      var v0 = handle !== null ? handle.view() : null;
      var frameBefore = v0 !== null ? v0.frame : 0;
      var loops = 0;
      while (loops < 200 && eventCount === eventBefore) {
        pump();
        hostLobby.tick();
        pump();
        sess.tick();
        pump();
        if (handle !== null) { handle.tick(); }
        pump();
        clk.v = clk.v + 33;
        loops = loops + 1;
      }
      check(eventCount > eventBefore, 'GL-9e takeMatch 後に onEvent 呼び出しあり (before=' + eventBefore + ' after=' + eventCount + ')');
      var v = handle !== null ? handle.view() : null;
      check(v !== null && v.frame > frameBefore, 'GL-9e takeMatch 後に view.frame 増加 (before=' + frameBefore + ' after=' + String(v === null ? null : v.frame) + ')');

      sess.destroy();
      hostLobby.destroy();
      gl.lobby.destroy();
    });

  } finally {
    // ラッパーを必ず元に戻す（差し替えたままにしない）
    LTS.netsession.createGuest = origCreateGuest;
    guestTickCount = 0;
    guestDestroyCount = 0;
  }
});

// ============================================================
// GL-10 makeReadInput（段階5-10b-2b-2b）
// LTS.input をテスト用に差し替える（netsim.js の loadLTS では input.js を読み込まないため LTS.input は undefined）。
// 差し替えた sample は引数 (playerId, control) を記録し、sampleResult で指定した {dir, turn} を返す。
// グループの最後に必ず元に戻す。
// ============================================================
(function () {
  var origInput = LTS.input;
  var sampleCalls = [];
  var sampleResult = { dir: 0, turn: 0 };
  // 'result': sampleResult を毎回返す（GL-10b/10d用）。'script': sampleScript を1回だけ返し以後は {dir:-1, turn:0}（GL-10c用）。
  var sampleMode = 'result';
  var sampleScript = { dir: -1, turn: 0 };
  var scriptUsed = false;
  var scriptActive = false;
  LTS.input = {
    sample: function (playerId, control) {
      sampleCalls.push({ playerId: playerId, control: control });
      if (sampleMode === 'script' && scriptActive && !scriptUsed) {
        scriptUsed = true;
        return { dir: sampleScript.dir, turn: sampleScript.turn };
      }
      return { dir: sampleResult.dir, turn: sampleResult.turn };
    }
  };

  try {
    // ----- GL-10a 使えない状態 -----
    countGroup('GL-10a 使えない状態', function () {

      // (i) 'waiting'（init 前：guest.client() は非 null だが inited === false）
      (function () {
        var clk = { v: 0 };
        var hostLobby = LTS.netlobby.createHostLobby({
          maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
          Peer: FakePeer, onChange: function () {}
        });
        pump(); pump();
        var roomId = hostLobby.state().roomId;
        var gl = createGuestLobby(roomId, clk, 'g0');
        waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
        check(gl.lobby.state().status === 'waiting', 'GL-10a waiting ゲスト waiting (実際=' + gl.lobby.state().status + ')');
        sampleCalls.length = 0;
        var fn = gl.lobby.makeReadInput('arrows');
        var r = fn();
        check(r === 0, 'GL-10a waiting makeReadInput() === 0 (実際=' + r + ')');
        check(sampleCalls.length === 0, 'GL-10a waiting sample 呼び出し回数=0 (実際=' + sampleCalls.length + ')');
        hostLobby.destroy();
        gl.lobby.destroy();
      })();

      // (i-b) 'joining'（guest は非 null、guest.client() は null）
      (function () {
        var clk = { v: 0 };
        var hostLobby = LTS.netlobby.createHostLobby({
          maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
          Peer: FakePeer, onChange: function () {}
        });
        pump(); pump();
        var roomId = hostLobby.state().roomId;
        var gl = createGuestLobby(roomId, clk, 'g0');
        // step() で 1イベントずつ処理して 'joining' を観測（pump だと welcome まで届いてしまう）
        var reachedJoining = false;
        for (var s = 0; s < 10; s++) {
          step();
          if (gl.lobby.state().status === 'joining') { reachedJoining = true; break; }
        }
        check(reachedJoining, 'GL-10a joining ゲスト joining (実際=' + gl.lobby.state().status + ')');
        sampleCalls.length = 0;
        var fn = gl.lobby.makeReadInput('arrows');
        var r = fn();
        check(r === 0, 'GL-10a joining makeReadInput() === 0 (実際=' + r + ')');
        check(sampleCalls.length === 0, 'GL-10a joining sample 呼び出し回数=0 (実際=' + sampleCalls.length + ')');
        hostLobby.destroy();
        gl.lobby.destroy();
      })();

      // (ii) 'connecting'（作成直後：guest === null）
      (function () {
        var clk = { v: 0 };
        var gl = createGuestLobby('LTS-AAAA', clk, 'g0');
        check(gl.lobby.state().status === 'connecting', 'GL-10a connecting 作成直後 status=connecting (実際=' + gl.lobby.state().status + ')');
        sampleCalls.length = 0;
        var fn = gl.lobby.makeReadInput('arrows');
        var r = fn();
        check(r === 0, 'GL-10a connecting makeReadInput() === 0 (実際=' + r + ')');
        check(sampleCalls.length === 0, 'GL-10a connecting sample 呼び出し回数=0 (実際=' + sampleCalls.length + ')');
        gl.lobby.destroy();
      })();

      // (ii-b) 'failed'（存在しない部屋）
      (function () {
        var clk = { v: 0 };
        var gl = createGuestLobby('LTS-AAAC', clk, 'g0');
        var waited = 0;
        while (gl.lobby.state().status !== 'failed' && waited < 100) {
          pump(); gl.lobby.tick(); pump(); clk.v = clk.v + 33; waited = waited + 1;
        }
        check(gl.lobby.state().status === 'failed', 'GL-10a failed status=failed (実際=' + gl.lobby.state().status + ')');
        sampleCalls.length = 0;
        var fn = gl.lobby.makeReadInput('arrows');
        var r = fn();
        check(r === 0, 'GL-10a failed makeReadInput() === 0 (実際=' + r + ')');
        check(sampleCalls.length === 0, 'GL-10a failed sample 呼び出し回数=0 (実際=' + sampleCalls.length + ')');
        gl.lobby.destroy();
      })();

      // (iii) destroy 後
      (function () {
        var clk = { v: 0 };
        var hostLobby = LTS.netlobby.createHostLobby({
          maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
          Peer: FakePeer, onChange: function () {}
        });
        pump(); pump();
        var roomId = hostLobby.state().roomId;
        var gl = createGuestLobby(roomId, clk, 'g0');
        waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
        gl.lobby.destroy();
        check(gl.lobby.state().status === 'closed', 'GL-10a destroy 後 status=closed (実際=' + gl.lobby.state().status + ')');
        sampleCalls.length = 0;
        var fn = gl.lobby.makeReadInput('arrows');
        var r = fn();
        check(r === 0, 'GL-10a destroy 後 makeReadInput() === 0 (実際=' + r + ')');
        check(sampleCalls.length === 0, 'GL-10a destroy 後 sample 呼び出し回数=0 (実際=' + sampleCalls.length + ')');
        hostLobby.destroy();
      })();
    });

    // ----- GL-10b 変換の確認 -----
    countGroup('GL-10b 変換の確認', function () {
      LTS.rng.setSource(mulberry32(11));
      var clk = { v: 0 };
      var hostLobby = LTS.netlobby.createHostLobby({
        maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
        Peer: FakePeer, onChange: function () {}
      });
      pump(); pump();
      var roomId = hostLobby.state().roomId;
      var gl = createGuestLobby(roomId, clk, 'g0');
      waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
      var sess = hostLobby.start(makeSettings(3));
      check(sess !== null, 'GL-10b host start 成功');
      var played = false;
      var i = 0;
      while (i < 200 && !played) {
        pump(); hostLobby.tick(); pump(); sess.tick(); pump(); gl.lobby.tick(); pump(); clk.v = clk.v + 33;
        i = i + 1;
        if (gl.lobby.state().status === 'playing') { played = true; }
      }
      check(played === true, 'GL-10b ゲスト status=playing (実際=' + gl.lobby.state().status + ')');

      var h = gl.lobby.takeMatch(function () { return 0; });
      check(h !== null, 'GL-10b takeMatch 非 null');
      var v0 = h !== null ? h.view() : null;
      check(v0 !== null, 'GL-10b handle.view() 非 null');
      var curDir = v0 !== null ? v0.players[1].dir : -1;
      check(curDir >= 0 && curDir <= 3, 'GL-10b curDir=players[1].dir は 0..3 (実際=' + curDir + ')');

      // 絶対方向の経路（cmd.dir が 0..3）と旋回の経路（dir=-1）を、curDir によらないリテラルの期待値で検査する。
      // 「なし」（同じ向きと同一入力）は重複のため削除。
      var cases = [
        { label: '左', cmd: { dir: (curDir + 3) % 4, turn: 0 }, want: -1 },
        { label: '右', cmd: { dir: (curDir + 1) % 4, turn: 0 }, want: 1 },
        { label: '逆向き', cmd: { dir: (curDir + 2) % 4, turn: 0 }, want: 0 },
        { label: '同じ向き', cmd: { dir: curDir, turn: 0 }, want: 0 },
        { label: '左旋回', cmd: { dir: -1, turn: -1 }, want: -1 },
        { label: '右旋回', cmd: { dir: -1, turn: 1 }, want: 1 },
        { label: '旋回なし', cmd: { dir: -1, turn: 0 }, want: 0 }
      ];
      var c = 0;
      while (c < cases.length) {
        var caseItem = cases[c];
        sampleResult = { dir: caseItem.cmd.dir, turn: caseItem.cmd.turn };
        sampleCalls.length = 0;
        var fn = gl.lobby.makeReadInput('arrows');
        var got = fn();
        var want = caseItem.want;
        check(got === want, 'GL-10b ' + caseItem.label + '(curDir=' + curDir + ') 期待=' + want + ' 実際=' + got);
        check(sampleCalls.length === 1, 'GL-10b ' + caseItem.label + ' sample 呼び出し回数=1 (実際=' + sampleCalls.length + ')');
        check(sampleCalls.length >= 1 && sampleCalls[sampleCalls.length - 1].playerId === 1,
          'GL-10b ' + caseItem.label + ' sample playerId=1 (実際=' + String(sampleCalls.length >= 1 ? sampleCalls[sampleCalls.length - 1].playerId : null) + ')');
        check(sampleCalls.length >= 1 && sampleCalls[sampleCalls.length - 1].control === 'arrows',
          'GL-10b ' + caseItem.label + ' sample control=arrows (実際=' + String(sampleCalls.length >= 1 ? sampleCalls[sampleCalls.length - 1].control : null) + ')');
        c = c + 1;
      }
      h !== null ? h.destroy() : null;
      sess.destroy();
      hostLobby.destroy();
      gl.lobby.destroy();
    });

    // ----- GL-10c エンドツーエンド -----
    countGroup('GL-10c エンドツーエンド', function () {
      // sample モック：ワンショット。scriptActive かつ scriptUsed===false のとき sampleScript を1回だけ返し、
      // それ以降は {dir:-1, turn:0} を返す（input.ts の pendingTurn ワンショット仕様を再現）。
      // trigger：loops===10 の時点で右旋回（turn:1）または左旋回（turn:-1）を「予約」する。
      var STRAIGHT_LOOPS = 100;

      function trigger(turn) {
        sampleScript = { dir: -1, turn: turn };
        scriptUsed = false;
        scriptActive = true;
      }

      // runScenario：turnMode は 'right' | 'left' | 'straight'。
      // 直進の場合は script を発火させず、固定ループ数（STRAIGHT_LOOPS）で dir 不変を確認する。
      function runScenario(turnMode) {
        sampleMode = 'script';
        scriptActive = false;
        scriptUsed = false;
        LTS.rng.setSource(mulberry32(21));
        var clk = { v: 0 };
        var hostLobby = LTS.netlobby.createHostLobby({
          maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
          Peer: FakePeer, onChange: function () {}
        });
        pump(); pump();
        var roomId = hostLobby.state().roomId;
        var gl = createGuestLobby(roomId, clk, 'g0');
        waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
        var sess = hostLobby.start(makeSettings(3));
        check(sess !== null, 'GL-10c ' + turnMode + ' host start 成功');
        var played = false;
        var i = 0;
        while (i < 300 && !played) {
          pump(); hostLobby.tick(); pump(); sess.tick(); pump(); gl.lobby.tick(); pump(); clk.v = clk.v + 33;
          i = i + 1;
          if (gl.lobby.state().status === 'playing') { played = true; }
        }
        check(played === true, 'GL-10c ' + turnMode + ' ゲスト status=playing (実際=' + gl.lobby.state().status + ')');

        var handle = gl.lobby.takeMatch(gl.lobby.makeReadInput('arrows'));
        check(handle !== null, 'GL-10c ' + turnMode + ' takeMatch 非 null');

        var vStart = handle !== null ? handle.view() : null;
        var startDir = vStart !== null ? vStart.players[1].dir : -1;
        check(startDir >= 0 && startDir <= 3, 'GL-10c ' + turnMode + ' startDir=players[1].dir は 0..3 (実際=' + startDir + ')');

        var turned = false;
        var loops = 0;
        var maxLoops = turnMode === 'straight' ? STRAIGHT_LOOPS : 300;
        while (loops < maxLoops && !turned) {
          pump(); hostLobby.tick(); pump(); sess.tick(); pump(); handle.tick(); pump(); clk.v = clk.v + 33;
          loops = loops + 1;
          if (loops === 10 && turnMode !== 'straight') {
            trigger(turnMode === 'right' ? 1 : -1);
          }
          if (sess.state.players[1].dir !== startDir) { turned = true; }
        }

        var result = {
          loops: loops,
          turned: turned,
          finalDir: sess.state.players[1].dir,
          startDir: startDir
        };

        handle !== null ? handle.destroy() : null;
        sess.destroy();
        hostLobby.destroy();
        gl.lobby.destroy();

        sampleMode = 'result';

        return result;
      }

      // 右旋回：players[1].dir が (startDir + 1) % 4 に等しくなること
      var right = runScenario('right');
      check(right.turned === true, 'GL-10c 右旋回 旋回検出 (loops=' + right.loops + ' startDir=' + right.startDir + ' finalDir=' + right.finalDir + ')');
      check(right.finalDir === (right.startDir + 1) % 4, 'GL-10c 右旋回 players[1].dir=(startDir+1)%4 (startDir=' + right.startDir + ' finalDir=' + right.finalDir + ')');

      // 左旋回：同じ seed・同じ進め方で turn:-1 を予約し、players[1].dir が (startDir + 3) % 4 に等しくなること
      var left = runScenario('left');
      check(left.turned === true, 'GL-10c 左旋回 旋回検出 (loops=' + left.loops + ' startDir=' + left.startDir + ' finalDir=' + left.finalDir + ')');
      check(left.finalDir === (left.startDir + 3) % 4, 'GL-10c 左旋回 players[1].dir=(startDir+3)%4 (startDir=' + left.startDir + ' finalDir=' + left.finalDir + ')');

      // 対照（常に直進）：同じ seed・固定ループ数で dir 不変
      var straight = runScenario('straight');
      check(straight.finalDir === straight.startDir, 'GL-10c 対照 常に直進なら dir 不変 (startDir=' + straight.startDir + ' finalDir=' + straight.finalDir + ' loops=' + straight.loops + ')');
    });

    // ----- GL-10d takeMatch が readInput を実際に使う -----
    countGroup('GL-10d takeMatch が readInput を実際に使う', function () {
      LTS.rng.setSource(mulberry32(31));
      var clk = { v: 0 };
      var hostLobby = LTS.netlobby.createHostLobby({
        maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
        Peer: FakePeer, onChange: function () {}
      });
      pump(); pump();
      var roomId = hostLobby.state().roomId;
      var gl = createGuestLobby(roomId, clk, 'g0');
      waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
      var sess = hostLobby.start(makeSettings(3));
      check(sess !== null, 'GL-10d host start 成功');
      var played = false;
      var i = 0;
      while (i < 300 && !played) {
        pump(); hostLobby.tick(); pump(); sess.tick(); pump(); gl.lobby.tick(); pump(); clk.v = clk.v + 33;
        i = i + 1;
        if (gl.lobby.state().status === 'playing') { played = true; }
      }
      check(played === true, 'GL-10d ゲスト status=playing (実際=' + gl.lobby.state().status + ')');

      var handle = gl.lobby.takeMatch(gl.lobby.makeReadInput('arrows'));
      check(handle !== null, 'GL-10d takeMatch 非 null');
      var vStart = handle !== null ? handle.view() : null;
      var startDir = vStart !== null ? vStart.players[1].dir : -1;
      check(startDir >= 0 && startDir <= 3, 'GL-10d startDir=players[1].dir は 0..3 (実際=' + startDir + ')');
      sampleResult = { dir: startDir, turn: 0 };

      sampleCalls.length = 0;
      var sampleBefore = sampleCalls.length;
      var j = 0;
      while (j < 10) {
        pump(); hostLobby.tick(); pump(); sess.tick(); pump(); handle.tick(); pump(); clk.v = clk.v + 33;
        j = j + 1;
      }
      var sampleAfter = sampleCalls.length;
      check(sampleAfter - sampleBefore === 10,
        'GL-10d handle.tick() x10 で sample 呼び出し回数 +10 (before=' + sampleBefore + ' after=' + sampleAfter + ')');

      handle !== null ? handle.destroy() : null;
      sess.destroy();
      hostLobby.destroy();
      gl.lobby.destroy();
    });

  } finally {
    LTS.input = origInput;
    sampleCalls = [];
  }
})();

// ============================================================
// L-12 yourIds（段階5-10b-3-4c-1）
// NetGuestLobby.yourIds(): number[] — 自分の担当プレイヤーIDのコピー。
// ============================================================
countGroup('L-12 yourIds', function () {

  // ゲスト1人を作り playing まで進める（maxSteps の tick 上限つき。到達しなければ null）。
  function setupPlaying1Guest(maxSteps) {
    var clk = { v: 0 };
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;
    if (roomId === null) { return null; }
    var gl = createGuestLobby(roomId, clk, 'g0');
    waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
    if (gl.lobby.state().status !== 'waiting') { return null; }
    LTS.rng.setSource(mulberry32(13));
    var sess = hostLobby.start(makeSettings(3));
    if (sess === null) { return null; }
    var steps = 0;
    var played = false;
    while (steps < maxSteps) {
      pump();
      hostLobby.tick();
      pump();
      sess.tick();
      pump();
      gl.lobby.tick();
      pump();
      clk.v = clk.v + 33;
      steps = steps + 1;
      if (gl.lobby.state().status === 'playing') { played = true; break; }
    }
    if (!played) { return null; }
    return { hostLobby: hostLobby, sess: sess, gl: gl, clk: clk, steps: steps };
  }

  // ----- L-12a connecting/joining/waiting では [] -----
  countGroup('L-12a connecting/joining/waiting では []', function () {
    var clk = { v: 0 };
    var gl = createGuestLobby('LTS-AAAA', clk, 'g0');
    check(gl.lobby.state().status === 'connecting', 'L-12a 作成直後 status=connecting (実際=' + gl.lobby.state().status + ')');
    check(gl.lobby.yourIds().length === 0, 'L-12a connecting yourIds().length=0 (実際=' + gl.lobby.yourIds().length + ')');

    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
      Peer: FakePeer, onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;
    check(roomId !== null, 'L-12a ホスト roomId 非 null');
    var gl2 = createGuestLobby(roomId, clk, 'g1');
    var reachedJoining = false;
    for (var s = 0; s < 20; s++) {
      step();
      if (gl2.lobby.state().status === 'joining') { reachedJoining = true; break; }
    }
    check(reachedJoining, 'L-12a joining に到達 (実際=' + gl2.lobby.state().status + ')');
    check(gl2.lobby.yourIds().length === 0, 'L-12a joining yourIds().length=0 (実際=' + gl2.lobby.yourIds().length + ')');

    var waited = waitUntilWaiting(hostLobby, gl2.lobby, clk, 200);
    check(gl2.lobby.state().status === 'waiting', 'L-12a waiting に到達 (実際=' + gl2.lobby.state().status + ' steps=' + waited + ')');
    check(gl2.lobby.yourIds().length === 0, 'L-12a waiting yourIds().length=0 (実際=' + gl2.lobby.yourIds().length + ')');

    hostLobby.destroy();
    gl.lobby.destroy();
    gl2.lobby.destroy();
  });

  // ----- L-12b playing では [1] -----
  countGroup('L-12b playing では [1]', function () {
    var r = setupPlaying1Guest(200);
    check(r !== null, 'L-12b ゲスト1人 playing に到達 (steps=' + (r === null ? 'なし' : r.steps) + ')');
    if (r !== null) {
      check(JSON.stringify(r.gl.lobby.yourIds()) === '[1]', 'L-12b yourIds()=[1] (実際=' + JSON.stringify(r.gl.lobby.yourIds()) + ')');
      r.sess.destroy();
      r.hostLobby.destroy();
      r.gl.lobby.destroy();
    }
  });

  // 2人目のゲストも作れるか確認（作れれば [2] も確認。作れなければ1人だけでよい）
  countGroup('L-12b-2 2人目のゲスト yourIds()=[2]', function () {
    var clk = { v: 0 };
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;
    check(roomId !== null, 'L-12b-2 ホスト roomId 非 null');
    var gl0 = createGuestLobby(roomId, clk, 'g0');
    var gl1 = createGuestLobby(roomId, clk, 'g1');
    waitUntilWaiting(hostLobby, gl0.lobby, clk, 200);
    waitUntilWaiting(hostLobby, gl1.lobby, clk, 200);
    check(gl0.lobby.state().status === 'waiting', 'L-12b-2 ゲスト0 waiting (実際=' + gl0.lobby.state().status + ')');
    check(gl1.lobby.state().status === 'waiting', 'L-12b-2 ゲスト1 waiting (実際=' + gl1.lobby.state().status + ')');
    LTS.rng.setSource(mulberry32(17));
    var sess = hostLobby.start(makeSettings(3));
    check(sess !== null, 'L-12b-2 host start 成功');
    if (sess !== null) {
      var steps = 0;
      var bothPlaying = false;
      while (steps < 200) {
        pump();
        hostLobby.tick();
        pump();
        sess.tick();
        pump();
        gl0.lobby.tick(); pump();
        gl1.lobby.tick(); pump();
        clk.v = clk.v + 33;
        steps = steps + 1;
        if (gl0.lobby.state().status === 'playing' && gl1.lobby.state().status === 'playing') {
          bothPlaying = true; break;
        }
      }
      check(bothPlaying, 'L-12b-2 両ゲスト playing に到達 (実際=' + gl0.lobby.state().status + '/' + gl1.lobby.state().status + ' steps=' + steps + ')');
      if (bothPlaying) {
        check(JSON.stringify(gl0.lobby.yourIds()) === '[1]', 'L-12b-2 ゲスト0 yourIds()=[1] (実際=' + JSON.stringify(gl0.lobby.yourIds()) + ')');
        check(JSON.stringify(gl1.lobby.yourIds()) === '[2]', 'L-12b-2 ゲスト1 yourIds()=[2] (実際=' + JSON.stringify(gl1.lobby.yourIds()) + ')');
      }
      sess.destroy();
      hostLobby.destroy();
      gl0.lobby.destroy();
      gl1.lobby.destroy();
    }
  });

  // ----- L-12c 返却配列はコピー（呼び出し側の書き換えで内部に影響しない） -----
  countGroup('L-12c 返却配列はコピー', function () {
    var r = setupPlaying1Guest(200);
    check(r !== null, 'L-12c ゲスト1人 playing に到達 (steps=' + (r === null ? 'なし' : r.steps) + ')');
    if (r !== null) {
      var arr = r.gl.lobby.yourIds();
      check(JSON.stringify(arr) === '[1]', 'L-12c 初期 yourIds()=[1] (実際=' + JSON.stringify(arr) + ')');
      arr.push(999);
      check(JSON.stringify(r.gl.lobby.yourIds()) === '[1]', 'L-12c 書き換え後も lobby 側は [1] (実際=' + JSON.stringify(r.gl.lobby.yourIds()) + ')');
      var arr2 = r.gl.lobby.yourIds();
      check(arr2 !== arr, 'L-12c 2 回目は別の配列インスタンス');
      check(JSON.stringify(arr2) === '[1]', 'L-12c 2 回目 yourIds()=[1] (実際=' + JSON.stringify(arr2) + ')');
      r.sess.destroy();
      r.hostLobby.destroy();
      r.gl.lobby.destroy();
    }
  });

  // ----- L-12d takeMatch 後も同じ値 -----
  countGroup('L-12d takeMatch 後も同じ値', function () {
    var r = setupPlaying1Guest(200);
    check(r !== null, 'L-12d ゲスト1人 playing に到達 (steps=' + (r === null ? 'なし' : r.steps) + ')');
    if (r !== null) {
      check(JSON.stringify(r.gl.lobby.yourIds()) === '[1]', 'L-12d takeMatch 前 yourIds()=[1] (実際=' + JSON.stringify(r.gl.lobby.yourIds()) + ')');
      var handle = r.gl.lobby.takeMatch(function () { return 0; });
      check(handle !== null, 'L-12d takeMatch 非 null');
      if (handle !== null) {
        check(JSON.stringify(r.gl.lobby.yourIds()) === '[1]', 'L-12d takeMatch 後 yourIds()=[1] (実際=' + JSON.stringify(r.gl.lobby.yourIds()) + ')');
        handle.destroy();
      }
      r.sess.destroy();
      r.hostLobby.destroy();
      r.gl.lobby.destroy();
    }
  });

  // ----- L-12e destroy 後は [] -----
  countGroup('L-12e destroy 後は []', function () {
    var r = setupPlaying1Guest(200);
    check(r !== null, 'L-12e ゲスト1人 playing に到達 (steps=' + (r === null ? 'なし' : r.steps) + ')');
    if (r !== null) {
      check(JSON.stringify(r.gl.lobby.yourIds()) === '[1]', 'L-12e destroy 前 yourIds()=[1] (実際=' + JSON.stringify(r.gl.lobby.yourIds()) + ')');
      r.gl.lobby.destroy();
      check(r.gl.lobby.state().status === 'closed', 'L-12e destroy 後 status=closed (実際=' + r.gl.lobby.state().status + ')');
      check(r.gl.lobby.yourIds().length === 0, 'L-12e destroy 後 yourIds().length=0 (実際=' + r.gl.lobby.yourIds().length + ')');
      r.sess.destroy();
      r.hostLobby.destroy();
    }
  });

  // ----- L-12f invalid-room で failed: [] -----
  countGroup('L-12f invalid-room は []', function () {
    var clk = { v: 0 };
    var instancesBefore = net.instances.length;
    var gl = createGuestLobby('!!!', clk, 'g0');
    check(gl.lobby.state().status === 'failed', 'L-12f invalid-room status=failed (実際=' + gl.lobby.state().status + ')');
    check(gl.lobby.state().error === 'invalid-room', 'L-12f エラー=invalid-room (実際=' + String(gl.lobby.state().error) + ')');
    check(net.instances.length === instancesBefore, 'L-12f 接続なし (instances 増加なし)');
    check(gl.lobby.yourIds().length === 0, 'L-12f invalid-room yourIds().length=0 (実際=' + gl.lobby.yourIds().length + ')');
    gl.lobby.destroy();
    check(gl.lobby.state().status === 'closed', 'L-12f destroy 後 status=closed (実際=' + gl.lobby.state().status + ')');
    check(gl.lobby.yourIds().length === 0, 'L-12f destroy 後 yourIds().length=0 (実際=' + gl.lobby.yourIds().length + ')');
  });

});

// ============================================================
// 段階5-11e-1: ゲストロビー roster/startNotice 受信
// ============================================================

// ホストロビーとゲストロビーを FakePeer でつなぎ、ゲストが waiting になるまで進める
function connectGuestToHost(hostLobby, clk, name, maxSteps) {
  pump(); pump();
  var roomId = hostLobby.state().roomId;
  check(roomId !== null, 'host roomId 非 null');
  var gl = createGuestLobby(roomId, clk, name);
  var steps = waitUntilWaiting(hostLobby, gl.lobby, clk, maxSteps);
  return { hostLobby: hostLobby, gl: gl, roomId: roomId, steps: steps };
}

// G-1 参加直後: ゲストロビーの state().roster が ['ホスト', 自分の名前] になる。startNoticeSec は null
countGroup('G-1 参加直後 roster/startNotice', function () {
  var clk = { v: 0 };
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  var cx = connectGuestToHost(hostLobby, clk, 'g0', 200);
  check(cx.gl.lobby.state().status === 'waiting', 'G-1 ゲスト status=waiting (実際=' + cx.gl.lobby.state().status + ')');
  check(JSON.stringify(cx.gl.lobby.state().roster) === JSON.stringify(['ホスト', 'g0']),
    'G-1 roster=[\\\"ホスト\\\",\\\"g0\\\"] (実際=' + JSON.stringify(cx.gl.lobby.state().roster) + ')');
  check(cx.gl.lobby.state().startNoticeSec === null, 'G-1 startNoticeSec===null');
  cx.hostLobby.destroy();
  cx.gl.lobby.destroy();
});

// G-2 2 人目のゲストが参加すると、1 人目の state().roster が [ホスト, g0, g1] に更新される。
// onChange が、roster の変化で呼ばれる（同じ内容で、2 回呼ばれない）
countGroup('G-2 2 人目参加で roster 更新', function () {
  var clk = { v: 0 };
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;
  check(roomId !== null, 'G-2 host roomId 非 null');

  var gl0 = createGuestLobby(roomId, clk, 'g0');
  var steps0 = waitUntilWaiting(hostLobby, gl0.lobby, clk, 200);
  check(gl0.lobby.state().status === 'waiting', 'G-2 g0 waiting');
  check(JSON.stringify(gl0.lobby.state().roster) === JSON.stringify(['ホスト', 'g0']),
    'G-2 g0 初回 roster=[\\\"ホスト\\\",\\\"g0\\\"] (実際=' + JSON.stringify(gl0.lobby.state().roster) + ')');

  var gl1 = createGuestLobby(roomId, clk, 'g1');
  var steps1 = waitUntilWaiting(hostLobby, gl1.lobby, clk, 200);
  check(gl1.lobby.state().status === 'waiting', 'G-2 g1 waiting');

  var updated = false;
  var i = 0;
  while (i < 100 && !updated) {
    pump();
    hostLobby.tick();
    gl0.lobby.tick();
    gl1.lobby.tick();
    pump();
    clk.v = clk.v + 33;
    i++;
    if (JSON.stringify(gl0.lobby.state().roster) === JSON.stringify(['ホスト', 'g0', 'g1'])) {
      updated = true;
    }
  }
  check(updated, 'G-2 g0 roster 更新 (steps=' + i + ')');
  check(JSON.stringify(gl0.lobby.state().roster) === JSON.stringify(['ホスト', 'g0', 'g1']),
    'G-2 g0 roster=[\\\"ホスト\\\",\\\"g0\\\",\\\"g1\\\"] (実際=' + JSON.stringify(gl0.lobby.state().roster) + ')');

  var onChangeCountBefore = gl0.results.length;
  var j = 0;
  while (j < 20) {
    pump();
    hostLobby.tick();
    gl0.lobby.tick();
    pump();
    clk.v = clk.v + 33;
    j++;
  }
  check(gl0.results.length === onChangeCountBefore, 'G-2 同一内容で onChange 追加なし (before=' + onChangeCountBefore + ' after=' + gl0.results.length + ')');

  hostLobby.destroy();
  gl0.lobby.destroy();
  gl1.lobby.destroy();
});

// G-3 ホストが requestStart すると、ゲストの state().startNoticeSec===5。onChange が呼ばれる
countGroup('G-3 requestStart で startNotice', function () {
  var clk = { v: 0 };
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  var cx = connectGuestToHost(hostLobby, clk, 'g0', 200);
  check(cx.gl.lobby.state().status === 'waiting', 'G-3 ゲスト waiting');

  var changeCountBefore = cx.gl.results.length;

  check(hostLobby.requestStart(makeSettings(2)) === true, 'G-3 requestStart true');
  pump();
  check(cx.gl.lobby.state().startNoticeSec === 5, 'G-3 startNoticeSec===5 (実際=' + String(cx.gl.lobby.state().startNoticeSec) + ')');
  check(cx.gl.results.length === changeCountBefore + 1, 'G-3 onChange 呼ばれた (before=' + changeCountBefore + ' after=' + cx.gl.results.length + ')');

  cx.hostLobby.destroy();
  cx.gl.lobby.destroy();
});

// G-4 ゲストが抜けると、残りのゲストの roster が更新される
countGroup('G-4 ゲスト離脱で roster 更新', function () {
  var clk = { v: 0 };
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;
  check(roomId !== null, 'G-4 host roomId 非 null');

  var gl0 = createGuestLobby(roomId, clk, 'g0');
  waitUntilWaiting(hostLobby, gl0.lobby, clk, 200);
  check(gl0.lobby.state().status === 'waiting', 'G-4 g0 waiting');

  var gl1 = createGuestLobby(roomId, clk, 'g1');
  waitUntilWaiting(hostLobby, gl1.lobby, clk, 200);
  check(gl1.lobby.state().status === 'waiting', 'G-4 g1 waiting');

  check(JSON.stringify(gl0.lobby.state().roster) === JSON.stringify(['ホスト', 'g0', 'g1']),
    'G-4 g0 初回 roster (実際=' + JSON.stringify(gl0.lobby.state().roster) + ')');

  gl0.lobby.destroy();
  pump();
  hostLobby.tick();
  pump();

  var updated = false;
  var i = 0;
  while (i < 100 && !updated) {
    pump();
    hostLobby.tick();
    gl1.lobby.tick();
    pump();
    clk.v = clk.v + 33;
    i++;
    if (JSON.stringify(gl1.lobby.state().roster) === JSON.stringify(['ホスト', 'g1'])) {
      updated = true;
    }
  }
  check(updated, 'G-4 g1 roster 更新 (steps=' + i + ')');
  check(JSON.stringify(gl1.lobby.state().roster) === JSON.stringify(['ホスト', 'g1']),
    'G-4 g1 roster=[\\\"ホスト\\\",\\\"g1\\\"] (実際=' + JSON.stringify(gl1.lobby.state().roster) + ')');

  hostLobby.destroy();
  gl1.lobby.destroy();
});

// G-5 destroy 後に roster メッセージが届いても、state が変わらない（onChange も呼ばれない）
countGroup('G-5 destroy 後は roster 変更なし', function () {
  var clk = { v: 0 };
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  var cx = connectGuestToHost(hostLobby, clk, 'g0', 200);
  check(cx.gl.lobby.state().status === 'waiting', 'G-5 ゲスト waiting');
  check(JSON.stringify(cx.gl.lobby.state().roster) === JSON.stringify(['ホスト', 'g0']),
    'G-5 初回 roster (実際=' + JSON.stringify(cx.gl.lobby.state().roster) + ')');

  cx.gl.lobby.destroy();
  check(cx.gl.lobby.state().status === 'closed', 'G-5 destroy 後 status=closed (実際=' + cx.gl.lobby.state().status + ')');
  // destroy 後は roster と startNoticeSec は最後の値のまま（状態の形だけ守る）
  check(JSON.stringify(cx.gl.lobby.state().roster) === JSON.stringify(['ホスト', 'g0']),
    'G-5 destroy 後 roster は最後の値を保持 (実際=' + JSON.stringify(cx.gl.lobby.state().roster) + ')');
  check(cx.gl.lobby.state().startNoticeSec === null, 'G-5 destroy 後 startNoticeSc=null');

  var onChangeCountBefore = cx.gl.results.length;

  var i = 0;
  while (i < 20) {
    pump();
    hostLobby.tick();
    cx.gl.lobby.tick();
    pump();
    clk.v = clk.v + 33;
    i++;
  }

  check(cx.gl.lobby.state().status === 'closed', 'G-5 roster 送信後も status=closed (実際=' + cx.gl.lobby.state().status + ')');
  check(JSON.stringify(cx.gl.lobby.state().roster) === JSON.stringify(['ホスト', 'g0']),
    'G-5 roster 送信後も roster は最後の値を保持');
  check(cx.gl.lobby.state().startNoticeSec === null, 'G-5 roster 送信後も startNoticeSc=null');
  check(cx.gl.results.length === onChangeCountBefore, 'G-5 destroy 後 onChange 件数不変 (before=' + onChangeCountBefore + ' after=' + cx.gl.results.length + ')');

  hostLobby.destroy();
});

// G-6 新しい init（2 試合目の開始）が届くと startNoticeSec が null に戻る
countGroup('G-6 init で startNoticeSec 初期化', function () {
  var clk = { v: 0 };
  LTS.rng.setSource(mulberry32(5));
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  var cx = connectGuestToHost(hostLobby, clk, 'g0', 200);
  check(cx.gl.lobby.state().status === 'waiting', 'G-6 ゲスト waiting');

  check(hostLobby.requestStart(makeSettings(2)) === true, 'G-6 requestStart true');
  pump();
  check(cx.gl.lobby.state().startNoticeSec === 5, 'G-6 startNoticeSec===5 (実際=' + String(cx.gl.lobby.state().startNoticeSec) + ')');

  var launched = false;
  var i = 0;
  while (i < 500 && !launched) {
    pump();
    hostLobby.tick();
    pump();
    cx.gl.lobby.tick();
    pump();
    clk.v = clk.v + 33;
    i++;
    if (hostLobby.state().status === 'playing') { launched = true; }
  }
  check(launched, 'G-6 launch 完了 (steps=' + i + ')');
  check(hostLobby.state().status === 'playing', 'G-6 host status=playing');

  var sess = hostLobby.takeSession();
  check(sess !== null, 'G-6 takeSession() 非 null');

  var initReceived = false;
  var j = 0;
  if (sess !== null) {
    while (j < 200 && !initReceived) {
      pump();
      sess.tick();
      pump();
      cx.gl.lobby.tick();
      pump();
      clk.v = clk.v + 33;
      j++;
      if (cx.gl.lobby.state().startNoticeSec === null) { initReceived = true; }
    }
  }
  check(initReceived, 'G-6 startNoticeSec が null に戻った (j=' + j + ')');
  check(cx.gl.lobby.state().startNoticeSec === null, 'G-6 startNoticeSec===null');

  if (sess) { sess.destroy(); }
  cx.hostLobby.destroy();
  cx.gl.lobby.destroy();
});

// ホスト session と ゲスト handle を両方駆動して試合を最後まで進める。
function runHostGuestMatch(sess, handle, clk, maxTicks) {
  var ticks = 0;
  while (!handle.hasEnded() && ticks < maxTicks) {
    pump();
    sess.tick();
    pump();
    handle.tick();
    pump();
    clk.v = clk.v + 33;
    ticks = ticks + 1;
  }
  return { ticks: ticks, ended: handle.hasEnded() };
}
// ホストロビーとゲストロビーを FakePeer でつなぎ、ゲストが waiting になるまで進める。
function connectGuestForH(hostLobby, clk, name, maxSteps) {
  pump(); pump();
  var roomId = hostLobby.state().roomId;
  check(roomId !== null, 'host roomId 非 null');
  var gl = createGuestLobby(roomId, clk, name);
  var steps = waitUntilWaiting(hostLobby, gl.lobby, clk, maxSteps);
  return { hostLobby: hostLobby, gl: gl, roomId: roomId, steps: steps };
}
// ============================================================
// H-1 1 試合目(ホスト start() 即時)を最後まで進める
// ============================================================
countGroup('H-1 1 試合目(ホスト start() 即時)', function () {
  var clk = { v: 0 };
  var cx = connectGuestForH(LTS.netlobby.createHostLobby({
    maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
    Peer: FakePeer, onChange: function () {}
  }), clk, 'g0', 200);
  check(cx.gl.lobby.state().status === 'waiting', 'H-1 ゲスト waiting (steps=' + cx.steps + ')');
  LTS.rng.setSource(mulberry32(1));
  var sess = cx.hostLobby.start(makeSettings(2));
  check(sess !== null, 'H-1 ホスト start() 非 null');
  if (sess !== null) {
    var st = 0;
    var reached = false;
    while (st < 200 && !reached) {
      pump(); cx.hostLobby.tick(); pump(); cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33; st = st + 1;
      if (cx.gl.lobby.state().status === 'playing') { reached = true; }
    }
    check(reached, 'H-1 ゲスト playing 到達 (steps=' + st + ')');
    if (reached) {
      var handle = cx.gl.lobby.takeMatch(function () { return 0; }, { keepRoom: true });
      check(handle !== null, 'H-1 takeMatch(readInput, {keepRoom:true}) 非 null');
      if (handle !== null) {
        var r = runHostGuestMatch(sess, handle, clk, 40000);
        check(r.ended === true, 'H-1 1 試合目終了まで到達 (ticks=' + r.ticks + ')');
        if (r.ended) {
          check(handle.hasEnded() === true, 'H-1 handle.hasEnded()===true');
          var hostWinner = sess.state.winner ? sess.state.winner.name : null;
          check(handle.result().winnerName === hostWinner,
            'H-1 ゲスト勝者名===ホスト勝者名 (guest=' + JSON.stringify(handle.result().winnerName) + ' host=' + JSON.stringify(hostWinner) + ')');
        }
        handle.destroy();
        check(handle.phase() !== 'destroyed',
          'H-1 handle.destroy() 後も guest session 破棄されず (phase=' + handle.phase() + ')');
        check(cx.gl.lobby.state().status !== 'closed',
          'H-1 handle.destroy() 後 lobby status !== closed (status=' + cx.gl.lobby.state().status + ')');
        var err = null;
        try { for (var k = 0; k < 5; k++) { cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33; } } catch (e) { err = String(e); }
        check(err === null, 'H-1 lobby.tick() 例外なし (実際=' + String(err) + ')');
        sess.destroy();
      }
    }
    cx.hostLobby.destroy();
    cx.gl.lobby.destroy();
  }
});

// ============================================================
// H-2 ゲスト returnToRoom() が true、status='waiting'、hasNewMatch()==false、takeMatch は null。
// lobby.tick() を何度か回しても status は 'waiting' のまま。
// ============================================================
countGroup('H-2 ゲスト returnToRoom 後 waiting 維持', function () {
  var clk = { v: 0 };
  var cx = connectGuestForH(LTS.netlobby.createHostLobby({
    maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
    Peer: FakePeer, onChange: function () {}
  }), clk, 'g0', 200);
  LTS.rng.setSource(mulberry32(2));
  var sess = cx.hostLobby.start(makeSettings(2));
  check(sess !== null, 'H-2 ホスト start() 非 null');
  if (sess !== null) {
    var st = 0;
    var reached = false;
    while (st < 200 && !reached) {
      pump(); cx.hostLobby.tick(); pump(); cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33; st = st + 1;
      if (cx.gl.lobby.state().status === 'playing') { reached = true; }
    }
    check(reached, 'H-2 ゲスト playing 到達 (steps=' + st + ')');
    if (reached) {
      var handle = cx.gl.lobby.takeMatch(function () { return 0; }, { keepRoom: true });
      check(handle !== null, 'H-2 takeMatch(keepRoom:true) 非 null');
      if (handle !== null) {
        var r = runHostGuestMatch(sess, handle, clk, 40000);
        check(r.ended === true, 'H-2 1 試合目終了まで到達 (ticks=' + r.ticks + ')');
        if (r.ended) {
          handle.destroy();
          var beforeChanges = cx.gl.results.length;
          check(cx.gl.lobby.returnToRoom() === true, 'H-2 returnToRoom()===true');
          check(cx.gl.lobby.state().status === 'waiting', 'H-2 status===\'waiting\' (実際=' + cx.gl.lobby.state().status + ')');
          check(cx.gl.lobby.hasNewMatch() === false, 'H-2 hasNewMatch()===\'false\'');
          check(cx.gl.lobby.takeMatch(function () { return 0; }) === null, 'H-2 takeMatch()===null');
          check(cx.gl.results.length === beforeChanges + 1, 'H-2 returnToRoom で onChange 1回 (before=' + beforeChanges + ' after=' + cx.gl.results.length + ')');
          for (var k = 0; k < 10; k++) { cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33; }
          check(cx.gl.lobby.state().status === 'waiting', 'H-2 tick 後も status===\'waiting\' (実際=' + cx.gl.lobby.state().status + ')');
          sess.destroy();
        }
      }
    }
    cx.hostLobby.destroy();
    cx.gl.lobby.destroy();
  }
});

// ============================================================
// H-3 ホスト returnToRoom → requestStart(同じ人数) → 期限後に launch → takeMatch → 2 試合目
// ============================================================
countGroup('H-3 ホスト returnToRoom→requestStart→2 試合目', function () {
  var clk = { v: 0 };
  var cx = connectGuestForH(LTS.netlobby.createHostLobby({
    maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
    Peer: FakePeer, onChange: function () {}
  }), clk, 'g0', 200);
  LTS.rng.setSource(mulberry32(3));
  var sess1 = cx.hostLobby.start(makeSettings(2));
  check(sess1 !== null, 'H-3 1試合目 ホスト start() 非 null');
  if (sess1 !== null) {
    var st = 0;
    var reached = false;
    while (st < 200 && !reached) {
      pump(); cx.hostLobby.tick(); pump(); cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33; st = st + 1;
      if (cx.gl.lobby.state().status === 'playing') { reached = true; }
    }
    check(reached, 'H-3 ゲスト playing 到達 (steps=' + st + ')');
    if (reached) {
      var handle1 = cx.gl.lobby.takeMatch(function () { return 0; }, { keepRoom: true });
      check(handle1 !== null, 'H-3 1試合目 takeMatch(keepRoom:true) 非 null');
      if (handle1 !== null) {
        var r1 = runHostGuestMatch(sess1, handle1, clk, 40000);
        check(r1.ended === true, 'H-3 1試合目終了まで到達 (ticks=' + r1.ticks + ')');
        if (r1.ended) {
          handle1.destroy();
          check(cx.gl.lobby.returnToRoom() === true, 'H-3 ゲスト returnToRoom()===true');
          check(cx.gl.lobby.state().status === 'waiting', 'H-3 ゲスト status===\'waiting\'');
          check(cx.gl.lobby.hasNewMatch() === false, 'H-3 ゲスト hasNewMatch()===\'false\'');
          check(cx.hostLobby.returnToRoom() === true, 'H-3 ホスト returnToRoom()===true');
          check(cx.hostLobby.requestStart(makeSettings(2)) === true, 'H-3 ホスト requestStart()===true');
          pump();
          check(cx.gl.lobby.state().startNoticeSec === 5, 'H-3 ゲスト startNoticeSec===5 (実際=' + String(cx.gl.lobby.state().startNoticeSec) + ')');
          var steps2 = 0;
          while (steps2 < 500 && cx.gl.lobby.state().startNoticeSec === 5 && cx.hostLobby.state().status !== 'playing') {
            check(cx.gl.lobby.hasNewMatch() === false, 'H-3 期限前 hasNewMatch()===\'false\' (steps2=' + steps2 + ')');
            pump(); cx.hostLobby.tick(); pump(); cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33; steps2 = steps2 + 1;
          }
          check(cx.hostLobby.state().status === 'playing', 'H-3 ホスト status===\'playing\' (launch 完了)');
          var sess2 = cx.hostLobby.takeSession();
          check(sess2 !== null, 'H-3 takeSession() 非 null');
          var initSteps = 0;
          if (sess2 !== null) {
            while (initSteps < 500 && cx.gl.lobby.state().startNoticeSec !== null) {
              pump(); sess2.tick(); pump(); cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33; initSteps = initSteps + 1;
            }
          }
          check(cx.gl.lobby.state().startNoticeSec === null, 'H-3 ゲスト startNoticeSec===null (initSteps=' + initSteps + ')');
          check(cx.gl.lobby.hasNewMatch() === true, 'H-3 ゲスト hasNewMatch()===\'true\'');
          check(cx.gl.lobby.state().status === 'playing', 'H-3 ゲスト lobby.tick() 後 status===\'playing\'');
          var handle2 = cx.gl.lobby.takeMatch(function () { return 0; }, { keepRoom: true });
          check(handle2 !== null, 'H-3 2試合目 takeMatch() 非 null');
          if (handle2 !== null) {
            var r2 = runHostGuestMatch(sess2, handle2, clk, 40000);
            check(r2.ended === true, 'H-3 2試合目終了まで到達 (ticks=' + r2.ticks + ')');
            if (r2.ended) {
              var hostWinner2 = sess2.state.winner ? sess2.state.winner.name : null;
              check(handle2.result().winnerName === hostWinner2,
                'H-3 2試合目 ゲスト勝者名===ホスト勝者名 (guest=' + JSON.stringify(handle2.result().winnerName) + ' host=' + JSON.stringify(hostWinner2) + ')');
              handle2.destroy();
            }
            sess2.destroy();
          }
          sess1.destroy();
        }
      }
    }
    cx.hostLobby.destroy();
    cx.gl.lobby.destroy();
  }
});

// ============================================================
// H-4 結果画面の間に次の試合が始まる（taken===true のまま）
// ============================================================
countGroup('H-4 結果画面中に次の試合開始(taken 維持)', function () {
  var clk = { v: 0 };
  var cx = connectGuestForH(LTS.netlobby.createHostLobby({
    maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
    Peer: FakePeer, onChange: function () {}
  }), clk, 'g0', 200);
  LTS.rng.setSource(mulberry32(4));
  var sess1 = cx.hostLobby.start(makeSettings(2));
  check(sess1 !== null, 'H-4 1試合目 ホスト start() 非 null');
  if (sess1 !== null) {
    var st = 0;
    var reached = false;
    while (st < 200 && !reached) {
      pump(); cx.hostLobby.tick(); pump(); cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33; st = st + 1;
      if (cx.gl.lobby.state().status === 'playing') { reached = true; }
    }
    check(reached, 'H-4 ゲスト playing 到達 (steps=' + st + ')');
    if (reached) {
      var handle1 = cx.gl.lobby.takeMatch(function () { return 0; }, { keepRoom: true });
      check(handle1 !== null, 'H-4 1試合目 takeMatch(keepRoom:true) 非 null');
      if (handle1 !== null) {
        var r1 = runHostGuestMatch(sess1, handle1, clk, 40000);
        check(r1.ended === true, 'H-4 1試合目終了まで到達 (ticks=' + r1.ticks + ')');
        if (r1.ended) {
          check(cx.hostLobby.returnToRoom() === true, 'H-4 ホスト returnToRoom()===true');
          check(cx.hostLobby.requestStart(makeSettings(2)) === true, 'H-4 ホスト requestStart()===true');
          pump();
          var sess2 = null;
          var steps3 = 0;
          var launched3 = false;
          while (steps3 < 500 && !launched3) {
            pump(); cx.hostLobby.tick(); pump(); clk.v = clk.v + 33; steps3 = steps3 + 1;
            if (cx.hostLobby.state().status === 'playing') { launched3 = true; }
          }
          check(launched3, 'H-4 ホスト launch 完了 (steps=' + steps3 + ')');
          sess2 = cx.hostLobby.takeSession();
          check(sess2 !== null, 'H-4 takeSession() 非 null');
          if (sess2 !== null) {
            var initSteps3 = 0;
            while (initSteps3 < 500 && cx.gl.lobby.state().startNoticeSec !== null) {
              pump(); sess2.tick(); pump(); cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33; initSteps3 = initSteps3 + 1;
            }
            check(cx.gl.lobby.hasNewMatch() === true, 'H-4 ゲスト hasNewMatch()===\'true\'（taken のまま）');
            check(cx.gl.lobby.returnToRoom() === true, 'H-4 ゲスト returnToRoom()===true');
            check(cx.gl.lobby.state().status === 'playing', 'H-4 ゲスト status===\'playing\'');
            var handle2 = cx.gl.lobby.takeMatch(function () { return 0; }, { keepRoom: true });
            check(handle2 !== null, 'H-4 2試合目 takeMatch() 非 null');
            if (handle2 !== null) {
              var r2 = runHostGuestMatch(sess2, handle2, clk, 40000);
              check(r2.ended === true, 'H-4 2試合目終了まで到達 (ticks=' + r2.ticks + ')');
              if (r2.ended) {
                var hostWinner2 = sess2.state.winner ? sess2.state.winner.name : null;
                check(handle2.result().winnerName === hostWinner2,
                  'H-4 2試合目 ゲスト勝者名===ホスト勝者名 (guest=' + JSON.stringify(handle2.result().winnerName) + ' host=' + JSON.stringify(hostWinner2) + ')');
                handle2.destroy();
              }
              sess2.destroy();
            }
          }
          handle1.destroy();
          sess1.destroy();
        }
      }
    }
    cx.hostLobby.destroy();
    cx.gl.lobby.destroy();
  }
});

// ============================================================
// H-5 予告の保持: taken の間に startNotice が届き、returnToRoom 後も startNoticeSec===5 のまま、
// init が届いた後の lobby.tick() で null になる
// ============================================================
countGroup('H-5 予告の保持(startNoticeSec の保持と null 化)', function () {
  var clk = { v: 0 };
  var cx = connectGuestForH(LTS.netlobby.createHostLobby({
    maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
    Peer: FakePeer, onChange: function () {}
  }), clk, 'g0', 200);
  LTS.rng.setSource(mulberry32(5));
  var sess1 = cx.hostLobby.start(makeSettings(2));
  check(sess1 !== null, 'H-5 1試合目 ホスト start() 非 null');
  if (sess1 !== null) {
    var st = 0;
    var reached = false;
    while (st < 200 && !reached) {
      pump(); cx.hostLobby.tick(); pump(); cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33; st = st + 1;
      if (cx.gl.lobby.state().status === 'playing') { reached = true; }
    }
    check(reached, 'H-5 ゲスト playing 到達 (steps=' + st + ')');
    if (reached) {
      var handle1 = cx.gl.lobby.takeMatch(function () { return 0; }, { keepRoom: true });
      check(handle1 !== null, 'H-5 1試合目 takeMatch(keepRoom:true) 非 null');
      if (handle1 !== null) {
        var r1 = runHostGuestMatch(sess1, handle1, clk, 40000);
        check(r1.ended === true, 'H-5 1試合目終了まで到達 (ticks=' + r1.ticks + ')');
        if (r1.ended) {
          check(cx.hostLobby.returnToRoom() === true, 'H-5 ホスト returnToRoom()===true');
          check(cx.hostLobby.requestStart(makeSettings(2)) === true, 'H-5 ホスト requestStart()===true');
          pump();
          check(cx.gl.lobby.state().startNoticeSec === 5, 'H-5 taken の間に startNotice が届き startNoticeSec===5 (実際=' + String(cx.gl.lobby.state().startNoticeSec) + ')');
          check(cx.gl.lobby.returnToRoom() === true, 'H-5 ゲスト returnToRoom()===true');
          check(cx.gl.lobby.state().startNoticeSec === 5, 'H-5 returnToRoom 後も startNoticeSec===5 (実際=' + String(cx.gl.lobby.state().startNoticeSec) + ')');
          var launched5 = false;
          for (var k = 0; k < 500 && !launched5; k++) {
            pump(); cx.hostLobby.tick(); pump(); clk.v = clk.v + 33;
            if (cx.hostLobby.state().status === 'playing') { launched5 = true; }
          }
          check(launched5, 'H-5 ホスト launch 完了 (steps=' + k + ')');
          var sess2 = cx.hostLobby.takeSession();
          check(sess2 !== null, 'H-5 takeSession() 非 null');
          if (sess2 !== null) {
            var initSteps5 = 0;
            while (initSteps5 < 500 && cx.gl.lobby.state().startNoticeSec !== null) {
              pump(); sess2.tick(); pump(); cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33; initSteps5 = initSteps5 + 1;
            }
            check(cx.gl.lobby.state().startNoticeSec === null, 'H-5 init 届いた後の lobby.tick() で startNoticeSec===null (initSteps5=' + initSteps5 + ')');
            var handle2 = cx.gl.lobby.takeMatch(function () { return 0; }, { keepRoom: true });
            check(handle2 !== null, 'H-5 2試合目 takeMatch() 非 null');
            if (handle2 !== null) {
              var r2 = runHostGuestMatch(sess2, handle2, clk, 40000);
              check(r2.ended === true, 'H-5 2試合目終了まで到達 (ticks=' + r2.ticks + ')');
              if (r2.ended) { handle2.destroy(); }
              sess2.destroy();
            }
          }
          handle1.destroy();
          sess1.destroy();
        }
      }
    }
    cx.hostLobby.destroy();
    cx.gl.lobby.destroy();
  }
});

// ============================================================
// H-6 ホストの returnToRoom が同じ内容の roster を再送しても、ゲストロビーの onChange が増えない
// 観測方法: ゲストロビーの onChange で {status,roster,startNoticeSec} の列を記録。ホスト returnToRoom の前後で
// 列長が増えないことを確認（同一 roster は lastRosterJson 比較で emit 抑制されるため）。
// ============================================================
countGroup('H-6 同一roster 再送でゲスト onChange 増なし', function () {
  var clk = { v: 0 };
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
    Peer: FakePeer, onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;
  check(roomId !== null, 'H-6 ホスト roomId 非 null');
  var rosterChanges = [];
  var gl = LTS.netlobby.createGuestLobby({
    roomCode: roomId, name: 'g0', Peer: FakePeer, now: function () { return clk.v; },
    onChange: function (s) {
      rosterChanges.push(JSON.stringify({ status: s.status, roster: s.roster, startNoticeSec: s.startNoticeSec }));
    },
    onEvent: function () {}
  });
  var steps6 = waitUntilWaiting(hostLobby, gl, clk, 200);
  check(gl.state().status === 'waiting', 'H-6 ゲスト waiting (steps=' + steps6 + ')');
  LTS.rng.setSource(mulberry32(6));
  var sess = hostLobby.start(makeSettings(2));
  check(sess !== null, 'H-6 ホスト start() 非 null');
  if (sess !== null) {
    var st = 0;
    var reached = false;
    while (st < 200 && !reached) {
      pump(); hostLobby.tick(); pump(); gl.tick(); pump(); clk.v = clk.v + 33; st = st + 1;
      if (gl.state().status === 'playing') { reached = true; }
    }
    check(reached, 'H-6 ゲスト playing 到達 (steps=' + st + ')');
    if (reached) {
      var ended = false;
      for (var k = 0; k < 40000 && !ended; k++) {
        pump(); sess.tick(); pump(); gl.tick(); pump(); clk.v = clk.v + 33;
        if (sess.state.ended) { ended = true; }
      }
      check(ended, 'H-6 ホスト試合終了 (sess.state.ended===true)');
      if (ended) {
        var before = rosterChanges.length;
        check(hostLobby.returnToRoom() === true, 'H-6 ホスト returnToRoom()===true');
        for (var k = 0; k < 10; k++) { pump(); hostLobby.tick(); pump(); gl.tick(); pump(); clk.v = clk.v + 33; }
        var after = rosterChanges.length;
        check(after === before,
          'H-6 同一roster 再送で onChange 増なし (before=' + before + ' after=' + after + ')');
        sess.destroy();
      }
    }
    hostLobby.destroy();
    gl.destroy();
  }
});

// ============================================================
// H-7 returnToRoom の false の場合
// taken===false の間 / returnToRoom の直後 / destroy 後 / host 消失 のそれぞれで false。
// false のとき state が変わらない(onChange も呼ばれない)。
// ============================================================
countGroup('H-7 returnToRoom の false ケース', function () {
  var clk = { v: 0 };
  var cx = connectGuestForH(LTS.netlobby.createHostLobby({
    maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
    Peer: FakePeer, onChange: function () {}
  }), clk, 'g0', 200);
  // ケースA: 1 試合目開始前（taken===false）
  check(cx.gl.lobby.returnToRoom() === false, 'H-7A taken===false の間 returnToRoom()===false');
  var beforeA = cx.gl.results.length;
  check(cx.gl.results.length === beforeA, 'H-7A onChange 増なし (before=' + beforeA + ' after=' + cx.gl.results.length + ')');
  LTS.rng.setSource(mulberry32(7));
  var sess7 = cx.hostLobby.start(makeSettings(2));
  check(sess7 !== null, 'H-7 ホスト start() 非 null');
  if (sess7 !== null) {
    var st = 0;
    var reached = false;
    while (st < 200 && !reached) {
      pump(); cx.hostLobby.tick(); pump(); cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33; st = st + 1;
      if (cx.gl.lobby.state().status === 'playing') { reached = true; }
    }
    check(reached, 'H-7 ゲスト playing 到達 (steps=' + st + ')');
    if (reached) {
      var handle7 = cx.gl.lobby.takeMatch(function () { return 0; }, { keepRoom: true });
      check(handle7 !== null, 'H-7 takeMatch(keepRoom:true) 非 null');
      if (handle7 !== null) {
        var r7 = runHostGuestMatch(sess7, handle7, clk, 40000);
        check(r7.ended === true, 'H-7 1試合目終了まで到達 (ticks=' + r7.ticks + ')');
        if (r7.ended) {
          check(cx.gl.lobby.returnToRoom() === true, 'H-7B 1 回目 returnToRoom()===true');
          var beforeB = cx.gl.results.length;
          check(cx.gl.lobby.returnToRoom() === false, 'H-7B returnToRoom の直後 returnToRoom()===false');
          check(cx.gl.results.length === beforeB, 'H-7B onChange 増なし (before=' + beforeB + ' after=' + cx.gl.results.length + ')');
          cx.gl.lobby.destroy();
          check(cx.gl.lobby.returnToRoom() === false, 'H-7C destroy 後 returnToRoom()===false');
          handle7.destroy();
          sess7.destroy();
        }
      }
    }
    cx.hostLobby.destroy();
  }
  // ケースD: host 消失後に taken===true 状態で returnToRoom→false（独立した clk で）
  var clkD = { v: 0 };
  var hostD = LTS.netlobby.createHostLobby({
    maxGuests: 2, now: function () { return clkD.v; }, random: function () { return 0; },
    Peer: FakePeer, onChange: function () {}
  });
  pump(); pump();
  var roomIdD = hostD.state().roomId;
  check(roomIdD !== null, 'H-7D ホスト roomId 非 null');
  var glD = createGuestLobby(roomIdD, clkD, 'g0');
  var stepsD = waitUntilWaiting(hostD, glD.lobby, clkD, 200);
  check(glD.lobby.state().status === 'waiting', 'H-7D ゲスト waiting (steps=' + stepsD + ')');
  LTS.rng.setSource(mulberry32(8));
  var sessD = hostD.start(makeSettings(2));
  check(sessD !== null, 'H-7D ホスト start() 非 null');
  if (sessD !== null) {
    var st = 0;
    var reached = false;
    while (st < 200 && !reached) {
      pump(); hostD.tick(); pump(); glD.lobby.tick(); pump(); clkD.v = clkD.v + 33; st = st + 1;
      if (glD.lobby.state().status === 'playing') { reached = true; }
    }
    check(reached, 'H-7D ゲスト playing 到達 (steps=' + st + ')');
    if (reached) {
      var handleD = glD.lobby.takeMatch(function () { return 0; }, { keepRoom: true });
      check(handleD !== null, 'H-7D takeMatch(keepRoom:true) 非 null');
      if (handleD !== null) {
        var rD = runHostGuestMatch(sessD, handleD, clkD, 40000);
        check(rD.ended === true, 'H-7D 1試合目終了まで到達 (ticks=' + rD.ticks + ')');
        if (rD.ended) {
          check(glD.lobby.returnToRoom() === true, 'H-7D ゲスト returnToRoom()===true');
          hostD.destroy();
          var hostDeadSeen = false;
          for (var k = 0; k < 400; k++) {
            pump(); glD.lobby.tick(); pump(); clkD.v = clkD.v + 33;
            if (glD.lobby.state().status === 'failed') { hostDeadSeen = true; break; }
          }
          check(hostDeadSeen, 'H-7D ゲストが hostDead/failed に到達 (status=' + glD.lobby.state().status + ')');
          var beforeD = glD.results.length;
          check(glD.lobby.returnToRoom() === false, 'H-7D returnToRoom 成功後、host 消失で failed → returnToRoom()===false(guest===null 分岐)');
          check(glD.results.length === beforeD, 'H-7D onChange 増なし (before=' + beforeD + ' after=' + glD.results.length + ')');
          handleD.destroy();
        }
      }
    }
    hostD.destroy();
    glD.lobby.destroy();
  }
});

// ============================================================
// H-7E taken===true のまま host 消失 → client.linkState === 'hostDead' → returnToRoom()===false
// lobby.tick() は呼ばず handle.tick() + pump のみで偽時計を進める。linkState の観測は MatchHandle#linkState() を使用。
// ============================================================
countGroup('H-7E hostDead 時は returnToRoom()===false', function () {
  var clkE = { v: 0 };
  var hostE = LTS.netlobby.createHostLobby({
    maxGuests: 2, now: function () { return clkE.v; }, random: function () { return 0; },
    Peer: FakePeer, onChange: function () {}
  });
  pump(); pump();
  var roomIdE = hostE.state().roomId;
  check(roomIdE !== null, 'H-7E ホスト roomId 非 null');
  var glE = createGuestLobby(roomIdE, clkE, 'g0');
  var stepsE = waitUntilWaiting(hostE, glE.lobby, clkE, 200);
  check(glE.lobby.state().status === 'waiting', 'H-7E ゲスト waiting (steps=' + stepsE + ')');
  LTS.rng.setSource(mulberry32(11));
  var sessE = hostE.start(makeSettings(2));
  check(sessE !== null, 'H-7E ホスト start() 非 null');
  if (sessE !== null) {
    var st = 0;
    var reached = false;
    while (st < 200 && !reached) {
      pump(); hostE.tick(); pump(); glE.lobby.tick(); pump(); clkE.v = clkE.v + 33; st = st + 1;
      if (glE.lobby.state().status === 'playing') { reached = true; }
    }
    check(reached, 'H-7E ゲスト playing 到達 (steps=' + st + ')');
    if (reached) {
      var handleE = glE.lobby.takeMatch(function () { return 0; }, { keepRoom: true });
      check(handleE !== null, 'H-7E takeMatch(keepRoom:true) 非 null');
      if (handleE !== null) {
        var rE = runHostGuestMatch(sessE, handleE, clkE, 40000);
        check(rE.ended === true, 'H-7E 1試合目終了まで到達 (ticks=' + rE.ticks + ')');
        if (rE.ended) {
          // 試合後本番後始末：ホストセッションとホストロビーを破棄（lobby.tick() は呼ばない）
          sessE.destroy();
          hostE.destroy();
          // handle.tick() + pump のみで偽時計を進め、client.linkState==='hostDead' を待つ（lobby.tick() は呼ばない）
          var hostDeadSeen = false;
          for (var k = 0; k < 1000; k++) {
            pump();
            handleE.tick();
            pump();
            clkE.v = clkE.v + 33;
            if (handleE.linkState() === 'hostDead') { hostDeadSeen = true; break; }
          }
          check(hostDeadSeen, 'H-7E handle.linkState()===\'hostDead\' 到達 (実際=' + handleE.linkState() + ')');
          if (hostDeadSeen) {
            check(glE.lobby.state().status === 'playing', 'H-7E lobby status===\'playing\' のまま (実際=' + glE.lobby.state().status + ')');
            var beforeChanges = glE.results.length;
            var beforeStatus = glE.lobby.state().status;
            check(glE.lobby.returnToRoom() === false, 'H-7E hostDead 時 returnToRoom()===false');
            check(glE.lobby.state().status === beforeStatus, 'H-7E returnToRoom 後 status 不変 (実際=' + glE.lobby.state().status + ')');
            check(glE.results.length === beforeChanges, 'H-7E returnToRoom 後 onChange 増なし (before=' + beforeChanges + ' after=' + glE.results.length + ')');
          }
          handleE.destroy();
        }
      }
    }
    hostE.destroy();
    glE.lobby.destroy();
  }
});

// ============================================================
// H-8 3 試合連続(1 試合目 start、2・3 試合目 requestStart):
// ゲスト yourIds() が 3 試合とも [1]。client.initCount が 1,2,3 と増える。
// （takeMatch で consumedInit を更新するため、試合ごとに hasNewMatch()==='true'→takeMatch→'false' を繰り返す）
// ============================================================
countGroup('H-8 3 試合連続(yourIds=[1], initCount=1,2,3)', function () {
  var clk = { v: 0 };
  var cx = connectGuestForH(LTS.netlobby.createHostLobby({
    maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
    Peer: FakePeer, onChange: function () {}
  }), clk, 'g0', 200);
  for (var m = 1; m <= 3; m = m + 1) {
    var sess = null;
    if (m === 1) {
      LTS.rng.setSource(mulberry32(10 + m));
      sess = cx.hostLobby.start(makeSettings(2));
      check(sess !== null, 'H-8 試合1 ホスト start() 非 null');
    } else {
      check(cx.hostLobby.returnToRoom() === true, 'H-8 試合' + m + ' ホスト returnToRoom()===true');
      check(cx.hostLobby.requestStart(makeSettings(2)) === true, 'H-8 試合' + m + ' ホスト requestStart()===true');
      pump();
      var launched8 = false;
      for (var k = 0; k < 500 && !launched8; k++) {
        pump(); cx.hostLobby.tick(); pump(); clk.v = clk.v + 33;
        if (cx.hostLobby.state().status === 'playing') { launched8 = true; }
      }
      check(launched8, 'H-8 試合' + m + ' ホスト launch 完了');
      sess = cx.hostLobby.takeSession();
      check(sess !== null, 'H-8 試合' + m + ' takeSession() 非 null');
    }
    if (sess !== null) {
      var initWait8 = 0;
      while (initWait8 < 500 && !cx.gl.lobby.hasNewMatch()) {
        pump(); sess.tick(); pump(); cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33; initWait8 = initWait8 + 1;
      }
      check(cx.gl.lobby.hasNewMatch() === true, 'H-8 試合' + m + ' ゲスト hasNewMatch()===\'true\'');
      if (m > 1) {
        check(cx.gl.lobby.returnToRoom() === true, 'H-8 試合' + m + ' ゲスト returnToRoom()===true');
        check(cx.gl.lobby.state().status === 'playing', 'H-8 試合' + m + ' ゲスト status===\'playing\'');
      }
      check(JSON.stringify(cx.gl.lobby.yourIds()) === '[1]', 'H-8 試合' + m + ' yourIds()===[1] (実際=' + JSON.stringify(cx.gl.lobby.yourIds()) + ')');
      var handle8 = cx.gl.lobby.takeMatch(function () { return 0; }, { keepRoom: true });
      check(handle8 !== null, 'H-8 試合' + m + ' takeMatch(keepRoom:true) 非 null');
      if (handle8 !== null) {
        check(cx.gl.lobby.hasNewMatch() === false, 'H-8 試合' + m + ' takeMatch 後 hasNewMatch()===\'false\'（consumedInit 更新済み）');
        var r8 = runHostGuestMatch(sess, handle8, clk, 40000);
        check(r8.ended === true, 'H-8 試合' + m + ' 終了まで到達 (ticks=' + r8.ticks + ')');
        if (r8.ended) {
          var hostWinner8 = sess.state.winner ? sess.state.winner.name : null;
          check(handle8.result().winnerName === hostWinner8,
            'H-8 試合' + m + ' ゲスト勝者名===ホスト勝者名 (guest=' + JSON.stringify(handle8.result().winnerName) + ' host=' + JSON.stringify(hostWinner8) + ')');
          handle8.destroy();
        }
        sess.destroy();
      }
    }
  }
  cx.hostLobby.destroy();
  cx.gl.lobby.destroy();
});

// ============================================================
// H-9 keepRoom を指定しない takeMatch は handle.destroy() でゲスト session が破棄される
// ============================================================
countGroup('H-9 keepRoom 指定なし takeMatch は handle.destroy() で guest 破棄', function () {
  var clk = { v: 0 };
  var cx = connectGuestForH(LTS.netlobby.createHostLobby({
    maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
    Peer: FakePeer, onChange: function () {}
  }), clk, 'g0', 200);
  LTS.rng.setSource(mulberry32(9));
  var sess = cx.hostLobby.start(makeSettings(2));
  check(sess !== null, 'H-9 ホスト start() 非 null');
  if (sess !== null) {
    var st = 0;
    var reached = false;
    while (st < 200 && !reached) {
      pump(); cx.hostLobby.tick(); pump(); cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33; st = st + 1;
      if (cx.gl.lobby.state().status === 'playing') { reached = true; }
    }
    check(reached, 'H-9 ゲスト playing 到達 (steps=' + st + ')');
    if (reached) {
      var handle9 = cx.gl.lobby.takeMatch(function () { return 0; });
      check(handle9 !== null, 'H-9 takeMatch(readInput) 非 null');
      if (handle9 !== null) {
        var r9 = runHostGuestMatch(sess, handle9, clk, 40000);
        check(r9.ended === true, 'H-9 1試合目終了まで到達 (ticks=' + r9.ticks + ')');
        if (r9.ended) {
          check(handle9.hasEnded() === true, 'H-9 handle9.hasEnded()===true');
          handle9.destroy();
          check(handle9.phase() === 'destroyed',
            'H-9 handle.destroy() 後 phase()===\'destroyed\' (実際=' + handle9.phase() + ')');
        }
        sess.destroy();
      }
    }
    cx.hostLobby.destroy();
    cx.gl.lobby.destroy();
  }
});

// ============================================================
// 段階5-11g-3: ゲスト returnToRoom で inRoom を送る / main.ts requestStart skipWhenAllIn
// 対象: src/netlobby.ts createGuestLobby.returnToRoom、src/main.ts startHostMatch
// ============================================================

// LTS.netsession.createGuest を一時的に包み、返ってきた session の notifyInRoom を呼び出し回数を数える。
// 差し替えはゲストロビーを作る前に行う。alwaysFalse === true のとき notifyInRoom は常に false を返す。
// restore() で必ず元に戻す。
function beginNotifyInRoomCount(alwaysFalse) {
  var origCreateGuest = LTS.netsession.createGuest;
  var count = 0;
  var capturedGuest = null;
  LTS.netsession.createGuest = function (opts) {
    var guest = origCreateGuest(opts);
    capturedGuest = guest;
    var origNotifyInRoom = guest.notifyInRoom;
    guest.notifyInRoom = function () {
      count = count + 1;
      if (alwaysFalse === true) {
        return false;
      }
      return origNotifyInRoom.call(guest);
    };
    return guest;
  };
  return {
    count: function () { return count; },
    guest: function () { return capturedGuest; },
    restore: function () { LTS.netsession.createGuest = origCreateGuest; }
  };
}

// ----- IR-1 結果画面から控室復帰後、即時開始（startNotice なし、yourIds 正しい） -----
countGroup('IR-1 結果画面から控室復帰後、即時開始（startNotice なし、yourIds 正しい）', function () {
  var counter = beginNotifyInRoomCount();
  try {
    var clk = { v: 0 };
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
      Peer: FakePeer, onChange: function () {}
    });
    var cx = connectGuestForH(hostLobby, clk, 'g0', 200);
    check(cx.gl.lobby.state().status === 'waiting', 'IR-1 ゲスト status=waiting');

    // 1 試合目：ホスト start()
    LTS.rng.setSource(mulberry32(51));
    var sess = cx.hostLobby.start(makeSettings(2));
    check(sess, 'IR-1 ホスト start() 成功');
    if (sess) {
      var st = 0;
      var reached = false;
      while (st < 200 && !reached) {
        pump(); cx.hostLobby.tick(); pump(); cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33; st = st + 1;
        if (cx.gl.lobby.state().status === 'playing') { reached = true; }
      }
      check(reached, 'IR-1 ゲスト status=playing（steps=' + st + '）');
      if (reached) {
        var handle = cx.gl.lobby.takeMatch(function () { return 0; }, { keepRoom: true });
        check(handle, 'IR-1 takeMatch(keepRoom:true) 成功');
        if (handle) {
          var r = runHostGuestMatch(sess, handle, clk, 40000);
          check(r.ended === true, 'IR-1 1試合目終了まで到達（ticks=' + r.ticks + '）');
          if (r.ended) { handle.destroy(); }
          sess.destroy();

          // ゲスト：控室に戻る → status waiting、ホストへ inRoom を 1 回送る
          check(cx.gl.lobby.returnToRoom() === true, 'IR-1 ゲスト returnToRoom()===true');
          check(cx.gl.lobby.state().status === 'waiting', 'IR-1 ゲスト status=waiting');
          pump();  // inRoom をホストへ配信
          check(counter.count() === 1, 'IR-1 notifyInRoom が 1 回（実際=' + counter.count() + '回）');

          // ホスト：控室復帰 → skipWhenAllIn で開始予約。全ゲスト控室中なので即時、予告なし
          check(cx.hostLobby.returnToRoom() === true, 'IR-1 ホスト returnToRoom()===true');
          check(cx.hostLobby.requestStart(makeSettings(2), { skipWhenAllIn: true }) === true,
            'IR-1 ホスト requestStart(skipWhenAllIn:true)===true');
          pump();
          var launched1 = false;
          for (var k = 0; k < 10 && !launched1; k++) {
            pump(); cx.hostLobby.tick(); pump();
            if (cx.hostLobby.state().status === 'playing') { launched1 = true; }
          }
          check(launched1, 'IR-1 ホスト 次の tick で launch（時計未進行）');
          var st1 = cx.gl.lobby.state();
          check(typeof st1.startNoticeSec !== 'number',
            'IR-1 ゲスト startNoticeSec は数値になっていない（startNotice 未到着）');

          var sess2 = cx.hostLobby.takeSession();
          check(sess2, 'IR-1 takeSession() 成功');
          if (sess2) {
            var initReceived = false;
            for (var k = 0; k < 500 && !initReceived; k++) {
              pump(); sess2.tick(); pump(); cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33;
              if (cx.gl.lobby.hasNewMatch()) { initReceived = true; }
            }
            check(initReceived, 'IR-1 ゲスト init 受信（hasNewMatch===true）');
            check(cx.gl.lobby.hasNewMatch() === true, 'IR-1 hasNewMatch()===\'true\'');
            var st2 = cx.gl.lobby.state();
            check(typeof st2.startNoticeSec !== 'number', 'IR-1 init 後も startNoticeSec は数値になっていない');
            var handle2 = cx.gl.lobby.takeMatch(function () { return 0; }, { keepRoom: true });
            check(handle2, 'IR-1 2試合目 takeMatch(keepRoom:true) 成功');
            check(JSON.stringify(cx.gl.lobby.yourIds()) === '[1]',
              'IR-1 yourIds()===[1]（実際=' + JSON.stringify(cx.gl.lobby.yourIds()) + ')');
            if (handle2) { handle2.destroy(); }
            sess2.destroy();
          }
        }
      }
    }
    cx.hostLobby.destroy();
    cx.gl.lobby.destroy();
  } finally {
    counter.restore();
  }
});

// ----- IR-2 結果画面のゲストが戻るまで予告し、戻ったら打ち切って即時開始 -----
countGroup('IR-2 結果画面のゲストが戻るまで予告し、戻ったら打ち切って即時開始', function () {
  var counter = beginNotifyInRoomCount();
  try {
    var clk = { v: 0 };
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
      Peer: FakePeer, onChange: function () {}
    });
    var cx = connectGuestForH(hostLobby, clk, 'g0', 200);
    check(cx.gl.lobby.state().status === 'waiting', 'IR-2 ゲスト status=waiting');

    // 1 試合目
    LTS.rng.setSource(mulberry32(52));
    var sess = cx.hostLobby.start(makeSettings(2));
    check(sess, 'IR-2 ホスト start() 成功');
    if (sess) {
      var st = 0;
      var reached = false;
      while (st < 200 && !reached) {
        pump(); cx.hostLobby.tick(); pump(); cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33; st = st + 1;
        if (cx.gl.lobby.state().status === 'playing') { reached = true; }
      }
      check(reached, 'IR-2 ゲスト status=playing（steps=' + st + '）');
      if (reached) {
        var handle = cx.gl.lobby.takeMatch(function () { return 0; }, { keepRoom: true });
        check(handle, 'IR-2 takeMatch(keepRoom:true) 成功');
        if (handle) {
          var r = runHostGuestMatch(sess, handle, clk, 40000);
          check(r.ended === true, 'IR-2 1試合目終了まで到達（ticks=' + r.ticks + '）');
          if (r.ended) { handle.destroy(); }
          sess.destroy();

          // ゲストはまだ taken（控室に戻らない）
          check(cx.gl.lobby.state().status === 'playing', 'IR-2 ゲスト まだ status=playing');

          // ホスト：控室復帰 → skipWhenAllIn で開始予約。ゲスト未控室なので予告(5秒)が届く
          check(cx.hostLobby.returnToRoom() === true, 'IR-2 ホスト returnToRoom()===true');
          check(cx.hostLobby.requestStart(makeSettings(2), { skipWhenAllIn: true }) === true,
            'IR-2 ホスト requestStart(skipWhenAllIn:true)===true');
          pump();
          var st2 = cx.gl.lobby.state();
          check(st2.startNoticeSec === 5,
            'IR-2 ゲスト startNoticeSec===5（実際=' + String(st2.startNoticeSec) + '）');

          // 期限の手前(4999ms)まで進めても launch されない
          var t0 = clk.v;
          clk.v = t0 + 4999;
          for (var k = 0; k < 20; k++) { pump(); cx.hostLobby.tick(); pump(); cx.gl.lobby.tick(); pump(); }
          check(cx.hostLobby.state().status === 'starting',
            'IR-2 4999ms 時点でも starting（実際=' + cx.hostLobby.state().status + '）');

          // ゲストが控室に戻る → waiting、inRoom 送信
          check(cx.gl.lobby.returnToRoom() === true, 'IR-2 ゲスト returnToRoom()===true');
          check(cx.gl.lobby.state().status === 'waiting', 'IR-2 ゲスト status=waiting');
          pump();  // inRoom 到着 → 予告打ち切り
          check(counter.count() === 1, 'IR-2 notifyInRoom が 1 回（実際=' + counter.count() + '回）');

          // 時計を進めずにホストの次の tick で launch（5000ms 期限前に開始）
          pump();
          cx.hostLobby.tick();
          pump();
          check(cx.hostLobby.state().status === 'playing', 'IR-2 ホスト launch（期限前に開始）');
          check(clk.v === t0 + 4999, 'IR-2 時計は進んでいない（実際=' + clk.v + '）');

          // ゲスト：init 受信 → hasNewMatch、startNoticeSec は null に戻る
          var sess2 = cx.hostLobby.takeSession();
          check(sess2, 'IR-2 takeSession() 成功');
          if (sess2) {
            var initReceived = false;
            for (var k = 0; k < 500 && !initReceived; k++) {
              pump(); sess2.tick(); pump(); cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33;
              if (cx.gl.lobby.hasNewMatch()) { initReceived = true; }
            }
            check(initReceived, 'IR-2 ゲスト init 受信');
            check(cx.gl.lobby.hasNewMatch() === true, 'IR-2 hasNewMatch()===\'true\'');
            var st3 = cx.gl.lobby.state();
            check(typeof st3.startNoticeSec !== 'number',
              'IR-2 init 受信後 startNoticeSec は数値になっていない');
            var handle2 = cx.gl.lobby.takeMatch(function () { return 0; }, { keepRoom: true });
            check(handle2, 'IR-2 2試合目 takeMatch(keepRoom:true) 成功');
            if (handle2) { handle2.destroy(); }
            sess2.destroy();
          }
        }
      }
    }
    cx.hostLobby.destroy();
    cx.gl.lobby.destroy();
  } finally {
    counter.restore();
  }
});

// ----- IR-3 新しい試合が先に届いているときは inRoom を送らない -----
countGroup('IR-3 新しい試合が先に届いているときは inRoom を送らない', function () {
  var counter = beginNotifyInRoomCount();
  try {
    var clk = { v: 0 };
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
      Peer: FakePeer, onChange: function () {}
    });
    var cx = connectGuestForH(hostLobby, clk, 'g0', 200);
    check(cx.gl.lobby.state().status === 'waiting', 'IR-3 ゲスト status=waiting');

    // 1 試合目
    LTS.rng.setSource(mulberry32(53));
    var sess = cx.hostLobby.start(makeSettings(2));
    check(sess, 'IR-3 ホスト start() 成功');
    if (sess) {
      var st = 0;
      var reached = false;
      while (st < 200 && !reached) {
        pump(); cx.hostLobby.tick(); pump(); cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33; st = st + 1;
        if (cx.gl.lobby.state().status === 'playing') { reached = true; }
      }
      check(reached, 'IR-3 ゲスト status=playing（steps=' + st + '）');
      if (reached) {
        var handle = cx.gl.lobby.takeMatch(function () { return 0; }, { keepRoom: true });
        check(handle, 'IR-3 takeMatch(keepRoom:true) 成功');
        if (handle) {
          var r = runHostGuestMatch(sess, handle, clk, 40000);
          check(r.ended === true, 'IR-3 1試合目終了まで到達（ticks=' + r.ticks + '）');
          if (r.ended) { handle.destroy(); }
          sess.destroy();

          // ゲストはまだ taken（控室に戻らない）
          check(cx.gl.lobby.state().status === 'playing', 'IR-3 ゲスト まだ status=playing');

          // ホスト：控室復帰 → skipWhenAllIn で開始予約。ゲスト未控室なので予告→期限後に launch
          check(cx.hostLobby.returnToRoom() === true, 'IR-3 ホスト returnToRoom()===true');
          check(cx.hostLobby.requestStart(makeSettings(2), { skipWhenAllIn: true }) === true,
            'IR-3 ホスト requestStart(skipWhenAllIn:true)===true');
          var launched3 = false;
          for (var k = 0; k < 500 && !launched3; k++) {
            pump(); cx.hostLobby.tick(); pump(); cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33;
            if (cx.hostLobby.state().status === 'playing') { launched3 = true; }
          }
          check(launched3, 'IR-3 ホスト launch 完了');

          var sess2 = cx.hostLobby.takeSession();
          check(sess2, 'IR-3 takeSession() 成功');
          if (sess2) {
            // ゲストへ init を届ける（taken の間は lobby.tick() は動かないが hasNewMatch は観測できる）
            var initReceived = false;
            for (var k = 0; k < 500 && !initReceived; k++) {
              pump(); sess2.tick(); pump(); clk.v = clk.v + 33;
              if (cx.gl.lobby.hasNewMatch()) { initReceived = true; }
            }
            check(initReceived, 'IR-3 ゲスト init 受信（hasNewMatch===true）');
            check(cx.gl.lobby.hasNewMatch() === true, 'IR-3 hasNewMatch()===\'true\'');

            // ゲスト：控室に戻る → status 'playing'（新しい試合あり）、inRoom は送らない
            check(cx.gl.lobby.returnToRoom() === true, 'IR-3 ゲスト returnToRoom()===true');
            check(cx.gl.lobby.state().status === 'playing', 'IR-3 ゲスト status=playing（待機には戻らない）');
            check(counter.count() === 0, 'IR-3 notifyInRoom は呼ばれていない（実際=' + counter.count() + '回）');

            sess2.destroy();
          }
        }
      }
    }
    cx.hostLobby.destroy();
    cx.gl.lobby.destroy();
  } finally {
    counter.restore();
  }
});

// ----- IR-4 returnToRoom が false の場合は inRoom を送らない -----
// ケース: taken でない(takeMatch 前) / failed / destroy 後(closed) / client.linkState==='hostDead'
// 状況の作り方は既存の H-7、H-7E に合わせる。
countGroup('IR-4 returnToRoom が false の場合は inRoom を送らない', function () {

  // ---- IR-4a taken でない (takeMatch 前) ----
  (function () {
    var clk = { v: 0 };
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
      Peer: FakePeer, onChange: function () {}
    });
    var counter = beginNotifyInRoomCount();
    try {
      var cx = connectGuestForH(hostLobby, clk, 'g0', 200);
      check(cx.gl.lobby.state().status === 'waiting', 'IR-4a ゲスト status=waiting');
      check(counter.count() === 0, 'IR-4a これまで inRoom 送信なし（実際=' + counter.count() + '回）');
      check(cx.gl.lobby.returnToRoom() === false, 'IR-4a taken===false の間 returnToRoom()===false');
      check(counter.count() === 0, 'IR-4a inRoom 送信なし（実際=' + counter.count() + '回）');
    } finally {
      counter.restore();
    }
    cx.hostLobby.destroy();
    cx.gl.lobby.destroy();
  })();

  // ---- IR-4b failed（マッチング中のゲスト、ホスト消失）----
  (function () {
    var clk = { v: 0 };
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
      Peer: FakePeer, onChange: function () {}
    });
    var counter = beginNotifyInRoomCount();
    try {
      var cx = connectGuestForH(hostLobby, clk, 'g0', 200);
      check(cx.gl.lobby.state().status === 'waiting', 'IR-4b ゲスト status=waiting');
      cx.hostLobby.destroy();
      var failed = false;
      for (var k = 0; k < 200 && !failed; k++) {
        pump(); cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33;
        if (cx.gl.lobby.state().status === 'failed') { failed = true; }
      }
      check(failed, 'IR-4b ゲスト failed 到達（実際=' + cx.gl.lobby.state().status + '）');
      check(cx.gl.lobby.state().status === 'failed', 'IR-4b status=failed');
      check(cx.gl.lobby.returnToRoom() === false, 'IR-4b failed 後 returnToRoom()===false');
      check(counter.count() === 0, 'IR-4b inRoom 送信なし（実際=' + counter.count() + '回）');
    } finally {
      counter.restore();
    }
  })();

  // ---- IR-4c destroy 後（status も closed）----
  (function () {
    var clk = { v: 0 };
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
      Peer: FakePeer, onChange: function () {}
    });
    var counter = beginNotifyInRoomCount();
    try {
      var cx = connectGuestForH(hostLobby, clk, 'g0', 200);
      check(cx.gl.lobby.state().status === 'waiting', 'IR-4c ゲスト status=waiting');
      cx.gl.lobby.destroy();
      check(cx.gl.lobby.state().status === 'closed', 'IR-4c destroy 後 status=closed');
      check(cx.gl.lobby.returnToRoom() === false, 'IR-4c destroy 後 returnToRoom()===false');
      check(counter.count() === 0, 'IR-4c inRoom 送信なし（実際=' + counter.count() + '回）');
    } finally {
      counter.restore();
    }
    hostLobby.destroy();
  })();

  // ---- IR-4d client.linkState==='hostDead'（試合後の控室復帰直後にホスト消失）----
  (function () {
    var clk = { v: 0 };
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
      Peer: FakePeer, onChange: function () {}
    });
    var counter = beginNotifyInRoomCount();
    try {
      var cx = connectGuestForH(hostLobby, clk, 'g0', 200);
      check(cx.gl.lobby.state().status === 'waiting', 'IR-4d ゲスト status=waiting');
      LTS.rng.setSource(mulberry32(56));
      var sess = cx.hostLobby.start(makeSettings(2));
      check(sess, 'IR-4d ホスト start() 成功');
      if (sess) {
        var st = 0;
        var reached = false;
        while (st < 200 && !reached) {
          pump(); cx.hostLobby.tick(); pump(); cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33; st = st + 1;
          if (cx.gl.lobby.state().status === 'playing') { reached = true; }
        }
        check(reached, 'IR-4d ゲスト status=playing（steps=' + st + '）');
        if (reached) {
          var handle = cx.gl.lobby.takeMatch(function () { return 0; }, { keepRoom: true });
          check(handle, 'IR-4d takeMatch(keepRoom:true) 成功');
          if (handle) {
            var r = runHostGuestMatch(sess, handle, clk, 40000);
            check(r.ended === true, 'IR-4d 1試合目終了まで到達（ticks=' + r.ticks + '）');
            if (r.ended) { handle.destroy(); }
            sess.destroy();

            check(cx.gl.lobby.returnToRoom() === true, 'IR-4d ゲスト returnToRoom()===true（1 回目）');
            check(cx.gl.lobby.state().status === 'waiting', 'IR-4d ゲスト status=waiting');
            check(counter.count() === 1, 'IR-4d 1 回目の inRoom 送信（実際=' + counter.count() + '回）');

            cx.hostLobby.destroy();
            var hostDead = false;
            for (var k = 0; k < 400 && !hostDead; k++) {
              pump(); cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33;
              if (cx.gl.lobby.state().status === 'failed') { hostDead = true; }
            }
            check(hostDead, 'IR-4d ゲスト failed(hostDead) 到達（実際=' + cx.gl.lobby.state().status + '）');
            check(cx.gl.lobby.returnToRoom() === false, 'IR-4d hostDead 後 returnToRoom()===false');
            check(counter.count() === 1, 'IR-4d inRoom 追加送信なし（計=' + counter.count() + '回）');
          }
        }
      }
    } finally {
      counter.restore();
    }
  })();

  // ---- IR-4e ホスト消失：blackholeで無音タイムアウトのみで failed（host-lost）----
  (function () {
    var clk = { v: 250000 };
    var instancesBefore = net.instances.length;
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
      Peer: FakePeer, onChange: function () {}
    });
    var counter = beginNotifyInRoomCount();
    try {
      var cx = connectGuestForH(hostLobby, clk, 'g0', 200);
      check(cx.gl.lobby.state().status === 'waiting', 'IR-4e ゲスト status=waiting');
      LTS.rng.setSource(mulberry32(57));
      var sess = cx.hostLobby.start(makeSettings(2));
      check(sess, 'IR-4e ホスト start() 成功');
      if (sess) {
        var st = 0;
        var reached = false;
        while (st < 200 && !reached) {
          pump(); cx.hostLobby.tick(); pump(); cx.gl.lobby.tick(); pump(); clk.v = clk.v + 33; st = st + 1;
          if (cx.gl.lobby.state().status === 'playing') { reached = true; }
        }
        check(reached, 'IR-4e ゲスト status=playing（steps=' + st + '）');
        if (reached) {
          var handle = cx.gl.lobby.takeMatch(function () { return 0; }, { keepRoom: true });
          check(handle, 'IR-4e takeMatch(keepRoom:true) 成功');
          if (handle) {
            var r = runHostGuestMatch(sess, handle, clk, 40000);
            check(r.ended === true, 'IR-4e 1試合目終了まで到達（ticks=' + r.ticks + '）');
            if (r.ended) {
              handle.destroy();
              sess.destroy();
              check(cx.gl.lobby.returnToRoom() === true, 'IR-4e ゲスト returnToRoom()===true');
              check(cx.gl.lobby.state().status === 'waiting', 'IR-4e ゲスト status=waiting');
              check(counter.count() === 1, 'IR-4e 1 回目の inRoom 送信（実際=' + counter.count() + '回）');

              pump();
              var hostPeer = net.instances[instancesBefore];
              check(hostPeer !== undefined, 'IR-4e ホスト Peer 特定');
              if (hostPeer === undefined) {
                check(false, 'IR-4e ホスト Peer 特定失敗（blackhole をスキップ）');
                cx.hostLobby.destroy();
                cx.gl.lobby.destroy();
                return;
              }
              check(hostPeer === net.peers[hostLobby.state().roomId], 'IR-4e hostPeer はホストの Peer');
              net.blackhole(hostPeer);
              pump();

              var t0 = clk.v;

              clk.v = t0 + 4500;
              pump();
              cx.gl.lobby.tick();
              pump();
              check(cx.gl.lobby.state().status === 'waiting', 'IR-4e 4.5秒後 status=waiting');

              clk.v = t0 + 8000;
              pump();
              cx.gl.lobby.tick();
              pump();
              check(cx.gl.lobby.state().status === 'waiting', 'IR-4e 8秒後 status=waiting (実際=' + cx.gl.lobby.state().status + ')');

              var failedReached = false;
              var error = null;
              while (clk.v < t0 + 10200 && !failedReached) {
                pump();
                cx.gl.lobby.tick();
                pump();
                clk.v = clk.v + 33;
                if (cx.gl.lobby.state().status === 'failed') {
                  failedReached = true;
                  error = cx.gl.lobby.state().error;
                }
              }
              check(failedReached, 'IR-4e 10.2秒以内に failed 到達 (実際=' + cx.gl.lobby.state().status + ')');
              check(error === 'host-lost', 'IR-4e error=host-lost (実際=' + String(error) + ')');
              check(cx.gl.lobby.returnToRoom() === false, 'IR-4e failed 後 returnToRoom()===false');
              check(counter.count() === 1, 'IR-4e inRoom 追加送信なし（計=' + counter.count() + '回）');

              cx.hostLobby.destroy();
              cx.gl.lobby.destroy();
            }
          }
        }
      }
    } finally {
      counter.restore();
    }
  })();

});

// ----- IR-5 notifyInRoom が false を返しても returnToRoom は成功し onChange は 1 回だけ -----
countGroup('IR-5 notifyInRoom が false を返しても returnToRoom は成功し onChange は 1 回だけ', function () {
  var counter = beginNotifyInRoomCount(true);  // notifyInRoom は常に false を返す
  try {
    var clk = { v: 0 };
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
      Peer: FakePeer, onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;
    check(typeof roomId === 'string', 'IR-5 ホスト roomId は文字列');
    var onChangeRec = [];
    var gl = LTS.netlobby.createGuestLobby({
      roomCode: roomId, name: 'g0', Peer: FakePeer, now: function () { return clk.v; },
      onChange: function (s) { onChangeRec.push({ status: s.status, startNoticeSec: s.startNoticeSec }); },
      onEvent: function () {}
    });
    var steps = waitUntilWaiting(hostLobby, gl, clk, 200);
    check(gl.state().status === 'waiting', 'IR-5 ゲスト waiting（steps=' + steps + '）');

    LTS.rng.setSource(mulberry32(58));
    var sess = hostLobby.start(makeSettings(2));
    check(sess, 'IR-5 ホスト start() 成功');
    if (sess) {
      var st = 0;
      var reached = false;
      while (st < 200 && !reached) {
        pump(); hostLobby.tick(); pump(); gl.tick(); pump(); clk.v = clk.v + 33; st = st + 1;
        if (gl.state().status === 'playing') { reached = true; }
      }
      check(reached, 'IR-5 ゲスト status=playing（steps=' + st + '）');
      if (reached) {
        var handle = gl.takeMatch(function () { return 0; }, { keepRoom: true });
        check(handle, 'IR-5 takeMatch(keepRoom:true) 成功');
        if (handle) {
          var r = runHostGuestMatch(sess, handle, clk, 40000);
          check(r.ended === true, 'IR-5 1試合目終了まで到達（ticks=' + r.ticks + '）');
          if (r.ended) { handle.destroy(); }
          sess.destroy();

          var before = onChangeRec.length;
          check(gl.returnToRoom() === true, 'IR-5 returnToRoom()===true（notifyInRoom は false を返す）');
          check(gl.state().status === 'waiting', 'IR-5 status=waiting');
          check(onChangeRec.length === before + 1,
            'IR-5 onChange は 1 回だけ増える（before=' + before + ' after=' + onChangeRec.length + '）');
          check(counter.count() === 1, 'IR-5 notifyInRoom 呼び出しは 1 回（実際=' + counter.count() + '回）');
        }
      }
    }
    hostLobby.destroy();
    gl.destroy();
  } finally {
    counter.restore();
  }
});

// ----- IR-6 3 試合連続、毎回即時開始（startNotice なし、initCount 1,2,3、inRoom 2 回） -----
countGroup('IR-6 3 試合連続、毎回即時開始（startNotice なし、initCount 1,2,3、inRoom 2 回）', function () {
  var counter = beginNotifyInRoomCount();
  try {
    var clk = { v: 0 };
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2, now: function () { return clk.v; }, random: function () { return 0; },
      Peer: FakePeer, onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;
    check(typeof roomId === 'string', 'IR-6 ホスト roomId は文字列');
    var noticeHistory = [];
    var gl = LTS.netlobby.createGuestLobby({
      roomCode: roomId, name: 'g0', Peer: FakePeer, now: function () { return clk.v; },
      onChange: function (s) { noticeHistory.push(s.startNoticeSec); },
      onEvent: function () {}
    });
    var steps = waitUntilWaiting(hostLobby, gl, clk, 200);
    check(gl.state().status === 'waiting', 'IR-6 ゲスト waiting（steps=' + steps + '）');
    var guestSession = counter.guest();
    check(guestSession, 'IR-6 ゲストセッション取得');

    // 1 試合を走らせて終了させる（host sess と guest handle を破棄）
    function finishMatch(sess, handle) {
      var r = runHostGuestMatch(sess, handle, clk, 40000);
      check(r.ended === true, '試合終了まで到達（ticks=' + r.ticks + '）');
      if (r.ended) { handle.destroy(); }
      sess.destroy();
      return r.ended;
    }

    // ----- 1 試合目（ホスト start()） -----
    LTS.rng.setSource(mulberry32(61));
    var sess1 = hostLobby.start(makeSettings(2));
    check(sess1, 'IR-6 1試合目 ホスト start() 成功');
    if (sess1) {
      var st = 0;
      var reached = false;
      while (st < 200 && !reached) {
        pump(); hostLobby.tick(); pump(); gl.tick(); pump(); clk.v = clk.v + 33; st = st + 1;
        if (gl.state().status === 'playing') { reached = true; }
      }
      check(reached, 'IR-6 ゲスト status=playing（steps=' + st + '）');
      if (reached) {
        check(guestSession.client().initCount === 1,
          'IR-6 1試合目 initCount===1（実際=' + guestSession.client().initCount + '）');
        var handle1 = gl.takeMatch(function () { return 0; }, { keepRoom: true });
        check(handle1, 'IR-6 1試合目 takeMatch(keepRoom:true) 成功');
        if (handle1) {
          finishMatch(sess1, handle1);
          check(gl.state().status === 'playing', 'IR-6 1試合目後 ゲスト status=playing');
          check(gl.returnToRoom() === true, 'IR-6 1試合目後 ゲスト returnToRoom()===true');
          check(gl.state().status === 'waiting', 'IR-6 1試合目後 ゲスト status=waiting');
          pump();  // inRoom をホストへ（2試合目前の 1 回目）
          check(typeof gl.state().startNoticeSec !== 'number',
            'IR-6 1試合目後 startNoticeSec は数値になっていない');
// ホスト：控室復帰 → 即時開始予約（2 試合目）
          check(hostLobby.returnToRoom() === true, 'IR-6 ホスト returnToRoom()===true（2試合目前）');
          check(hostLobby.requestStart(makeSettings(2), { skipWhenAllIn: true }) === true,
            'IR-6 ホスト requestStart(skipWhenAllIn:true)===true（2試合目）');
          pump();
          var launched2 = false;
          for (var k = 0; k < 10 && !launched2; k++) {
            pump(); hostLobby.tick(); pump();
            if (hostLobby.state().status === 'playing') { launched2 = true; }
          }
          check(launched2, 'IR-6 2試合目 launch（即時）');
          var sess2 = hostLobby.takeSession();
          check(sess2, 'IR-6 takeSession() 成功（2試合目）');
          if (sess2) {
            var initReceived = false;
            for (var k = 0; k < 500 && !initReceived; k++) {
              pump(); sess2.tick(); pump(); gl.tick(); pump(); clk.v = clk.v + 33;
              if (gl.hasNewMatch()) { initReceived = true; }
            }
            check(initReceived, 'IR-6 2試合目 ゲスト init 受信');
            check(gl.hasNewMatch() === true, 'IR-6 2試合目 hasNewMatch()===\'true\'');
            check(guestSession.client().initCount === 2,
              'IR-6 2試合目 initCount===2（実際=' + guestSession.client().initCount + '）');
            check(typeof gl.state().startNoticeSec !== 'number', 'IR-6 2試合目 startNoticeSec は数値になっていない');
            var handle2 = gl.takeMatch(function () { return 0; }, { keepRoom: true });
            check(handle2, 'IR-6 2試合目 takeMatch(keepRoom:true) 成功');
            if (handle2) {
              finishMatch(sess2, handle2);
              check(gl.returnToRoom() === true, 'IR-6 2試合目後 ゲスト returnToRoom()===true');
              check(gl.state().status === 'waiting', 'IR-6 2試合目後 ゲスト status=waiting');
              pump();  // inRoom をホストへ（3試合目前の 2 回目）
              check(counter.count() === 2, 'IR-6 notifyInRoom が 2 回（実際=' + counter.count() + '回）');
              check(typeof gl.state().startNoticeSec !== 'number',
                'IR-6 2試合目後 startNoticeSec は数値になっていない');

              // ホスト：控室復帰 → 即時開始予約（3 試合目）
              check(hostLobby.returnToRoom() === true, 'IR-6 ホスト returnToRoom()===true（3試合目前）');
              check(hostLobby.requestStart(makeSettings(2), { skipWhenAllIn: true }) === true,
                'IR-6 ホスト requestStart(skipWhenAllIn:true)===true（3試合目）');
              pump();
              var launched3 = false;
              for (var k = 0; k < 10 && !launched3; k++) {
                pump(); hostLobby.tick(); pump();
                if (hostLobby.state().status === 'playing') { launched3 = true; }
              }
              check(launched3, 'IR-6 3試合目 launch（即時）');
              var sess3 = hostLobby.takeSession();
              check(sess3, 'IR-6 takeSession() 成功（3試合目）');
              if (sess3) {
                var initReceived3 = false;
                for (var k = 0; k < 500 && !initReceived3; k++) {
                  pump(); sess3.tick(); pump(); gl.tick(); pump(); clk.v = clk.v + 33;
                  if (gl.hasNewMatch()) { initReceived3 = true; }
                }
                check(initReceived3, 'IR-6 3試合目 ゲスト init 受信');
                check(gl.hasNewMatch() === true, 'IR-6 3試合目 hasNewMatch()===\'true\'');
                check(guestSession.client().initCount === 3,
                  'IR-6 3試合目 initCount===3（実際=' + guestSession.client().initCount + '）');
                check(typeof gl.state().startNoticeSec !== 'number',
                  'IR-6 3試合目 startNoticeSec は数値になっていない');
                var handle3 = gl.takeMatch(function () { return 0; }, { keepRoom: true });
                check(handle3, 'IR-6 3試合目 takeMatch(keepRoom:true) 成功');
                if (handle3) {
                  finishMatch(sess3, handle3);
                }
              }
            }
          }
        }
      }
    }

    // 総括：startNoticeSec が一度も数値になっていない、inRoom は 2 回
    var allNoticeNotNumber = true;
    var i = 0;
    while (i < noticeHistory.length) {
      if (typeof noticeHistory[i] === 'number') { allNoticeNotNumber = false; }
      i = i + 1;
    }
    check(allNoticeNotNumber, 'IR-6 startNoticeSec 履歴すべて数値でない（予告なし）');
    check(counter.count() === 2, 'IR-6 notifyInRoom 総計 2 回（2・3試合目の前）');
    check(JSON.stringify(gl.yourIds()) === '[1]',
      'IR-6 yourIds()===[1]（実際=' + JSON.stringify(gl.yourIds()) + ')');

    hostLobby.destroy();
    gl.destroy();
  } finally {
    counter.restore();
  }
});

// ============================================================
// W-1〜W-5 ゲスト控室・結果画面でのホスト消失（keepAlive 無音検出）
// 段階5-12g-2: 試合中でない状態（init 前・試合終了後）でも keepAlive 無音で hostDead
// ============================================================

countGroup('W-1 控室：keepAlive ありで120秒待機、blackhole後10秒でhost-lost', function () {
  var instancesBefore = net.instances.length;
  var clk = { v: 250000 };
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;
  check(roomId !== null, 'W-1 host roomId 非 null');

  var gl = createGuestLobby(roomId, clk, 'g0');
  var steps = waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
  check(gl.lobby.state().status === 'waiting', 'W-1 ゲスト waiting (steps=' + steps + ')');

  // heartbeat を呼び続けて 120 秒進めても waiting のまま
  var t0 = clk.v;
  var i = 0;
  var w1FirstFail = null;
  while (clk.v - t0 < 120 * 1000) {
    hostLobby.heartbeat();
    pump();
    hostLobby.tick();
    pump();
    gl.lobby.tick();
    pump();
    clk.v = clk.v + 33;
    i = i + 1;
    if (w1FirstFail === null && gl.lobby.state().status !== 'waiting') {
      w1FirstFail = { i: i, clk: clk.v, status: gl.lobby.state().status };
    }
  }
  check(w1FirstFail === null, 'W-1 待機中全ステップ status=waiting (失敗=' + (w1FirstFail ? 'i=' + w1FirstFail.i + ' clk.v=' + w1FirstFail.clk + ' status=' + w1FirstFail.status : 'なし') + ')');

  // 最後に1回 heartbeat を送って lastAnyAt を最新にする（loop の最後の heartbeat から最大1秒のズレを吸収）
  clk.v = clk.v + 1000;
  hostLobby.heartbeat();
  pump();
  hostLobby.tick();
  pump();
  gl.lobby.tick();
  pump();

  // ホストの Peer を blackhole（close イベントなしで通信を黙って捨てる）
  var hostPeer = net.instances[instancesBefore];
  check(hostPeer !== undefined, 'W-1 ホスト Peer 特定');
  net.blackhole(hostPeer);
  pump();

  var tBlackhole = clk.v;

  // 9.9 秒進めても waiting のまま
  clk.v = tBlackhole + 9900;
  pump();
  gl.lobby.tick();
  pump();
  check(gl.lobby.state().status === 'waiting',
    'W-1 9.9秒後 status=waiting (実際=' + gl.lobby.state().status + ')');

  // 10 秒で failed / host-lost
  clk.v = tBlackhole + 10000;
  pump();
  gl.lobby.tick();
  pump();
  check(gl.lobby.state().status === 'failed',
    'W-1 10秒後 status=failed (実際=' + gl.lobby.state().status + ')');
  check(gl.lobby.state().error === 'host-lost',
    'W-1 エラー=host-lost (実際=' + String(gl.lobby.state().error) + ')');

  hostLobby.destroy();
  gl.lobby.destroy();
});

countGroup('W-2 1試合目終了後控室：keepAlive ありで120秒待機、blackhole後10秒でhost-lost', function () {
  var instancesBefore = net.instances.length;
  var clk = { v: 250000 };
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;
  check(roomId !== null, 'W-2 host roomId 非 null');

  var gl = createGuestLobby(roomId, clk, 'g0');
  var steps = waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
  check(gl.lobby.state().status === 'waiting', 'W-2 ゲスト waiting (steps=' + steps + ')');

  LTS.rng.setSource(mulberry32(21));
  var sess = hostLobby.start(makeSettings(2));
  check(sess !== null, 'W-2 ホスト start() 非 null');
  if (sess !== null) {
    var st = 0;
    var reached = false;
    while (st < 200 && !reached) {
      pump(); hostLobby.tick(); pump(); gl.lobby.tick(); pump(); clk.v = clk.v + 33; st = st + 1;
      if (gl.lobby.state().status === 'playing') { reached = true; }
    }
    check(reached, 'W-2 ゲスト playing 到達 (steps=' + st + ')');
    if (reached) {
      var handle = gl.lobby.takeMatch(function () { return 0; }, { keepRoom: true });
      check(handle !== null, 'W-2 takeMatch(keepRoom:true) 非 null');
      if (handle !== null) {
        var r = runHostGuestMatch(sess, handle, clk, 40000);
        check(r.ended === true, 'W-2 1試合目終了まで到達 (ticks=' + r.ticks + ')');
        if (r.ended) {
          handle.destroy();
          sess.destroy();

          check(gl.lobby.returnToRoom() === true, 'W-2 ゲスト returnToRoom()===true');
          check(gl.lobby.state().status === 'waiting', 'W-2 ゲスト status=waiting');

          // heartbeat を呼び続けて 120 秒進めても waiting のまま
          var t0 = clk.v;
          var i = 0;
          var w2FirstFail = null;
          while (clk.v - t0 < 120 * 1000) {
            hostLobby.heartbeat();
            pump();
            hostLobby.tick();
            pump();
            gl.lobby.tick();
            pump();
            clk.v = clk.v + 33;
            i = i + 1;
            if (w2FirstFail === null && gl.lobby.state().status !== 'waiting') {
              w2FirstFail = { i: i, clk: clk.v, status: gl.lobby.state().status };
            }
          }
          check(w2FirstFail === null, 'W-2 待機中全ステップ status=waiting (失敗=' + (w2FirstFail ? 'i=' + w2FirstFail.i + ' clk.v=' + w2FirstFail.clk + ' status=' + w2FirstFail.status : 'なし') + ')');

          // 最後に1回 heartbeat を送って lastAnyAt を最新にする
          clk.v = clk.v + 1000;
          hostLobby.heartbeat();
          pump();
          hostLobby.tick();
          pump();
          gl.lobby.tick();
          pump();

          // ホストの Peer を blackhole
          var hostPeer = net.instances[instancesBefore];
          check(hostPeer !== undefined, 'W-2 ホスト Peer 特定');
          net.blackhole(hostPeer);
          pump();

          var tBlackhole = clk.v;

          // 10 秒未満は waiting のまま
          clk.v = tBlackhole + 9900;
          pump();
          gl.lobby.tick();
          pump();
          check(gl.lobby.state().status === 'waiting',
            'W-2 9.9秒後 status=waiting (実際=' + gl.lobby.state().status + ')');

          // 10 秒で failed / host-lost
          clk.v = tBlackhole + 10000;
          pump();
          gl.lobby.tick();
          pump();
          check(gl.lobby.state().status === 'failed',
            'W-2 10秒後 status=failed (実際=' + gl.lobby.state().status + ')');
          check(gl.lobby.state().error === 'host-lost',
            'W-2 エラー=host-lost (実際=' + String(gl.lobby.state().error) + ')');
        }
      }
    }
    hostLobby.destroy();
  }
  gl.lobby.destroy();
});

countGroup('W-3 1試合目終了後結果画面：blackhole後10秒でhostDead、returnToRoomはfalse', function () {
  var instancesBefore = net.instances.length;
  var clk = { v: 250000 };
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;
  check(roomId !== null, 'W-3 host roomId 非 null');

  var gl = createGuestLobby(roomId, clk, 'g0');
  var steps = waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
  check(gl.lobby.state().status === 'waiting', 'W-3 ゲスト waiting (steps=' + steps + ')');

  LTS.rng.setSource(mulberry32(22));
  var sess = hostLobby.start(makeSettings(2));
  check(sess !== null, 'W-3 ホスト start() 非 null');
  if (sess !== null) {
    var st = 0;
    var reached = false;
    while (st < 200 && !reached) {
      pump(); hostLobby.tick(); pump(); gl.lobby.tick(); pump(); clk.v = clk.v + 33; st = st + 1;
      if (gl.lobby.state().status === 'playing') { reached = true; }
    }
    check(reached, 'W-3 ゲスト playing 到達 (steps=' + st + ')');
    if (reached) {
      var handle = gl.lobby.takeMatch(function () { return 0; }, { keepRoom: true });
      check(handle !== null, 'W-3 takeMatch(keepRoom:true) 非 null');
      if (handle !== null) {
        var r = runHostGuestMatch(sess, handle, clk, 40000);
        check(r.ended === true, 'W-3 1試合目終了まで到達 (ticks=' + r.ticks + ')');
        if (r.ended) {
          // 試合後、returnToRoom は呼ばない（結果画面のまま）
          // 直前に sync が届いているため lastAnyAt は新しい。host を blackhole して消失を再現。
          var hostPeer = net.instances[instancesBefore];
          check(hostPeer !== undefined, 'W-3 ホスト Peer 特定');
          net.blackhole(hostPeer);
          pump();

          // handle.tick() + pump のみで偽時計を進める（lobby.tick() は taken なので呼ばれない）
          var t0 = clk.v;
          var linkBefore = handle.linkState();
          check(linkBefore === 'ok', 'W-3 blackhole直前 linkState=ok (実際=' + linkBefore + ')');

          // 9.9 秒では linkState === 'ok'
          clk.v = t0 + 9900;
          pump();
          handle.tick();
          pump();
          check(handle.linkState() === 'ok',
            'W-3 9.9秒後 linkState=ok (実際=' + handle.linkState() + ')');

          // 10 秒で hostDead
          clk.v = t0 + 10000;
          pump();
          handle.tick();
          pump();
          check(handle.linkState() === 'hostDead',
            'W-3 10秒後 linkState=hostDead (実際=' + handle.linkState() + ')');

          // returnToRoom は false（hostDead なので）
          check(gl.lobby.returnToRoom() === false, 'W-3 hostDead 後 returnToRoom()===false');
          check(gl.lobby.state().status === 'playing',
            'W-3 returnToRoom 後 status 不変 (実際=' + gl.lobby.state().status + ')');

          // ホストセッション・ロビーを破棄（テスト後処理）
          sess.destroy();
          hostLobby.destroy();
          handle.destroy();
          // handle.destroy() は2回目不要（すでに破棄済み）
        }
      }
    }
    gl.lobby.destroy();
  }
});

countGroup('W-4 heartbeat なしで控室ゲストは約16秒でhost-lost', function () {
  var clk = { v: 250000 };
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;
  check(roomId !== null, 'W-4 host roomId 非 null');

  var gl = createGuestLobby(roomId, clk, 'g0');
  var steps = waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
  check(gl.lobby.state().status === 'waiting', 'W-4 ゲスト waiting (steps=' + steps + ')');

  // heartbeat を一度も呼ばない。10 秒で failed/host-lost になるはず。
  var hostLost = false;
  var k = 0;
  while (k < 500 && !hostLost) {
    pump();
    gl.lobby.tick();
    pump();
    clk.v = clk.v + 33;
    k = k + 1;
    if (gl.lobby.state().status === 'failed' && gl.lobby.state().error === 'host-lost') {
      hostLost = true;
    }
  }
  check(hostLost, 'W-4 10秒以内で failed/host-lost (k=' + k + ' clk.v=' + clk.v + ')');
  check(gl.lobby.state().status === 'failed', 'W-4 status=failed (実際=' + gl.lobby.state().status + ')');
  check(gl.lobby.state().error === 'host-lost', 'W-4 エラー=host-lost (実際=' + String(gl.lobby.state().error) + ')');

  hostLobby.destroy();
  gl.lobby.destroy();
});

countGroup('W-5 試合中は従来どおりCLIENT_HOST_DEAD_SEC(5秒)でhostDead', function () {
  var instancesBefore = net.instances.length;
  var clk = { v: 250000 };
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;
  check(roomId !== null, 'W-5 host roomId 非 null');

  var gl = createGuestLobby(roomId, clk, 'g0');
  var steps = waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
  check(gl.lobby.state().status === 'waiting', 'W-5 ゲスト waiting (steps=' + steps + ')');

  LTS.rng.setSource(mulberry32(23));
  var sess = hostLobby.start(makeSettings(2));
  check(sess !== null, 'W-5 ホスト start() 非 null');
  if (sess !== null) {
    var st = 0;
    var reached = false;
    while (st < 200 && !reached) {
      pump(); hostLobby.tick(); pump(); gl.lobby.tick(); pump(); clk.v = clk.v + 33; st = st + 1;
      if (gl.lobby.state().status === 'playing') { reached = true; }
    }
    check(reached, 'W-5 ゲスト playing 到達 (steps=' + st + ')');
    if (reached) {
      // 最後に1回 heartbeat を送って lastAnyAt を最新にする
      clk.v = clk.v + 1000;
      hostLobby.heartbeat();
      pump();
      hostLobby.tick();
      pump();
      gl.lobby.tick();
      pump();

      // 試合中（init 受信後、終了前）に blackhole。5 秒前後で hostDead（10 秒ではない）。
      var hostPeer = net.instances[instancesBefore];
      check(hostPeer !== undefined, 'W-5 ホスト Peer 特定');
      net.blackhole(hostPeer);
      pump();

      var tBlackhole = clk.v;

      // 4.9 秒では playing のまま（まだ hostDead ではない）
      clk.v = tBlackhole + 4900;
      pump();
      gl.lobby.tick();
      pump();
      check(gl.lobby.state().status === 'playing',
        'W-5 4.9秒後 status=playing (実際=' + gl.lobby.state().status + ')');

      // 5.0 秒を超えたら failed/host-lost
      var hostLost = false;
      for (var j2 = 0; j2 < 200; j2++) {
        pump();
        gl.lobby.tick();
        pump();
        clk.v = clk.v + 33;
        if (gl.lobby.state().status === 'failed' && gl.lobby.state().error === 'host-lost') {
          hostLost = true;
          break;
        }
      }
      check(hostLost,
        'W-5 5秒超後 status=failed error=host-lost (実際=' + gl.lobby.state().status + '/' + String(gl.lobby.state().error) + ')');

      sess.destroy();
    }
    hostLobby.destroy();
  }
  gl.lobby.destroy();
});

countGroup('W-6 時計250000開始：待機直後は時計未進捗でも待機継続、heartbeat継続でも待機継続', function () {
  var instancesBefore = net.instances.length;
  var clk = { v: 250000 };
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;
  check(roomId !== null, 'W-6 host roomId 非 null');

  var gl = createGuestLobby(roomId, clk, 'g0');
  var steps = waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
  check(gl.lobby.state().status === 'waiting', 'W-6 ゲスト waiting (実際=' + gl.lobby.state().status + ' steps=' + steps + ')');

  // 時計を進めずに 50 回 tick しても waiting のまま
  var w6FirstFail1 = null;
  for (var i = 0; i < 50; i++) {
    pump();
    gl.lobby.tick();
    pump();
    if (w6FirstFail1 === null && gl.lobby.state().status !== 'waiting') {
      w6FirstFail1 = { i: i + 1, status: gl.lobby.state().status };
    }
  }
  check(w6FirstFail1 === null, 'W-6 時計未進捗 50tick 全ステップ status=waiting (失敗=' + (w6FirstFail1 ? 'tick=' + w6FirstFail1.i + ' status=' + w6FirstFail1.status : 'なし') + ')');

  // ホストが 1 秒ごとに heartbeat を呼び、30 秒進めても waiting のまま
  var t0 = clk.v;
  var heartbeatCount = 0;
  var w6FirstFail2 = null;
  while (clk.v - t0 < 30 * 1000) {
    hostLobby.heartbeat();
    heartbeatCount = heartbeatCount + 1;
    pump();
    hostLobby.tick();
    pump();
    gl.lobby.tick();
    pump();
    clk.v = clk.v + 33;
    if (w6FirstFail2 === null && gl.lobby.state().status !== 'waiting') {
      w6FirstFail2 = { clk: clk.v, status: gl.lobby.state().status };
    }
  }
  check(w6FirstFail2 === null, 'W-6 heartbeat継続中全ステップ status=waiting (失敗=' + (w6FirstFail2 ? 'clk.v=' + w6FirstFail2.clk + ' status=' + w6FirstFail2.status : 'なし') + ')');
  check(heartbeatCount >= 1, 'W-6 heartbeat が呼ばれた (count=' + heartbeatCount + ')');

  hostLobby.destroy();
  gl.lobby.destroy();
});

// ============================================================
// P-1〜P-6 段階5-12e-1b: ゲスト keepAlive ack / pingMs（ロビー状態）
// ============================================================
countGroup('P-1 waiting keepAlive rtt=40 で pingMs=40、rtt=60 で pingMs=60、onChange は最初の keepAlive 前後でちょうど +1', function () {
  var clk = { v: 250000 };
  var hostIdx = net.instances.length;
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;
  check(roomId !== null, 'P-1 host roomId 非 null');

  var gl = createGuestLobby(roomId, clk, 'g0');
  waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
  check(gl.lobby.state().status === 'waiting', 'P-1 ゲスト waiting (実際=' + gl.lobby.state().status + ')');

  // ホスト→ゲストへ keepAlive(rtt=40) を直接送信。fakepeer.js より：FakePeer.connect(149行) で
  // net._processConnect(295行) が呼ばれ、remote.incoming.push(remoteDc)(306行) で相手（ホスト）側の
  // incoming にデータチャネルが追加される。よってゲストの接続は net.instances[hostIdx]（ホスト）
  // の incoming[0] に入る（net.instances[length-1] はゲスト自身になり incoming[0] は undefined）。
  var hostPeer = net.instances[hostIdx];
  if (hostPeer === undefined) { check(false, 'P-1 ホスト Peer 特定失敗'); hostLobby.destroy(); gl.lobby.destroy(); return; }
  var dc = hostPeer.incoming[0];
  if (dc === undefined) { check(false, 'P-1 ホスト→ゲスト接続なし'); hostLobby.destroy(); gl.lobby.destroy(); return; }
  dc.send(JSON.stringify({ type: 'keepAlive', seq: 1, rtt: 40 }));
  pump();

  // ゲストロビーを tick して pingMs を反映。最初の keepAlive で onChange がちょうど +1 になること。
  var beforeFirst = gl.results.length;
  gl.lobby.tick();
  pump();
  var s1 = gl.lobby.state();
  check(s1.pingMs === 40, 'P-1 keepAlive(rtt=40) 後 pingMs=40 (実際=' + String(s1.pingMs) + ')');
  check(gl.results.length === beforeFirst + 1, 'P-1 最初の keepAlive で onChange はちょうど +1 (before=' + beforeFirst + ' after=' + gl.results.length + ')');

  // 同じ値の keepAlive(rtt=40) をもう一度送っても onChange は増えない
  dc.send(JSON.stringify({ type: 'keepAlive', seq: 2, rtt: 40 }));
  pump();
  gl.lobby.tick();
  pump();
  var s2 = gl.lobby.state();
  check(s2.pingMs === 40, 'P-1 同じ rtt 後も pingMs=40 (実際=' + String(s2.pingMs) + ')');
  check(gl.results.length === beforeFirst + 1, 'P-1 同じ値で onChange 増なし (before=' + (beforeFirst + 1) + ' after=' + gl.results.length + ')');

  // keepAlive(rtt=60) を送って tick → pingMs===60、onChange はちょうど +1
  var onChangeBeforeSecond = gl.results.length;
  dc.send(JSON.stringify({ type: 'keepAlive', seq: 3, rtt: 60 }));
  pump();
  gl.lobby.tick();
  pump();
  var s3 = gl.lobby.state();
  check(s3.pingMs === 60, 'P-1 keepAlive(rtt=60) 後 pingMs=60 (実際=' + String(s3.pingMs) + ')');
  check(gl.results.length === onChangeBeforeSecond + 1, 'P-1 rtt=60 への変化で onChange はちょうど +1 (before=' + onChangeBeforeSecond + ' after=' + gl.results.length + ')');

  hostLobby.destroy();
  gl.lobby.destroy();
});

countGroup('P-2 rtt なし keepAlive で pingMs=null に戻り onChange 増加', function () {
  var clk = { v: 250000 };
  var hostIdx = net.instances.length;
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;

  var gl = createGuestLobby(roomId, clk, 'g0');
  waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
  check(gl.lobby.state().status === 'waiting', 'P-2 ゲスト waiting');

  // まず rtt=40 を送る（ゲストの接続はホスト側の incoming[0] に入る: fakepeer.js 306行）
  var hostPeer = net.instances[hostIdx];
  if (hostPeer === undefined) { check(false, 'P-2 ホスト Peer 特定失敗'); hostLobby.destroy(); gl.lobby.destroy(); return; }
  var dc = hostPeer.incoming[0];
  if (dc === undefined) { check(false, 'P-2 ホスト→ゲスト接続なし'); hostLobby.destroy(); gl.lobby.destroy(); return; }
  dc.send(JSON.stringify({ type: 'keepAlive', seq: 1, rtt: 40 }));
  pump();
  gl.lobby.tick();
  pump();
  check(gl.lobby.state().pingMs === 40, 'P-2 rtt=40 後 pingMs=40 (実際=' + String(gl.lobby.state().pingMs) + ')');
  var onChangeCount1 = gl.results.length;

  // rtt なし keepAlive を送る → pingMs=null に戻り onChange 増加
  dc.send(JSON.stringify({ type: 'keepAlive', seq: 2 }));
  pump();
  gl.lobby.tick();
  pump();
  check(gl.lobby.state().pingMs === null, 'P-2 rtt なし後 pingMs=null (実際=' + String(gl.lobby.state().pingMs) + ')');
  check(gl.results.length === onChangeCount1 + 1, 'P-2 onChange 増加 (before=' + onChangeCount1 + ' after=' + gl.results.length + ')');

  hostLobby.destroy();
  gl.lobby.destroy();
});

countGroup('P-3 connecting/joining/failed/closed/playing/hostDead で pingMs=null', function () {
  // (a) connecting: 作成直後は pingMs=null
  {
    var clk = { v: 250000 };
    var gl = LTS.netlobby.createGuestLobby({
      roomCode: 'LTS-AAAA',
      name: 'g0',
      Peer: FakePeer,
      now: function () { return clk.v; },
      onChange: function () {},
      onEvent: function () {}
    });
    check(gl.state().status === 'connecting', 'P-3a 直後 status=connecting (実際=' + gl.state().status + ')');
    check(gl.state().pingMs === null, 'P-3a connecting pingMs=null (実際=' + String(gl.state().pingMs) + ')');
    gl.destroy();
  }
  // (b) joining: welcome 前は pingMs=null
  {
    var clk = { v: 250000 };
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;
    var gl = createGuestLobby(roomId, clk, 'g0');
    var reachedJoining = false;
    for (var s = 0; s < 10; s++) {
      step();
      if (gl.lobby.state().status === 'joining') { reachedJoining = true; break; }
    }
    check(reachedJoining, 'P-3b joining に到達 (実際=' + gl.lobby.state().status + ')');
    check(gl.lobby.state().pingMs === null, 'P-3b joining pingMs=null (実際=' + String(gl.lobby.state().pingMs) + ')');
    hostLobby.destroy();
    gl.lobby.destroy();
  }
  // (c) failed: 存在しない部屋
  {
    var clk = { v: 250000 };
    var gl = createGuestLobby('LTS-AAAC', clk, 'g0');
    var waited = 0;
    while (gl.lobby.state().status !== 'failed' && waited < 100) {
      pump();
      gl.lobby.tick();
      pump();
      clk.v = clk.v + 33;
      waited = waited + 1;
    }
    check(gl.lobby.state().status === 'failed', 'P-3c 存在しない部屋 status=failed');
    check(gl.lobby.state().pingMs === null, 'P-3c failed pingMs=null (実際=' + String(gl.lobby.state().pingMs) + ')');
    gl.lobby.destroy();
  }
  // (d) closed: destroy 後
  {
    var clk = { v: 250000 };
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;
    var gl = createGuestLobby(roomId, clk, 'g0');
    waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
    gl.lobby.destroy();
    check(gl.lobby.state().status === 'closed', 'P-3d destroy 後 status=closed (実際=' + gl.lobby.state().status + ')');
    check(gl.lobby.state().pingMs === null, 'P-3d closed pingMs=null (実際=' + String(gl.lobby.state().pingMs) + ')');
    hostLobby.destroy();
  }
  // (e) playing: 試合中は pingMs=null
  {
    var clk = { v: 250000 };
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;
    var gl = createGuestLobby(roomId, clk, 'g0');
    waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
    var sess = hostLobby.start(makeSettings(3));
    check(sess !== null, 'P-3e host start 成功');
    var played = false;
    var i = 0;
    while (i < 200 && !played) {
      pump();
      hostLobby.tick();
      pump();
      sess.tick();
      pump();
      gl.lobby.tick();
      pump();
      clk.v = clk.v + 33;
      i = i + 1;
      if (gl.lobby.state().status === 'playing') { played = true; }
    }
    check(played === true, 'P-3e ゲスト status=playing (実際=' + gl.lobby.state().status + ')');
    check(gl.lobby.state().pingMs === null, 'P-3e playing pingMs=null (実際=' + String(gl.lobby.state().pingMs) + ')');
    sess.destroy();
    hostLobby.destroy();
    gl.lobby.destroy();
  }
  // (f) hostDead: waiting でホストの keepAlive(rtt=40) を受けて pingMs===40 後、ホストからの送信を
  //       止めて時間だけ進めると status==='failed' && error==='host-lost' で pingMs===null に戻る
  {
    var clk = { v: 250000 };
    var hostIdx = net.instances.length;
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;
    var gl = createGuestLobby(roomId, clk, 'g0');
    waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
    check(gl.lobby.state().status === 'waiting', 'P-3f ゲスト waiting');

    // ゲスト接続後でなければ hostPeer.incoming[0] はまだ存在しない（fakepeer.js 306行）
    var hostPeer = net.instances[hostIdx];
    if (hostPeer === undefined) { check(false, 'P-3f ホスト Peer 特定失敗'); hostLobby.destroy(); gl.lobby.destroy(); return; }
    var dc = hostPeer.incoming[0];
    if (dc === undefined) { check(false, 'P-3f ホスト→ゲスト接続なし'); hostLobby.destroy(); gl.lobby.destroy(); return; }

    // ホストから keepAlive(rtt=40) を送り、ゲストロビーを tick して pingMs===40 を確認
    dc.send(JSON.stringify({ type: 'keepAlive', seq: 1, rtt: 40 }));
    pump();
    gl.lobby.tick();
    pump();
    check(gl.lobby.state().pingMs === 40, 'P-3f keepAlive(rtt=40) 後 pingMs=40 (実際=' + String(gl.lobby.state().pingMs) + ')');

    // ホストからの送信を止める（ホストは tick しない）。偽時計のみ前進させ、host-lost を待つ。
    var t0 = clk.v;
    var failed = false;
    while (clk.v - t0 < 10100 && !failed) {
      pump();
      gl.lobby.tick();
      pump();
      clk.v = clk.v + 33;
      if (gl.lobby.state().status === 'failed') { failed = true; }
    }
    var s = gl.lobby.state();
    check(s.status === 'failed' && s.error === 'host-lost', 'P-3f hostDead 後 status=failed error=host-lost (実際=' + s.status + '/' + String(s.error) + ')');
    check(s.pingMs === null, 'P-3f hostLost pingMs=null (実際=' + String(s.pingMs) + ')');

    gl.lobby.destroy();
    hostLobby.destroy();
  }
});

countGroup('P-4 takeMatch→結果画面→returnToRoom 後に keepAlive(rtt) で pingMs 再出現', function () {
  var clk = { v: 250000 };
  var hostIdx = net.instances.length;
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;

  var gl = createGuestLobby(roomId, clk, 'g0');
  waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
  check(gl.lobby.state().status === 'waiting', 'P-4 ゲスト waiting');

  // ゲストの接続はホスト側の incoming[0] に入る: fakepeer.js 306行
  var hostPeer = net.instances[hostIdx];
  if (hostPeer === undefined) { check(false, 'P-4 ホスト Peer 特定失敗'); hostLobby.destroy(); gl.lobby.destroy(); return; }
  var dc = hostPeer.incoming[0];
  if (dc === undefined) { check(false, 'P-4 ホスト→ゲスト接続なし'); hostLobby.destroy(); gl.lobby.destroy(); return; }
  dc.send(JSON.stringify({ type: 'keepAlive', seq: 1, rtt: 40 }));
  pump();
  gl.lobby.tick();
  pump();
  check(gl.lobby.state().pingMs === 40, 'P-4 試合前 pingMs=40 (実際=' + String(gl.lobby.state().pingMs) + ')');

  var sess = hostLobby.start(makeSettings(3));
  check(sess !== null, 'P-4 host start 成功');
  var played = false;
  var i = 0;
  while (i < 200 && !played) {
    pump();
    hostLobby.tick();
    pump();
    sess.tick();
    pump();
    gl.lobby.tick();
    pump();
    clk.v = clk.v + 33;
    i = i + 1;
    if (gl.lobby.state().status === 'playing') { played = true; }
  }
  check(played === true, 'P-4 ゲスト status=playing (実際=' + gl.lobby.state().status + ')');

  var handle = gl.lobby.takeMatch(function () { return 0; });
  check(handle !== null, 'P-4 takeMatch 非 null');

  var endedSync = {
    type: 'sync', cycle: 1, frame: 100, playFrame: 50, countFrame: 0,
    phase: 'ended', ended: true, winnerId: null, full: true, players: [], events: []
  };
  dc.send(JSON.stringify(endedSync));
  pump();
  gl.lobby.tick();
  pump();
  // takeMatch 後の結果画面状態：pingMs は null のままであること
  check(gl.lobby.state().status === 'playing', 'P-4 終了後も status=playing (結果画面) (実際=' + gl.lobby.state().status + ')');
  check(gl.lobby.state().pingMs === null, 'P-4 takeMatch 後（結果画面）pingMs=null (実際=' + String(gl.lobby.state().pingMs) + ')');

  var ret = gl.lobby.returnToRoom();
  check(ret === true, 'P-4 returnToRoom 成功');
  check(gl.lobby.state().status === 'waiting', 'P-4 returnToRoom 後 status=waiting (実際=' + gl.lobby.state().status + ')');
  check(gl.lobby.state().pingMs === null, 'P-4 returnToRoom 後 pingMs=null (実際=' + String(gl.lobby.state().pingMs) + ')');

  dc.send(JSON.stringify({ type: 'keepAlive', seq: 3, rtt: 50 }));
  pump();
  gl.lobby.tick();
  pump();
  check(gl.lobby.state().pingMs === 50, 'P-4 returnToRoom 後 keepAlive(rtt=50) で pingMs=50 (実際=' + String(gl.lobby.state().pingMs) + ')');

  handle.destroy();
  sess.destroy();
  hostLobby.destroy();
  gl.lobby.destroy();
});

countGroup('P-5 destroy 後に tick しても例外なし、pingMs は null のまま', function () {
  var clk = { v: 250000 };
  var hostIdx = net.instances.length;
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;

  var gl = createGuestLobby(roomId, clk, 'g0');
  waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
  check(gl.lobby.state().status === 'waiting', 'P-5 ゲスト waiting');

  // ゲストの接続はホスト側の incoming[0] に入る: fakepeer.js 306行
  var hostPeer = net.instances[hostIdx];
  if (hostPeer === undefined) { check(false, 'P-5 ホスト Peer 特定失敗'); hostLobby.destroy(); gl.lobby.destroy(); return; }
  var dc = hostPeer.incoming[0];
  if (dc === undefined) { check(false, 'P-5 ホスト→ゲスト接続なし'); hostLobby.destroy(); gl.lobby.destroy(); return; }
  dc.send(JSON.stringify({ type: 'keepAlive', seq: 1, rtt: 40 }));
  pump();
  gl.lobby.tick();
  pump();
  check(gl.lobby.state().pingMs === 40, 'P-5 destroy 前 pingMs=40 (実際=' + String(gl.lobby.state().pingMs) + ')');

  gl.lobby.destroy();
  check(gl.lobby.state().status === 'closed', 'P-5 destroy 後 status=closed (実際=' + gl.lobby.state().status + ')');

  var ex = null;
  try {
    for (var k = 0; k < 5; k++) {
      pump();
      gl.lobby.tick();
      pump();
      clk.v = clk.v + 33;
    }
  } catch (e) { ex = e; }
  check(ex === null, 'P-5 destroy 後 tick 例外なし (実際=' + (ex ? String(ex) : 'なし') + ')');
  check(gl.lobby.state().pingMs === null, 'P-5 destroy 後 pingMs=null (実際=' + String(gl.lobby.state().pingMs) + ')');

  hostLobby.destroy();
});

countGroup('P-6 playing 中および結果画面では keepAlive(rtt) が来ても pingMs===null', function () {
  var clk = { v: 250000 };
  var hostIdx = net.instances.length;
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;

  var gl = createGuestLobby(roomId, clk, 'g0');
  waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
  check(gl.lobby.state().status === 'waiting', 'P-6 ゲスト waiting');

  var sess = hostLobby.start(makeSettings(3));
  check(sess !== null, 'P-6 host start 成功');
  var played = false;
  var i = 0;
  while (i < 200 && !played) {
    pump();
    hostLobby.tick();
    pump();
    sess.tick();
    pump();
    gl.lobby.tick();
    pump();
    clk.v = clk.v + 33;
    i = i + 1;
    if (gl.lobby.state().status === 'playing') { played = true; }
  }
  check(played === true, 'P-6 ゲスト status=playing (実際=' + gl.lobby.state().status + ')');

  // ゲストの接続はホスト側の incoming[0] に入る: fakepeer.js 306行
  var hostPeer = net.instances[hostIdx];
  if (hostPeer === undefined) { check(false, 'P-6 ホスト Peer 特定失敗'); sess.destroy(); hostLobby.destroy(); gl.lobby.destroy(); return; }
  var dc = hostPeer.incoming[0];
  if (dc === undefined) { check(false, 'P-6 ホスト→ゲスト接続なし'); sess.destroy(); hostLobby.destroy(); gl.lobby.destroy(); return; }

  // (i) takeMatch 前の playing（試合中）：keepAlive(rtt=40) を送っても pingMs===null
  dc.send(JSON.stringify({ type: 'keepAlive', seq: 1, rtt: 40 }));
  pump();
  gl.lobby.tick();
  pump();
  check(gl.lobby.state().status === 'playing', 'P-6 (i) 送信後も status=playing (実際=' + gl.lobby.state().status + ')');
  check(gl.lobby.state().pingMs === null, 'P-6 (i) playing 中 keepAlive(rtt=40) でも pingMs=null (実際=' + String(gl.lobby.state().pingMs) + ')');

  // (ii) 結果画面（takeMatch なし、終了 sync 後）：keepAlive(rtt=40) → pingMs===null
  var endedSync = {
    type: 'sync', cycle: 1, frame: 100, playFrame: 50, countFrame: 0,
    phase: 'ended', ended: true, winnerId: null, full: true, players: [], events: []
  };
  dc.send(JSON.stringify(endedSync));
  pump();
  gl.lobby.tick();
  pump();
  check(gl.lobby.state().status === 'playing', 'P-6 (ii) 結果画面 status=playing (実際=' + gl.lobby.state().status + ')');
  check(gl.lobby.state().pingMs === null, 'P-6 (ii) 結果画面 pingMs=null (実際=' + String(gl.lobby.state().pingMs) + ')');

  sess.destroy();
  hostLobby.destroy();
  gl.lobby.destroy();
});

// ============================================================
// GL7-1 通常参加（pendingJoin / ownName / kicked / readyCheckId / room）
// ============================================================
countGroup('GL7-1 通常参加', function () {
  var clk = { v: 250000 };
  var hostIdx = net.instances.length;
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  check(hostLobby.state().status === 'open', 'GL7-1 host open (実際=' + hostLobby.state().status + ')');
  var roomId = hostLobby.state().roomId;
  check(roomId !== null, 'GL7-1 host roomId 非 null');

  var glx = createGuestLobby(roomId, clk, 'g0');
  waitUntilWaiting(hostLobby, glx.lobby, clk, 200);
  stepBoth(hostLobby, [glx.lobby], clk);
  pump();
  var s = glx.lobby.state();
  check(s.status === 'waiting', 'GL7-1 status=waiting (実際=' + s.status + ')');
  check(s.pendingJoin === false, 'GL7-1 pendingJoin=false (実際=' + String(s.pendingJoin) + ')');
  check(s.ownName === 'g0', 'GL7-1 ownName=g0 (実際=' + String(s.ownName) + ')');
  check(s.kicked === false, 'GL7-1 kicked=false (実際=' + String(s.kicked) + ')');
  check(s.readyCheckId === null, 'GL7-1 readyCheckId=null (実際=' + String(s.readyCheckId) + ')');
  check(s.room !== null && s.room.confirmed === false && typeof s.room.you === 'number' && s.room.you >= 0 &&
    Array.isArray(s.room.slots) && Array.isArray(s.room.pending),
    'GL7-1 room 未確定・you>=0・slots/pending 配列 (実際=' + JSON.stringify(s.room) + ')');

  hostLobby.destroy();
  glx.lobby.destroy();
});

// ============================================================
// GL7-2 room 受信（confirm 後 confirmed=true、slots はホスト先頭、コピー保持）
// ============================================================
countGroup('GL7-2 room 受信', function () {
  var clk = { v: 250001 };
  var hostIdx = net.instances.length;
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0.12; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;
  check(roomId !== null, 'GL7-2 host roomId 非 null');

  var glx = createGuestLobby(roomId, clk, 'g0');
  waitUntilWaiting(hostLobby, glx.lobby, clk, 200);
  check(glx.lobby.state().status === 'waiting', 'GL7-2 ゲスト waiting');

  check(hostLobby.confirm() === true, 'GL7-2 confirm 成功');
  stepBoth(hostLobby, [glx.lobby], clk);
  pump();
  var s = glx.lobby.state();
  var room = s.room;
  check(room !== null && room.confirmed === true, 'GL7-2 confirm 後 room.confirmed=true (実際=' + JSON.stringify(room) + ')');
  check(room !== null && typeof room.you === 'number' && room.you >= 0, 'GL7-2 room.you>=0 (実際=' + JSON.stringify(room) + ')');
  check(room !== null && room.slots.length >= 1 && room.slots[0].kind === 'host',
    'GL7-2 slots の先頭はホスト (実際=' + JSON.stringify(room && room.slots) + ')');

  // 書き換えてから host 側で未確定に戻し再送 → 元の値が保たれていればコピー済み
  var name0 = room !== null ? room.slots[0].name : null;
  if (room !== null) { room.slots[0].name = '書き換え禁止'; }
  hostLobby.unconfirm();
  stepBoth(hostLobby, [glx.lobby], clk);
  pump();
  var s2 = glx.lobby.state();
  check(s2.room !== null && s2.room.confirmed === false, 'GL7-2 unconfirm 後 room.confirmed=false (実際=' + JSON.stringify(s2.room) + ')');
  check(s2.room !== null && s2.room.slots[0].name === name0,
    'GL7-2 room はコピー（書き換え値にならない） (実際=' + JSON.stringify(s2.room && s2.room.slots) + ')');

  hostLobby.destroy();
  glx.lobby.destroy();
});

// ============================================================
// GL7-3 room の重複抑止と swapped:true（毎回反映）
// ============================================================
countGroup('GL7-3 room の重複抑止と swapped', function () {
  var clk = { v: 250002 };
  var hostIdx = net.instances.length;
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0.24; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;
  check(roomId !== null, 'GL7-3 host roomId 非 null');

  var glx = createGuestLobby(roomId, clk, 'g0');
  waitUntilWaiting(hostLobby, glx.lobby, clk, 200);
  var before = glx.results.length;

  var hostPeer = net.instances[hostIdx];
  check(hostPeer !== undefined, 'GL7-3 ホスト Peer 特定');
  var dc = hostPeer && hostPeer.incoming[0];
  check(dc !== undefined, 'GL7-3 ホスト→ゲスト接続 取得');

  // 参加時に届いた room と同一内容を再送 → 無視される（onChange 増なし）
  var room0 = glx.lobby.state().room;
  check(room0 !== null, 'GL7-3 room 受信済み');
  if (room0 !== null) {
    dc.send(JSON.stringify({ type: 'room', confirmed: room0.confirmed, you: room0.you, slots: room0.slots, pending: room0.pending }));
    pump();
    glx.lobby.tick();
    pump();
    check(glx.results.length === before, 'GL7-3 同一 room 再送で onChange 呼ばれず (before=' + before + ' after=' + glx.results.length + ')');

    // swapped:true は毎回反映される（連続 2 回）
    dc.send(JSON.stringify({ type: 'room', confirmed: room0.confirmed, you: room0.you, slots: room0.slots, pending: room0.pending, swapped: true }));
    pump();
    glx.lobby.tick();
    pump();
    check(glx.results.length === before + 1, 'GL7-3 swapped:true で onChange +1 (after=' + glx.results.length + ')');
    var s1 = glx.lobby.state();
    check(s1.room !== null && s1.room.swapped === true, 'GL7-3 1 回目 room.swapped=true (実際=' + JSON.stringify(s1.room) + ')');

    dc.send(JSON.stringify({ type: 'room', confirmed: room0.confirmed, you: room0.you, slots: room0.slots, pending: room0.pending, swapped: true }));
    pump();
    glx.lobby.tick();
    pump();
    check(glx.results.length === before + 2, 'GL7-3 swapped:true 連続でも onChange +1 (after=' + glx.results.length + ')');
    var s2 = glx.lobby.state();
    check(s2.room !== null && s2.room.swapped === true, 'GL7-3 2 回目 room.swapped=true (実際=' + JSON.stringify(s2.room) + ')');
  }

  hostLobby.destroy();
  glx.lobby.destroy();
});

// ============================================================
// GL7-4 保留参加 → 参加成立（pendingMode / confirm / unconfirm）
// ============================================================
countGroup('GL7-4 保留参加→参加成立', function () {
  var clk = { v: 250003 };
  var hostIdx = net.instances.length;
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    pendingMode: true,
    now: function () { return clk.v; },
    random: function () { return 0.36; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;
  check(roomId !== null, 'GL7-4 host roomId 非 null');

  var gl0 = createGuestLobby(roomId, clk, 'g0');
  waitUntilWaiting(hostLobby, gl0.lobby, clk, 200);
  check(gl0.lobby.state().status === 'waiting', 'GL7-4 g0 waiting (実際=' + gl0.lobby.state().status + ')');

  check(hostLobby.confirm() === true, 'GL7-4 confirm 成功');

  var gl1 = createGuestLobby(roomId, clk, 'g1');
  var pending = false;
  var i = 0;
  while (i < 200 && !pending) {
    stepBoth(hostLobby, [gl1.lobby], clk);
    pump();
    if (gl1.lobby.state().pendingJoin === true) { pending = true; }
    i = i + 1;
  }
  var s1 = gl1.lobby.state();
  check(pending, 'GL7-4 g1 pendingJoin=true (実際=' + String(s1.pendingJoin) + ')');
  check(s1.room === null || s1.room.you === -1, 'GL7-4 保留中 room.you=-1 (実際=' + JSON.stringify(s1.room) + ')');
  check(s1.ownName === 'g1', 'GL7-4 g1 ownName=g1 (実際=' + String(s1.ownName) + ')');

  hostLobby.unconfirm();
  var established = false;
  i = 0;
  while (i < 200 && !established) {
    stepBoth(hostLobby, [gl1.lobby], clk);
    pump();
    var ss = gl1.lobby.state();
    if (ss.pendingJoin === false && ss.room !== null && typeof ss.room.you === 'number' && ss.room.you >= 0) { established = true; }
    i = i + 1;
  }
  check(established, 'GL7-4 unconfirm 後 pendingJoin=false you>=0 (実際=' + JSON.stringify(gl1.lobby.state().room) + ')');

  hostLobby.destroy();
  gl0.lobby.destroy();
  gl1.lobby.destroy();
});

// ============================================================
// GL7-5 readyCheck 自動返信（ホスト readyState の ready が真、readyCheckId 一致）
// ============================================================
countGroup('GL7-5 readyCheck 自動返信', function () {
  var clk = { v: 250004 };
  var hostIdx = net.instances.length;
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0.48; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;
  check(roomId !== null, 'GL7-5 host roomId 非 null');

  var glx = createGuestLobby(roomId, clk, 'g0');
  waitUntilWaiting(hostLobby, glx.lobby, clk, 200);
  check(hostLobby.confirm() === true, 'GL7-5 confirm 成功');
  stepBoth(hostLobby, [glx.lobby], clk);
  pump();

  var matchId = hostLobby.beginReadyCheck();
  check(matchId !== null && typeof matchId === 'string', 'GL7-5 beginReadyCheck 成功 (実際=' + String(matchId) + ')');
  stepBoth(hostLobby, [glx.lobby], clk);
  pump(); pump();
  var rs = hostLobby.readyState();
  check(rs.ready[0] === true, 'GL7-5 ホスト readyState ready[0]=true (実際=' + JSON.stringify(rs.ready) + ')');
  check(glx.lobby.state().readyCheckId === matchId, 'GL7-5 readyCheckId 一致 (実際=' + String(glx.lobby.state().readyCheckId) + ')');

  hostLobby.cancelReadyCheck();
  hostLobby.destroy();
  glx.lobby.destroy();
});

// ============================================================
// GL7-6 readyCheck 返信しない条件（pendingJoin / taken）
// ============================================================
countGroup('GL7-6 readyCheck 返信しない条件', function () {
  // (a) pendingJoin 中は ready にならない（readyCheckId は記録される）
  (function () {
    var clk = { v: 250005 };
    var hostIdx = net.instances.length;
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 3,
      pendingMode: true,
      now: function () { return clk.v; },
      random: function () { return 0.60; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;
    var gl0 = createGuestLobby(roomId, clk, 'g0');
    waitUntilWaiting(hostLobby, gl0.lobby, clk, 200);
    check(hostLobby.confirm() === true, 'GL7-6a confirm 成功');

    var gl1 = createGuestLobby(roomId, clk, 'g1');
    var pending = false;
    var i = 0;
    while (i < 200 && !pending) {
      stepBoth(hostLobby, [gl1.lobby], clk);
      pump();
      if (gl1.lobby.state().pendingJoin === true) { pending = true; }
      i = i + 1;
    }
    check(pending, 'GL7-6a g1 pendingJoin=true');

    // ホストは保留ゲストに readyCheck を送らないため、直接ロビーメッセージを模擬送信する
    var hostPeer = net.instances[hostIdx];
    var dc = hostPeer && hostPeer.incoming[1];
    check(dc !== undefined, 'GL7-6a g1 接続 取得');
    if (dc !== undefined) {
      dc.send(JSON.stringify({ type: 'readyCheck', matchId: 'rc-pending-test' }));
      pump();
      gl1.lobby.tick();
      pump();
    }
    check(gl1.lobby.state().readyCheckId === 'rc-pending-test',
      'GL7-6a pendingJoin 中 readyCheckId 記録 (実際=' + String(gl1.lobby.state().readyCheckId) + ')');

    hostLobby.destroy();
    gl0.lobby.destroy();
    gl1.lobby.destroy();
  })();

  // (b) taken 中も返信されない（readyCheckId は記録される）
  (function () {
    var clk = { v: 250006 };
    var hostIdx = net.instances.length;
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0.72; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;
    var glx = createGuestLobby(roomId, clk, 'g0');
    waitUntilWaiting(hostLobby, glx.lobby, clk, 200);
    check(hostLobby.confirm() === true, 'GL7-6b confirm 成功');

    LTS.rng.setSource(mulberry32(51));
    var sess = hostLobby.start(makeSettings(2));
    check(sess !== null, 'GL7-6b host start 成功');
    var played = false;
    var i = 0;
    while (i < 200 && !played) {
      stepBoth(hostLobby, [glx.lobby], clk);
      pump();
      if (glx.lobby.state().status === 'playing') { played = true; }
      i = i + 1;
    }
    check(played === true, 'GL7-6b ゲスト status=playing (実際=' + glx.lobby.state().status + ')');
    var handle = glx.lobby.takeMatch(function () { return 0; });
    check(handle !== null, 'GL7-6b takeMatch 非 null（taken=true）');

    var hostPeer = net.instances[hostIdx];
    var dc = hostPeer && hostPeer.incoming[0];
    check(dc !== undefined, 'GL7-6b 接続 取得');
    if (dc !== undefined) {
      dc.send(JSON.stringify({ type: 'readyCheck', matchId: 'rc-taken-test' }));
      pump();
      glx.lobby.tick();
      pump();
    }
    check(glx.lobby.state().readyCheckId === 'rc-taken-test',
      'GL7-6b taken 中 readyCheckId 記録 (実際=' + String(glx.lobby.state().readyCheckId) + ')');

    sess.destroy();
    hostLobby.destroy();
    glx.lobby.destroy();
  })();
});

// ============================================================
// GL7-7 returnToRoom での readyCheck 返信（未返信は返信、readyCheckId は null に戻る）
// ※ 二重返信防止（lastReadyReplied との比較）および返信事実の可視化は、
//   ホスト側が readyCheck 受理中(open かつ readyMatchId 一致)でないと観測できないため、
//   ここでは「返信処理が走り readyCheckId がクリアされること」を契約として検証する。
// ============================================================
countGroup('GL7-7 returnToRoom での readyCheck 返信', function () {
  var clk = { v: 250007 };
  LTS.rng.setSource(mulberry32(71));
  var hostIdx = net.instances.length;
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0.84; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;
  check(roomId !== null, 'GL7-7 host roomId 非 null');

  var glx = createGuestLobby(roomId, clk, 'g0');
  waitUntilWaiting(hostLobby, glx.lobby, clk, 200);
  check(hostLobby.confirm() === true, 'GL7-7 confirm 成功');
  stepBoth(hostLobby, [glx.lobby], clk);
  pump();

  var dc = net.instances[hostIdx].incoming[0];
  check(dc !== undefined, 'GL7-7 ホスト→ゲスト接続 取得');

  var sessions = [];
  function startMatchAndTake() {
    var sess = hostLobby.start(makeSettings(2));
    check(sess !== null, 'GL7-7 host start 成功');
    sessions.push(sess);
    var played = false;
    var i = 0;
    while (i < 200 && !played) {
      stepBoth(hostLobby, [glx.lobby], clk);
      pump();
      if (glx.lobby.state().status === 'playing') { played = true; }
      i = i + 1;
    }
    check(played === true, 'GL7-7 ゲスト status=playing (実際=' + glx.lobby.state().status + ')');
    var handle = glx.lobby.takeMatch(function () { return 0; });
    check(handle !== null, 'GL7-7 takeMatch 非 null');
  }

  // サイクル1: 返信済みの readyCheck は returnToRoom で二重返信しない（readyCheckId も null に戻る）
  var m1 = hostLobby.beginReadyCheck();
  check(m1 !== null && typeof m1 === 'string', 'GL7-7 cycle1 beginReadyCheck 成功');
  stepBoth(hostLobby, [glx.lobby], clk);
  pump(); pump();
  check(hostLobby.readyState().ready[0] === true, 'GL7-7 cycle1 自動返信で ready[0]=true');
  check(glx.lobby.state().readyCheckId === m1, 'GL7-7 cycle1 readyCheckId=m1');

  startMatchAndTake();
  // 試合中に同一 id の readyCheck を直接送信：記録のみ、返信しない
  dc.send(JSON.stringify({ type: 'readyCheck', matchId: m1 }));
  pump();
  glx.lobby.tick();
  pump();
  check(glx.lobby.state().readyCheckId === m1, 'GL7-7 cycle1 試合中 readyCheckId=m1 記録（自動返信は行わない）');

  hostLobby.returnToRoom();
  check(glx.lobby.returnToRoom() === true, 'GL7-7 cycle1 returnToRoom 成功');
  check(glx.lobby.state().status === 'waiting', 'GL7-7 cycle1 復帰後 status=waiting');
  check(glx.lobby.state().readyCheckId === null, 'GL7-7 cycle1 readyCheckId=null に戻る');

  // サイクル2: 未返信の readyCheck は returnToRoom で返信処理を行う（readyCheckId は null に戻る）
  // ※ taken 状態ではホストから readyCheck は送信されないため、直接届いたものを returnToRoom で処理する。
  //   guest.notifyReady の送信そのものは returnToRoom 内で実行される（host の readyMatchId は
  //   returnToRoom でクリア済みのため、ここでは受理・反映までは観測しない）。
  var m2 = 'rc-unreplied-test';
  startMatchAndTake();
  dc.send(JSON.stringify({ type: 'readyCheck', matchId: m2 }));
  pump();
  glx.lobby.tick();
  pump();
  check(glx.lobby.state().readyCheckId === m2, 'GL7-7 cycle2 試合中 readyCheckId=m2 記録');

  hostLobby.returnToRoom();
  check(glx.lobby.returnToRoom() === true, 'GL7-7 cycle2 returnToRoom 成功');
  check(glx.lobby.state().status === 'waiting', 'GL7-7 cycle2 復帰後 status=waiting');
  check(glx.lobby.state().readyCheckId === null, 'GL7-7 cycle2 readyCheckId=null に戻る');

  var h = 0;
  while (h < sessions.length) { sessions[h].destroy(); h = h + 1; }
  hostLobby.destroy();
  glx.lobby.destroy();
});

// ============================================================
// GL7-8 roomKick（kicked=true、error は上書きしない、約1秒後に failed、kicked は維持）
// ============================================================
countGroup('GL7-8 roomKick', function () {
  var clk = { v: 250008 };
  var hostIdx = net.instances.length;
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0.96; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;
  check(roomId !== null, 'GL7-8 host roomId 非 null');

  var glx = createGuestLobby(roomId, clk, 'g0');
  waitUntilWaiting(hostLobby, glx.lobby, clk, 200);
  stepBoth(hostLobby, [glx.lobby], clk);
  pump();
  var s0 = glx.lobby.state();
  check(s0.kicked === false && s0.error === null, 'GL7-8 キック直前 kicked=false error=null');

  var peerId = hostLobby.state().guests[0].peerId;
  check(peerId !== undefined, 'GL7-8 ゲスト peerId 特定');
  check(hostLobby.kickGuest(peerId) === true, 'GL7-8 kickGuest 成功');
  stepBoth(hostLobby, [glx.lobby], clk);
  pump();
  var s1 = glx.lobby.state();
  check(s1.kicked === true, 'GL7-8 kickGuest 後 kicked=true (実際=' + String(s1.kicked) + ')');
  check(s1.error === null, 'GL7-8 エラーは上書きされず null (実際=' + String(s1.error) + ')');

  // 約1秒（JOIN_REJECT_LINGER_MS=1000）後にホストが接続を閉じ、ゲストは failed
  var failed = false;
  var i = 0;
  while (i < 200 && !failed) {
    stepBoth(hostLobby, [glx.lobby], clk);
    var ss = glx.lobby.state();
    if (ss.status === 'failed') { failed = true; }
    i = i + 1;
  }
  check(failed, 'GL7-8 約1秒後 status=failed (実際=' + glx.lobby.state().status + ' i=' + i + ')');
  var sf = glx.lobby.state();
  check(sf.kicked === true, 'GL7-8 failed あとも kicked=true (実際=' + String(sf.kicked) + ')');
  check(sf.error !== null, 'GL7-8 failed 後 error は従来値 (実際=' + String(sf.error) + ')');

  hostLobby.destroy();
  glx.lobby.destroy();
});

// ============================================================
// GL7-9 setOwn 許可条件（waiting のみ true、ホストに roomSet が届く/届かない）
// ============================================================
countGroup('GL7-9 setOwn 許可条件', function () {
  var clk = { v: 250009 };
  var hostIdx = net.instances.length;
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 3,
    pendingMode: true,
    now: function () { return clk.v; },
    random: function () { return 0.08; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;

  var gl0 = createGuestLobby(roomId, clk, 'g0');
  waitUntilWaiting(hostLobby, gl0.lobby, clk, 200);
  check(gl0.lobby.state().status === 'waiting', 'GL7-9 g0 waiting');

  // waiting で許可 → ホストに roomSet が届く
  check(gl0.lobby.setOwn({ control: 'wasd', colorIdx: 2 }) === true, 'GL7-9 waiting setOwn=true');
  stepBoth(hostLobby, [gl0.lobby], clk);
  pump();
  check(hostLobby.roomState().slots.length >= 2 &&
    hostLobby.roomState().slots[1].colorIdx === 2 && hostLobby.roomState().slots[1].control === 'wasd',
    'GL7-9 ホスト roomState に反映 (実際=' + JSON.stringify(hostLobby.roomState().slots) + ')');

  LTS.rng.setSource(mulberry32(81));
  // 試合中（taken）は拒否 → ホストには届かない
  var sess = hostLobby.start(makeSettings(2));
  check(sess !== null, 'GL7-9 host start 成功');
  var played = false;
  var i = 0;
  while (i < 200 && !played) {
    stepBoth(hostLobby, [gl0.lobby], clk);
    pump();
    if (gl0.lobby.state().status === 'playing') { played = true; }
    i = i + 1;
  }
  check(played === true, 'GL7-9 ゲスト status=playing');
  var handle = gl0.lobby.takeMatch(function () { return 0; });
  check(handle !== null, 'GL7-9 takeMatch 非 null');
  check(gl0.lobby.setOwn({ colorIdx: 9 }) === false, 'GL7-9 taken 中 setOwn=false');
  check(hostLobby.roomState().slots.length >= 2 && hostLobby.roomState().slots[1].colorIdx === 2,
    'GL7-9 taken 中の setOwn はホストに届かない (実際=' + JSON.stringify(hostLobby.roomState().slots) + ')');

  hostLobby.returnToRoom();
  check(gl0.lobby.returnToRoom() === true, 'GL7-9 returnToRoom 成功');
  check(gl0.lobby.state().status === 'waiting', 'GL7-9 復帰後 status=waiting');

  // キック後は拒否
  var kickPeer = hostLobby.state().guests[0].peerId;
  check(kickPeer !== undefined, 'GL7-9 ゲスト peerId 特定');
  check(hostLobby.kickGuest(kickPeer) === true, 'GL7-9 kickGuest 成功');
  stepBoth(hostLobby, [gl0.lobby], clk);
  pump();
  check(gl0.lobby.state().kicked === true, 'GL7-9 kick 後 kicked=true');
  check(gl0.lobby.state().error === null, 'GL7-9 kick 直後 error=null');
  check(gl0.lobby.setOwn({ colorIdx: 3 }) === false, 'GL7-9 kicked 中 setOwn=false');
  check(gl0.lobby.state().error === null, 'GL7-9 setOwn 失敗後も error=null');

  // destroyed は拒否
  gl0.lobby.destroy();
  check(gl0.lobby.setOwn({ colorIdx: 3 }) === false, 'GL7-9 destroyed setOwn=false');

  // failed は拒否
  var glf = createGuestLobby('LTS-AAAC', clk, 'gf'); // 存在しない部屋
  var j = 0;
  while (j < 100 && glf.lobby.state().status !== 'failed') {
    pump();
    glf.lobby.tick();
    pump();
    clk.v = clk.v + 33;
    j = j + 1;
  }
  check(glf.lobby.state().status === 'failed', 'GL7-9 failed lobby 作成 (実際=' + glf.lobby.state().status + ')');
  check(glf.lobby.setOwn({ colorIdx: 3 }) === false, 'GL7-9 failed setOwn=false');

  sess.destroy();
  hostLobby.destroy();
  glf.lobby.destroy();
});

// ============================================================
// GL7-10 setOwn 形式検査（control / colorIdx の妥当性）
// ============================================================
countGroup('GL7-10 setOwn 形式検査', function () {
  var clk = { v: 250010 };
  var hostIdx = net.instances.length;
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0.20; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;

  var gl0 = createGuestLobby(roomId, clk, 'g0');
  waitUntilWaiting(hostLobby, gl0.lobby, clk, 200);

  var hostSlotsBefore = JSON.stringify(hostLobby.roomState().slots);

  // 不正な値はすべて false（ホストにも届かない）
  check(gl0.lobby.setOwn({ control: 'xxx' }) === false, 'GL7-10 control=xxx false');
  check(gl0.lobby.setOwn({ colorIdx: -1 }) === false, 'GL7-10 colorIdx=-1 false');
  check(gl0.lobby.setOwn({ colorIdx: C.ROOM_COLOR_COUNT }) === false, 'GL7-10 colorIdx=ROOM_COLOR_COUNT false');
  check(gl0.lobby.setOwn({ colorIdx: 1.5 }) === false, 'GL7-10 colorIdx=1.5 false');
  check(gl0.lobby.setOwn({ colorIdx: '1' }) === false, 'GL7-10 colorIdx="1" false');
  check(gl0.lobby.setOwn({}) === false, 'GL7-10 空オブジェクト false');
  check(gl0.lobby.setOwn({ control: 'wasd', colorIdx: 99 }) === false, 'GL7-10 colorIdx 範囲外 false');
  check(JSON.stringify(hostLobby.roomState().slots) === hostSlotsBefore,
    'GL7-10 不正 setOwn 後ホストスロット不変 (実際=' + JSON.stringify(hostLobby.roomState().slots) + ')');

  // 正しい値は true
  check(gl0.lobby.setOwn({ control: 'cpu' }) === true, 'GL7-10 control=cpu true');
  check(gl0.lobby.setOwn({ control: 'arrows' }) === true, 'GL7-10 control=arrows true');
  check(gl0.lobby.setOwn({ control: C.CONTROLS[3].id }) === true,
    'GL7-10 control=' + C.CONTROLS[3].id + ' true');
  check(gl0.lobby.setOwn({ colorIdx: 0 }) === true, 'GL7-10 colorIdx=0 true');
  check(gl0.lobby.setOwn({ colorIdx: C.ROOM_COLOR_COUNT - 1 }) === true,
    'GL7-10 colorIdx=' + String(C.ROOM_COLOR_COUNT - 1) + ' true');

  hostLobby.destroy();
  gl0.lobby.destroy();
});

// ============================================================
// GL7-11 setOwn の反映（setOwn 直後はローカル未変更、次の room で反映）
// ============================================================
countGroup('GL7-11 setOwn の反映', function () {
  var clk = { v: 250011 };
  var hostIdx = net.instances.length;
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0.32; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;

  var gl0 = createGuestLobby(roomId, clk, 'g0');
  waitUntilWaiting(hostLobby, gl0.lobby, clk, 200);
  var room0 = gl0.lobby.state().room;
  check(room0 !== null && room0.slots.length >= 2, 'GL7-11 room 受信済み');
  var guestIdx = typeof room0.you === 'number' ? room0.you : -1;
  var c0 = guestIdx >= 0 ? room0.slots[guestIdx].colorIdx : null;
  check(typeof c0 === 'number', 'GL7-11 自分スロット特定 colorIdx=' + String(c0));

  check(gl0.lobby.setOwn({ colorIdx: 5 }) === true, 'GL7-11 setOwn({colorIdx:5})=true');

  // ローカルはまだ書き換わらない（ホストからの room を待つ）
  var sLocal = gl0.lobby.state();
  check(sLocal.room !== null && sLocal.room.slots[guestIdx].colorIdx === c0,
    'GL7-11 setOwn 直後のローカル room は未変更 (c0=' + String(c0) + ' 実際=' + String(sLocal.room && sLocal.room.slots[guestIdx]) + ')');

  // ホストに反映され、次の room で自分スロットが 5 になる
  stepBoth(hostLobby, [gl0.lobby], clk);
  pump();
  check(hostLobby.roomState().slots.length >= 2 &&
    hostLobby.roomState().slots[guestIdx].colorIdx === 5,
    'GL7-11 ホスト roomState に反映 (実際=' + JSON.stringify(hostLobby.roomState().slots) + ')');
  var sAfter = gl0.lobby.state();
  check(sAfter.room !== null && sAfter.room.slots[guestIdx].colorIdx === 5,
    'GL7-11 次の room で反映 (実際=' + JSON.stringify(sAfter.room && sAfter.room.slots) + ')');

  hostLobby.destroy();
  gl0.lobby.destroy();
});

// ============================================================
// GL7-12 reject 'duplicate'（重複名：error='duplicate'、status='failed'、pendingJoin=false）
// ============================================================
countGroup('GL7-12 reject duplicate', function () {
  var clk = { v: 250012 };
  var hostIdx = net.instances.length;
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    pendingMode: true,
    now: function () { return clk.v; },
    random: function () { return 0.44; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;
  check(roomId !== null, 'GL7-12 host roomId 非 null');

  var gl0 = createGuestLobby(roomId, clk, 'g0');
  waitUntilWaiting(hostLobby, gl0.lobby, clk, 200);
  check(gl0.lobby.state().status === 'waiting', 'GL7-12 g0 waiting');

  var gl1 = createGuestLobby(roomId, clk, 'g0'); // 重複名
  var failed = false;
  var i = 0;
  while (i < 200 && !failed) {
    stepBoth(hostLobby, [gl1.lobby], clk);
    pump();
    if (gl1.lobby.state().status === 'failed') { failed = true; }
    i = i + 1;
  }
  check(failed, 'GL7-12 重複名 参加失敗 (status=' + gl1.lobby.state().status + ' i=' + i + ')');
  var s = gl1.lobby.state();
  check(s.status === 'failed', 'GL7-12 status=failed');
  check(s.error === 'duplicate', 'GL7-12 error=duplicate (実際=' + String(s.error) + ')');
  check(s.pendingJoin === false, 'GL7-12 pendingJoin=false');
  check(hostLobby.state().guests.length === 1, 'GL7-12 ホスト guests=1（g1 は受理されない）');

  hostLobby.destroy();
  gl0.lobby.destroy();
  gl1.lobby.destroy();
});

// ============================================================
// GL7-13 returnToRoom：kicked / room 維持、readyCheckId は null、失敗時不変
// ============================================================
countGroup('GL7-13 returnToRoom 失敗時不変', function () {
  var clk = { v: 250013 };
  var hostIdx = net.instances.length;
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0.56; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;

  var glx = createGuestLobby(roomId, clk, 'g0');
  waitUntilWaiting(hostLobby, glx.lobby, clk, 200);
  stepBoth(hostLobby, [glx.lobby], clk);
  pump();

  check(glx.lobby.state().room !== null, 'GL7-13 room 受信済み');
  check(glx.lobby.state().readyCheckId === null, 'GL7-13 直後 readyCheckId=null');

  // taken=false なので returnToRoom は失敗し何も変えない
  check(glx.lobby.returnToRoom() === false, 'GL7-13 taken=false で returnToRoom=false');
  var s1 = glx.lobby.state();
  check(s1.room !== null, 'GL7-13 returnToRoom 失敗後も room 維持');
  check(s1.readyCheckId === null, 'GL7-13 returnToRoom 失敗後も readyCheckId=null');

  // キック → kicked=true、room 維持、readyCheckId は null、error は null のまま
  var peerId = hostLobby.state().guests[0].peerId;
  check(peerId !== undefined, 'GL7-13 ゲスト peerId 特定');
  check(hostLobby.kickGuest(peerId) === true, 'GL7-13 kickGuest 成功');
  stepBoth(hostLobby, [glx.lobby], clk);
  pump();
  var s2 = glx.lobby.state();
  check(s2.kicked === true, 'GL7-13 kicked=true (実際=' + String(s2.kicked) + ')');
  check(s2.error === null, 'GL7-13 kick 直後 error=null (実際=' + String(s2.error) + ')');
  check(s2.room !== null, 'GL7-13 kick 後も room 維持');
  check(s2.readyCheckId === null, 'GL7-13 kick 後も readyCheckId=null');

  // 失敗（taken=false）でも何も変わらない
  check(glx.lobby.returnToRoom() === false, 'GL7-13 kick 後 returnToRoom=false');
  var s3 = glx.lobby.state();
  check(s3.kicked === true, 'GL7-13 returnToRoom 失敗後も kicked=true');
  check(s3.room !== null, 'GL7-13 returnToRoom 失敗後も room 維持');
  check(s3.readyCheckId === null, 'GL7-13 returnToRoom 失敗後も readyCheckId=null');

  hostLobby.destroy();
  glx.lobby.destroy();
});

// ============================================================
// GL7-14 非回帰（takeMatch / hasNewMatch / yourIds / makeReadInput）
// ============================================================
countGroup('GL7-14 非回帰', function () {
  var clk = { v: 250014 };
  var hostIdx = net.instances.length;
  var hostLobby = LTS.netlobby.createHostLobby({
    maxGuests: 2,
    now: function () { return clk.v; },
    random: function () { return 0.68; },
    Peer: FakePeer,
    onChange: function () {}
  });
  pump(); pump();
  var roomId = hostLobby.state().roomId;

  var glx = createGuestLobby(roomId, clk, 'g0');
  waitUntilWaiting(hostLobby, glx.lobby, clk, 200);

  check(glx.lobby.takeMatch(function () { return 0; }) === null, 'GL7-14 waiting では takeMatch null');
  check(glx.lobby.hasNewMatch() === false, 'GL7-14 hasNewMatch=false');
  check(JSON.stringify(glx.lobby.yourIds()) === '[]', 'GL7-14 yourIds=[]');
  check(typeof glx.lobby.makeReadInput('arrows') === 'function', 'GL7-14 makeReadInput は関数');

  LTS.rng.setSource(mulberry32(91));
  var sess = hostLobby.start(makeSettings(2));
  check(sess !== null, 'GL7-14 host start 成功');
  var played = false;
  var i = 0;
  while (i < 200 && !played) {
    stepBoth(hostLobby, [glx.lobby], clk);
    pump();
    if (glx.lobby.state().status === 'playing') { played = true; }
    i = i + 1;
  }
  check(played === true, 'GL7-14 ゲスト status=playing (実際=' + glx.lobby.state().status + ')');
  var handle = glx.lobby.takeMatch(function () { return 0; });
  check(handle !== null, 'GL7-14 takeMatch 非 null');
  check(handle !== null && handle.kind === 'guest', 'GL7-14 handle.kind=guest (実際=' + String(handle === null ? null : handle.kind) + ')');
  check(JSON.stringify(glx.lobby.yourIds()) === '[1]', 'GL7-14 yourIds=[1] (実際=' + JSON.stringify(glx.lobby.yourIds()) + ')');

  sess.destroy();
  hostLobby.destroy();
  glx.lobby.destroy();
});

// ============================================================
// GL7-15 ゲストが送った ready の直接観測（段階6-7b-fix）
// ホスト側 DataConnection の data リスナで、ゲストが実際に送った {type:'ready', matchId} を matchId ごと数える。
// ラップ・リスナは waiting 到達後にホスト側の該当 dc に足す。既存の GL7-5〜GL7-7 は書き換えない。
// ============================================================
countGroup('GL7-15 ゲストが送った ready の直接観測', function () {

  // ホスト側の guestIndex 番目の接続に data リスナを足し、ゲストが実際に送った ready を記録する。
  // リスナは送信事実だけを観測し、ホスト側の通常処理（onReady 等）には干渉しない。
  // FakeDC に removeListener は無いため、テストごとに新しい host/dc を使うことで汚染を防ぐ。
  function observeReady(hostIdx, guestIndex) {
    var readySent = [];
    var hdc = net.instances[hostIdx] && net.instances[hostIdx].incoming[guestIndex];
    if (hdc !== undefined) {
      hdc.on('data', function (data) {
        try {
          var m = JSON.parse(data);
          if (m !== null && typeof m === 'object' && m.type === 'ready') {
            readySent.push(m.matchId);
          }
        } catch (e) {}
      });
    }
    return { list: readySent };
  }

  // ----- GL7-15a 通常: waiting のゲストに beginReadyCheck → ready がその matchId で 1 件だけ送られる -----
  (function () {
    var clk = { v: 250015 };
    var hostIdx = net.instances.length;
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0.5; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;
    check(roomId !== null, 'GL7-15a host roomId 非 null');
    var gl = createGuestLobby(roomId, clk, 'g0');
    waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
    check(hostLobby.confirm() === true, 'GL7-15a confirm 成功');
    stepBoth(hostLobby, [gl.lobby], clk);
    pump();

    var obs = observeReady(hostIdx, 0);
    var matchId = hostLobby.beginReadyCheck();
    check(matchId !== null && typeof matchId === 'string', 'GL7-15a beginReadyCheck 成功');
    stepBoth(hostLobby, [gl.lobby], clk);
    pump(); pump();
    check(obs.list.length === 1 && obs.list[0] === matchId,
      'GL7-15a ready 1件 (実際=' + JSON.stringify(obs.list) + ' 期待=[' + matchId + '])');

    hostLobby.cancelReadyCheck();
    hostLobby.destroy();
    gl.lobby.destroy();
  })();

  // ----- GL7-15b 保留中(f を落とす): pendingJoin=true のゲストに readyCheck が届いても ready は 0 件 -----
  (function () {
    var clk = { v: 250016 };
    var hostIdx = net.instances.length;
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 3,
      pendingMode: true,
      now: function () { return clk.v; },
      random: function () { return 0.60; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;
    var gl0 = createGuestLobby(roomId, clk, 'g0');
    waitUntilWaiting(hostLobby, gl0.lobby, clk, 200);
    check(hostLobby.confirm() === true, 'GL7-15b confirm 成功');

    var gl1 = createGuestLobby(roomId, clk, 'g1');
    var pending = false;
    var i = 0;
    while (i < 200 && !pending) {
      stepBoth(hostLobby, [gl1.lobby], clk);
      pump();
      if (gl1.lobby.state().pendingJoin === true) { pending = true; }
      i = i + 1;
    }
    check(pending, 'GL7-15b g1 pendingJoin=true');

    var obs = observeReady(hostIdx, 1);
    var hostPeer = net.instances[hostIdx];
    var dc = hostPeer && hostPeer.incoming[1];
    if (dc !== undefined) {
      dc.send(JSON.stringify({ type: 'readyCheck', matchId: 'rc-pending-15' }));
      pump();
      gl1.lobby.tick();
      pump();
    }
    check(obs.list.length === 0, 'GL7-15b pending 中 ready 0件 (実際=' + obs.list.length + ')');
    check(gl1.lobby.state().readyCheckId === 'rc-pending-15',
      'GL7-15b pendingJoin 中 readyCheckId 記録 (実際=' + String(gl1.lobby.state().readyCheckId) + ')');

    hostLobby.destroy();
    gl0.lobby.destroy();
    gl1.lobby.destroy();
  })();

  // ----- GL7-15c 試合中(e を落とす): takeMatch 後(taken=true) に readyCheck が届いてもその時点で ready は 0 件 -----
  (function () {
    var clk = { v: 250017 };
    var hostIdx = net.instances.length;
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0.72; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;
    var gl = createGuestLobby(roomId, clk, 'g0');
    waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
    check(hostLobby.confirm() === true, 'GL7-15c confirm 成功');

    LTS.rng.setSource(mulberry32(51));
    var sess = hostLobby.start(makeSettings(2));
    check(sess !== null, 'GL7-15c host start 成功');
    var played = false;
    var i = 0;
    while (i < 200 && !played) {
      stepBoth(hostLobby, [gl.lobby], clk);
      pump();
      sess.tick();
      pump();
      if (gl.lobby.state().status === 'playing') { played = true; }
      i = i + 1;
    }
    check(played === true, 'GL7-15c ゲスト status=playing (実際=' + gl.lobby.state().status + ')');
    var handle = gl.lobby.takeMatch(function () { return 0; });
    check(handle !== null, 'GL7-15c takeMatch 非 null（taken=true）');

    var obs = observeReady(hostIdx, 0);
    var dc = net.instances[hostIdx] && net.instances[hostIdx].incoming[0];
    if (dc !== undefined) {
      dc.send(JSON.stringify({ type: 'readyCheck', matchId: 'rc-taken-15' }));
      pump();
      gl.lobby.tick();
      pump();
    }
    check(obs.list.length === 0, 'GL7-15c taken 中 ready 0件 (実際=' + obs.list.length + ')');
    check(gl.lobby.state().readyCheckId === 'rc-taken-15',
      'GL7-15c taken 中 readyCheckId 記録 (実際=' + String(gl.lobby.state().readyCheckId) + ')');

    sess.destroy();
    hostLobby.destroy();
    gl.lobby.destroy();
  })();

  // ----- GL7-15d returnToRoom での返信(h を落とす): taken 中に届いた readyCheck(m2) を returnToRoom 成功後に m2 で 1 件送信 -----
  (function () {
    var clk = { v: 250018 };
    var hostIdx = net.instances.length;
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0.84; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;
    var gl = createGuestLobby(roomId, clk, 'g0');
    waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
    check(hostLobby.confirm() === true, 'GL7-15d confirm 成功');

    LTS.rng.setSource(mulberry32(71));
    var sess = hostLobby.start(makeSettings(2));
    check(sess !== null, 'GL7-15d host start 成功');
    var played = false;
    var i = 0;
    while (i < 200 && !played) {
      stepBoth(hostLobby, [gl.lobby], clk);
      pump();
      sess.tick();
      pump();
      if (gl.lobby.state().status === 'playing') { played = true; }
      i = i + 1;
    }
    check(played === true, 'GL7-15d ゲスト status=playing (実際=' + gl.lobby.state().status + ')');
    var handle = gl.lobby.takeMatch(function () { return 0; });
    check(handle !== null, 'GL7-15d takeMatch 非 null');

    var obs = observeReady(hostIdx, 0);
    var dc = net.instances[hostIdx] && net.instances[hostIdx].incoming[0];
    var m2 = 'rc-return-15';
    if (dc !== undefined) {
      dc.send(JSON.stringify({ type: 'readyCheck', matchId: m2 }));
      pump();
      gl.lobby.tick();
      pump();
    }
    check(gl.lobby.state().readyCheckId === m2, 'GL7-15d 試合中 readyCheckId=m2 記録');

    hostLobby.returnToRoom();
    check(gl.lobby.returnToRoom() === true, 'GL7-15d returnToRoom 成功');
    pump();
    check(gl.lobby.state().status === 'waiting', 'GL7-15d 復帰後 status=waiting');
    check(gl.lobby.state().readyCheckId === null, 'GL7-15d readyCheckId=null に戻る');
    check(obs.list.length === 1 && obs.list[0] === m2,
      'GL7-15d returnToRoom 後 ready=m2 1件 (実際=' + JSON.stringify(obs.list) + ')');

    sess.destroy();
    hostLobby.destroy();
    gl.lobby.destroy();
  })();

  // ----- GL7-15e 二重返信なし(i を落とす): m1 自動返信済みのあと試合開始→takeMatch→returnToRoom でも m1 は増えない -----
  (function () {
    var clk = { v: 250019 };
    var hostIdx = net.instances.length;
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0.85; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;
    var gl = createGuestLobby(roomId, clk, 'g0');
    waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
    check(hostLobby.confirm() === true, 'GL7-15e confirm 成功');
    stepBoth(hostLobby, [gl.lobby], clk);
    pump();

    var obs = observeReady(hostIdx, 0);
    var m1 = hostLobby.beginReadyCheck();
    check(m1 !== null && typeof m1 === 'string', 'GL7-15e beginReadyCheck 成功');
    stepBoth(hostLobby, [gl.lobby], clk);
    pump(); pump();
    check(obs.list.length === 1 && obs.list[0] === m1,
      'GL7-15e m1 自動返信 1件 (実際=' + JSON.stringify(obs.list) + ')');

    LTS.rng.setSource(mulberry32(71));
    var sess = hostLobby.start(makeSettings(2));
    check(sess !== null, 'GL7-15e host start 成功');
    var played = false;
    var i = 0;
    while (i < 200 && !played) {
      stepBoth(hostLobby, [gl.lobby], clk);
      pump();
      sess.tick();
      pump();
      if (gl.lobby.state().status === 'playing') { played = true; }
      i = i + 1;
    }
    var handle = gl.lobby.takeMatch(function () { return 0; });
    check(handle !== null, 'GL7-15e takeMatch 非 null');

    hostLobby.returnToRoom();
    check(gl.lobby.returnToRoom() === true, 'GL7-15e returnToRoom 成功');
    pump();
    check(gl.lobby.state().status === 'waiting', 'GL7-15e 復帰後 status=waiting');
    check(gl.lobby.state().readyCheckId === null, 'GL7-15e readyCheckId=null に戻る');
    check(obs.list.length === 1,
      'GL7-15e 二重返信なし ready 合計1件 (実際=' + obs.list.length + ')');

    sess.destroy();
    hostLobby.destroy();
    gl.lobby.destroy();
  })();

  // ----- GL7-15f emit 1回(A-1 を守る): readyCheck 未返信で returnToRoom すると onChange +1 回、readyCheckId=null を emit 時点で反映 -----
  (function () {
    var clk = { v: 250020 };
    var hostIdx = net.instances.length;
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0.90; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;
    var glStates = [];
    var gl = LTS.netlobby.createGuestLobby({
      roomCode: roomId,
      name: 'g0',
      Peer: FakePeer,
      now: function () { return clk.v; },
      onChange: function (s) {
        glStates.push({ status: s.status, readyCheckId: s.readyCheckId });
      },
      onEvent: function () {}
    });
    waitUntilWaiting(hostLobby, gl, clk, 200);
    check(hostLobby.confirm() === true, 'GL7-15f confirm 成功');

    LTS.rng.setSource(mulberry32(11));
    var sess = hostLobby.start(makeSettings(2));
    check(sess !== null, 'GL7-15f host start 成功');
    var played = false;
    var i = 0;
    while (i < 200 && !played) {
      stepBoth(hostLobby, [gl], clk);
      pump();
      sess.tick();
      pump();
      if (gl.state().status === 'playing') { played = true; }
      i = i + 1;
    }
    var handle = gl.takeMatch(function () { return 0; });
    check(handle !== null, 'GL7-15f takeMatch 非 null');

    var dc = net.instances[hostIdx] && net.instances[hostIdx].incoming[0];
    var m2 = 'rc-emit-15';
    if (dc !== undefined) {
      dc.send(JSON.stringify({ type: 'readyCheck', matchId: m2 }));
      pump();
      gl.tick();
      pump();
    }
    check(gl.state().readyCheckId === m2, 'GL7-15f 試合中 readyCheckId=m2 (実際=' + String(gl.state().readyCheckId) + ')');

    var before = glStates.length;
    hostLobby.returnToRoom();
    var ok = gl.returnToRoom();
    check(ok === true, 'GL7-15f returnToRoom 成功');
    pump();
    check(glStates.length === before + 1,
      'GL7-15f onChange +1 回だけ (before=' + before + ' after=' + glStates.length + ')');
    var last = glStates[glStates.length - 1];
    check(last !== undefined && last.status === 'waiting' && last.readyCheckId === null,
      'GL7-15f emit 時点で state={status:waiting,readyCheckId:null} (実際=' + JSON.stringify(last) + ')');

    sess.destroy();
    hostLobby.destroy();
    gl.destroy();
  })();

  // ----- GL7-15g setOwn 拒否(k を落とす): status='playing'(takeMatch 前) で setOwn は false、roomSet 未送信 -----
  (function () {
    var clk = { v: 250021 };
    var hostIdx = net.instances.length;
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0.95; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;
    var gl = createGuestLobby(roomId, clk, 'g0');
    waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
    check(hostLobby.confirm() === true, 'GL7-15g confirm 成功');

    LTS.rng.setSource(mulberry32(21));
    var sess = hostLobby.start(makeSettings(2));
    check(sess !== null, 'GL7-15g host start 成功');
    var played = false;
    var i = 0;
    while (i < 200 && !played) {
      stepBoth(hostLobby, [gl.lobby], clk);
      pump();
      sess.tick();
      pump();
      if (gl.lobby.state().status === 'playing') { played = true; }
      i = i + 1;
    }
    check(played === true, 'GL7-15g ゲスト status=playing (実際=' + gl.lobby.state().status + ')');
    check(gl.lobby.state().status === 'playing', 'GL7-15g status=playing');

    var roomSetReceived = [];
    var hdc = net.instances[hostIdx] && net.instances[hostIdx].incoming[0];
    if (hdc !== undefined) {
      hdc.on('data', function (data) {
        try {
          var m = JSON.parse(data);
          if (m !== null && typeof m === 'object' && m.type === 'roomSet') {
            roomSetReceived.push(m);
          }
        } catch (e) {}
      });
    }
    // taken=false、pendingJoin=false、kicked=false の status='playing' では setOwn は拒否される
    var ret = gl.lobby.setOwn({ control: 'arrows' });
    check(ret === false, 'GL7-15g playing setOwn=false (実際=' + String(ret) + ')');
    check(roomSetReceived.length === 0, 'GL7-15g playing roomSet 未送信 (実際=' + roomSetReceived.length + ')');

    sess.destroy();
    hostLobby.destroy();
    gl.lobby.destroy();
  })();

  // ----- GL7-15h setFailed リセット(o を落とす): pendingJoin=true で host 破壊 → failed、pendingJoin/readyCheckId リセット -----
  (function () {
    var clk = { v: 250023 };
    var hostIdx = net.instances.length;
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 3,
      pendingMode: true,
      now: function () { return clk.v; },
      random: function () { return 0.65; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;
    var gl0 = createGuestLobby(roomId, clk, 'g0');
    waitUntilWaiting(hostLobby, gl0.lobby, clk, 200);
    check(hostLobby.confirm() === true, 'GL7-15h confirm 成功');

    var gl1 = createGuestLobby(roomId, clk, 'g1');
    var pending = false;
    var i = 0;
    while (i < 200 && !pending) {
      stepBoth(hostLobby, [gl1.lobby], clk);
      pump();
      if (gl1.lobby.state().pendingJoin === true) { pending = true; }
      i = i + 1;
    }
    check(pending, 'GL7-15h g1 pendingJoin=true');

    var dc = net.instances[hostIdx] && net.instances[hostIdx].incoming[1];
    if (dc !== undefined) {
      dc.send(JSON.stringify({ type: 'readyCheck', matchId: 'rc-fail-15' }));
      pump();
      gl1.lobby.tick();
      pump();
    }
    check(gl1.lobby.state().pendingJoin === true, 'GL7-15h 失敗前 pendingJoin=true');
    check(gl1.lobby.state().readyCheckId === 'rc-fail-15',
      'GL7-15h 失敗前 readyCheckId 記録 (実際=' + String(gl1.lobby.state().readyCheckId) + ')');

    hostLobby.destroy();
    pump();
    var failed = false;
    i = 0;
    while (i < 200 && !failed) {
      pump();
      gl1.lobby.tick();
      pump();
      if (gl1.lobby.state().status === 'failed') { failed = true; }
      clk.v = clk.v + 33;
      i = i + 1;
    }
    check(failed, 'GL7-15h host 破壊後 failed (status=' + gl1.lobby.state().status + ')');
    var s = gl1.lobby.state();
    check(s.status === 'failed', 'GL7-15h status=failed');
    check(s.pendingJoin === false, 'GL7-15h pendingJoin=false にリセット');
    check(s.readyCheckId === null, 'GL7-15h readyCheckId=null にリセット');

    gl0.lobby.destroy();
    gl1.lobby.destroy();
  })();

});

// ============================================================
// GL7-16 reject（段階7-B7）：保留中に reject を受けると failed/duplicate、保留中でなければ無視
// ホスト→ゲストの reject は、ゲスト側の FakeDC に直接届ける（保留・非保留の両方を同じ方法で作る）。
// ============================================================
countGroup('GL7-16 保留中の reject', function () {
  // ----- (a) 保留中に reject duplicate を受ける → status=failed、error=duplicate -----
  (function () {
    var clk = { v: 250016 };
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      pendingMode: true,
      now: function () { return clk.v; },
      random: function () { return 0.12; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;
    check(roomId !== null, 'GL7-16a host roomId 非 null');
    var gl0 = createGuestLobby(roomId, clk, 'Taro');
    waitUntilWaiting(hostLobby, gl0.lobby, clk, 200);
    check(gl0.lobby.state().status === 'waiting', 'GL7-16a g0 waiting');
    check(hostLobby.confirm() === true, 'GL7-16a confirm 成功');

    var gl1 = createGuestLobby(roomId, clk, 'Taro');
    var g1PeerIdx = net.instances.length - 1;
    var pending = false;
    var i = 0;
    while (i < 200 && !pending) {
      stepBoth(hostLobby, [gl0.lobby, gl1.lobby], clk);
      pump();
      if (gl1.lobby.state().pendingJoin === true) { pending = true; }
      i = i + 1;
    }
    check(pending, 'GL7-16a g1 pendingJoin=true (実際=' + String(gl1.lobby.state().pendingJoin) + ')');
    check(gl1.lobby.state().status === 'waiting', 'GL7-16a 保留中も status=waiting (実際=' + gl1.lobby.state().status + ')');

    var g1dc = net.instances[g1PeerIdx] && net.instances[g1PeerIdx].conns[0];
    check(g1dc !== undefined, 'GL7-16a g1 の接続を取得');
    if (g1dc !== undefined) {
      g1dc._deliverData(JSON.stringify({ type: 'reject', reason: 'duplicate' }));
    }
    pump();
    var s = gl1.lobby.state();
    check(s.status === 'failed', 'GL7-16a status=failed (実際=' + s.status + ')');
    check(s.error === 'duplicate', 'GL7-16a error=duplicate (実際=' + String(s.error) + ')');
    check(s.pendingJoin === false, 'GL7-16a pendingJoin=false (実際=' + String(s.pendingJoin) + ')');

    hostLobby.destroy();
    gl0.lobby.destroy();
    gl1.lobby.destroy();
  })();

  // ----- (b) 保留中でなければ reject は無視される（status/error/onChange が変わらない） -----
  (function () {
    var clk = { v: 250017 };
    var hostLobby = LTS.netlobby.createHostLobby({
      maxGuests: 2,
      now: function () { return clk.v; },
      random: function () { return 0.24; },
      Peer: FakePeer,
      onChange: function () {}
    });
    pump(); pump();
    var roomId = hostLobby.state().roomId;
    check(roomId !== null, 'GL7-16b host roomId 非 null');
    var gl = createGuestLobby(roomId, clk, 'g0');
    var gPeerIdx = net.instances.length - 1;
    waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
    check(gl.lobby.state().status === 'waiting', 'GL7-16b g0 waiting');
    check(gl.lobby.state().pendingJoin === false, 'GL7-16b pendingJoin=false (実際=' + String(gl.lobby.state().pendingJoin) + ')');

    var changesBefore = gl.results.length;
    var dc = net.instances[gPeerIdx] && net.instances[gPeerIdx].conns[0];
    check(dc !== undefined, 'GL7-16b 接続を取得');
    if (dc !== undefined) {
      dc._deliverData(JSON.stringify({ type: 'reject', reason: 'duplicate' }));
    }
    pump();
    var s = gl.lobby.state();
    check(s.status === 'waiting', 'GL7-16b 非保留は status=waiting のまま (実際=' + s.status + ')');
    check(s.error === null, 'GL7-16b 非保留は error=null のまま (実際=' + String(s.error) + ')');
    check(gl.results.length === changesBefore, 'GL7-16b 非保留は onChange 呼ばれない (前=' + changesBefore + ' 後=' + gl.results.length + ')');

    hostLobby.destroy();
    gl.lobby.destroy();
  })();
});

// ============================================================
// GL-route 経路（段階7-1b）
// ============================================================
countGroup('GL-route 経路（段階7-1b）', function () {
  var origPeerConn = FakeDC.prototype.peerConnection;
  var origDefaultPeerConn = FakeDC.defaultPeerConnection;
  FakeDC.defaultPeerConnection = {};
  FakeDC.prototype.peerConnection = FakeDC.defaultPeerConnection;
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
    function nullReports() {
      return [{}];
    }

    // ---- GL-route-1 route がゲストの room.slots にコピーされる ----
    (function () {
      var clk = { v: 0 };
      var hostLobby = LTS.netlobby.createHostLobby({
        maxGuests: 1, now: function () { return clk.v; }, random: function () { return 0; },
        Peer: FakePeer, onChange: function () {}
      });
      pump(); pump();
      var gl = createGuestLobby(hostLobby.state().roomId, clk, 'g0');
      waitUntilWaiting(hostLobby, gl.lobby, clk, 200);
      check(gl.lobby.state().status === 'waiting', 'GL-route-1 ゲスト waiting');

      var pendings = [];
      FakeDC.defaultPeerConnection.getStats = function () {
        var p = makePending();
        pendings.push(p);
        return p;
      };

      hostLobby.heartbeat();
      pendings[0].fireOk(directReports());
      pump();
      gl.lobby.tick();

      var room = gl.lobby.state().room;
      check(room !== null && room.slots.length >= 2 && room.slots[1].route === 'direct',
        'GL-route-1 ゲスト room.slots[1].route=direct (実際=' + JSON.stringify(room && room.slots) + ')');

      FakeDC.defaultPeerConnection.getStats = undefined;
      hostLobby.destroy();
      gl.lobby.destroy();
    })();

    // ---- GL-route-2 route なしは route プロパティを付けない ----
    (function () {
      var clk = { v: 0 };
      var hostLobby = LTS.netlobby.createHostLobby({
        maxGuests: 1, now: function () { return clk.v; }, random: function () { return 0; },
        Peer: FakePeer, onChange: function () {}
      });
      pump(); pump();
      var gl = createGuestLobby(hostLobby.state().roomId, clk, 'g0');
      waitUntilWaiting(hostLobby, gl.lobby, clk, 200);

      var pendings = [];
      FakeDC.defaultPeerConnection.getStats = function () {
        var p = makePending();
        pendings.push(p);
        return p;
      };

      hostLobby.heartbeat();
      pendings[0].fireOk(nullReports());
      pump();
      gl.lobby.tick();

      var room = gl.lobby.state().room;
      var gslot = room && room.slots[1];
      check(gslot.route === undefined && ('route' in gslot) === false,
        'GL-route-2 ゲスト room.slots[1] route プロパティなし (実際=' + JSON.stringify(gslot) + ')');

      FakeDC.defaultPeerConnection.getStats = undefined;
      hostLobby.destroy();
      gl.lobby.destroy();
    })();

  } finally {
    FakeDC.prototype.peerConnection = origPeerConn;
    FakeDC.defaultPeerConnection = origDefaultPeerConn;
  }
});

console.log('検証項目数=' + checked + ' 違反=' + violations);
if (violations === 0) {
  console.log('✔ netguestlobby OK');
} else {
  console.log('✘ 違反あり');
  process.exit(1);
}