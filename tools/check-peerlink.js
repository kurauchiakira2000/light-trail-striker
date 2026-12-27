// tools/check-peerlink.js — src/peerlink.ts（段階5-10a）の契約テスト（偽 PeerJS ネットワーク上）
// 使い方: node tools/check-peerlink.js
// src / js / index.html / lib / 他の tools は変更しない。tools/check-peerlink.js のみ新規作成。
'use strict';

const path = require('path');
const netsim = require('./netsim');
netsim.loadLTS();
require(path.join(__dirname, '..', 'js', 'peertransport.js'));
require(path.join(__dirname, '..', 'js', 'netmux.js'));
require(path.join(__dirname, '..', 'js', 'netjoin.js'));
require(path.join(__dirname, '..', 'js', 'netsession.js'));
require(path.join(__dirname, '..', 'js', 'peerlink.js'));
const { mulberry32 } = netsim;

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
    i++;
  }
  return { count: count, showPersonality: false, players: players };
}

// ============================================================
// 偽 PeerJS ネットワーク（このファイル内に実装。別ファイルは作らない）
// 実際の PeerJS とは違う点:
//   - ICE/NAT 越えの遅延や接続失敗の種類はなく、id の採番・疎通は即時（キュー経由）
//   - シグナリングサーバーを介さず、net.peers の辞書でピアを直接紐付ける
//   - destroy / disconnect は即時で、自動再接続は行わない
// ============================================================
function FakeNet() {
  'use strict';
  this.peers = {};      // id -> FakePeer
  this.queue = [];      // 処理待ちイベント（関数）
  this.log = [];        // newPeer / connect の引数記録
  this.nextId = 0;
}
FakeNet.prototype.pump = function () {
  'use strict';
  var self = this;
  var steps = 0;
  while (self.queue.length > 0) {
    steps++;
    if (steps > 1000) {
      self.log.push({ pumpOverflow: true });
      console.log('✘ pump: 1000 ステップを超えました');
      return;
    }
    var entry = self.queue.shift();
    try {
      entry();
    } catch (e) {
      console.log('✘ pump イベント例外: ' + String(e));
    }
  }
};
// 1 イベントだけ処理する（P-7 の「open 前の切断」シナリオ用）
FakeNet.prototype.step = function () {
  'use strict';
  if (this.queue.length === 0) { return; }
  var entry = this.queue.shift();
  try {
    entry();
  } catch (e) {
    console.log('✘ step イベント例外: ' + String(e));
  }
};
FakeNet.prototype.dropSignaling = function (peer) {
  'use strict';
  if (!peer || peer.destroyed) { return; }
  peer._emit('disconnected');
};

var net = new FakeNet();

function FakePeer(idOrOpts, opts) {
  'use strict';
  var self = this;
  this.id = null;
  this.opts = opts || {};
  this._cbs = {};
  this.conns = [];    // 自分から connect して作った dc
  this.incoming = []; // 相手から connect されて作った dc
  this.destroyed = false;

  var id;
  if (typeof idOrOpts === 'string') {
    id = idOrOpts;
  } else {
    opts = idOrOpts || {};
    this.opts = opts;
    id = opts.id;
  }
  if (id === undefined) {
    id = 'fake-' + net.nextId++;
  }
  this.id = id;

  net.log.push({ newPeer: [idOrOpts, opts] });

  if (net.peers[id] !== undefined) {
    // 重複 id は open しないで error
    net.queue.push(function () {
      self._emit('error', { type: 'unavailable-id', message: 'unavailable-id: ' + id });
    });
  } else {
    net.peers[id] = self;
    net.queue.push(function () {
      self._emit('open', id);
    });
  }
}

FakePeer.prototype.on = function (ev, cb) {
  'use strict';
  this._cbs[ev] = this._cbs[ev] || [];
  this._cbs[ev].push(cb);
};

FakePeer.prototype._emit = function (ev, arg) {
  'use strict';
  if (this.destroyed) { return; }
  var cbs = this._cbs[ev];
  if (!cbs) { return; }
  for (var i = 0; i < cbs.length; i++) {
    try {
      cbs[i](arg);
    } catch (e) {}
  }
};

// destroyed でも登録済みコールバックを必ず呼ぶ。
// 実際の PeerJS では destroy 直前に積まれたイベントが遅れて届くことがあり、
// 破棄済みピアへの遅延イベントも無視できないため、_emit とは別に destroyed フラグを無視する経路を持つ。
FakePeer.prototype._emitForce = function (ev, arg) {
  'use strict';
  var cbs = this._cbs[ev];
  if (!cbs) { return; }
  for (var i = 0; i < cbs.length; i++) {
    try {
      cbs[i](arg);
    } catch (e) {}
  }
};

FakePeer.prototype.connect = function (id, opts) {
  'use strict';
  var self = this;
  var dc = new FakeDC(this, id);
  this.conns.push(dc);
  net.log.push({ connect: [id, opts] });
  net.queue.push(function () {
    net._processConnect(self, dc);
  });
  return dc;
};

FakePeer.prototype.destroy = function () {
  'use strict';
  if (this.destroyed) { return; }
  this.destroyed = true;
  delete net.peers[this.id];
  var conns = this.conns.concat(this.incoming);
  var i = 0;
  while (i < conns.length) {
    try {
      conns[i].close();
    } catch (e) {}
    i++;
  }
  this._emit('close');
};


