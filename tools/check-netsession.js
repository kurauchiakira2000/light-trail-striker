// tools/check-netsession.js — netsession（段階5-8b-1）の契約テスト
// 使い方: node tools/check-netsession.js
// src / js / index.html は変更しない。tools/ のみ。
'use strict';

const path = require('path');
const netsim = require('./netsim');
netsim.loadLTS();
require(path.join(__dirname, '..', 'js', 'peertransport.js'));
require(path.join(__dirname, '..', 'js', 'netmux.js'));
require(path.join(__dirname, '..', 'js', 'netsession.js'));
const { createMemLink } = require('./memlink');
const { mulberry32 } = netsim;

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

function pickResult(r) {
  return { frame: r.frame, ended: r.ended, winner: r.winner, personalities: r.personalities, crashes: r.crashes };
}

// remoteIds のプレイヤーは入力を送らない（take()=0 で直進）、それ以外は CPU の raw 基準。
// netsim.summaryOf と pickResult と同じキー・同じ順序で返す。
function runRawRemote(count, seed, remoteIds) {
  LTS.rng.setSource(mulberry32(seed * 100 + count));
  var state = LTS.game.createGame(makeSettings(count));
  var remote = {
    has: function (id) { return remoteIds.indexOf(id) >= 0; },
    take: function () { return 0; }
  };
  while (!state.ended && state.frame < 100000) {
    if (LTS.game.beginFrame(state)) LTS.game.advance(state, LTS.driver.collectCommands(state, remote));
    state.events.length = 0;
  }
  return pickResult({ frame: state.frame, ended: state.ended, winner: state.winner ? state.winner.id : null,
    personalities: state.players.map(function (p) { return p.personality; }),
    crashes: (state.crashLog || []).map(function (c) { return [c.frame, c.id, c.cause]; }) });
}

function runNet(opts) {
  var count = opts.count;
  var seed = opts.seed;
  var guestIds = opts.guestIds;
  var syncMode = opts.syncMode !== undefined ? opts.syncMode : 'strict';
  var faultScript = opts.faultScript;
  var maxNetFrames = opts.maxNetFrames !== undefined ? opts.maxNetFrames : 30 * 60 * 20;
  var peerFirstId = opts.peerFirstId !== undefined ? opts.peerFirstId : 100;

  LTS.rng.setSource(mulberry32(seed * 100 + count));
  var clk = { v: 0 };
  var ml = createMemLink();
  var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: peerFirstId });

  var guestCount = guestIds.length;
  var clients = [];
  var linkHistory = [];
  var hostLost = [];
  var g = 0;
  while (g < guestCount) {
    var conn = ml.connect();
    var transport = LTS.peertransport.createClientTransport({ conn: conn });
    linkHistory.push([]);
    hostLost.push(0);
    let gi = g;
    var client = LTS.client.create({
      transport: transport,
      sendAck: true,
      extrapolate: false,
      onLinkChange: function (s) { linkHistory[gi].push(s); },
      onHostLost: function () { hostLost[gi]++; }
    });
    clients.push(client);
    g++;
  }

  ml.pump();

  var events = [];
  var kicks = [];
  var guestSlots = [];
  g = 0;
  while (g < guestCount) {
    var guestPeerId = peerT.peers()[g];
    guestSlots.push({ peerId: guestPeerId, yourIds: guestIds[g] });
    g++;
  }



  var sess = LTS.netsession.createHost({
    settings: opts.settings,
    peerTransport: peerT,
    guests: guestSlots,
    onEvent: function (ev, f) { events.push(ev); },
    onKick: function (p, ids) { kicks.push({ peerId: p, ids: ids.slice() }); },
    syncMode: syncMode,
    now: function () { return clk.v; }
  });

  ml.pump();

  // init は createHost 直後の ml.pump() で届く（initCycles 事前ループは削除）
  var allInited = sess.client.inited;
  var gg2 = 0;
  while (gg2 < guestCount) {
    if (!clients[gg2].inited) { allInited = false; break; }
    gg2++;
  }
  if (!allInited) {
    console.log('✘ runNet: client.inited が true にならない（init 往復の事前ループを削除）');
    process.exit(1);
  }

  var netFrames = 0;
  var timedOut = false;
  var endedExtraLoops = 0;
  var hostEnded = false;
  var pingSeen = [];

  for (var netFrame = 0; netFrame < maxNetFrames; netFrame++) {
    netFrames = netFrame + 1;
    ml.frameTick();
    ml.pump();
    sess.tick();
    clk.v += 33;
    ml.pump();
    g = 0;
    while (g < guestCount) {
      clients[g].tick();
      ml.pump();
      g++;
    }
    // pings の採取
    g = 0;
    while (g < guestCount) {
      var ps = clients[g].pings;
      var k = 0;
      while (k < ps.length) {
        if (ps[k] >= 0) {
          pingSeen.push({ guest: g, player: k, ping: ps[k] });
        }
        k++;
      }
      g++;
    }
    if (faultScript) {
      faultScript(netFrame, { sess: sess, ml: ml, peerT: peerT, clients: clients });
    }
    if (sess.state.ended && !hostEnded) {
      hostEnded = true;
      endedExtraLoops = 0;
    }
    if (hostEnded) {
      endedExtraLoops++;
      if (endedExtraLoops >= 5) break;
    }
  }
  if (netFrames >= maxNetFrames) timedOut = true;

  var summary = {
    frame: sess.state.frame,
    ended: sess.state.ended,
    winner: sess.state.winner ? sess.state.winner.id : null,
    personalities: sess.state.players.map(function(p) { return p.personality; }),
    crashes: (sess.state.crashLog || []).map(function(c) { return [c.frame, c.id, c.cause]; })
  };



  return {
    sess: sess,
    ml: ml,
    peerT: peerT,
    clients: clients,
    linkHistory: linkHistory,
    hostLost: hostLost,
    events: events,
    kicks: kicks,
    frame: summary.frame,
    ended: summary.ended,
    winner: summary.winner,
    personalities: summary.personalities,
    crashes: summary.crashes,
    timedOut: timedOut,
    pingSeen: pingSeen
  };
}

