/* ============================================================
 * roomlink.js - 部屋の生存確認（段階4-6）
 *  試合中の生存確認(client/host の hold/keepAlive)とは別。
 *  onMessage を占有するため、試合開始時は destroy して client に切り替える。
 * ============================================================ */
window.LTS = window.LTS || {};

LTS.roomlink = (function () {
  'use strict';

  var C: LTS.Config = LTS.config;
  var KEEPALIVE_INTERVAL_MS = C.KEEPALIVE_INTERVAL_SEC * 1000;
  var ROOM_KICK_MS = C.ROOM_KICK_SEC * 1000;

  function createHost(opts: LTS.RoomHostOptions): LTS.RoomHost {
    var transport = opts.transport;
    var now = opts.now;
    var onKick = opts.onKick;
    var peers: { peerId: number; lastAckAt: number; kicked: boolean }[] = [];
    var lastSendAt: number | null = null;
    var seq: number = 0;
    var destroyed: boolean = false;

    transport.onMessage(function (peerId: number, msg: LTS.Msg) {
      if (destroyed) return;
      if (msg.type !== 'keepAliveAck') return;
      for (var i = 0; i < peers.length; i++) {
        if (peers[i].peerId === peerId && !peers[i].kicked) {
          peers[i].lastAckAt = now();
          return;
        }
      }
    });

    function tick(): void {
      if (destroyed) return;
      var t = now();
      if (lastSendAt === null || t - lastSendAt >= KEEPALIVE_INTERVAL_MS) {
        seq++;
        for (var i = 0; i < peers.length; i++) {
          if (!peers[i].kicked) {
            transport.send(peers[i].peerId, { type: 'keepAlive', seq: seq });
          }
        }
        lastSendAt = t;
      }
      // (2) 応答滞りピアをキック（送信の後に判定）
      for (var i = 0; i < peers.length; i++) {
        if (!peers[i].kicked && t - peers[i].lastAckAt >= ROOM_KICK_MS) {
          peers[i].kicked = true;
          onKick?.(peers[i].peerId);
        }
      }
    }

    return {
      addPeer: function (peerId: number): void {
        if (destroyed) return;
        for (var i = 0; i < peers.length; i++) {
          if (peers[i].peerId === peerId) return;
        }
        peers.push({ peerId: peerId, lastAckAt: now(), kicked: false });
      },
      removePeer: function (peerId: number): void {
        for (var i = 0; i < peers.length; i++) {
          if (peers[i].peerId === peerId) {
            peers.splice(i, 1);
            return;
          }
        }
      },
      tick: tick,
      peerLastAckAt: function (peerId: number): number {
        for (var i = 0; i < peers.length; i++) {
          if (peers[i].peerId === peerId) return peers[i].lastAckAt;
        }
        return -1;
      },
      kickedCount: function (): number {
        var c = 0;
        for (var i = 0; i < peers.length; i++) {
          if (peers[i].kicked) c++;
        }
        return c;
      },
      destroy: function (): void {
        destroyed = true;
      }
    };
  }

  function createGuest(opts: LTS.RoomGuestOptions): LTS.RoomGuest {
    var transport = opts.transport;
    var now = opts.now;
    var onHostLost = opts.onHostLost;
    var lastRecvAt: number = now();
    var hostLostFlag: boolean = false;
    var notified: boolean = false;
    var destroyed: boolean = false;

    transport.onMessage(function (msg: LTS.Msg) {
      if (destroyed) return;
      if (msg.type !== 'keepAlive') return;
      if (typeof msg.seq !== 'number') return;
      transport.send({ type: 'keepAliveAck', seq: msg.seq });
      lastRecvAt = now();
    });

    function tick(): void {
      if (destroyed) return;
      if (!notified && now() - lastRecvAt >= C.ROOM_KICK_SEC * 1000) {
        hostLostFlag = true;
        notified = true;
        onHostLost?.();
      }
    }

    return {
      tick: tick,
      hostLost: function (): boolean {
        return hostLostFlag;
      },
      destroy: function (): void {
        destroyed = true;
      }
    };
  }

  return { createHost: createHost, createGuest: createGuest };
})();