function FakeDC(localPeer, remoteId) {
  'use strict';
  this.localPeer = localPeer;
  this.remoteId = remoteId;
  this.remoteDc = null;
  this.open = false;
  this.closed = false;
  this.dead = false;
  this._cbs = {};
  // 段階7-1a: テスト側から getStats の完了タイミングを制御するためのフック。
  // 全インスタンスで同オブジェクトを参照し、テストが getStats を差し替える。
  this.peerConnection = FakeDC.defaultPeerConnection;
}
FakeDC.defaultPeerConnection = {
  getStats: function () { return { then: function () {} }; }  // 未設定時は完了しない
};
FakeDC.prototype.on = function (ev, cb) {
  'use strict';
  this._cbs[ev] = this._cbs[ev] || [];
  this._cbs[ev].push(cb);
};
FakeDC.prototype._emit = function (ev, arg) {
  'use strict';
  if (this.closed && ev !== 'close') { return; }  // close は閉じ後も1回届ける
  var cbs = this._cbs[ev];
  if (!cbs) { return; }
  for (var i = 0; i < cbs.length; i++) {
    try {
      cbs[i](arg);
    } catch (e) {}
  }
};
FakeDC.prototype.send = function (data) {
  'use strict';
  if (!this.open) {
    throw new Error('peerlink: 接続が閉じている');
  }
  var self = this;
  var cloned = JSON.parse(JSON.stringify(data));
  net.queue.push(function () {
    if (self.closed || self.dead) { return; }
    if (self.remoteDc) {
      self.remoteDc._deliverData(cloned);
    }
  });
  return true;
};
FakeDC.prototype.close = function () {
  'use strict';
  if (this.closed) { return; }
  this.closed = true;
  this.open = false;
  var self = this;
  this._emit('close');
  if (this.remoteDc) {
    this.remoteDc.dead = true;
    net.queue.push(function () {
      if (self.remoteDc) {
        self.remoteDc._doCloseFromPeer();
      }
    });
  }
};
FakeDC.prototype._doCloseFromPeer = function () {
  'use strict';
  if (this.closed) { return; }
  this.closed = true;
  this.open = false;
  this._emit('close');
  if (this.remoteDc) {
    var self = this;
    net.queue.push(function () {
      if (self.remoteDc) {
        self.remoteDc._doCloseFromPeer();
      }
    });
  }
};
FakeDC.prototype._deliverData = function (data) {
  'use strict';
  if (this.closed || this.dead) { return; }
  this._emit('data', data);
};

FakeNet.prototype._processConnect = function (localPeer, dc) {
  'use strict';
  var self = this;
  var remote = this.peers[dc.remoteId];
  if (!remote) {
    this.queue.push(function () {
      localPeer._emit('error', { type: 'peer-unavailable', message: 'peer-unavailable: ' + dc.remoteId });
    });
    return;
  }
  var remoteDc = new FakeDC(remote, localPeer.id);
  remote.incoming.push(remoteDc);
  dc.remoteDc = remoteDc;
  remoteDc.remoteDc = dc;
  // 相手側に 'connection'（open はまだ false）
  this.queue.push(function () {
    remote._emit('connection', remoteDc);
  });
  // 双方の open（先に相手側、次に自分側）。closed/dead ならスキップ。
  this.queue.push(function () {
    if (remoteDc.closed || remoteDc.dead) { return; }
    remoteDc.open = true;
    remoteDc._emit('open');
  });
  this.queue.push(function () {
    if (dc.closed || dc.dead) { return; }
    dc.open = true;
    dc._emit('open');
  });
};


// ============================================================
// P-1 ホスト開設
// ============================================================
countGroup('P-1 ホスト開設', function () {
  var hostOpened = null;
  var host2OpenedCalled = false;
  var host2Err = [];
  var host = LTS.peerlink.createHost({ id: 'LTS-TEST', Peer: FakePeer, onOpen: function (id) { hostOpened = id; } });
  net.pump();
  check(hostOpened === 'LTS-TEST', 'P-1 onOpen に id が渡る (実際=' + String(hostOpened) + ')');
  check(host.id() === 'LTS-TEST', 'P-1 handle.id()===\"LTS-TEST\" (実際=' + String(host.id()) + ')');
  var autoId = null;
  var hostAuto = LTS.peerlink.createHost({ Peer: FakePeer, onOpen: function (id) { autoId = id; } });
  net.pump();
  check(autoId !== null && String(autoId).indexOf('fake-') === 0, 'P-1 ID 省略で採番 id が onOpen に渡る (実際=' + String(autoId) + ')');
  check(hostAuto.id() === autoId, 'P-1 採番 id と handle.id() が一致 (実際=' + String(hostAuto.id()) + ')');
  var host2 = LTS.peerlink.createHost({ id: 'LTS-TEST', Peer: FakePeer, onOpen: function () { host2OpenedCalled = true; }, onError: function (e) { host2Err.push(e); } });
  net.pump();
  check(host2OpenedCalled === false, 'P-1 ID 重複で 2 つ目の onOpen は呼ばれない');
  check(host2Err.length === 1 && host2Err[0].type === 'unavailable-id', 'P-1 ID 重複で onError type=unavailable-id 1回 (実際=' + JSON.stringify(host2Err) + ')');
});

