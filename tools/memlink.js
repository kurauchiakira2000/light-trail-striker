// tools/memlink.js — PeerLink のインメモリ実装（段階5-6b-1 契約テスト用純部品）
// LTS に依存しない。module.exports = { createMemLink }。
'use strict';

function createMemLink() {
  'use strict';

  var now = 0; // フレームクロック（frameTick で +1）
  var hostClosed = false; // host.close() 後は新規 connect() を即 close する
  var hostOnConnectionCb = null; // 1つだけ登録（後から呼ぶと置き換え）
  var connections = []; // 接続 index は connect() 呼出順の固定番号。切断しても詰めない・再利用しない。

  // 接続全体を閉じる。closingSide で onClose の呼出順（閉じた側 → 相手端）を決める。
  // 既に閉じていれば何もしない（冪等）。コールバックの例外は握りつぶす。
  function closeConnection(c, closingSide) {
    if (!c || c.closed) return;
    c.closed = true;
    c.upQueue.length = 0; // 送信側・受信側の未配信キューを破棄
    c.downQueue.length = 0;
    var cbs = [];
    if (closingSide === 'client') {
      if (c.clientOnClose) cbs.push(c.clientOnClose);
      if (c.hostOnClose) cbs.push(c.hostOnClose);
    } else {
      if (c.hostOnClose) cbs.push(c.hostOnClose);
      if (c.clientOnClose) cbs.push(c.clientOnClose);
    }
    for (var k = 0; k < cbs.length; k++) {
      try { cbs[k](); } catch (e) {}
    }
  }

  // 一方の端（'host' または 'client'）の PeerLinkConn を作る。
  function makeConn(side, index) {
    return {
      send: function (data) {
        var c = connections[index];
        if (!c || c.closed) return; // 端が閉じていれば黙って捨てる
        if (side === 'host' ? c.hostSendFail : c.clientSendFail) {
          throw new Error('send failed'); // sendFail 中は例外
        }
        var dir = (side === 'host') ? 'down' : 'up'; // host 送信は down、client 送信は up
        if (dir === 'up' && c.dropUp) return; // drop 中は黙って捨てる
        if (dir === 'down' && c.dropDown) return;
        var delay = (dir === 'up') ? c.delayUp : c.delayDown;
        var lastKey = (dir === 'up') ? 'lastUp' : 'lastDown';
        var deliverAt = now + delay;
        if (deliverAt < c[lastKey]) deliverAt = c[lastKey]; // 直前の deliverAt と max を取り FIFO を維持
        c[lastKey] = deliverAt;
        (dir === 'up' ? c.upQueue : c.downQueue).push({ data: data, deliverAt: deliverAt }); // data は文字列のまま保持
      },
      close: function () {
        closeConnection(connections[index], side);
      },
      onData: function (cb) {
        var c = connections[index];
        if (c) c[(side === 'host') ? 'hostOnData' : 'clientOnData'] = cb; // 1つだけ（後から呼ぶと置き換え）
      },
      onClose: function (cb) {
        var c = connections[index];
        if (c) c[(side === 'host') ? 'hostOnClose' : 'clientOnClose'] = cb; // 1つだけ（後から呼ぶと置き換え）
      }
    };
  }

  // クライアント側 conn を返す。host.onConnection が登録済みなら同期的に host 側 conn を cb に渡す。
  // 未登録または host.close() 後は、その接続を即 close してからクライアント側 conn を返す。
  function connect() {
    var index = connections.length;
    var c = {
      index: index,
      closed: false,
      upQueue: [],
      downQueue: [],
      lastUp: 0,
      lastDown: 0,
      delayUp: 0,
      delayDown: 0,
      dropUp: false,
      dropDown: false,
      hostSendFail: false,
      clientSendFail: false,
      hostOnData: null,
      hostOnClose: null,
      clientOnData: null,
      clientOnClose: null
    };
    connections.push(c);

    var hostConn = makeConn('host', index);
    var clientConn = makeConn('client', index);

    if (hostClosed) {
      closeConnection(c, 'client'); // host.close() 後の connect() は新規接続を作って即 close
      return clientConn;
    }
    if (hostOnConnectionCb) {
      hostOnConnectionCb(hostConn); // 同期的に host 側 conn を引数に cb を呼ぶ
    } else {
      closeConnection(c, 'client'); // onConnection 未登録なら即 close（onClose は未登録なので呼ばれなくてよい）
    }
    return clientConn;
  }

  // pump: 呼出時点のキューのスナップショットだけを対象にする。
  // 順序: 全接続の client→host（index 順・積んだ順）→ その後 host→client。
  // deliverAt <= now のものだけ配信。配信または破棄したものだけキューから除く。
  function pump() {
    var count = 0;
    var upSnap = [];
    var downSnap = [];
    for (var i = 0; i < connections.length; i++) {
      var c = connections[i];
      if (!c || c.closed) continue;
      for (var j = 0; j < c.upQueue.length; j++) {
        upSnap.push({ c: c, item: c.upQueue[j] });
      }
      for (var j = 0; j < c.downQueue.length; j++) {
        downSnap.push({ c: c, item: c.downQueue[j] });
      }
    }
    function deliver(snap, receivingEnd) {
      for (var k = 0; k < snap.length; k++) {
        var entry = snap[k];
        var c = entry.c;
        var item = entry.item;
        if (item.deliverAt > now) continue; // 未到達はキューに残す（順序維持）
        var q = (receivingEnd === 'host') ? c.upQueue : c.downQueue;
        var idx = q.indexOf(item);
        if (idx >= 0) q.splice(idx, 1); // 配信または破棄したものだけをキューから除く
        var cb = (receivingEnd === 'host') ? c.hostOnData : c.clientOnData;
        if (c.closed || !cb) continue; // 端が閉じている／onData 未登録なら捨てる（件数に数えない）
        try { cb(item.data); } catch (e) {} // コールバック例外は握りつぶし残りを続行
        count++; // 配信したものだけ件数に数える
      }
    }
    deliver(upSnap, 'host');
    deliver(downSnap, 'client');
    return count;
  }

  return {
    host: {
      onConnection: function (cb) {
        hostOnConnectionCb = cb;
      },
      close: function () {
        hostClosed = true;
      }
    },
    connect: connect,
    pump: pump,
    frameTick: function () {
      now++;
    },
    pending: function () {
      var total = 0;
      for (var i = 0; i < connections.length; i++) {
        var c = connections[i];
        if (!c) continue;
        total += c.upQueue.length + c.downQueue.length;
      }
      return total;
    },
    disconnect: function (i) {
      closeConnection(connections[i], 'host');
    },
    setDelay: function (i, dir, frames) {
      var c = connections[i];
      if (!c) return;
      if (dir === 'up' || dir === 'both') c.delayUp = frames;
      if (dir === 'down' || dir === 'both') c.delayDown = frames;
    },
    setDrop: function (i, dir, flag) {
      var c = connections[i];
      if (!c) return;
      if (dir === 'up' || dir === 'both') c.dropUp = flag;
      if (dir === 'down' || dir === 'both') c.dropDown = flag;
    },
    setSendFail: function (i, side, flag) {
      var c = connections[i];
      if (!c) return;
      if (side === 'host') c.hostSendFail = flag;
      else if (side === 'client') c.clientSendFail = flag;
    },
    hostEnd: function (i) {
      var c = connections[i];
      return {
        emitData: function (data) {
          if (!c) return;
          var cb = c.hostOnData;
          if (cb) {
            try { cb(data); } catch (e) {}
          }
        },
        isClosed: function () {
          return !c || c.closed;
        }
      };
    },
    clientEnd: function (i) {
      var c = connections[i];
      return {
        emitData: function (data) {
          if (!c) return;
          var cb = c.clientOnData;
          if (cb) {
            try { cb(data); } catch (e) {}
          }
        },
        isClosed: function () {
          return !c || c.closed;
        }
      };
    }
  };
}

module.exports = { createMemLink: createMemLink };