// ============================================================
// N-1 構成と検証
// ============================================================
countGroup('N-1 構成と検証', function () {
  // N-1a) 正常: count=3、ゲスト2人 [[1],[2]] → sess.localIds が [0]。
  (function () {
    var settings = makeSettings(3);
    var ml = createMemLink();
    var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
    ml.connect(); ml.connect();
    ml.pump();
    var sess = LTS.netsession.createHost({
      settings: settings,
      peerTransport: peerT,
      guests: [
        { peerId: peerT.peers()[0], yourIds: [1] },
        { peerId: peerT.peers()[1], yourIds: [2] }
      ],
      onEvent: function () {},
      onKick: function () {},
      syncMode: 'strict',
      now: function () { return 0; }
    });
    check(JSON.stringify(sess.localIds) === JSON.stringify([0]), 'N-1a localIds=[0] (実際=' + JSON.stringify(sess.localIds) + ')');
    check(sess.localIds.length > 0, 'N-1a 空振り防止(localIds)');
  })();

  // N-1a2) ゲスト1人 [[1,2]] → [0]。
  (function () {
    var settings = makeSettings(3);
    var ml = createMemLink();
    var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
    ml.connect();
    ml.pump();
    var sess = LTS.netsession.createHost({
      settings: settings,
      peerTransport: peerT,
      guests: [{ peerId: peerT.peers()[0], yourIds: [1, 2] }],
      onEvent: function () {}, onKick: function () {},
      syncMode: 'strict', now: function () { return 0; }
    });
    check(JSON.stringify(sess.localIds) === JSON.stringify([0]), 'N-1a2 localIds=[0] (実際=' + JSON.stringify(sess.localIds) + ')');
    check(sess.localIds.length > 0, 'N-1a2 空振り防止(localIds)');
  })();

  // N-1a3) ゲスト無し → [0,1,2]。
  (function () {
    var settings = makeSettings(3);
    var ml = createMemLink();
    var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
    var sess = LTS.netsession.createHost({
      settings: settings,
      peerTransport: peerT,
      guests: [],
      onEvent: function () {}, onKick: function () {},
      syncMode: 'strict', now: function () { return 0; }
    });
    check(JSON.stringify(sess.localIds) === JSON.stringify([0, 1, 2]), 'N-1a3 localIds=[0,1,2] (実際=' + JSON.stringify(sess.localIds) + ')');
    check(sess.localIds.length > 0, 'N-1a3 空振り防止(localIds)');
  })();

  // N-1b) throw すること
  (function () {
    // yourIds に 3（範囲外, count=3）
    (function () {
      var settings = makeSettings(3);
      var ml = createMemLink();
      var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
      ml.connect(); ml.pump();
      var ex = null;
      try {
        LTS.netsession.createHost({
          settings: settings, peerTransport: peerT,
          guests: [{ peerId: peerT.peers()[0], yourIds: [3] }],
          onEvent: function () {}, onKick: function () {}, syncMode: 'strict', now: function () { return 0; }
        });
      } catch (e) { ex = e; }
      check(ex !== null && String(ex).indexOf('netsession:') >= 0 && String(ex).indexOf('0〜count-1 の整数') >= 0, 'N-1b yourIds=3 throw (メッセージ=' + (ex ? ex.message : 'なし') + ')');
    })();

    // -1
    (function () {
      var settings = makeSettings(3);
      var ml = createMemLink();
      var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
      ml.connect(); ml.pump();
      var ex = null;
      try {
        LTS.netsession.createHost({
          settings: settings, peerTransport: peerT,
          guests: [{ peerId: peerT.peers()[0], yourIds: [-1] }],
          onEvent: function () {}, onKick: function () {}, syncMode: 'strict', now: function () { return 0; }
        });
      } catch (e) { ex = e; }
      check(ex !== null && String(ex).indexOf('netsession:') >= 0 && String(ex).indexOf('0〜count-1 の整数') >= 0, 'N-1b yourIds=-1 throw (メッセージ=' + (ex ? ex.message : 'なし') + ')');
    })();

    // 1.5
    (function () {
      var settings = makeSettings(3);
      var ml = createMemLink();
      var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
      ml.connect(); ml.pump();
      var ex = null;
      try {
        LTS.netsession.createHost({
          settings: settings, peerTransport: peerT,
          guests: [{ peerId: peerT.peers()[0], yourIds: [1.5] }],
          onEvent: function () {}, onKick: function () {}, syncMode: 'strict', now: function () { return 0; }
        });
      } catch (e) { ex = e; }
      check(ex !== null && String(ex).indexOf('netsession:') >= 0 && String(ex).indexOf('0〜count-1 の整数') >= 0, 'N-1b yourIds=1.5 throw (メッセージ=' + (ex ? ex.message : 'なし') + ')');
    })();

    // プレイヤー1を2人が担当
    (function () {
      var settings = makeSettings(3);
      var ml = createMemLink();
      var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
      ml.connect(); ml.connect(); ml.pump();
      var ex = null;
      try {
        LTS.netsession.createHost({
          settings: settings, peerTransport: peerT,
          guests: [
            { peerId: peerT.peers()[0], yourIds: [1] },
            { peerId: peerT.peers()[1], yourIds: [1] }
          ],
          onEvent: function () {}, onKick: function () {}, syncMode: 'strict', now: function () { return 0; }
        });
      } catch (e) { ex = e; }
      check(ex !== null && String(ex).indexOf('netsession:') >= 0 && String(ex).indexOf('2つのゲストが担当') >= 0, 'N-1b 同じプレイヤーIDを2人が担当 throw (メッセージ=' + (ex ? ex.message : 'なし') + ')');
    })();

    // 同じ peerId を2ゲストに指定（ml.connect() で peerId 100 を peers に入れてから指定）
    (function () {
      var settings = makeSettings(3);
      var ml = createMemLink();
      var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
      ml.connect(); ml.pump();
      var ex = null;
      try {
        LTS.netsession.createHost({
          settings: settings, peerTransport: peerT,
          guests: [
            { peerId: 100, yourIds: [1] },
            { peerId: 100, yourIds: [2] }
          ],
          onEvent: function () {}, onKick: function () {}, syncMode: 'strict', now: function () { return 0; }
        });
      } catch (e) { ex = e; }
      check(ex !== null && String(ex).indexOf('netsession:') >= 0 && String(ex).indexOf('peerId が重複') >= 0, 'N-1b 同じ peerId を2ゲストに指定 throw (メッセージ=' + (ex ? ex.message : 'なし') + ')');
    })();

    // peerTransport.peers() に無い peerId(999)
    (function () {
      var settings = makeSettings(3);
      var ml = createMemLink();
      var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
      ml.connect(); ml.pump();
      var ex = null;
      try {
        LTS.netsession.createHost({
          settings: settings, peerTransport: peerT,
          guests: [{ peerId: 999, yourIds: [1] }],
          onEvent: function () {}, onKick: function () {}, syncMode: 'strict', now: function () { return 0; }
        });
      } catch (e) { ex = e; }
      check(ex !== null && String(ex).indexOf('netsession:') >= 0 && String(ex).indexOf('peers() に含まれていない') >= 0, 'N-1b peerId=999 throw (メッセージ=' + (ex ? ex.message : 'なし') + ')');
    })();

    // ループバック peerId と同じ peerId（ml.connect() で peers=[1] にしてから peerId 1 を指定）
    (function () {
      var settings = makeSettings(3);
      var ml = createMemLink();
      var hub = LTS.transport.createLoopbackHub();
      var loopbackPeerId = hub.connect().peerId;
      if (typeof loopbackPeerId !== 'number') {
        console.log('✘ N-1b loopbackPeerId が Number ではない (実際=' + String(loopbackPeerId) + ')');
        process.exit(1);
      }
      check(loopbackPeerId === 1, 'N-1b loopback peerId が 1 (実際=' + loopbackPeerId + ')');
      var peerT2 = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 1 });
      ml.connect(); ml.pump();
      var ex = null;
      try {
        LTS.netsession.createHost({
          settings: settings, peerTransport: peerT2,
          guests: [{ peerId: 1, yourIds: [1] }],
          onEvent: function () {}, onKick: function () {}, syncMode: 'strict', now: function () { return 0; }
        });
      } catch (e) { ex = e; }
      check(ex !== null && String(ex).indexOf('netsession:') >= 0 && String(ex).indexOf('ループバック peerId と一致') >= 0, 'N-1b ループバックpeerIdと同じ throw (メッセージ=' + (ex ? ex.message : 'なし') + ')');
    })();
  })();

  // N-1c) lock: 新たに ml.connect() した接続は即 close
  (function () {
    var settings = makeSettings(3);
    var ml = createMemLink();
    var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
    ml.connect(); ml.pump();
    var sess = LTS.netsession.createHost({
      settings: settings, peerTransport: peerT,
      guests: [{ peerId: peerT.peers()[0], yourIds: [1] }],
      onEvent: function () {}, onKick: function () {}, syncMode: 'strict', now: function () { return 0; }
    });
    ml.connect();
    ml.pump();
    if (ml.clientEnd(1) === undefined) {
      console.log('✘ N-1c clientEnd(1) が存在しない（2本目の接続）');
      process.exit(1);
    }
    check(ml.clientEnd(1).isClosed() === true, 'N-1c 新規接続は即 close (isClosed=' + ml.clientEnd(1).isClosed() + ')');
    check(peerT.stats().rejectedConn === 1, 'N-1c rejectedConn===1 (実際=' + peerT.stats().rejectedConn + ')');
    check(peerT.stats().rejectedConn > 0, 'N-1c 空振り防止(rejectedConn)');
    var peersAfter = peerT.peers();
    check(peersAfter.length === 1, 'N-1c peers() は作成時から増えない (実際=' + peersAfter.length + ')');
    check(peersAfter.length > 0, 'N-1c 空振り防止(peersAfter)');
  })();
});