// ============================================================
// P-2 設定
// ============================================================
countGroup('P-2 設定', function () {
  var logBefore = net.log.length;
  var host = LTS.peerlink.createHost({
    id: 'LTS-P2',
    Peer: FakePeer,
    peerOptions: { host: 'h', port: 1, path: '/p', secure: true, key: 'k', config: { iceServers: [{ urls: 'turn:x' }] }, evil: 1, extra: 2 },
    onOpen: function () {}
  });
  net.pump();
  var entry = net.log[logBefore];
  check(entry && entry.newPeer, 'P-2 newPeer ログが記録される');
  var po = entry ? entry.newPeer[1] : null;
  check(po && po.debug === 0, 'P-2 debug===0');
  // 段階7-3b: LTS.ice が無い環境では STUN のみ（Twilio 削除、固定 STUN_SERVERS は廃止）。
  // 変更前: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:global.stun.twilio.com:3478' }]
  // 変更後: [{ urls: C.STUN_URL }]
  check(po && JSON.stringify(po.config.iceServers) === JSON.stringify([{ urls: C.STUN_URL }]), 'P-2 config.iceServers は STUN のみ(LTS.ice 未定義時)');
  var turnFound = false;
  if (po && po.config && po.config.iceServers) {
    var t = 0;
    while (t < po.config.iceServers.length) {
      if (String(po.config.iceServers[t].urls).indexOf('turn') >= 0) { turnFound = true; }
      t++;
    }
  }
  check(turnFound === false, 'P-2 config に turn が含まれない');
  check(po && po.host === 'h' && po.port === 1 && po.path === '/p' && po.secure === true && po.key === 'k', 'P-2 peerOptions の host/port/path/secure/key が反映される');
  check(po && po.evil === undefined && po.extra === undefined, 'P-2 extra・evil は渡らない');
  var connLogBefore = net.log.length;
  var guest = LTS.peerlink.connect({ hostId: 'LTS-P2', Peer: FakePeer, onOpen: function () {} });
  net.pump();
  var connectEntry = null;
  var k = net.log.length - 1;
  while (k >= connLogBefore) {
    if (net.log[k] && net.log[k].connect) { connectEntry = net.log[k]; break; }
    k--;
  }
  var copts = connectEntry ? connectEntry.connect[1] : null;
  check(copts && JSON.stringify(copts) === JSON.stringify({ serialization: 'json', reliable: true }), 'P-2 connect オプション={serialization:\"json\", reliable:true} (実際=' + JSON.stringify(copts) + ')');

  // (a) peerOptions: { host: undefined, port: 1 } → po に host キーは存在せず、port だけ反映される
  //     （PeerJS は既定値にスプレッドで重ねるため、undefined を渡すと既定値が消えるのでコピーしない）
  var logBeforeU = net.log.length;
  var hostU = LTS.peerlink.createHost({
    id: 'LTS-P2u',
    Peer: FakePeer,
    peerOptions: { host: undefined, port: 1 },
    onOpen: function () {}
  });
  net.pump();
  var entryU = net.log[logBeforeU];
  check(entryU && entryU.newPeer, 'P-2a newPeer ログが記録される');
  var pou = entryU ? entryU.newPeer[1] : null;
  check(pou && ('host' in pou) === false, 'P-2a peerOptions.host===undefined で po に host キーが無い (実際=' + JSON.stringify(pou) + ')');
  check(pou && pou.port === 1, 'P-2a peerOptions.port===1 が反映される (実際=' + String(pou && pou.port) + ')');

  // 段階7-3b: LTS.ice がある場合、servers() の結果が iceServers に反映されること、
  // forceRelay() に応じて iceTransportPolicy='relay' が付くことを確認する。
  var origIce = LTS.ice;
  try {
    LTS.ice = {
      servers: function () {
        return [{ urls: 'turn:mock-turn.com', username: 'mock-user', credential: 'mock-pass' }];
      },
      forceRelay: function () { return false; }
    };
    var logBeforeIce = net.log.length;
    var hostIce = LTS.peerlink.createHost({
      id: 'LTS-P2-ice',
      Peer: FakePeer,
      onOpen: function () {}
    });
    net.pump();
    var entryIce = net.log[logBeforeIce];
    var poIce = entryIce ? entryIce.newPeer[1] : null;
    check(poIce && poIce.config && poIce.config.iceServers && poIce.config.iceServers.length === 1, 'P-2b LTS.ice.servers() が iceServers に反映される');
    check(poIce && poIce.config.iceServers[0].urls === 'turn:mock-turn.com', 'P-2b TURN サーバーが反映される');
    check(poIce && poIce.config.iceTransportPolicy === undefined, 'P-2b forceRelay=false なら iceTransportPolicy なし');

    LTS.ice = {
      servers: function () { return [{ urls: 'turn:mock-turn.com', username: 'mock-user', credential: 'mock-pass' }]; },
      forceRelay: function () { return true; }
    };
    var logBeforeRelay = net.log.length;
    var hostRelay = LTS.peerlink.createHost({
      id: 'LTS-P2-relay',
      Peer: FakePeer,
      onOpen: function () {}
    });
    net.pump();
    var entryRelay = net.log[logBeforeRelay];
    var poRelay = entryRelay ? entryRelay.newPeer[1] : null;
    check(poRelay && poRelay.config && poRelay.config.iceTransportPolicy === 'relay', 'P-2c forceRelay=true なら iceTransportPolicy=relay');
  } finally {
    LTS.ice = origIce;
  }
});


// ============================================================
// P-3 接続と双方向通信
// ============================================================
countGroup('P-3 接続と双方向通信', function () {
  var host = LTS.peerlink.createHost({ id: 'LTS-P3', Peer: FakePeer, onOpen: function () {} });
  var hostConn = null;
  var hostData = [];
  host.host.onConnection(function (conn) {
    hostConn = conn;
    conn.onData(function (data) { hostData.push(data); });
  });
  var guestOpenCalled = false;
  var guestConn = null;
  var guestData = [];
  var guest = LTS.peerlink.connect({ hostId: 'LTS-P3', Peer: FakePeer, onOpen: function (conn) { guestOpenCalled = true; guestConn = conn; conn.onData(function (data) { guestData.push(data); }); }, onError: function () {} });
  net.pump();
  check(guestOpenCalled === true, 'P-3 ゲスト onOpen 呼出');
  check(hostConn !== null && guestConn !== null, 'P-3 双方の conn を取得');
  var sendEx1 = null; try { hostConn.send('hello'); } catch (e) { sendEx1 = e; }
  var sendEx2 = null; try { guestConn.send('{"a":1}'); } catch (e) { sendEx2 = e; }
  check(sendEx1 === null && sendEx2 === null, 'P-3 受取直後の send に例外なし');
  net.pump();
  check(JSON.stringify(guestData) === JSON.stringify(['hello']), 'P-3 ゲスト onData に hello (実際=' + JSON.stringify(guestData) + ')');
  check(JSON.stringify(hostData) === JSON.stringify(['{"a":1}']), 'P-3 ホスト onData に JSON 文字列 (実際=' + JSON.stringify(hostData) + ')');
  hostConn.send('world');
  net.pump();
  check(JSON.stringify(guestData) === JSON.stringify(['hello', 'world']), 'P-3 逆方向も届く 順序保持 (実際=' + JSON.stringify(guestData) + ')');
});

