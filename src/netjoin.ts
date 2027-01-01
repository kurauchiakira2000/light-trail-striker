/* ============================================================
 * netjoin.ts - 参加ハンドシェイク（段階5-7a）
 * ============================================================ */
window.LTS = window.LTS || {};

LTS.netjoin = (function () {
  'use strict';

  var C: LTS.Config = LTS.config;

  // ---- ホスト側：参加受付 ----

  interface PeerRec {
    state: 'pending' | 'accepted' | 'rejected' | 'closing' | 'held';
    since: number;
    name: string;
    closeAt: number;
  }

  function createHost(opts: LTS.HostJoinOptions): LTS.HostJoin {
    var table: { [peerId: number]: PeerRec } = {};
    var order: number[] = [];
    var heldOrder: number[] = [];  // 保留になった順（pendingList の到着順）
    var started = false;
    var destroyed = false;
    var stats: LTS.JoinStats = {
      hello: 0, accepted: 0, rejectedVersion: 0, rejectedFull: 0,
      rejectedStarted: 0, rejectedDuplicate: 0, invalid: 0, ignored: 0, timeouts: 0, pending: 0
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
      else if (reason === 'duplicate') { stats.rejectedDuplicate++; }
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
        // 段階6-6: 保留中(held)の接続からの keepAliveAck を onHeldKeepAliveAck に渡す（seq が整数のときのみ。未指定・非整数は従来どおり ignored++）
        if (rec.state === 'held' && typeof opts.onHeldKeepAliveAck === 'function') {
          var hseq = m.seq;
          if (typeof hseq === 'number' && Number.isInteger(hseq)) {
            try { opts.onHeldKeepAliveAck(peerId, hseq); } catch (e) {}
            return;
          }
        }
        stats.ignored++;
        return;
      }
      // 段階6-4b: 受理済みゲストからの roomSet を onRoomSet に渡す（checkUp で検証済みのみ。不正なら invalid++、キックしない）
      if (typeof msg === 'object' && msg !== null && !Array.isArray(msg) && m.type === 'roomSet') {
        if (rec.state === 'accepted' && typeof opts.onRoomSet === 'function') {
          var vr = LTS.validate.checkUp(msg, bytes);
          if (vr.ok) {
            var out: { control?: string; colorIdx?: number } = {};
            if (typeof m.control === 'string') {
              out.control = m.control;
            }
            if (typeof m.colorIdx === 'number') {
              out.colorIdx = m.colorIdx;
            }
            try { opts.onRoomSet(peerId, out); } catch (e) {}
          } else {
            stats.invalid++;
          }
        } else {
          stats.ignored++;
        }
        return;
      }
      // 段階6-5b: 受理済みゲストからの ready を onReady に渡す（checkUp で検証済みのみ。不正なら invalid++、キックしない）
      if (typeof msg === 'object' && msg !== null && !Array.isArray(msg) && m.type === 'ready') {
        if (rec.state === 'accepted' && typeof opts.onReady === 'function') {
          var rr = LTS.validate.checkUp(msg, bytes);
          if (rr.ok) {
            try { opts.onReady(peerId, m.matchId as string); } catch (e) {}
          } else {
            stats.invalid++;
          }
        } else {
          stats.ignored++;
        }
        return;
      }
      if (typeof msg !== 'object' || msg === null || Array.isArray(msg) || typeof m.type !== 'string' || m.type !== 'hello') {
        stats.ignored++;
        return;
      }
      r = LTS.validate.checkUp(msg, bytes);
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
      if (rec.state === 'accepted' || rec.state === 'held') {
        stats.ignored++;
        return;
      }
      stats.hello++;
      var m2: { version: string; name: string } = msg as { version: string; name: string };
      var doReject: LTS.JoinRejectReason | null = null;
      var finalName = m2.name;
      var nameChanged = false;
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
        } else if (typeof opts.holdFullWhen === 'function' && opts.holdFullWhen()) {
          // holdFullWhen が真：保留せず 'full' で拒否（バージョン照合後、保留処理の前）
          reject(peerId, rec, 'full');
          return;
        } else if (typeof opts.holdWhen === 'function' && opts.holdWhen()) {
          // バージョンが合う hello を保留にする（満席判定・名前解決は行わない）
          rec.state = 'held';
          rec.name = m2.name;
          stats.pending++;
          heldOrder.push(peerId);
          try { opts.transport.send(peerId, { type: 'welcome', pending: true, name: rec.name }); } catch (e) {}
          if (opts.onPending) {
            try { opts.onPending({ peerId: peerId, name: rec.name }); } catch (e) {}
          }
          return;
        } else if (order.length >= opts.maxGuests) {
          doReject = 'full';
        }
      }
      if (doReject !== null) {
        reject(peerId, rec, doReject);
        return;
      }
      if (typeof opts.usedNames === 'function' && typeof LTS.netutil === 'object' && LTS.netutil !== null && typeof LTS.netutil.resolveGuestName === 'function') {
        var resolved = LTS.netutil.resolveGuestName(m2.name, opts.usedNames());
        if (!resolved.ok) {
          if (resolved.reason === 'duplicate') {
            reject(peerId, rec, 'duplicate');
            return;
          }
          // 'invalid'：通常到達しない（checkUp で名前不正は既に除外）。reject は送らずキックする。
          rec.state = 'closing';
          try { opts.kick(peerId); } catch (e) {}
          return;
        }
        if (resolved.changed) {
          finalName = resolved.name;
          nameChanged = true;
        }
      }
      rec.state = 'accepted';
      rec.name = finalName;
      order.push(peerId);
      stats.accepted++;
      var welcomeMsg: { type: 'welcome'; name?: string } = { type: 'welcome' };
      if (nameChanged) {
        welcomeMsg.name = rec.name;
      }
      try { opts.transport.send(peerId, welcomeMsg); } catch (e) {}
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
        } else if (rrec && rrec.state === 'held') {
          var j2 = 0;
          while (j2 < heldOrder.length) {
            if (heldOrder[j2] === rid) {
              heldOrder.splice(j2, 1);
              break;
            }
            j2++;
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
      pendingList: function (): LTS.JoinGuestInfo[] {
        var result: LTS.JoinGuestInfo[] = [];
        var i2 = 0;
        while (i2 < heldOrder.length) {
          var pid2 = heldOrder[i2];
          var trec2 = table[pid2];
          if (trec2 && trec2.state === 'held') {
            result.push({ peerId: pid2, name: trec2.name });
          }
          i2++;
        }
        return result;
      },
      promote: function (peerId: number): boolean {
        if (destroyed) return false;
        var rec = table[peerId];
        if (!rec || rec.state !== 'held') return false;
        if (order.length >= opts.maxGuests) return false;
        var finalName = rec.name;
        if (typeof opts.usedNames === 'function' && typeof LTS.netutil === 'object' && LTS.netutil !== null && typeof LTS.netutil.resolveGuestName === 'function') {
          var resolved = LTS.netutil.resolveGuestName(rec.name, opts.usedNames());
          if (!resolved.ok) {
            if (resolved.reason === 'duplicate') {
              // 段階7-B7: 「ゲストN」形式でない重複名は拒否して要求を取り消す（保留からも外す）
              reject(peerId, rec, 'duplicate');
              var hi = 0;
              while (hi < heldOrder.length) {
                if (heldOrder[hi] === peerId) {
                  heldOrder.splice(hi, 1);
                  break;
                }
                hi = hi + 1;
              }
              return false;
            }
            // 不正（通常到達しない）→ held のまま、失敗
            return false;
          }
          if (resolved.changed) {
            finalName = resolved.name;
          }
        }
        rec.state = 'accepted';
        rec.name = finalName;
        order.push(peerId);
        stats.accepted++;
        if (opts.onAccept) {
          try { opts.onAccept({ peerId: peerId, name: rec.name }); } catch (e) {}
        }
        return true;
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
          rejectedStarted: stats.rejectedStarted, rejectedDuplicate: stats.rejectedDuplicate,
          invalid: stats.invalid, ignored: stats.ignored, timeouts: stats.timeouts,
          pending: stats.pending
        };
      },
      feed: function (peerId: number, msg: unknown): void {
        onHostMessage(peerId, msg);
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
      var m: { type?: string; reason?: string; name?: string; pending?: boolean } = msg as { type?: string; reason?: string; name?: string; pending?: boolean };
      if (m.type === 'welcome') {
        var result: LTS.JoinResult = { ok: true };
        if (m.pending === true) { result.pending = true; }
        if (typeof m.name === 'string') { result.name = m.name; }
        finish(result);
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