// ============================================================
// N-2z ゲストなし (raw 完全一致)
// ============================================================
countGroup('N-2z ゲストなし', function () {
  var settings = makeSettings(3);
  var raw = netsim.runRaw(3, 1);
  var r = runNet({ count: 3, seed: 1, guestIds: [], settings: settings, syncMode: 'strict' });
  check(JSON.stringify(pickResult(r)) === JSON.stringify(pickResult(raw)), 'N-2z 結果が raw と一致 (raw.frame=' + raw.frame + ' r.frame=' + r.frame + ' raw.winner=' + raw.winner + ' r.winner=' + r.winner + ')');
  check(r.frame > 1000, 'N-2z frame>1000 (実際=' + r.frame + ')');
  check(r.frame > 1000, 'N-2z 空振り防止(frame)');
  check(r.timedOut === false, 'N-2z timedOut===false');
  check(r.ended === true, 'N-2z ended===true');
  check(r.ended === true, 'N-2z 空振り防止(ended)');
  check(JSON.stringify(r.sess.localIds) === JSON.stringify([0, 1, 2]), 'N-2z sess.localIds=[0,1,2] (実際=' + JSON.stringify(r.sess.localIds) + ')');
  check(r.sess.host.stats.kicks === 0, 'N-2z host.stats.kicks===0 (実際=' + r.sess.host.stats.kicks + ')');
  check(r.sess.client.rejectedMsgs === 0, 'N-2z sess.client rejectedMsgs===0 (実際=' + r.sess.client.rejectedMsgs + ')');
});

