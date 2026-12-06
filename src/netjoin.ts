/* ============================================================
 * netjoin.ts - 参加ハンドシェイク（段階5-7a。未使用・挙動不変）
 * ============================================================ */
window.LTS = window.LTS || {};

LTS.netjoin = (function () {
  'use strict';

  var C: LTS.Config = LTS.config;

  // ---- ホスト側：参加受付 ----

  interface PeerRec {
    state: 'pending' | 'accepted' | 'rejected' | 'closing';
    since: number;
    name: string;
    closeAt: number;
  }

  function createHost(opts: LTS.HostJoinOptions): LTS.HostJoin {
    var table: { [peerId: number]: PeerRec } = {};
    var order: number[] = [];
    var started = false;
    var destroyed = false;
    var stats: LTS.JoinStats = {
      hello: 0, accepted: 0, rejectedVersion: 0, rejectedFull: 0,
      rejectedStarted: 0, invalid: 0, ignored: 0, timeouts: 0
    };

    function ensure(peerId: number): PeerRec | null {
      var rec = table[peerId];
      if (rec) return rec;
      var peers = opts.transport.peers();
      var i = 0;
      while (i < peers.length) {
        if (peers[i] === peerId) {
          var newRec: PeerRec = { state: 'pending', since: opts.now(), name: '', closeAt: 0 };
          table[peerId] = newRec;
          return newRec;
        }
        i++;
      }
      return null;
    }

    function reject(peerId: number, rec: PeerRec, reason: LTS.JoinRejectReason): void {
      rec.state = 'rejected';
      rec.closeAt = opts.now() + C.JOIN_REJECT_LINGER_MS;
      if (reason === 'version') { stats.rejectedVersion++; }
      else if (reason === 'full') { stats.rejectedFull++; }
      else if (reason === 'started') { stats.rejectedStarted++; }
      try {
        opts.transport.send(peerId, { type: 'reject', reason: reason });
      } catch (e) {}
    }

    function onHostMessage(peerId: number, msg: unknown): void {
      if (destroyed) return;
      var rec = ensure(peerId);
      if (rec === null) return;
      if (rec.state === 'rejected' || rec.state === 'closing') {
        stats.ignored++;
        return;
      }
      var bytes: number;
      try { bytes = JSON.stringify(msg).length; } catch (e) { stats.invalid++; return; }
      var m: Record<string, unknown> = msg as Record<string, unknown>;
      // inRoom 分岐（段階5-11g-1b）：控室・試合中どちらでも受理済みゲストから inRoom を受け取る
      if (typeof msg === 'object' && msg !== null && !Array.isArray(msg) && m.type === 'inRoom') {
        if (rec.state === 'accepted') {
          var r = LTS.validate.checkUp(msg, bytes);
          if (r.ok) {
            if (opts.onInRoom) { try { opts.onInRoom(peerId); } catch (e) {} }
          } else {
            stats.invalid++;
          }
        } else {
          stats.ignored++;
        }
        return;
      }
      // 段階5-12e-1a: 受理済みゲストからの keepAliveAck を onKeepAliveAck に渡す（inRoom の流儀に合わせる）
      if (typeof msg === 'object' && msg !== null && !Array.isArray(msg) && m.type === 'keepAliveAck') {
        if (rec.state === 'accepted' && typeof opts.onKeepAliveAck === 'function') {
          var seq = m.seq;
          if (typeof seq === 'number' && Number.isInteger(seq)) {
            try { opts.onKeepAliveAck(peerId, seq); } catch (e) {}
            return;
          }
        }
        stats.ignored++;
        return;
      }
      if (typeof msg !== 'object' || msg === null || Array.isArray(msg) || typeof m.type !== 'string' || m.type !== 'hello') {
        stats.ignored++;
        return;
      }
      var r = LTS.validate.checkUp(msg, bytes);
      if (!r.ok) {
        if (r.reason === 'bad_version') {
          reject(peerId, rec, 'version');
        } else {
          stats.invalid++;
          rec.state = 'closing';
          try { opts.kick(peerId); } catch (e) {}
        }
        return;
      }
      if (rec.state === 'accepted') {
        stats.ignored++;
        return;
      }
      stats.hello++;
      var m2: { version: string; name: string } = msg as { version: string; name: string };
      var doReject: LTS.JoinRejectReason | null = null;
      if (started) {
        doReject = 'started';
      } else {
        var compatible: boolean;
        if (typeof LTS.netutil === 'object' && LTS.netutil !== null && typeof LTS.netutil.isCompatibleVersion === 'function') {
          compatible = LTS.netutil.isCompatibleVersion(m2.version, opts.version);
        } else {
          compatible = false;
        }
        if (!compatible) {
          doReject = 'version';
        } else if (order.length >= opts.maxGuests) {
          doReject = 'full';
        }
      }
      if (doReject !== null) {
        reject(peerId, rec, doReject);
        return;
      }
      rec.state = 'accepted';
      rec.name = m2.name;
      order.push(peerId);
      stats.accepted++;
      try { opts.transport.send(peerId, { type: 'welcome' }); } catch (e) {}
      if (opts.onAccept) {
        try { opts.onAccept({ peerId: peerId, name: rec.name }); } catch (e) {}
      }
    }

    opts.transport.onMessage(onHostMessage);

    function tick(): void {
      if (destroyed) return;
      var cur = opts.transport.peers();
      var curSet: { [peerId: number]: boolean } = {};
      var i = 0;
      while (i < cur.length) {
        curSet[cur[i]] = true;
        i++;
      }
      // 新規ピアを pending で登録
      i = 0;
      while (i < cur.length) {
        var pid = cur[i];
        if (!(pid in table)) {
          table[pid] = { state: 'pending', since: opts.now(), name: '', closeAt: 0 };
        }
        i++;
      }
      // 切断されたピアを table から削除
      var removeIds: number[] = [];
      for (var key in table) {
        if (!curSet[key]) {
          removeIds.push(Number(key));
        }
      }
      i = 0;
      while (i < removeIds.length) {
        var rid = removeIds[i];
        var rrec = table[rid];
        if (rrec && rrec.state === 'accepted') {
          var j = 0;
          while (j < order.length) {
            if (order[j] === rid) {
              order.splice(j, 1);
              break;
            }
            j++;
          }
          if (opts.onLeave) {
            try { opts.onLeave({ peerId: rid, name: rrec.name }); } catch (e) {}
          }
        }
        delete table[rid];
        i++;
      }
      // pending タイムアウト
      var now = opts.now();
      for (var key in table) {
        var trec = table[key];
        if (trec.state === 'pending' && now - trec.since >= C.JOIN_HELLO_TIMEOUT_SEC * 1000) {
          stats.timeouts++;
          trec.state = 'closing';
          try { opts.kick(Number(key)); } catch (e) {}
        }
      }
      // rejected の linger 期限切れ
      for (var key in table) {
        var rrec2 = table[key];
        if (rrec2.state === 'rejected' && now >= rrec2.closeAt) {
          rrec2.state = 'closing';
          try { opts.kick(Number(key)); } catch (e) {}
        }
      }
    }

    return {
      tick: tick,
      accepted: function (): LTS.JoinGuestInfo[] {
        var result: LTS.JoinGuestInfo[] = [];
        var i2 = 0;
        while (i2 < order.length) {
          var pid2 = order[i2];
          var trec2 = table[pid2];
          if (trec2 && trec2.state === 'accepted') {
            result.push({ peerId: pid2, name: trec2.name });
          }
          i2++;
        }
        return result;
      },
      start: function (): void { started = true; },
      reopen: function (): void {
        if (destroyed) return;
        started = false;
        opts.transport.onMessage(onHostMessage);
      },
      destroy: function (): void { destroyed = true; },
      stats: function (): LTS.JoinStats {
        return {
          hello: stats.hello, accepted: stats.accepted,
          rejectedVersion: stats.rejectedVersion, rejectedFull: stats.rejectedFull,
          rejectedStarted: stats.rejectedStarted, invalid: stats.invalid,
          ignored: stats.ignored, timeouts: stats.timeouts
        };
      }
    };
  }

  // ---- ゲスト側：参加要求 ----

  function createGuest(opts: LTS.GuestJoinOptions): LTS.GuestJoin {
    var resolved = false;
    var destroyed = false;
    var startedAt = opts.now();

    function finish(r: LTS.JoinResult): void {
      if (resolved || destroyed) return;
      resolved = true;
      try { opts.onResult(r); } catch (e) {}
    }

    opts.transport.onMessage(function (msg: unknown): void {
      if (destroyed || resolved) return;
      var bytes: number;
      try { bytes = JSON.stringify(msg).length; } catch (e) { return; }
      var r = LTS.validate.checkDown(msg, bytes);
      if (!r.ok) return;
      var m: { type?: string; reason?: string } = msg as { type?: string; reason?: string };
      if (m.type === 'welcome') {
        finish({ ok: true });
      } else if (m.type === 'reject') {
        finish({ ok: false, reason: m.reason as LTS.JoinRejectReason | 'closed' | 'timeout' });
      }
    });

    opts.transport.onClose(function (): void {
      finish({ ok: false, reason: 'closed' });
    });

    try {
      opts.transport.send({ type: 'hello', version: opts.version, name: opts.name });
    } catch (e) {
      finish({ ok: false, reason: 'closed' });
    }

    return {
      tick: function (): void {
        if (resolved || destroyed) return;
        if (opts.now() - startedAt >= C.JOIN_WELCOME_TIMEOUT_SEC * 1000) {
          finish({ ok: false, reason: 'timeout' });
        }
      },
      destroy: function (): void { destroyed = true; }
    };
  }

  return { createHost: createHost, createGuest: createGuest };
})();