// ============================================================
// P-4 開く前は渡さない
// ============================================================
countGroup('P-4 開く前は渡さない', function () {
  var hostOnConnectionCalled = false;
  var guestOnOpenCalled = false;
  var guestData = [];
  var sendEx = null;
  var host = LTS.peerlink.createHost({ id: 'LTS-P4', Peer: FakePeer, onOpen: function () {} });
  host.host.onConnection(function (conn) {
    hostOnConnectionCalled = true;
    // (d) onConnection コールバック中に send('probe')。open 後の conn が渡されるため例外にならない。
    try { conn.send('probe'); } catch (e) { sendEx = e; }
  });
  var guest = LTS.peerlink.connect({ hostId: 'LTS-P4', Peer: FakePeer, onOpen: function (conn) { guestOnOpenCalled = true; conn.onData(function (data) { guestData.push(data); }); }, onError: function () {} });
  check(hostOnConnectionCalled === false, 'P-4 pump 前 onConnection 未呼出');
  check(guestOnOpenCalled === false, 'P-4 pump 前 onOpen 未呼出');
  net.pump();
  check(hostOnConnectionCalled === true, 'P-4 pump 後 onConnection 呼出');
  check(guestOnOpenCalled === true, 'P-4 pump 後 onOpen 呼出');
  check(sendEx === null, 'P-4 onConnection コールバック中の send に例外なし');
  check(JSON.stringify(guestData) === JSON.stringify(['probe']), 'P-4 ゲスト onData に probe が届く (実際=' + JSON.stringify(guestData) + ')');

  // (c) P-4c（P-4 の中に移動・強化）: onConnection 未登録のホストに接続 → ゲスト onOpen 0回、onError type='closed' 1回
  (function () {
    var host4c = LTS.peerlink.createHost({ id: 'LTS-P4c', Peer: FakePeer, onOpen: function () {} });
    var g4cOnOpen = 0;
    var g4cErr = [];
    var guest4c = LTS.peerlink.connect({ hostId: 'LTS-P4c', Peer: FakePeer, onOpen: function () { g4cOnOpen++; }, onError: function (e) { g4cErr.push(e); } });
    net.pump();
    check(g4cOnOpen === 0, 'P-4c onConnection 未登録時 ゲスト onOpen 未呼出（実際=' + g4cOnOpen + '回）');
    check(g4cErr.length === 1 && g4cErr[0].type === 'connect-failed', 'P-4c ゲスト onError type=connect-failed 1回（実際=' + JSON.stringify(g4cErr) + '）');
  })();
});


// ============================================================
// P-5 切断の伝播
// ============================================================
countGroup('P-5 切断の伝播', function () {
  var hostA = LTS.peerlink.createHost({ id: 'LTS-P5a', Peer: FakePeer, onOpen: function () {} });
  var hostConnA = null;
  var hostCloseA = 0;
  hostA.host.onConnection(function (conn) {
    hostConnA = conn;
    conn.onClose(function () { hostCloseA++; });
  });
  var guestConnA = null;
  var guestCloseA = 0;
  var guestA = LTS.peerlink.connect({ hostId: 'LTS-P5a', Peer: FakePeer, onOpen: function (conn) { guestConnA = conn; conn.onClose(function () { guestCloseA++; }); }, onError: function () {} });
  net.pump();
  check(hostConnA !== null && guestConnA !== null, 'P-5a 双方の conn を取得');
  guestConnA.close();
  net.pump();
  check(hostCloseA === 1, 'P-5a ゲスト close → ホスト onClose 1回 (実際=' + hostCloseA + ')');
  guestConnA.close();
  check(hostCloseA === 1, 'P-5a ゲスト 2 回目 close → onClose 増えなし');
  var ex = null;
  try { guestConnA.send('x'); } catch (e) { ex = e; }
  check(ex !== null, 'P-5a close 後 send は例外');
  var hostB = LTS.peerlink.createHost({ id: 'LTS-P5b', Peer: FakePeer, onOpen: function () {} });
  var hostConnB = null;
  hostB.host.onConnection(function (conn) { hostConnB = conn; });
  var guestCloseB = 0;
  var guestErrB = [];
  var guestConnB = null;
  var guestB = LTS.peerlink.connect({ hostId: 'LTS-P5b', Peer: FakePeer, onOpen: function (conn) { guestConnB = conn; conn.onClose(function () { guestCloseB++; }); }, onError: function (e) { guestErrB.push(e); } });
  net.pump();
  hostConnB.close();
  net.pump();
  check(guestCloseB === 1, 'P-5b ホスト close → ゲスト onClose 1回 (実際=' + guestCloseB + ')');
  check(guestErrB.length === 0, 'P-5b ホスト close 後も ゲスト onError 0件 (open 後の切断は onError に変換されない) (実際=' + JSON.stringify(guestErrB) + ')');
  hostConnB.close();
  check(guestCloseB === 1, 'P-5b ホスト 2 回目 close → onClose 増えなし');

  // P-5c: error の後に close が来ても onClose は1回
  (function () {
    var hostConnC = null;
    var hostCloseC = 0;
    var hostC = LTS.peerlink.createHost({ id: 'LTS-P5c', Peer: FakePeer, onOpen: function () {} });
    hostC.host.onConnection(function (conn) {
      hostConnC = conn;
      conn.onClose(function () { hostCloseC++; });
    });
    var guestConnC = null;
    var guestCloseC = 0;
    var guestC = LTS.peerlink.connect({ hostId: 'LTS-P5c', Peer: FakePeer, onOpen: function (conn) { guestConnC = conn; conn.onClose(function () { guestCloseC++; }); }, onError: function () {} });
    net.pump();
    check(hostConnC !== null && guestConnC !== null, 'P-5c 双方の conn を取得');
    // ホスト側の下層 dc に error → onClose 1回（error も close 扱い）
    net.peers['LTS-P5c'].incoming[0]._emit('error', { message: 'x' });
    check(hostCloseC === 1, 'P-5c ホスト dc error → onClose 1回 (実際=' + hostCloseC + ')');
    // 続けて close → pump。ホスト onClose は1回のまま、ゲスト onClose 1回
    net.peers['LTS-P5c'].incoming[0].close();
    net.pump();
    check(hostCloseC === 1, 'P-5c error 後 close でも ホスト onClose 1回のまま (実際=' + hostCloseC + ')');
    check(guestCloseC === 1, 'P-5c ゲスト onClose 1回 (実際=' + guestCloseC + ')');
  })();
});

// ============================================================
// P-6 接続失敗
// ============================================================
countGroup('P-6 接続失敗', function () {
  var guestErr = [];
  var guestOpenCalled = false;
  var guest = LTS.peerlink.connect({ hostId: 'nonexistent', Peer: FakePeer, onOpen: function () { guestOpenCalled = true; }, onError: function (e) { guestErr.push(e); } });
  net.pump();
  check(guestErr.length === 1 && guestErr[0].type === 'peer-unavailable', 'P-6 onError type=peer-unavailable 1回 (実際=' + JSON.stringify(guestErr) + ')');
  check(guestOpenCalled === false, 'P-6 onOpen 未呼出');
});