// ============================================================
// N-2 通し試合
// ============================================================
countGroup('N-2 通し試合', function () {
  var settings = makeSettings(3);
  // ゲストが入力を送らないので担当プレイヤーは直進する。基準は remote 付きの raw
  var rawFull = netsim.runRaw(3, 1);
  var remoteRaw = runRawRemote(3, 1, [1, 2]);
  var r = runNet({ count: 3, seed: 1, guestIds: [[1], [2]], settings: settings, syncMode: 'strict' });
  check(JSON.stringify(pickResult(r)) === JSON.stringify(remoteRaw), 'N-2 結果が remote付きrawと一致 (remote.frame=' + remoteRaw.frame + ' r.frame=' + r.frame + ' remote.winner=' + remoteRaw.winner + ' r.winner=' + r.winner + ')');
  check(r.frame < rawFull.frame, 'N-2 r.frame < rawFull.frame (r.frame=' + r.frame + ' rawFull.frame=' + rawFull.frame + ')');
  check(r.winner === 0, 'N-2 winner===0 (実際=' + r.winner + ')');
  (function () {
    var crashIds = r.crashes.map(function (c) { return c[1]; });
    check(crashIds.indexOf(1) >= 0 && crashIds.indexOf(2) >= 0, 'N-2 crashes に id=1 と id=2 が含まれる (crashes=' + JSON.stringify(r.crashes) + ')');
  })();
  check(r.timedOut === false, 'N-2 timedOut===false');
  check(r.frame > 0, 'N-2 frame>0 (実際=' + r.frame + ')');
  check(r.frame > 0, 'N-2 空振り防止(frame)');
  check(r.ended === true, 'N-2 ended===true');
  check(r.ended === true, 'N-2 空振り防止(ended)');

  // 各ゲスト client.view.ended===true・client.aborted===false
  var g = 0;
  while (g < r.clients.length) {
    check(r.clients[g].view.ended === true, 'N-2 ゲスト' + g + ' view.ended===true');
    check(r.clients[g].aborted === false, 'N-2 ゲスト' + g + ' aborted===false');
    g++;
  }
  check(r.clients.length > 0, 'N-2 空振り防止(clients)');

  // 各ゲスト client.view.winnerId が host 側の勝者 id（無ければ null）と一致
  g = 0;
  while (g < r.clients.length) {
    check(r.clients[g].winnerId === r.winner, 'N-2 ゲスト' + g + ' winnerId===' + r.winner + ' (実際=' + r.clients[g].winnerId + ')');
    g++;
  }

  // ゲストと sess.client の rejectedMsgs===0
  g = 0;
  while (g < r.clients.length) {
    check(r.clients[g].rejectedMsgs === 0, 'N-2 ゲスト' + g + ' rejectedMsgs===0 (実際=' + r.clients[g].rejectedMsgs + ')');
    g++;
  }
  check(r.sess.client.rejectedMsgs === 0, 'N-2 sess.client rejectedMsgs===0 (実際=' + r.sess.client.rejectedMsgs + ')');

  // sess.client の syncApplied>0 と各ゲスト syncApplied>0
  check(r.sess.client.syncApplied > 0, 'N-2 sess.client syncApplied>0 (実際=' + r.sess.client.syncApplied + ')');
  g = 0;
  while (g < r.clients.length) {
    check(r.clients[g].syncApplied > 0, 'N-2 ゲスト' + g + ' syncApplied>0 (実際=' + r.clients[g].syncApplied + ')');
    g++;
  }

  // host.stats
  check(r.sess.host.stats.syncOkRejected === 0, 'N-2 syncOkRejected===0 (実際=' + r.sess.host.stats.syncOkRejected + ')');
  check(r.sess.host.stats.rejectedMsgs === 0, 'N-2 rejectedMsgs===0 (実際=' + r.sess.host.stats.rejectedMsgs + ')');
  check(r.sess.host.stats.kicks === 0, 'N-2 kicks===0 (実際=' + r.sess.host.stats.kicks + ')');
  check(r.sess.host.stats.syncOkAccepted > 0, 'N-2 syncOkAccepted>0 (実際=' + r.sess.host.stats.syncOkAccepted + ')');
  check(r.sess.host.stats.syncOkAccepted > 0, 'N-2 空振り防止(syncOkAccepted)');
  check(r.sess.host.stats.pingSamples > 0, 'N-2 pingSamples>0 (実際=' + r.sess.host.stats.pingSamples + ')');
  check(r.sess.host.stats.pingSamples > 0, 'N-2 空振り防止(pingSamples)');

  // peerT.stats()
  var psStat = r.peerT.stats();
  check(psStat.badJson === 0 && psStat.oversize === 0 && psStat.sendErrors === 0 && psStat.callbackErrors === 0, 'N-2 peerT エラー0 (badJson=' + psStat.badJson + ' oversize=' + psStat.oversize + ' sendErrors=' + psStat.sendErrors + ' callbackErrors=' + psStat.callbackErrors + ')');
  check(psStat.sent > 0, 'N-2 peerT sent>0 (実際=' + psStat.sent + ')');
  check(psStat.received > 0, 'N-2 peerT received>0 (実際=' + psStat.received + ')');
  check(psStat.maxSentLen > 0, 'N-2 peerT maxSentLen>0 (実際=' + psStat.maxSentLen + ')');

  // pings: 各ゲスト client.pings.length===3
  g = 0;
  while (g < r.clients.length) {
    check(r.clients[g].pings.length === 3, 'N-2 ゲスト' + g + ' pings.length===3 (実際=' + r.clients[g].pings.length + ')');
    g++;
  }

  // pings[0]===-1（ホスト自身）
  g = 0;
  while (g < r.clients.length) {
    check(r.clients[g].pings[0] === -1, 'N-2 ゲスト' + g + ' pings[0]===-1 (実際=' + r.clients[g].pings[0] + ')');
    g++;
  }

  // pings[自分の担当 id] と pings[もう一人の id] が試合中に非負値で観測された（pingSeen）
  var guest0Seen = false;
  var guest1Seen = false;
  var k = 0;
  while (k < r.pingSeen.length) {
    var pe = r.pingSeen[k];
    if (pe.guest === 0 && pe.player === 1) guest0Seen = true;
    if (pe.guest === 1 && pe.player === 2) guest1Seen = true;
    k++;
  }
  check(guest0Seen === true, 'N-2 ゲスト0 pings[1] 非負値観測 (guest0Seen=' + guest0Seen + ')');
  check(guest1Seen === true, 'N-2 ゲスト1 pings[2] 非負値観測 (guest1Seen=' + guest1Seen + ')');
  check(guest0Seen === true || guest1Seen === true, 'N-2 空振り防止(pingSeen)');

  // sess.client.pings は [] のまま（ローカルは ackRequired:false のため sync に pings が付かない）
  check(JSON.stringify(r.sess.client.pings) === JSON.stringify([]), 'N-2 sess.client.pings===[] (実際=' + JSON.stringify(r.sess.client.pings) + ')');

  // ホスト端末のローカル client は毎フレーム sync：試合終了時 sess.client.view.frame>0 かつ view.ended===true
  check(r.sess.client.view.frame > 0, 'N-2 sess.client view.frame>0 (実際=' + r.sess.client.view.frame + ')');
  check(r.sess.client.view.ended === true, 'N-2 sess.client view.ended===true');
});

