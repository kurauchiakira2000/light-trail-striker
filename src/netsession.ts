/* ============================================================
 * netsession.ts - ホスト端末用ネットワークセッション（段階5-8b-1）
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.netsession = (function () {
  'use strict';

  var C: LTS.Config = LTS.config;

  function createHost(opts: LTS.NetHostSessionOptions): LTS.NetHostSession {
    var destroyed = false;

    // --- 設定取得 ---
    var settings: any = opts.settings;
    var count: number = settings.count;

    // --- ループバック接続（ループバック peerId を知るため先に作成）---
    var hub = LTS.transport.createLoopbackHub();
    var conn = hub.connect();
    var loopbackPeerId: number = conn.peerId;

    // --- 検証（違反は throw）---
    // 各ゲストの yourIds の各要素は 0〜count-1 の整数
    var g = 0;
    while (g < opts.guests.length) {
      var guest = opts.guests[g];
      var y = 0;
      while (y < guest.yourIds.length) {
        var id = guest.yourIds[y];
        if (typeof id !== 'number' || !Number.isInteger(id) || id < 0 || id >= count) {
          throw new Error('netsession: guest yourIds 要素が 0〜count-1 の整数ではない');
        }
        y++;
      }
      g++;
    }

    // 同じプレイヤーIDを2つのゲストが担当しない
    var playerOwner: { [id: number]: number } = {};
    g = 0;
    while (g < opts.guests.length) {
      guest = opts.guests[g];
      y = 0;
      while (y < guest.yourIds.length) {
        id = guest.yourIds[y];
        if (playerOwner[id] !== undefined) {
          throw new Error('netsession: 同じプレイヤーIDを2つのゲストが担当している');
        }
        playerOwner[id] = g;
        y++;
      }
      g++;
    }

    // guests の peerId が重複しない
    var peerUsed: { [peerId: number]: number } = {};
    g = 0;
    while (g < opts.guests.length) {
      guest = opts.guests[g];
      if (peerUsed[guest.peerId] !== undefined) {
        throw new Error('netsession: guests の peerId が重複している');
      }
      peerUsed[guest.peerId] = g;
      g++;
    }

    // 各ゲストの peerId が opts.peerTransport.peers() に含まれる
    var transportPeers = opts.peerTransport.peers();
    g = 0;
    while (g < opts.guests.length) {
      guest = opts.guests[g];
      var found = false;
      var t = 0;
      while (t < transportPeers.length) {
        if (transportPeers[t] === guest.peerId) {
          found = true;
          break;
        }
        t++;
      }
      if (!found) {
        throw new Error('netsession: ゲストの peerId が peerTransport.peers() に含まれていない');
      }
      g++;
    }

    // ゲストの peerId がループバック peerId と一致しない
    g = 0;
    while (g < opts.guests.length) {
      guest = opts.guests[g];
      if (guest.peerId === loopbackPeerId) {
        throw new Error('netsession: ゲストの peerId がループバック peerId と一致している');
      }
      g++;
    }

    // --- localIds = 0..count-1 からゲスト担当を除いたもの（昇順）---
    var localIds: number[] = [];
    var i = 0;
    while (i < count) {
      var owned = false;
      g = 0;
      while (g < opts.guests.length) {
        guest = opts.guests[g];
        y = 0;
        while (y < guest.yourIds.length) {
          if (guest.yourIds[y] === i) {
            owned = true;
            break;
          }
          y++;
        }
        if (owned) break;
        g++;
      }
      if (!owned) {
        localIds.push(i);
      }
      i++;
    }

    // --- client を host より先に作る（host.create が init を送信するため）---
    var client = LTS.client.create({
      transport: conn.transport,
      sendAck: false,
      extrapolate: false,
      onEvent: opts.onEvent
    });

    // --- mux を作成 ---
    var muxParts: LTS.HostMuxPart[] = [
      { transport: hub.host },
      { transport: opts.peerTransport, closePeer: function (id: number) { opts.peerTransport.closePeer(id); } }
    ];
    var muxOpts: { onOther?: (peerId: number, msg: LTS.Msg) => void } | undefined = undefined;
    if (typeof opts.onOther === 'function') {
      muxOpts = { onOther: opts.onOther };
      // peerTransport の part に isGame を付ける。guest の peerId なら true、それ以外は false。
      muxParts[1].isGame = function (peerId: number): boolean {
        var g = 0;
        while (g < opts.guests.length) {
          if (opts.guests[g].peerId === peerId) return true;
          g++;
        }
        return false;
      };
    }
    var mux = LTS.netmux.createHostMux(muxParts, muxOpts);

    // --- ゲーム開始後の新規接続を拒否（keepOpen が true のときは lock しない）---
    if (opts.keepOpen !== true) {
      opts.peerTransport.lock();
    }

    // --- host の peers 配列を構築（ローカルクライアント + ゲスト）---
    var peers: LTS.HostPeer[] = [];
    peers.push({
      peerId: loopbackPeerId,
      yourIds: localIds,
      syncEveryFrame: true,
      ackRequired: false,
      remoteControl: false
    });
    g = 0;
    while (g < opts.guests.length) {
      guest = opts.guests[g];
      // 段階6-4c: autopilot===true のゲストは remoteControl:false（ホストの AI が操作する）
      var peer: LTS.HostPeer = {
        peerId: guest.peerId,
        yourIds: guest.yourIds,
        syncEveryFrame: false,
        ackRequired: true,
        remoteControl: guest.autopilot === true ? false : true
      };
      // 開始時キック: guest.kickedAtStart===true のときだけ HostPeer に kickedAtStart:true を渡す（それ以外はキー自体を付けない）
      if (guest.kickedAtStart === true) {
        peer.kickedAtStart = true;
      }
      peers.push(peer);
      g++;
    }

    // --- host.create オプションを構築（undefined のキーは付けない）---
    var hostOpts: LTS.HostOptions = {
      transport: mux,
      settings: opts.settings,
      version: LTS.config.GAME_VERSION,
      peers: peers
    };
    if (opts.syncMode !== undefined) {
      hostOpts.syncMode = opts.syncMode;
    }
    if (opts.graceCycles !== undefined) {
      hostOpts.graceCycles = opts.graceCycles;
    }
    if (opts.onKick !== undefined) {
      hostOpts.onKick = opts.onKick;
    }
    if (opts.onInRoom !== undefined) {
      hostOpts.onInRoom = opts.onInRoom;
    }
    if (opts.now !== undefined) {
      hostOpts.now = opts.now;
    }

    var host = LTS.host.create(hostOpts);

    // --- init をローカル client へ配送 ---
    hub.pump();

    // --- 1frame 進める ---
    function tick(): void {
      if (destroyed) return;
      hub.pump();
      host.tick();
      hub.pump();
      client.tick();
    }

    // --- 破棄 ---
    function destroy(): void {
      destroyed = true;
    }

    return {
      host: host,
      client: client,
      state: host.state,
      view: client.view,
      tick: tick,
      localIds: localIds,
      destroy: destroy
    };
  }

  // ---- ゲスト側：参加要求から試合表示まで ----
  function createGuest(opts: LTS.NetGuestSessionOptions): LTS.NetGuestSession {
    var destroyed = false;
    var failed = false;
    var joinReported = false;
    var joinGuest: LTS.GuestJoin | null = null;
    var client: LTS.GameClient | null = null;

    var nowFn: () => number = opts.now !== undefined
      ? opts.now
      : (typeof performance !== 'undefined' && performance.now
        ? function (): number { return performance.now(); }
        : function (): number { return Date.now(); });

    function statusString(): LTS.GuestSessionStatus {
      if (destroyed) return 'destroyed';
      if (failed) return 'failed';
      if (client === null) return 'joining';
      if (client.inited) return 'playing';
      return 'waiting';
    }

    function handleResult(r: LTS.JoinResult): void {
      if (destroyed || joinReported) return;
      joinReported = true;

      if (r.ok) {
        // welcome 受信：この関数の中で同期的に LTS.client を作成（init の取りこぼし防止）
        var onEventCb = opts.onEvent;
        var onLinkChangeCb = opts.onLinkChange;
        var onKickedMatchEndCb = opts.onKickedMatchEnd;
        var onHostLostCb = opts.onHostLost;
        var onLobbyMessageCb = opts.onLobbyMessage;

        var wrappedOnEvent = onEventCb !== undefined
          ? function (ev: LTS.GameEvent, frame: number): void { if (!destroyed) { var f = onEventCb; if (f) f(ev, frame); } }
          : undefined;
        var wrappedOnLinkChange = onLinkChangeCb !== undefined
          ? function (s: LTS.LinkState): void { if (!destroyed) { var f = onLinkChangeCb; if (f) f(s); } }
          : undefined;
        var wrappedOnKickedMatchEnd = onKickedMatchEndCb !== undefined
          ? function (): void { if (!destroyed) { var f = onKickedMatchEndCb; if (f) f(); } }
          : undefined;
        var wrappedOnHostLost = onHostLostCb !== undefined
          ? function (): void { if (!destroyed) { var f = onHostLostCb; if (f) f(); } }
          : undefined;
        var wrappedOnLobbyMessage = onLobbyMessageCb !== undefined
          ? function (msg: LTS.LobbyMessage): void { if (!destroyed) { var f = onLobbyMessageCb; if (f) f(msg); } }
          : undefined;

        var clientOpts: LTS.ClientOptions = {
          transport: opts.transport,
          sendAck: true,
          extrapolate: true,
          now: nowFn,
          onEvent: wrappedOnEvent,
          onLinkChange: wrappedOnLinkChange,
          onKickedMatchEnd: wrappedOnKickedMatchEnd,
          onHostLost: wrappedOnHostLost,
          lobbyWatch: true
        };
        if (opts.onLobbyMessage !== undefined) {
          clientOpts.onLobbyMessage = wrappedOnLobbyMessage;
        }
        client = LTS.client.create(clientOpts);

        // status は 'waiting'（client 作成済み・init 未受信）
        var joinOk: LTS.JoinResult = { ok: true };
        if (typeof r.name === 'string') { joinOk.name = r.name; }
        if (r.pending === true) { joinOk.pending = true; }
        try { opts.onJoinResult(joinOk); } catch (e) {}
      } else {
        failed = true;
        try { opts.onJoinResult(r); } catch (e) {}
      }
    }

    if (typeof LTS.netjoin !== 'object' || LTS.netjoin === null || typeof LTS.netjoin.createGuest !== 'function') {
      throw new Error('netsession: netjoin が読み込まれていない');
    }

    joinGuest = LTS.netjoin.createGuest({
      transport: opts.transport,
      version: opts.version !== undefined ? opts.version : C.GAME_VERSION,
      name: opts.name,
      now: nowFn,
      onResult: handleResult
    });

    return {
      status: function (): LTS.GuestSessionStatus { return statusString(); },
      client: function (): LTS.GameClient | null { return client; },
      view: function (): LTS.ViewState | null { return client === null ? null : client.view; },
      setInput: function (rel: LTS.RelInput): void { if (client !== null) client.setInput(rel); },
      tick: function (): void {
        if (destroyed || failed) return;
        if (client !== null) {
          client.tick();
        } else if (joinGuest !== null) {
          joinGuest.tick();
        }
      },
      destroy: function (): void {
        destroyed = true;
        if (joinGuest !== null) {
          joinGuest.destroy();
        }
      },
      notifyInRoom: function (): boolean {
        if (destroyed || failed || client === null) return false;
        if (client.linkState === 'hostDead') return false;
        try { opts.transport.send({ type: 'inRoom' }); } catch (e) { return false; }
        return true;
      },
      // ホストへ ready を送る。送れたら true（destroyed/failed/welcome 前/hostDead/不正な matchId では false）
      notifyReady: function (matchId: string): boolean {
        if (destroyed || failed || client === null) return false;
        if (client.linkState === 'hostDead') return false;
        if (typeof matchId !== 'string') return false;
        if (matchId.length < 1 || matchId.length > 64) return false;
        try { opts.transport.send({ type: 'ready', matchId: matchId }); } catch (e) { return false; }
        return true;
      },
      // ホストへ roomSet を送る。送れたら true（destroyed/failed/welcome 前/hostDead/不正な msg では false）
      // msg にあるキー(control、colorIdx)だけを持つ {type:'roomSet', ...} を送る
      sendRoomSet: function (msg: { control?: string; colorIdx?: number }): boolean {
        if (destroyed || failed || client === null) return false;
        if (client.linkState === 'hostDead') return false;
        if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) return false;
        if (msg.control === undefined && msg.colorIdx === undefined) return false;
        if (msg.control !== undefined) {
          if (typeof msg.control !== 'string' || msg.control.length < 1 || msg.control.length > 16 || !/^[A-Za-z0-9_-]+$/.test(msg.control)) return false;
        }
        if (msg.colorIdx !== undefined) {
          if (typeof msg.colorIdx !== 'number' || !Number.isInteger(msg.colorIdx) || msg.colorIdx < 0 || msg.colorIdx >= C.ROOM_COLOR_COUNT) return false;
        }
        var out: { type: 'roomSet'; control?: string; colorIdx?: number } = { type: 'roomSet' };
        if (msg.control !== undefined) out.control = msg.control;
        if (msg.colorIdx !== undefined) out.colorIdx = msg.colorIdx;
        try { opts.transport.send(out); } catch (e) { return false; }
        return true;
      }
    };
  }

  return { createHost: createHost, createGuest: createGuest };
})();
//# sourceMappingURL=netsession.js.map