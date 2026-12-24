/* ============================================================
 * peertransport.js - PeerLink 上の Transport 実装（段階5-6a）
 * PeerLinkConn / PeerLinkHost（PeerJS 非依存）をラップし、
 * HostTransport / ClientTransport を提供する。
 * ============================================================ */
window.LTS = window.LTS || {};

LTS.peertransport = (function () {
  'use strict';

  var C: LTS.Config = LTS.config;

  // ---- 統計の初期化（全項目0） ----
  function newStats(): LTS.PeerTransportStats {
    return {
      sent: 0,
      received: 0,
      maxSentLen: 0,
      maxRecvLen: 0,
      badJson: 0,
      oversize: 0,
      sendErrors: 0,
      callbackErrors: 0,
      rejectedConn: 0
    };
  }

  // 統計のコピー（オブジェクトスプレッド禁止のため各項目を個別に代入）
  function statsCopy(stats: LTS.PeerTransportStats): LTS.PeerTransportStats {
    var out: LTS.PeerTransportStats;
    out = {
      sent: stats.sent,
      received: stats.received,
      maxSentLen: stats.maxSentLen,
      maxRecvLen: stats.maxRecvLen,
      badJson: stats.badJson,
      oversize: stats.oversize,
      sendErrors: stats.sendErrors,
      callbackErrors: stats.callbackErrors,
      rejectedConn: stats.rejectedConn
    };
    return out;
  }

  // ---- 受信データのパース ----
  // data が string でない / maxLen を超える / JSON.parse に失敗したら {ok:false}。
  // 成功したら {ok:true, msg}。
  function parseIncoming(data: unknown, maxLen: number, stats: LTS.PeerTransportStats): { ok: boolean; msg?: unknown } {
    if (typeof data !== 'string') {
      stats.badJson++;
      return { ok: false };
    }
    if (data.length > maxLen) {
      stats.oversize++;
      return { ok: false };
    }
    stats.received++;
    if (data.length > stats.maxRecvLen) {
      stats.maxRecvLen = data.length;
    }
    try {
      return { ok: true, msg: JSON.parse(data) };
    } catch (e) {
      stats.badJson++;
      return { ok: false };
    }
  }

  // ---- 送信 ----
  // JSON.stringify の例外・undefined、conn.send の例外を捕捉して sendErrors を増やす。
  // 成功したら sent++ と maxSentLen を更新して true を返す。
  function safeSend(conn: LTS.PeerLinkConn, msg: unknown, stats: LTS.PeerTransportStats): boolean {
    var s: string | undefined;
    try {
      s = JSON.stringify(msg);
    } catch (e) {
      stats.sendErrors++;
      return false;
    }
    if (s === undefined) {
      stats.sendErrors++;
      return false;
    }
    try {
      conn.send(s);
    } catch (e) {
      stats.sendErrors++;
      return false;
    }
    stats.sent++;
    if (s.length > stats.maxSentLen) {
      stats.maxSentLen = s.length;
    }
    return true;
  }

  // ---- ホスト側トランスポート ----
  function createHostTransport(opts: LTS.PeerHostOptions): LTS.PeerHostTransport {
    var maxRecvLen: number = (opts.maxRecvLen !== undefined) ? opts.maxRecvLen : C.MAX_MSG_BYTES_UP;
    var nextPeerId: number = (opts.firstPeerId !== undefined) ? opts.firstPeerId : 1;
    var locked: boolean = false;
    var conns: { [peerId: number]: LTS.PeerLinkConn } = {};   // 切断後は delete
    var order: number[] = [];                                   // 昇順維持
    var closed: { [peerId: number]: boolean } = {};             // 切断通知済みフラグ
    var hostOnMessage: ((peerId: number, msg: LTS.Msg) => void) | undefined = undefined;
    var hostOnPeerClose: ((peerId: number) => void) | undefined = undefined;
    var onOpenCb: ((peerId: number) => void) | undefined = undefined;
    var stats: LTS.PeerTransportStats = newStats();

    // peerId の接続を解除し、onPeerClose を1回だけ呼ぶ。
    function handleClose(peerId: number): void {
      if (!conns[peerId] || closed[peerId]) return;
      closed[peerId] = true;
      delete conns[peerId];
      // order から除去（昇順はそのまま維持）
      for (var i = 0; i < order.length; i++) {
        if (order[i] === peerId) {
          order.splice(i, 1);
          break;
        }
      }
      if (hostOnPeerClose) {
        try {
          hostOnPeerClose(peerId);
        } catch (e) {
          stats.callbackErrors++;
        }
      }
    }

    opts.host.onConnection(function (conn: LTS.PeerLinkConn) {
      if (locked) {
        stats.rejectedConn++;
        try {
          conn.close();
        } catch (e) {
        }
        return;
      }
      var peerId: number = nextPeerId++;
      conns[peerId] = conn;
      // order へ昇順で挿入（nextPeerId は単調増加なので重複しない）
      var insertIdx: number = order.length;
      for (var i = 0; i < order.length; i++) {
        if (order[i] > peerId) {
          insertIdx = i;
          break;
        }
      }
      order.splice(insertIdx, 0, peerId);

      conn.onData(function (data: unknown) {
        if (!conns[peerId]) return;   // 切断後は無視
        var r = parseIncoming(data, maxRecvLen, stats);
        if (!r.ok) return;
        if (!hostOnMessage) return;   // 未設定なら捨てる
        try {
          hostOnMessage(peerId, r.msg as LTS.Msg);
        } catch (e) {
          stats.callbackErrors++;
        }
      });
      conn.onClose(function () {
        handleClose(peerId);
      });
      if (onOpenCb) {
        try {
          onOpenCb(peerId);
        } catch (e) {
          stats.callbackErrors++;
        }
      }
    });

    var transport: LTS.PeerHostTransport = {
      send: function (peerId: number, msg: LTS.Msg): void {
        var conn = conns[peerId];
        if (!conn) return;
        safeSend(conn, msg, stats);
      },
      broadcast: function (msg: LTS.Msg): void {
        for (var i = 0; i < order.length; i++) {
          var conn = conns[order[i]];
          if (!conn) continue;
          safeSend(conn, msg, stats);
        }
      },
      onMessage: function (cb: (peerId: number, msg: LTS.Msg) => void): void {
        hostOnMessage = cb;
      },
      onPeerClose: function (cb: (peerId: number) => void): void {
        hostOnPeerClose = cb;
      },
      peers: function (): number[] {
        var copy: number[] = [];
        for (var i = 0; i < order.length; i++) {
          copy.push(order[i]);
        }
        return copy;
      },
      closePeer: function (peerId: number): void {
        var conn = conns[peerId];
        if (conn) {
          try {
            conn.close();
          } catch (e) {
          }
          handleClose(peerId);   // handleClose 内で二重通知しない
        }
      },
      lock: function (): void {
        locked = true;
      },
      unlock: function (): void {
        locked = false;
      },
      onPeerOpen: function (cb: (peerId: number) => void): void {
        onOpenCb = cb;
      },
      // 段階7-1a: 経路・RTT 取得（未使用・挙動不変。後段で wiring する）
      getRoute: function (peerId: number, cb: (info: LTS.RouteInfo) => void): void {
        'use strict';
        var called = false;
        function finish(info: LTS.RouteInfo): void {
          if (called) { return; }
          called = true;
          try { cb(info); } catch (e) { stats.callbackErrors++; }
        }
        var conn = conns[peerId];
        if (!conn || typeof conn.getRoute !== 'function') {
          finish({ route: null, rttMs: null });
          return;
        }
        conn.getRoute(function (info: LTS.RouteInfo): void {
          // 完了前にそのピアが切断された場合は null
          if (!conns[peerId]) {
            finish({ route: null, rttMs: null });
            return;
          }
          finish(info);
        });
      },
      stats: function (): LTS.PeerTransportStats {
        return statsCopy(stats);
      }
    };
    return transport;
  }

  // ---- クライアント側トランスポート ----
  function createClientTransport(opts: LTS.PeerClientOptions): LTS.PeerClientTransport {
    var maxRecvLen: number = (opts.maxRecvLen !== undefined) ? opts.maxRecvLen : C.MAX_MSG_BYTES_DOWN;
    var cbMsg: ((msg: LTS.Msg) => void) | undefined = undefined;
    var cbClose: (() => void) | undefined = undefined;
    var closedFlag: boolean = false;
    var stats: LTS.PeerTransportStats = newStats();

    opts.conn.onData(function (data: unknown) {
      if (closedFlag) return;
      var r = parseIncoming(data, maxRecvLen, stats);
      if (!r.ok) return;
      if (!cbMsg) return;
      try {
        cbMsg(r.msg as LTS.Msg);
      } catch (e) {
        stats.callbackErrors++;
      }
    });
    opts.conn.onClose(function () {
      if (closedFlag) return;
      closedFlag = true;
      if (cbClose) {
        try {
          cbClose();
        } catch (e) {
          stats.callbackErrors++;
        }
      }
    });

    var transport: LTS.PeerClientTransport = {
      send: function (msg: LTS.Msg): void {
        if (closedFlag) return;
        safeSend(opts.conn, msg, stats);
      },
      onMessage: function (cb: (msg: LTS.Msg) => void): void {
        cbMsg = cb;
      },
      onClose: function (cb: () => void): void {
        cbClose = cb;
      },
      stats: function (): LTS.PeerTransportStats {
        return statsCopy(stats);
      }
    };
    return transport;
  }

  return {
    createHostTransport: createHostTransport,
    createClientTransport: createClientTransport
  };
})();