// ============================================================
// N-3 遅延
// ============================================================
countGroup('N-3 遅延', function () {
  var settings = makeSettings(3);
  // ゲストが入力を送らないので担当プレイヤーは直進する。基準は remote 付きの raw
  var remoteRaw = runRawRemote(3, 1, [1, 2]);
  var r = runNet({
    count: 3, seed: 1, guestIds: [[1], [2]], settings: settings, syncMode: 'strict',
    faultScript: function (netFrame, ctx) {
      if (netFrame === 0) {
        for (var i = 0; i < ctx.clients.length; i++) {
          ctx.ml.setDelay(i, 'both', 2);
        }
      }
    }
  });
  check(JSON.stringify(pickResult(r)) === JSON.stringify(remoteRaw), 'N-3 結果が remote付きrawと一致 (remote.frame=' + remoteRaw.frame + ' r.frame=' + r.frame + ' remote.winner=' + remoteRaw.winner + ' r.winner=' + r.winner + ')');
  check(r.timedOut === false, 'N-3 timedOut===false');
  check(r.frame > 0, 'N-3 frame>0 (実際=' + r.frame + ')');
  check(r.frame > 0, 'N-3 空振り防止(frame)');
  check(r.ended === true, 'N-3 ended===true');
  check(r.ended === true, 'N-3 空振り防止(ended)');

  check(r.sess.host.stats.waitFrames > 0, 'N-3 waitFrames>0 (実際=' + r.sess.host.stats.waitFrames + ')');
  check(r.sess.host.stats.waitFrames > 0, 'N-3 空振り防止(waitFrames)');
  check(r.sess.host.stats.pingSamples > 0, 'N-3 pingSamples>0 (実際=' + r.sess.host.stats.pingSamples + ')');
  check(r.sess.host.stats.pingSamples > 0, 'N-3 空振り防止(pingSamples)');
});