// ============================================================
// P-7 open 前の切断
// ============================================================
countGroup('P-7 open 前の切断', function () {
  var hostErr = [];
  var guestErr = [];
  var guestOpenCalled = 0;
  var host = LTS.peerlink.createHost({ id: 'LTS-P7', Peer: FakePeer, onOpen: function () {}, onError: function (e) { hostErr.push(e); } });
  net.pump();
  var guest = LTS.peerlink.connect({ hostId: 'LTS-P7', Peer: FakePeer, onOpen: function () { guestOpenCalled++; }, onError: function (e) { guestErr.push(e); } });
  // connect() 直後：guest の 'open' はまだキュー（pump 前には呼ばれない）
  net.step();   // guest の 'open' → peer.connect('LTS-P7') をキュー
  net.step();   // connect 処理：host に 'connection'（open=false）、双方の open をキュー
  // ここで host を destroy（ゲストの dc open より前）
  host.destroy();
  net.pump();   // 残りの open はスキップされ、ゲスト dc に close が配信される
  check(guestErr.length === 1 && guestErr[0].type === 'connect-failed', 'P-7 ゲスト onError type=connect-failed 1回 (実際=' + JSON.stringify(guestErr) + ')');
  check(guestOpenCalled === 0, 'P-7 ゲスト onOpen 未呼出');
  check(hostErr.length === 0, 'P-7 ホスト onError 未呼出 (destroy 前後)');
});

// ============================================================
// P-8 destroy
// ============================================================
countGroup('P-8 destroy', function () {
  var host = LTS.peerlink.createHost({ id: 'LTS-P8', Peer: FakePeer, onOpen: function () {} });
  var hostConn = null;
  var hostClose = 0;
  host.host.onConnection(function (conn) {
    hostConn = conn;
    conn.onClose(function () { hostClose++; });
  });
  var guestClose = 0;
  var guest = LTS.peerlink.connect({ hostId: 'LTS-P8', Peer: FakePeer, onOpen: function (conn) { conn.onClose(function () { guestClose++; }); }, onError: function () {} });
  net.pump();
  check(hostClose === 0 && guestClose === 0, 'P-8 接続後 close なし');
  host.destroy();
  net.pump();
  check(guestClose === 1, 'P-8 host destroy → ゲスト conn onClose 1回 (実際=' + guestClose + ')');
  var ex = null;
  try { host.destroy(); } catch (e) { ex = e; }
  check(ex === null, 'P-8 destroy 2 回目例外なし');
  // 対照：destroy していないホスト host3b へ _emitForce('error') を送ると onError に届く（テスト用経路が生きていることの確認）
  var hostErr3b = [];
  var host3b = LTS.peerlink.createHost({ id: 'LTS-P8c', Peer: FakePeer, onOpen: function () {}, onError: function (e) { hostErr3b.push(e); } });
  net.pump();
  net.peers['LTS-P8c']._emitForce('error', { type: 'some-error', message: 'x' });
  check(hostErr3b.length === 1 && hostErr3b[0].type === 'some-error', 'P-8b 対照: destroy 前ホストへ _emitForce(' + "'error'" + ') → onError 1件 type=some-error (実際=' + JSON.stringify(hostErr3b) + ')');

  var hostErr3 = [];
  var host3 = LTS.peerlink.createHost({ id: 'LTS-P8b', Peer: FakePeer, onOpen: function () {}, onError: function (e) { hostErr3.push(e); } });
  net.pump();
  var p3 = net.peers['LTS-P8b'];   // destroy 前に取得（destroy で net.peers から外れるため）
  host3.destroy();
  check(p3 !== undefined, 'P-8 destroy 前に p3 を取得 (実際=' + String(p3) + ')');
  p3._emitForce('error', { type: 'some-error', message: 'x' });
  p3._emitForce('disconnected');
  check(hostErr3.length === 0, 'P-8 destroy 後 error/disconnected → onError 未呼出 (実際=' + JSON.stringify(hostErr3) + ')');
});


// ============================================================
// P-9 シグナリング切断
// ============================================================
countGroup('P-9 シグナリング切断', function () {
  var hostErr = [];
  var guestErr = [];
  var hostData = [];
  var host = LTS.peerlink.createHost({ id: 'LTS-P9', Peer: FakePeer, onOpen: function () {}, onError: function (e) { hostErr.push(e); } });
  host.host.onConnection(function (conn) { conn.onData(function (data) { hostData.push(data); }); });
  var guestOpenCalled = false;
  var guestConn = null;
  var guest = LTS.peerlink.connect({ hostId: 'LTS-P9', Peer: FakePeer, onOpen: function (conn) { guestOpenCalled = true; guestConn = conn; }, onError: function (e) { guestErr.push(e); } });
  net.pump();
  check(guestOpenCalled === true, 'P-9 ゲスト onOpen');
  net.dropSignaling(net.peers['LTS-P9']);   // ホストのシグナリングを切断
  check(hostErr.length === 1 && hostErr[0].type === 'disconnected', 'P-9 ホスト onError type=disconnected (実際=' + JSON.stringify(hostErr) + ')');
  check(guestErr.length === 0, 'P-9 ゲスト onError 未呼出 (open 後)');
  guestConn.send('ping');
  net.pump();
  check(JSON.stringify(hostData) === JSON.stringify(['ping']), 'P-9 ゲスト send 後ホストで受信（既存接続は動く） (実際=' + JSON.stringify(hostData) + ')');
});

