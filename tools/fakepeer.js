// tools/fakepeer.js — 段階5-10b-2a 用 偽 PeerJS ネットワーク
// check-peerlink.js の FakeNet/FakePeer/FakeDC をそのままコピーして module.exports する。
// 重複は 5-12 で整理する予定。
// 実際の PeerJS とは違う点:
//   - ICE/NAT 越えの遅延や接続失敗の種類はなく、id の採番・疎通は即時（キュー経由）
//   - シグナリングサーバーを介さず、net.peers の辞書でピアを直接紐付ける
//   - destroy / disconnect は即時で、自動再接続は行わない
'use strict';

function FakeNet() {
  'use strict';
  this.peers = {};      // id -> FakePeer
  this.instances = [];  // 作成した FakePeer をすべて記録
  this.queue = [];      // 処理待ちイベント（関数）
  this.log = [];        // newPeer / connect の引数記録
  this.nextId = 0;
  this.signalingDown = false;  // true の間、再接続は失敗する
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
FakeNet.prototype.dropSignaling = function (peer, opts) {
  'use strict';
  if (!peer || peer.destroyed) { return; }
  peer.disconnected = true;
  peer._emit('disconnected');
  if (opts && opts.releaseId === true && net.peers[peer.id] === peer) {
    // サーバーが ID を解放した状態を再現
    delete net.peers[peer.id];
  }
  // opts なしの呼び出しは、従来どおり 'disconnected' だけを発火し net.peers から削除しない
};

// peer.conns と peer.incoming の全 DC を dead にする（close イベントは発火させない）。
// 通信を黙って捨てる状態を再現する（段階5-12g-2 用）。
FakeNet.prototype.blackhole = function (peer) {
  'use strict';
  if (!peer || peer.destroyed) { return; }
  var conns = peer.conns.concat(peer.incoming);
  var i = 0;
  while (i < conns.length) {
    var dc = conns[i];
    dc.dead = true;
    if (dc.remoteDc) { dc.remoteDc.dead = true; }
    i = i + 1;
  }
};

function FakePeer(idOrOpts, opts) {
  'use strict';
  var self = this;
  this.id = null;
  this.opts = opts || {};
  this._cbs = {};
  this.conns = [];    // 自分から connect して作った dc
  this.incoming = []; // 相手から connect されて作った dc
  this.destroyed = false;
  this.disconnected = false;  // シグナリング切断中なら true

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

  net.instances.push(this);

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
  // 重複 ID で net.peers に登録されなかったピア（open 前の unavailable-id 等）の destroy が、
  // 先に開いている別ピア（同じ id の正当な登録）の登録を消さないよう、同一インスタンスのみ削除する
  if (net.peers[this.id] === this) { delete net.peers[this.id]; }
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

// 実際の PeerJS に合わせた reconnect:
//   destroyed なら Error を投げる。
//   disconnected でなければ Error を投げる。
//   disconnected = false にして net.queue に処理を積む。その処理は:
//     peer が destroyed なら何もしない。
//     net.signalingDown が true なら error('network') のあと disconnected=true で 'disconnected'。
//     net.peers[id] が別のピアなら error('unavailable-id') のあと disconnected=true で 'disconnected'。
//     そうでなければ net.peers[id] = this にして 'open'(id)。
FakePeer.prototype.reconnect = function () {
  'use strict';
  if (this.destroyed) {
    throw new Error('reconnect: destroyed');
  }
  if (!this.disconnected) {
    throw new Error('reconnect: not disconnected');
  }
  var self = this;
  this.disconnected = false;
  net.queue.push(function () {
    if (self.destroyed) { return; }
    if (net.signalingDown) {
      self._emit('error', { type: 'network', message: 'Lost connection to server.' });
      self.disconnected = true;
      self._emit('disconnected');
      return;
    }
    if (net.peers[self.id] !== undefined && net.peers[self.id] !== self) {
      self._emit('error', { type: 'unavailable-id', message: 'unavailable-id: ' + self.id });
      self.disconnected = true;
      self._emit('disconnected');
      return;
    }
    net.peers[self.id] = self;
    self._emit('open', self.id);
  });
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
}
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

var net = new FakeNet();

module.exports = { FakeNet: FakeNet, FakePeer: FakePeer, FakeDC: FakeDC, net: net, pump: net.pump.bind(net), step: net.step.bind(net), dropSignaling: net.dropSignaling.bind(net), blackhole: net.blackhole.bind(net) };