// ============================================================
// N-4 キック
// ============================================================
countGroup('N-4 キック', function () {
  var settings = makeSettings(3);
  var r = runNet({
    count: 3, seed: 1, guestIds: [[1], [2]], settings: settings, syncMode: 'strict',
    faultScript: function (netFrame, ctx) {
      if (ctx.sess.state.playFrame > 20) {
        ctx.ml.setDrop(0, 'up', true);
      }
    }
  });

  check(r.sess.host.stats.kicks === 1, 'N-4 host.stats.kicks===1 (実際=' + r.sess.host.stats.kicks + ')');
  check(r.kicks.length === 1, 'N-4 kicks 長が 1 (実際=' + r.kicks.length + ')');
  check(r.kicks.length > 0, 'N-4 空振り防止(kicks)');
  check(r.kicks.length > 0 && r.kicks[0].peerId === 100 && JSON.stringify(r.kicks[0].ids) === JSON.stringify([1]), 'N-4 kicks[0]={peerId:100,ids:[1]} (実際=' + JSON.stringify(r.kicks[0]) + ')');
  check(r.sess.state.players[1].kicked === true, 'N-4 players[1].kicked===true');
  check(r.timedOut === false, 'N-4 timedOut===false');
  check(r.ended === true, 'N-4 ended===true');

  // ゲスト0 の linkHistory に 'kicked' が含まれる
  var g0hasKicked = false;
  var i = 0;
  while (i < r.linkHistory[0].length) { if (r.linkHistory[0][i] === 'kicked') g0hasKicked = true; i++; }
  check(g0hasKicked === true, 'N-4 ゲスト0 linkHistory に kicked (実際=' + JSON.stringify(r.linkHistory[0]) + ')');

  // ゲスト1 の linkHistory に 'lost' も 'kicked' も含まれない
  var g1bad = false;
  i = 0;
  while (i < r.linkHistory[1].length) { if (r.linkHistory[1][i] === 'lost' || r.linkHistory[1][i] === 'kicked') g1bad = true; i++; }
  check(g1bad === false, 'N-4 ゲスト1 linkHistory に lost/kicked なし (実際=' + JSON.stringify(r.linkHistory[1]) + ')');

  // sess.client.linkState==='ok'（ローカルは影響を受けない）
  check(r.sess.client.linkState === 'ok', 'N-4 sess.client linkState===ok (実際=' + r.sess.client.linkState + ')');

  check(r.frame > 0, 'N-4 frame>0 (実際=' + r.frame + ')');
  check(r.frame > 0, 'N-4 空振り防止(frame)');
});