// ============================================================
// P-10 PeerJS 未読み込み
// ============================================================
countGroup('P-10 PeerJS 未読み込み', function () {
  // 前提確認：この node テスト環境に window があるか（netsim.loadLTS で globalThis.window = globalThis が設定される）
  check(typeof window !== 'undefined', 'P-10 前提: window が存在する (typeof window=' + String(typeof window) + ')');
  if (typeof window === 'undefined') {
    // 実測値を上記の check メッセージで報告済み。window 経路テストは実行できないためここで停止する。
    return;
  }

  // window.Peer 経路（opts.Peer 未指定）。後始末は try/finally で確実に行う。
  (function () {
    var g1Opened = null;
    try {
      window.Peer = FakePeer;
      var hostG1 = LTS.peerlink.createHost({ id: 'LTS-G1', onOpen: function (id) { g1Opened = id; } });
      net.pump();
      check(g1Opened === 'LTS-G1', 'P-10 window.Peer 経路で onOpen 呼出 (実際=' + String(g1Opened) + ')');
    } finally {
      delete window.Peer;
    }
  })();

  // window.peerjs.Peer 経路（window.Peer 未設定、opts.Peer 未指定）。後始末は try/finally で確実に行う。
  (function () {
    var g2Opened = null;
    try {
      window.peerjs = { Peer: FakePeer };
      var hostG2 = LTS.peerlink.createHost({ id: 'LTS-G2', onOpen: function (id) { g2Opened = id; } });
      net.pump();
      check(g2Opened === 'LTS-G2', 'P-10 window.peerjs.Peer 経路で onOpen 呼出 (実際=' + String(g2Opened) + ')');
    } finally {
      delete window.peerjs;
    }
  })();

  // 後始末確認：window.Peer / window.peerjs 両方無しで createHost → throw
  var ex = null;
  try {
    LTS.peerlink.createHost({ onOpen: function () {} });
  } catch (e) {
    ex = e;
  }
  check(ex !== null && String(ex).indexOf('peerlink') >= 0, 'P-10 Peer 未読み込みで throw (メッセージ=' + String(ex) + ')');
});


// ============================================================
// P-11 統合（偽 PeerJS の上で peertransport・netjoin・netsession が動く）
// ============================================================
countGroup('P-11 統合', function () {
  LTS.rng.setSource(mulberry32(1 * 100 + 3));
  var hostLink = LTS.peerlink.createHost({ id: 'LTS-ABCD', Peer: FakePeer });
  net.pump();
  var peerT = LTS.peertransport.createHostTransport({ host: hostLink.host, firstPeerId: 100 });
  var clk = { v: 0 };
  var accepted = [];
  var join = LTS.netjoin.createHost({
    transport: peerT,
    version: C.GAME_VERSION,
    maxGuests: 1,
    now: function () { return clk.v; },
    kick: function (peerId) { peerT.closePeer(peerId); },
    onAccept: function (info) { accepted.push({ peerId: info.peerId, name: info.name }); }
  });
  var transport = null;
  var guest = null;
  var guestStatusAfterCreate = null;
  var joinResults = [];
  var guestLink = LTS.peerlink.connect({ hostId: 'LTS-ABCD', Peer: FakePeer, onOpen: function (conn) {
    transport = LTS.peertransport.createClientTransport({ conn: conn });
    guest = LTS.netsession.createGuest({
      transport: transport,
      name: 'g0',
      now: function () { return clk.v; },
      onJoinResult: function (r) { joinResults.push(r); },
      onEvent: function () {}
    });
    guestStatusAfterCreate = guest.status();
  }, onError: function (e) { console.log('P-11 guest onError ' + String(e)); } });
  // 参加完了までステップ
  var steps = 0;
  var joined = false;
  while (steps < 200 && !joined) {
    net.pump();
    join.tick();
    if (guest) { guest.tick(); }
    net.pump();
    clk.v += 33;
    steps++;
    if (joinResults.length >= 1 && joinResults[0].ok === true) { joined = true; }
  }
  check(joined === true, 'P-11 参加完了 (steps=' + steps + ')');
  check(joinResults.length === 1 && joinResults[0].ok === true, 'P-11 joinResults [{ok:true}] 1件');
  check(JSON.stringify(accepted) === JSON.stringify([{ peerId: 100, name: 'g0' }]), 'P-11 accepted=[{peerId:100,name:\"g0\"}] (実際=' + JSON.stringify(accepted) + ')');
  check(guestStatusAfterCreate === 'joining', 'P-11 createGuest 直後 status=joining (実際=' + String(guestStatusAfterCreate) + ')');
  check(guest.status() === 'waiting', 'P-11 ゲスト status waiting (実際=' + guest.status() + ')');

  // 試合開始
  join.destroy();
  var sess = LTS.netsession.createHost({
    settings: makeSettings(3),
    peerTransport: peerT,
    guests: [{ peerId: 100, yourIds: [1] }],
    onEvent: function () {},
    onKick: function () {},
    syncMode: 'strict',
    now: function () { return clk.v; }
  });
  net.pump();
  var maxLoops = 30 * 60 * 20;
  var loops = 0;
  var hostEnded = false;
  var endedExtra = 0;
  var guestPlayingSeen = false;
  while (loops < maxLoops) {
    net.pump();
    sess.tick();
    net.pump();
    if (guest) { guest.tick(); }
    net.pump();
    clk.v += 33;
    loops++;
    if (guest && guest.status() === 'playing') { guestPlayingSeen = true; }
    if (sess.state.ended && !hostEnded) { hostEnded = true; endedExtra = 0; }
    if (hostEnded) {
      endedExtra++;
      if (endedExtra >= 5) { break; }
    }
  }
  check(loops < maxLoops, 'P-11 timedOut にならない (loops=' + loops + ')');
  check(guestPlayingSeen === true, 'P-11 ゲスト status===playing のステップが存在');
  check(guest.view() !== null && guest.view().ended === true, 'P-11 試合終了後 guest.view().ended===true');
  check(guest.client().aborted === false, 'P-11 ゲスト aborted===false');
  check(sess.state.winner !== null, 'P-11 ガード winner !== null (実際=' + JSON.stringify(sess.state.winner ? sess.state.winner.id : null) + ')');
  check(guest.client().winnerId === sess.state.winner.id, 'P-11 ゲスト winnerId===' + sess.state.winner.id + ' (実際=' + guest.client().winnerId + ')');
  check(guest.client().rejectedMsgs === 0, 'P-11 ゲスト rejectedMsgs===0 (実際=' + guest.client().rejectedMsgs + ')');
  check(guest.client().linkState === 'ok', 'P-11 ゲスト linkState===' + guest.client().linkState);
  var ps = peerT.stats();
  var gs = transport.stats();
  check(ps.sendErrors === 0 && gs.sendErrors === 0, 'P-11 sendErrors 0 (host=' + ps.sendErrors + ' guest=' + gs.sendErrors + ')');
  check(ps.badJson === 0 && gs.badJson === 0, 'P-11 badJson 0 (host=' + ps.badJson + ' guest=' + gs.badJson + ')');
  check(sess.state.frame > 0, 'P-11 ホスト終了時 frame>0 (実際=' + sess.state.frame + ')');
});

// ============================================================
// P-12 parseRoute (経路/RTT 解析)
// ============================================================
countGroup('P-12 parseRoute', function () {
  var PR = LTS.peerlink.parseRoute;
  check(typeof PR === 'function', 'P-12 parseRoute は関数');

  (function () {
    var info = PR([
      { type: 'transport', selectedCandidatePairId: 'pair1' },
      { id: 'pair1', type: 'candidate-pair', selected: true, state: 'succeeded',
        localCandidateId: 'lc1', remoteCandidateId: 'rc1', currentRoundTripTime: 0.05 },
      { id: 'lc1', type: 'local-candidate', candidateType: 'host' },
      { id: 'rc1', type: 'remote-candidate', candidateType: 'srflx' }
    ]);
    check(info.route === 'direct' && info.rttMs === 50,
      'P-12a transport selected → direct rttMs=50 (実際=' + JSON.stringify(info) + ')');
  })();

  (function () {
    var info = PR([
      { type: 'transport', selectedCandidatePairId: 'pair1' },
      { id: 'pair1', type: 'candidate-pair', selected: true, localCandidateId: 'lc1', remoteCandidateId: 'rc1' },
      { id: 'lc1', candidateType: 'relay' },
      { id: 'rc1', candidateType: 'host' }
    ]);
    check(info.route === 'relay' && info.rttMs === null,
      'P-12b local relay → relay (実際=' + JSON.stringify(info) + ')');
  })();

  (function () {
    var info = PR([
      { id: 'pair1', type: 'candidate-pair', selected: true, localCandidateId: 'lc1', remoteCandidateId: 'rc1' },
      { id: 'lc1', candidateType: 'host' },
      { id: 'rc1', candidateType: 'relay' }
    ]);
    check(info.route === 'relay', 'P-12c remote relay → relay');
  })();

  (function () {
    var info = PR([
      { id: 'pair1', type: 'candidate-pair', selected: true, localCandidateId: 'lc1', remoteCandidateId: 'rc1' },
      { id: 'lc1', candidateType: 'host' },
      { id: 'rc1', candidateType: 'host' }
    ]);
    check(info.route === 'direct', 'P-12d selected===true フォールバック → direct');
  })();

  (function () {
    var info = PR([
      { id: 'pair1', type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'lc1', remoteCandidateId: 'rc1' },
      { id: 'lc1', candidateType: 'prflx' },
      { id: 'rc1', candidateType: 'srflx' }
    ]);
    check(info.route === 'direct', 'P-12e nominated+succeeded フォールバック → direct');
  })();

  (function () {
    var info = PR([
      { type: 'transport', selectedCandidatePairId: 'pairDirect' },
      { id: 'pairDirect', type: 'candidate-pair', selected: true, localCandidateId: 'lc1', remoteCandidateId: 'rc1' },
      { id: 'lc1', candidateType: 'host' },
      { id: 'rc1', candidateType: 'host' },
      { id: 'pairRelay', type: 'candidate-pair', localCandidateId: 'lc2', remoteCandidateId: 'rc2' },
      { id: 'lc2', candidateType: 'relay' },
      { id: 'rc2', candidateType: 'host' }
    ]);
    check(info.route === 'direct', 'P-12f 選択ペアが direct なら relay 混在でも direct');
  })();

  (function () {
    var info = PR([
      { type: 'transport', selectedCandidatePairId: 'pair1' },
      { id: 'pair1', type: 'candidate-pair', selected: true, localCandidateId: 'missing', remoteCandidateId: 'rc1' },
      { id: 'rc1', candidateType: 'host' }
    ]);
    check(info.route === null && info.rttMs === null, 'P-12g 候補欠落 → null (実際=' + JSON.stringify(info) + ')');
  })();

  (function () {
    function mk(rtt) {
      return PR([
        { id: 'pair1', type: 'candidate-pair', selected: true, localCandidateId: 'lc1', remoteCandidateId: 'rc1',
          currentRoundTripTime: rtt },
        { id: 'lc1', candidateType: 'host' },
        { id: 'rc1', candidateType: 'host' }
      ]);
    }
    check(mk(0.123).rttMs === 123, 'P-12h 0.123秒 → 123ms (実際=' + mk(0.123).rttMs + ')');
    check(mk(0).rttMs === 0, 'P-12h 0秒 → 0ms');
    check(mk(Infinity).rttMs === null, 'P-12h Infinity → null');
    check(mk(-1).rttMs === null, 'P-12h 負値 → null');
    check(mk(NaN).rttMs === null, 'P-12h NaN → null');
    check(mk('abc').rttMs === null, 'P-12h 文字列 → null');
    check(mk(0.05).route === 'direct', 'P-12h rtt あり direct');
  })();

  (function () {
    var info = PR([]);
    check(info.route === null && info.rttMs === null, 'P-12i 空配列 → null');
  })();

  (function () {
    check(PR(null).route === null && PR(null).rttMs === null, 'P-12j null → null');
    check(PR(undefined).route === null && PR(undefined).rttMs === null, 'P-12j undefined → null');
    check(PR({}).route === null && PR({}).rttMs === null, 'P-12j オブジェクト → null');
    check(PR('x').route === null && PR('x').rttMs === null, 'P-12j 文字列 → null');
  })();

  (function () {
    // selectedCandidatePairId が指すペアより「前」に、relay で nominated+succeeded な別ペアが並んでも、
    // 選択ペア（direct）で判定されることを確認する（段階7-1b 前回未検出の再確認）。
    var info = PR([
      { id: 'pairRelay', type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'lc2', remoteCandidateId: 'rc2' },
      { id: 'lc2', candidateType: 'relay' },
      { id: 'rc2', candidateType: 'host' },
      { type: 'transport', selectedCandidatePairId: 'pair1' },
      { id: 'pair1', type: 'candidate-pair', selected: true, state: 'succeeded', localCandidateId: 'lc1', remoteCandidateId: 'rc1' },
      { id: 'lc1', candidateType: 'host' },
      { id: 'rc1', candidateType: 'host' }
    ]);
    check(info.route === 'direct', 'P-12k 選択ペアより前に中継ペアが並んでも選択ペアで判定 (実際=' + JSON.stringify(info) + ')');
  })();
});