// ============================================================
// N-5 ゲスト切断
// ============================================================
countGroup('N-5 ゲスト切断', function () {
  var settings = makeSettings(3);
  var r = runNet({
    count: 3, seed: 1, guestIds: [[1], [2]], settings: settings, syncMode: 'strict',
    faultScript: function (netFrame, ctx) {
      if (ctx.sess.state.playFrame > 20) {
        ctx.ml.disconnect(0);
      }
    }
  });

  // ゲスト0 の linkHistory[0]==='hostDead' 側ではなく、ホスト側で host.stats.kicks===1
  check(r.sess.host.stats.kicks === 1, 'N-5 host.stats.kicks===1 (実際=' + r.sess.host.stats.kicks + ')');
  check(JSON.stringify(r.kicks) === JSON.stringify([{ peerId: 100, ids: [1] }]), 'N-5 kicks=[{peerId:100,ids:[1]}] (実際=' + JSON.stringify(r.kicks) + ')');
  check(r.kicks.length > 0, 'N-5 空振り防止(kicks)');
  check(r.timedOut === false, 'N-5 timedOut===false');
  check(r.ended === true, 'N-5 ended===true');

  // ゲスト1 の linkHistory に 'kicked' / 'hostDead' が含まれない
  var g1bad = false;
  var i = 0;
  while (i < r.linkHistory[1].length) { if (r.linkHistory[1][i] === 'kicked' || r.linkHistory[1][i] === 'hostDead') g1bad = true; i++; }
  check(g1bad === false, 'N-5 ゲスト1 linkHistory に kicked/hostDead なし (実際=' + JSON.stringify(r.linkHistory[1]) + ')');

  check(r.frame > 0, 'N-5 frame>0 (実際=' + r.frame + ')');
  check(r.frame > 0, 'N-5 空振り防止(frame)');
});