// ============================================================
// P-13 getRoute (経路/RTT 取得)
// ============================================================
countGroup('P-13 getRoute', function () {
  var origGetStats = FakeDC.defaultPeerConnection.getStats;
  var g13Seq = 0;
  function makePending() {
    var res, rej;
    var p = {
      then: function (onOk, onNg) { res = onOk; rej = onNg; },
      fireOk: function (reports) { if (res) { res(reports); } },
      fireNg: function () { if (rej) { rej(); } }
    };
    return p;
  }
  function freshConn() {
    var hostConn = null, guestConn = null;
    var id = 'G13-' + g13Seq++;
    var host = LTS.peerlink.createHost({ id: id, Peer: FakePeer, onOpen: function () {} });
    host.host.onConnection(function (conn) { hostConn = conn; });
    var guest = LTS.peerlink.connect({ hostId: id, Peer: FakePeer, onOpen: function (conn) { guestConn = conn; }, onError: function () {} });
    net.pump();
    return { host: hostConn, guest: guestConn };
  }

  (function () {
    var c = freshConn();
    var pending = makePending();
    FakeDC.defaultPeerConnection.getStats = function () { return pending; };
    var calls = [];
    c.host.getRoute(function (info) { calls.push(info); });
    check(calls.length === 0, 'P-13a getStats 保留中 cb 未呼出');
    pending.fireOk([
      { type: 'transport', selectedCandidatePairId: 'p1' },
      { id: 'p1', type: 'candidate-pair', selected: true, localCandidateId: 'a', remoteCandidateId: 'b' },
      { id: 'a', candidateType: 'host' },
      { id: 'b', candidateType: 'srflx' }
    ]);
    check(calls.length === 1, 'P-13a cb 1回 (実際=' + calls.length + '回)');
    check(calls[0] && calls[0].route === 'direct', 'P-13a route=direct');
    pending.fireOk([{}]);  // 2回目は呼ばれない
    check(calls.length === 1, 'P-13a 2回目の fireOk でも cb 増えなし');
  })();

  (function () {
    var c = freshConn();
    FakeDC.defaultPeerConnection.getStats = undefined;
    var calls = [];
    c.host.getRoute(function (info) { calls.push(info); });
    check(calls.length === 1, 'P-13b getStats なし cb 1回 (実際=' + calls.length + '回)');
    check(calls[0] && calls[0].route === null && calls[0].rttMs === null, 'P-13b null');
    FakeDC.defaultPeerConnection.getStats = origGetStats;
  })();

  (function () {
    var c = freshConn();
    var pending = makePending();
    FakeDC.defaultPeerConnection.getStats = function () { return pending; };
    var calls = [];
    c.host.getRoute(function (info) { calls.push(info); });
    check(calls.length === 0, 'P-13c 保留中 cb 未呼出');
    pending.fireNg();
    check(calls.length === 1, 'P-13c reject cb 1回 (実際=' + calls.length + '回)');
    check(calls[0] && calls[0].route === null && calls[0].rttMs === null, 'P-13c null');
  })();

  (function () {
    var c = freshConn();
    c.host.close();
    net.pump();
    var pending = makePending();
    FakeDC.defaultPeerConnection.getStats = function () { return pending; };
    var calls = [];
    c.host.getRoute(function (info) { calls.push(info); });
    check(calls.length === 1, 'P-13d 閉じた接続 cb 1回 (実際=' + calls.length + '回)');
    check(calls[0] && calls[0].route === null && calls[0].rttMs === null, 'P-13d null');
  })();

  (function () {
    var c = freshConn();
    var pending = makePending();
    FakeDC.defaultPeerConnection.getStats = function () { return pending; };
    var calls = [];
    c.host.getRoute(function (info) { calls.push(info); });
    check(calls.length === 0, 'P-13e 保留中 cb 未呼出');
    c.host.close();
    net.pump();
    check(calls.length === 0, 'P-13e 切断後も cb 未呼出');
    pending.fireOk([
      { id: 'p1', type: 'candidate-pair', selected: true, localCandidateId: 'a', remoteCandidateId: 'b' },
      { id: 'a', candidateType: 'host' },
      { id: 'b', candidateType: 'host' }
    ]);
    check(calls.length === 1, 'P-13e 完了後 cb 1回 (実際=' + calls.length + '回)');
    check(calls[0] && calls[0].route === null && calls[0].rttMs === null, 'P-13e 完了前切断 → null');
  })();

  (function () {
    var c = freshConn();
    var pending = makePending();
    FakeDC.defaultPeerConnection.getStats = function () { return pending; };
    var calls = [];
    c.host.getRoute(function (info) { calls.push(info); throw new Error('boom'); });
    check(calls.length === 0, 'P-13f 保留中 cb 未呼出');
    var ex = null;
    try { pending.fireOk([
      { id: 'p1', type: 'candidate-pair', selected: true, localCandidateId: 'a', remoteCandidateId: 'b' },
      { id: 'a', candidateType: 'host' },
      { id: 'b', candidateType: 'host' }
    ]); } catch (e) { ex = e; }
    check(ex === null, 'P-13f cb 例外が外部に漏れない');
    check(calls.length === 1, 'P-13f cb 1回 (実際=' + calls.length + '回)');
    pending.fireOk([{}]);  // 2回目は呼ばれない
    check(calls.length === 1, 'P-13f 2回目の fireOk でも cb 増えなし');
  })();

  FakeDC.defaultPeerConnection.getStats = origGetStats;
});

// ============================================================
// サマリー
// ============================================================
console.log('検証項目数=' + checked + ' 違反=' + violations);
if (violations === 0) {
  console.log('✔ peerlink OK');
} else {
  console.log('✘ 違反あり');
  process.exit(1);
}