// ============================================================
// N-6 destroy
// ============================================================
countGroup('N-6 destroy', function () {
  var settings = makeSettings(3);
  var ml = createMemLink();
  var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
  ml.connect(); ml.pump();
  var sess = LTS.netsession.createHost({
    settings: settings, peerTransport: peerT,
    guests: [{ peerId: peerT.peers()[0], yourIds: [1] }],
    onEvent: function () {}, onKick: function () {}, syncMode: 'strict', now: function () { return 0; }
  });
  ml.pump();

  var frameBefore = sess.state.frame;
  var stepsBeforeDestroy = 5;
  var k = 0;
  while (k < stepsBeforeDestroy) {
    sess.tick();
    ml.pump();
    k++;
  }
  var frameAfterSteps = sess.state.frame;

  sess.destroy();

  var frameAfterDestroy = sess.state.frame;
  k = 0;
  while (k < 10) {
    sess.tick();
    ml.pump();
    k++;
  }
  var frameAfter10Ticks = sess.state.frame;

  check(frameAfterSteps > frameBefore, 'N-6 destroy 前 frame が進む (before=' + frameBefore + ' after=' + frameAfterSteps + ')');
  check(frameAfterSteps > 0, 'N-6 空振り防止(frameAfterSteps)');
  check(frameAfterDestroy === frameAfterSteps, 'N-6 destroy 後 frame 不変 (afterDestroy=' + frameAfterDestroy + ')');
  check(frameAfter10Ticks === frameAfterSteps, 'N-6 10 tick 後も frame 不変 (after10=' + frameAfter10Ticks + ')');
});

// ============================================================
// サマリー
// ============================================================
console.log('検証項目数=' + checked + ' 違反=' + violations);
if (violations === 0) {
  console.log('✔ ネットセッションOK');
} else {
  console.log('✘ 違反あり');
  process.exit(1);
}