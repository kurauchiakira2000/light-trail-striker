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
require(path.join(__dirname, '..', 'js', 'netjoin.js'));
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
  var guestInputs = opts.guestInputs;   // 未指定時は undefined（全ゲスト入力なし＝従来と同一動作）
  var guestInputTurnIdx = [];           // ゲストごとの setInput 呼び出し回数

  LTS.rng.setSource(mulberry32(seed * 100 + count));
  var clk = { v: 0 };
  var ml = createMemLink();
  var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: peerFirstId });

  var guestCount = guestIds.length;
  var clients = [];
  var linkHistory = [];
  var hostLost = [];
  var guestEvents = [];
  var g = 0;
  while (g < guestCount) {
    var conn = ml.connect();
    var transport = LTS.peertransport.createClientTransport({ conn: conn });
    linkHistory.push([]);
    hostLost.push(0);
    guestEvents.push([]);
    let gi = g;
    var client = LTS.client.create({
      transport: transport,
      sendAck: true,
      extrapolate: false,
      onEvent: function (ev, f) { guestEvents[gi].push(ev); },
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
      var inputSpec = guestInputs && guestInputs[g];
      if (inputSpec && netFrame % inputSpec.every === 0) {
        var seq = inputSpec.seq;
        var ti = guestInputTurnIdx[g] || 0;
        clients[g].setInput(seq[ti % seq.length]);
        guestInputTurnIdx[g] = ti + 1;
      }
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
  // turn イベントを id ごとに集計（全プレイヤー id を 0 で初期化し、未登場の id も 0 とする）。
  // events はホスト側の onEvent のみが書き込むため、ここではホスト側の turn だけを集計する。
  var turns = {};
  for (var i = 0; i < sess.state.players.length; i++) {
    turns[String(sess.state.players[i].id)] = 0;
  }
  for (var i = 0; i < events.length; i++) {
    var ev = events[i];
    if (ev.type === 'turn') {
      var id = String(ev.id);
      if (turns[id] === undefined) turns[id] = 0;
      turns[id]++;
    }
  }

  // ゲスト側 events（guestEvents[g]）からも同じ形で id ごとに集計
  var guestTurns = [];
  g = 0;
  while (g < guestCount) {
    var gt = {};
    for (var i = 0; i < sess.state.players.length; i++) {
      gt[String(sess.state.players[i].id)] = 0;
    }
    for (var i = 0; i < guestEvents[g].length; i++) {
      var ev = guestEvents[g][i];
      if (ev.type === 'turn') {
        var id = String(ev.id);
        if (gt[id] === undefined) gt[id] = 0;
        gt[id]++;
      }
    }
    guestTurns.push(gt);
    g++;
  }

  // ゲスト側 events（guestEvents[g]）の turn イベントを id ごとに (toDir-fromDir+4)%4 の配列で集計（1=右, 3=左）
  var guestTurnSteps = [];
  g = 0;
  while (g < guestCount) {
    var gts = {};
    for (var i = 0; i < sess.state.players.length; i++) {
      gts[String(sess.state.players[i].id)] = [];
    }
    for (var i = 0; i < guestEvents[g].length; i++) {
      var ev = guestEvents[g][i];
      if (ev.type === 'turn') {
        var id = String(ev.id);
        if (gts[id] === undefined) gts[id] = [];
        gts[id].push((ev.toDir - ev.fromDir + 4) % 4);
      }
    }
    guestTurnSteps.push(gts);
    g++;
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
    turns: turns,
    guestEvents: guestEvents,
    guestTurns: guestTurns,
    guestTurnSteps: guestTurnSteps,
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
// N-7 ゲスト入力
// ============================================================
countGroup('N-7 ゲスト入力', function () {
  var settings = makeSettings(3);
  var baseOpts = { count: 3, seed: 1, guestIds: [[1], [2]], settings: settings, syncMode: 'strict' };

  var rA = runNet(baseOpts); // 入力なし：担当プレイヤーは直進

  var guestInputsB = [{ every: 15, seq: [1, -1] }];
  var rB = runNet(Object.assign({}, baseOpts, { guestInputs: guestInputsB }));
  var rB2 = runNet(Object.assign({}, baseOpts, { guestInputs: guestInputsB })); // 決定性確認

  var rC = runNet(Object.assign({}, baseOpts, {
    guestInputs: guestInputsB,
    faultScript: function (netFrame, ctx) {
      if (netFrame === 0) {
        for (var i = 0; i < ctx.clients.length; i++) {
          ctx.ml.setDelay(i, 'both', 2);
        }
      }
    }
  }));
  // rA: 入力なし：ゲスト0 の担当 id=1 は旋回しない
  check(rA.guestTurns[0]['1'] === 0, 'N-7 rA guestTurns[0][1]===0 (guestTurns=' + JSON.stringify(rA.guestTurns) + ' frame=' + rA.frame + ' winner=' + rA.winner + ')');
  check(rA.guestTurns[0]['1'] === 0, 'N-7 rA 空振り防止(guestTurns[0][1]===0)');

  // rB: 入力があればゲスト0 の担当 id=1 は旋回する
  check(rB.guestTurns[0]['1'] > 0, 'N-7 rB guestTurns[0][1]>0 (guestTurns=' + JSON.stringify(rB.guestTurns) + ' frame=' + rB.frame + ' winner=' + rB.winner + ')');
  check(rB.guestTurns[0]['1'] > 0, 'N-7 rB 空振り防止(guestTurns[0][1]>0)');

  // rB: 入力しないゲスト1 の担当 id=2 は旋回しない
  check(rB.guestTurns[1]['2'] === 0, 'N-7 rB guestTurns[1][2]===0 (guestTurns=' + JSON.stringify(rB.guestTurns) + ')');
  check(rB.guestTurns[1]['2'] === 0, 'N-7 rB 空振り防止(guestTurns[1][2]===0)');

  // rC: 遅延があってもゲスト0 の担当 id=1 は旋回し、試合は終了する
  check(rC.guestTurns[0]['1'] > 0 && rC.timedOut === false && rC.ended === true, 'N-7 rC guestTurns[0][1]>0 && !timedOut && ended (guestTurns[0][1]=' + rC.guestTurns[0]['1'] + ' timedOut=' + rC.timedOut + ' ended=' + rC.ended + ' frame=' + rC.frame + ' winner=' + rC.winner + ')');
  check(rC.guestTurns[0]['1'] > 0 && rC.timedOut === false && rC.ended === true, 'N-7 rC 空振り防止(遅延あり入力反映)');

  // 決定性：rB と rB2 は pickResult も guestTurns も完全に同じ結果
  check(JSON.stringify(pickResult(rB)) === JSON.stringify(pickResult(rB2)), 'N-7 rB/rB2 pickResult 決定性一致 (rB.frame=' + rB.frame + ' rB2.frame=' + rB2.frame + ')');
  check(JSON.stringify(rB.guestTurns) === JSON.stringify(rB2.guestTurns), 'N-7 rB/rB2 guestTurns 決定性一致 (rB.guestTurns=' + JSON.stringify(rB.guestTurns) + ' rB2.guestTurns=' + JSON.stringify(rB2.guestTurns) + ')');

  // 入力が結果に影響（両方のframeをメッセージに含める）
  check(JSON.stringify(pickResult(rB)) !== JSON.stringify(pickResult(rA)), 'N-7 入力が結果に影響 (rB.frame=' + rB.frame + ' winner=' + rB.winner + ' / rA.frame=' + rA.frame + ' winner=' + rA.winner + ')');

  // 向き検証：ゲスト0 が受け取る id=1 の turn の (toDir-fromDir+4)%4 は 1 または 3 のみ
  var ts = rB.guestTurnSteps[0]['1'];
  var badTs = [];
  var k = 0;
  while (k < ts.length) {
    var s = ts[k];
    if (s !== 1 && s !== 3) badTs.push(s);
    k++;
  }
  check(badTs.length === 0, 'N-7 guestTurnSteps[0][1] 全要素が1または3 (違反=' + JSON.stringify(badTs) + ')');

  var has1 = false;
  var has3 = false;
  k = 0;
  while (k < ts.length) {
    if (ts[k] === 1) has1 = true;
    if (ts[k] === 3) has3 = true;
    k++;
  }
  check(has1 === true, 'N-7 guestTurnSteps[0][1] に 1 が含まれる (has1=' + has1 + ')');
  check(has3 === true, 'N-7 guestTurnSteps[0][1] に 3 が含まれる (has3=' + has3 + ')');
  check(has1 === true && has3 === true, 'N-7 空振り防止(guestTurnSteps 両方向)');

  check(ts.length === rB.guestTurns[0]['1'], 'N-7 guestTurnSteps[0][1].length===guestTurns[0][1] (length=' + ts.length + ' guestTurns[0][1]=' + rB.guestTurns[0]['1'] + ')');

  // イベントの配送先：ホスト端末の client は自分の担当（id=0）のイベントだけ受け取る
  check(rB.turns['0'] > 0, 'N-7 ホスト側 turns[0]>0 空振り防止 (turns=' + JSON.stringify(rB.turns) + ')');
  check(rB.turns['1'] === 0 && rB.turns['2'] === 0, 'N-7 ホスト側 turns[1]===0 && turns[2]===0 (イベントは担当者ごとに配送される実装の仕様。実測 turns=' + JSON.stringify(rB.turns) + ')');
  check(rB.guestTurns[0]['0'] === 0, 'N-7 ゲスト0 guestTurns[0][0]===0 (担当外の id=0 turn はゲスト0 に届かない (guestTurns=' + JSON.stringify(rB.guestTurns) + ')');

  // ターン集計の表（ホスト側 turns と guestTurns、guestTurnSteps[0]['1'] を並べる）
  console.log('N-7 turns(ホスト)=' + JSON.stringify(rB.turns));
  console.log('N-7 guestTurns(ゲスト)=' + JSON.stringify(rB.guestTurns));
  console.log('N-7 guestTurnSteps[0][1]=' + JSON.stringify(rB.guestTurnSteps[0]['1']));
  console.log('N-7 rA.guestTurns=' + JSON.stringify(rA.guestTurns));
  console.log('N-7 rC.guestTurns=' + JSON.stringify(rC.guestTurns));

  // 全ランで入力経路が不正扱いされていない
  var runs = [rA, rB, rB2, rC];
  var n = 0;
  while (n < runs.length) {
    var r = runs[n];
    check(r.sess.host.stats.rejectedMsgs === 0, 'N-7 run' + n + ' host.stats.rejectedMsgs===0 (実際=' + r.sess.host.stats.rejectedMsgs + ')');
    check(r.sess.host.stats.syncOkRejected === 0, 'N-7 run' + n + ' host.stats.syncOkRejected===0 (実際=' + r.sess.host.stats.syncOkRejected + ')');
    n++;
  }

  // takeOnNonRide は報告のみ（check に入れない）
  console.log('N-7 takeOnNonRide rA=' + rA.sess.host.stats.takeOnNonRide +
    ' rB=' + rB.sess.host.stats.takeOnNonRide + ' rB2=' + rB2.sess.host.stats.takeOnNonRide + ' rC=' + rC.sess.host.stats.takeOnNonRide);
});

// ============================================================
// N-8 inRoom 通知（段階5-11g-1b：netsession.ts）
// ============================================================
countGroup('N-8a onInRoom を渡し、受理済みゲストから inRoom → peerId で呼ばれる', function () {
  var onInRoomCalls = [];
  var settings = makeSettings(3);
  var ml = createMemLink();
  var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
  var conn = ml.connect();
  ml.pump();
  var guestPeerId = peerT.peers()[0];
  var transport = LTS.peertransport.createClientTransport({ conn: conn });

  var sess = LTS.netsession.createHost({
    settings: settings,
    peerTransport: peerT,
    guests: [{ peerId: guestPeerId, yourIds: [1] }],
    onEvent: function () {},
    onKick: function () {},
    syncMode: 'strict',
    now: function () { return 0; },
    onInRoom: function (peerId) { onInRoomCalls.push(peerId); }
  });
  ml.pump();

  transport.send({ type: 'inRoom' });
  ml.pump();

  check(onInRoomCalls.length === 1, 'N-8a onInRoom 1 回 (実際=' + onInRoomCalls.length + '回)');
  check(onInRoomCalls[0] === guestPeerId, 'N-8a onInRoom の引数が guestPeerId (実際=' + onInRoomCalls[0] + ')');
});

countGroup('N-8b onInRoom を渡さない既存の呼び方は従来どおり', function () {
  var settings = makeSettings(3);
  var ml = createMemLink();
  var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
  ml.connect();
  ml.pump();
  var guestPeerId = peerT.peers()[0];

  var ex = null;
  try {
    var sess = LTS.netsession.createHost({
      settings: settings,
      peerTransport: peerT,
      guests: [{ peerId: guestPeerId, yourIds: [1] }],
      onEvent: function () {},
      onKick: function () {},
      syncMode: 'strict',
      now: function () { return 0; }
      // onInRoom なし
    });
    ml.pump();
  } catch (e) { ex = e; }
  check(ex === null, 'N-8b onInRoom なしで例外なし (ex=' + (ex ? ex.message : 'なし') + ')');
});

function makeRecordTransport() {
  var sent = [];
  var cbs = [];
  var throwOnSend = false;
  return {
    send: function (msg) {
      if (throwOnSend) throw new Error('transport send failed');
      sent.push(msg);
    },
    onMessage: function (cb) { cbs.push(cb); },
    onClose: function () {},
    sent: sent,
    cbs: cbs,
    deliverLatest: function (msg) {
      var cb = cbs[cbs.length - 1];
      if (cb) cb(msg);
    },
    setThrow: function (f) { throwOnSend = f; }
  };
}

function initMsg() {
  return {
    type: 'init',
    version: '0.0.0',
    players: [{ id: 0, name: 'CPU-1', colorIdx: 0, color: '#FF0000', isHuman: false }],
    yourIds: [1],
    showPersonality: false
  };
}

function inRoomCount(tr) {
  var n = 0;
  var k = 0;
  while (k < tr.sent.length) {
    if (tr.sent[k].type === 'inRoom') n++;
    k++;
  }
  return n;
}

function helloCount(tr) {
  var n = 0;
  var k = 0;
  while (k < tr.sent.length) {
    if (tr.sent[k].type === 'hello') n++;
    k++;
  }
  return n;
}

countGroup('N-9 ゲスト notifyInRoom（段階5-11g-1c）', function () {

  // N-9a joining（welcome 前）：false、hello のみ 1 通、inRoom は送られない
  (function () {
    var tr = makeRecordTransport();
    var guest = LTS.netsession.createGuest({
      transport: tr,
      name: 'ゲストA',
      version: '0.0.0',
      now: function () { return 0; },
      onJoinResult: function () {}
    });
    check(guest.status() === 'joining', 'N-9a status===joining');
    var r = guest.notifyInRoom();
    check(r === false, 'N-9a joining notifyInRoom===false');
    check(helloCount(tr) === 1, 'N-9a hello が 1 通 (実際=' + helloCount(tr) + '通)');
    check(inRoomCount(tr) === 0, 'N-9a inRoom が 0 通 (実際=' + inRoomCount(tr) + '通)');
  })();

  // N-9b welcome 後・init 前（waiting）：true、send に {type:'inRoom'} が 1 通増える
  (function () {
    var tr = makeRecordTransport();
    var guest = LTS.netsession.createGuest({
      transport: tr,
      name: 'ゲストB',
      version: '0.0.0',
      now: function () { return 0; },
      onJoinResult: function () {}
    });
    tr.deliverLatest({ type: 'welcome' });
    check(guest.status() === 'waiting', 'N-9b status===waiting');
    var before = tr.sent.length;
    var r = guest.notifyInRoom();
    check(r === true, 'N-9b waiting notifyInRoom===true');
    check(tr.sent.length === before + 1, 'N-9b send が 1 通増える (before=' + before + ' after=' + tr.sent.length + ')');
    check(JSON.stringify(tr.sent[tr.sent.length - 1]) === JSON.stringify({ type: 'inRoom' }), 'N-9b 最後の送信が {type:inRoom}');
  })();

  // N-9c init 後（playing）：true、{type:'inRoom'} が 1 通送られる
  (function () {
    var tr = makeRecordTransport();
    var guest = LTS.netsession.createGuest({
      transport: tr,
      name: 'ゲストC',
      version: '0.0.0',
      now: function () { return 0; },
      onJoinResult: function () {}
    });
    tr.deliverLatest({ type: 'welcome' });
    tr.deliverLatest(initMsg());
    check(guest.status() === 'playing', 'N-9c status===playing');
    var r = guest.notifyInRoom();
    check(r === true, 'N-9c playing notifyInRoom===true');
    check(inRoomCount(tr) === 1, 'N-9c inRoom が 1 通 (実際=' + inRoomCount(tr) + '通)');
  })();

  // N-9d 2 回呼ぶと 2 通送られる
  (function () {
    var tr = makeRecordTransport();
    var guest = LTS.netsession.createGuest({
      transport: tr,
      name: 'ゲストD',
      version: '0.0.0',
      now: function () { return 0; },
      onJoinResult: function () {}
    });
    tr.deliverLatest({ type: 'welcome' });
    tr.deliverLatest(initMsg());
    guest.notifyInRoom();
    guest.notifyInRoom();
    check(inRoomCount(tr) === 2, 'N-9d 2 回呼びで inRoom が 2 通 (実際=' + inRoomCount(tr) + '通)');
  })();

  // N-9e destroy 後：false で送られない
  (function () {
    var tr = makeRecordTransport();
    var guest = LTS.netsession.createGuest({
      transport: tr,
      name: 'ゲストE',
      version: '0.0.0',
      now: function () { return 0; },
      onJoinResult: function () {}
    });
    tr.deliverLatest({ type: 'welcome' });
    tr.deliverLatest(initMsg());
    guest.destroy();
    check(guest.status() === 'destroyed', 'N-9e status===destroyed');
    var before = tr.sent.length;
    var r = guest.notifyInRoom();
    check(r === false, 'N-9e destroyed notifyInRoom===false');
    check(tr.sent.length === before, 'N-9e destroy 後 send しない (before=' + before + ' after=' + tr.sent.length + ')');
  })();

  // N-9f failed（reject 後）：false で送られない
  (function () {
    var tr = makeRecordTransport();
    var guest = LTS.netsession.createGuest({
      transport: tr,
      name: 'ゲストF',
      version: '0.0.0',
      now: function () { return 0; },
      onJoinResult: function () {}
    });
    tr.deliverLatest({ type: 'reject', reason: 'version' });
    check(guest.status() === 'failed', 'N-9f status===failed');
    var before = tr.sent.length;
    var r = guest.notifyInRoom();
    check(r === false, 'N-9f failed notifyInRoom===false');
    check(tr.sent.length === before, 'N-9f failed 後 send しない (before=' + before + ' after=' + tr.sent.length + ')');
  })();

  // N-9g ホスト死亡（client.linkState='hostDead'）：false で送られない
  (function () {
    var tr = makeRecordTransport();
    var guest = LTS.netsession.createGuest({
      transport: tr,
      name: 'ゲストG',
      version: '0.0.0',
      now: function () { return 0; },
      onJoinResult: function () {}
    });
    tr.deliverLatest({ type: 'welcome' });
    check(guest.status() === 'waiting', 'N-9g status===waiting');
    var client = guest.client();
    client.linkState = 'hostDead';
    var before = tr.sent.length;
    var r = guest.notifyInRoom();
    check(r === false, 'N-9g hostDead notifyInRoom===false');
    check(tr.sent.length === before, 'N-9g hostDead 後 send しない (before=' + before + ' after=' + tr.sent.length + ')');
  })();

  // N-9h transport.send が例外を投げる：false を返し、例外を外へ出さない
  (function () {
    var tr = makeRecordTransport();
    var guest = LTS.netsession.createGuest({
      transport: tr,
      name: 'ゲストH',
      version: '0.0.0',
      now: function () { return 0; },
      onJoinResult: function () {}
    });
    tr.deliverLatest({ type: 'welcome' });
    tr.setThrow(true);
    var before = tr.sent.length;
    var threw = false;
    var r = false;
    try { r = guest.notifyInRoom(); } catch (e) { threw = true; }
    check(threw === false, 'N-9h 例外を外に出さない');
    check(r === false, 'N-9h send 例外時 notifyInRoom===false');
    check(tr.sent.length === before, 'N-9h 例外時 send しない (before=' + before + ' after=' + tr.sent.length + ')');
  })();

  // N-9i 送った {type:'inRoom'} を LTS.validate.checkUp に通すと ok:true
  (function () {
    var tr = makeRecordTransport();
    var guest = LTS.netsession.createGuest({
      transport: tr,
      name: 'ゲストI',
      version: '0.0.0',
      now: function () { return 0; },
      onJoinResult: function () {}
    });
    tr.deliverLatest({ type: 'welcome' });
    guest.notifyInRoom();
    var msg = tr.sent[tr.sent.length - 1];
    var bytes = JSON.stringify(msg).length;
    var vr = LTS.validate.checkUp(msg, bytes);
    check(vr.ok === true, 'N-9i checkUp({type:inRoom}) ok===true (reason=' + vr.reason + ')');
    check(msg.type === 'inRoom', 'N-9i 送信メッセージ type===inRoom');
  })();
});

// ============================================================
// N-10 autopilot ゲスト（段階6-4c）
// ============================================================
countGroup('N-10 autopilot ゲスト', function () {
  var before = checked;

  // N-10a autopilot:true ゲストは remote.has=false、通常ゲストは true、ack を送ってもキックされない
  (function () {
    LTS.rng.setSource(mulberry32(250000));
    var clk = { v: 250000 };
    var ml = createMemLink();
    var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
    var settings = makeSettings(3);
    var C = LTS.config;

    // ゲスト client を peers を作る接続そのものにつなぐ（ml.connect() の戻り conn を使い回す）
    var conns = [];
    conns.push(ml.connect());
    conns.push(ml.connect());
    ml.pump();
    var peers = peerT.peers();
    check(peers.length === 2, 'N-10a peers 2件 (実際=' + peers.length + ')');

    var guestClients = [];
    var g = 0;
    while (g < peers.length) {
      var conn = conns[g];
      var transport = LTS.peertransport.createClientTransport({ conn: conn });
      var client = LTS.client.create({
        transport: transport,
        sendAck: true,
        extrapolate: false,
        now: function () { return clk.v; }
      });
      guestClients.push({ transport: transport, client: client });
      g++;
    }
    ml.pump();

    var sess = LTS.netsession.createHost({
      settings: settings,
      peerTransport: peerT,
      guests: [
        { peerId: peers[0], yourIds: [1], autopilot: true },
        { peerId: peers[1], yourIds: [2] }
      ],
      onEvent: function () {},
      onKick: function () {},
      syncMode: 'strict',
      now: function () { return clk.v; }
    });
    ml.pump();

    // init を受信するまで進める
    var waited = 0;
    while (!sess.client.inited && waited < 100) {
      ml.pump();
      sess.tick();
      clk.v = clk.v + 33;
      ml.pump();
      g = 0;
      while (g < guestClients.length) {
        guestClients[g].client.tick();
        ml.pump();
        g++;
      }
      waited++;
    }
    check(sess.client.inited, 'N-10a init 受信 (inited=' + sess.client.inited + ')');

    // 両ゲストの client.inited===true
    g = 0;
    while (g < guestClients.length) {
      check(guestClients[g].client.inited === true, 'N-10a ゲスト' + g + ' client.inited===true (実際=' + guestClients[g].client.inited + ')');
      g++;
    }

    // state.phase==='playing' になるまで進める
    waited = 0;
    while (sess.state.phase !== 'playing' && waited < 500) {
      ml.frameTick();
      ml.pump();
      sess.tick();
      clk.v = clk.v + 33;
      ml.pump();
      g = 0;
      while (g < guestClients.length) {
        guestClients[g].client.tick();
        ml.pump();
        g++;
      }
      waited++;
    }
    check(sess.state.phase === 'playing', 'N-10a phase===playing (実際=' + sess.state.phase + ')');

    // そこからさらに C.KICK_SEC*C.FPS の 2 倍の tick を進める
    var extra = C.KICK_SEC * C.FPS * 2;
    var f = 0;
    while (f < extra) {
      ml.frameTick();
      ml.pump();
      sess.tick();
      clk.v = clk.v + 33;
      ml.pump();
      g = 0;
      while (g < guestClients.length) {
        guestClients[g].client.tick();
        ml.pump();
        g++;
      }
      f++;
    }

    // 検証
    check(sess.host.stats.syncOkAccepted > 0, 'N-10a host.stats.syncOkAccepted>0 (実際=' + sess.host.stats.syncOkAccepted + ')');
    check(sess.host.peerAckCycle(peers[0]) > 0, 'N-10a autopilot ゲスト peerAckCycle>0 (実際=' + sess.host.peerAckCycle(peers[0]) + ')');
    check(sess.host.stats.kicks === 0, 'N-10a host.stats.kicks===0 (実際=' + sess.host.stats.kicks + ')');
    check(sess.host.remote.has(1) === false, 'N-10a autopilot ゲスト remote.has(1)===false (実際=' + sess.host.remote.has(1) + ')');
    check(sess.host.remote.has(2) === true, 'N-10a 通常ゲスト remote.has(2)===true (実際=' + sess.host.remote.has(2) + ')');

    sess.destroy();
  })();

  // N-10b autopilot 未指定は従来どおり remote.has=true
  (function () {
    LTS.rng.setSource(mulberry32(250001));
    var clk = { v: 250000 };
    var ml = createMemLink();
    var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
    var settings = makeSettings(3);

    // N-10a と同様に、ml.connect() の戻り conn を client に使い回す
    var conns = [];
    conns.push(ml.connect());
    conns.push(ml.connect());
    ml.pump();
    var peers = peerT.peers();
    check(peers.length === 2, 'N-10b peers 2件 (実際=' + peers.length + ')');

    var guestClients = [];
    var g = 0;
    while (g < peers.length) {
      var conn = conns[g];
      var transport = LTS.peertransport.createClientTransport({ conn: conn });
      var client = LTS.client.create({
        transport: transport,
        sendAck: true,
        extrapolate: false,
        now: function () { return clk.v; }
      });
      guestClients.push({ transport: transport, client: client });
      g++;
    }
    ml.pump();

    var sess = LTS.netsession.createHost({
      settings: settings,
      peerTransport: peerT,
      guests: [
        { peerId: peers[0], yourIds: [1] },
        { peerId: peers[1], yourIds: [2] }
      ],
      onEvent: function () {},
      onKick: function () {},
      syncMode: 'strict',
      now: function () { return clk.v; }
    });
    ml.pump();

    var waited = 0;
    while (!sess.client.inited && waited < 100) {
      ml.pump();
      sess.tick();
      clk.v = clk.v + 33;
      ml.pump();
      g = 0;
      while (g < guestClients.length) {
        guestClients[g].client.tick();
        ml.pump();
        g++;
      }
      waited++;
    }
    check(sess.client.inited, 'N-10b init 受信 (inited=' + sess.client.inited + ')');

    check(sess.host.remote.has(1) === true, 'N-10b autopilot 未指定 remote.has(1)===true (実際=' + sess.host.remote.has(1) + ')');
    check(sess.host.remote.has(2) === true, 'N-10b autopilot 未指定 remote.has(2)===true (実際=' + sess.host.remote.has(2) + ')');

    sess.destroy();
  })();

  // 負の対照: autopilot ゲストの client を sendAck:false にすると、playing 後に kicks===1 になる
  (function () {
    LTS.rng.setSource(mulberry32(250002));
    var clk = { v: 250000 };
    var ml = createMemLink();
    var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
    var settings = makeSettings(3);
    var C = LTS.config;

    var conns = [];
    conns.push(ml.connect());
    conns.push(ml.connect());
    ml.pump();
    var peers = peerT.peers();
    check(peers.length === 2, 'N-10 負の対照 peers 2件 (実際=' + peers.length + ')');

    var guestClients = [];
    var g = 0;
    while (g < peers.length) {
      var conn = conns[g];
      var transport = LTS.peertransport.createClientTransport({ conn: conn });
      var client = LTS.client.create({
        transport: transport,
        // ゲスト0(autopilot)のみ ack を送らない
        sendAck: g === 0 ? false : true,
        extrapolate: false,
        now: function () { return clk.v; }
      });
      guestClients.push({ transport: transport, client: client });
      g++;
    }
    ml.pump();

    var sess = LTS.netsession.createHost({
      settings: settings,
      peerTransport: peerT,
      guests: [
        { peerId: peers[0], yourIds: [1], autopilot: true },
        { peerId: peers[1], yourIds: [2] }
      ],
      onEvent: function () {},
      onKick: function () {},
      syncMode: 'strict',
      now: function () { return clk.v; }
    });
    ml.pump();

    var waited = 0;
    while (!sess.client.inited && waited < 100) {
      ml.pump();
      sess.tick();
      clk.v = clk.v + 33;
      ml.pump();
      g = 0;
      while (g < guestClients.length) {
        guestClients[g].client.tick();
        ml.pump();
        g++;
      }
      waited++;
    }
    check(sess.client.inited, 'N-10 負の対照 init 受信 (inited=' + sess.client.inited + ')');

    waited = 0;
    while (sess.state.phase !== 'playing' && waited < 500) {
      ml.frameTick();
      ml.pump();
      sess.tick();
      clk.v = clk.v + 33;
      ml.pump();
      g = 0;
      while (g < guestClients.length) {
        guestClients[g].client.tick();
        ml.pump();
        g++;
      }
      waited++;
    }
    check(sess.state.phase === 'playing', 'N-10 負の対照 phase===playing (実際=' + sess.state.phase + ')');

    // playing 開始後、autopilot ゲスト（sendAck:false）の lastAckTick は playing 開始で初期化され、
    // KICK_SEC*FPS tick 後（iteration 61）にキックされる。通常ゲストは ack を送るが厳密待機で同期が止まり、
    // そのキックウィンドウは iteration 62 以降。extra=KICK_SEC*FPS+2 で autopilot ゲストのみ
    // キックされ kicks===1 となる（kick 検証が実際に機能する証拠）。
    var extra = C.KICK_SEC * C.FPS + 2;
    var f = 0;
    while (f < extra) {
      ml.frameTick();
      ml.pump();
      sess.tick();
      clk.v = clk.v + 33;
      ml.pump();
      g = 0;
      while (g < guestClients.length) {
        guestClients[g].client.tick();
        ml.pump();
        g++;
      }
      f++;
    }

    check(sess.host.stats.kicks === 1, 'N-10 負の対照 sendAck:false で kicks===1 (autopilot ゲストのみキック、通常ゲストは待機中でもキックされない 実際=' + sess.host.stats.kicks + ')');

    sess.destroy();
  })();

  // 空振り防止：グループ内の check 件数が期待どおり（18件 + 本ガードで 19件）
  check(checked - before === 18, 'N-10 チェック件数が期待どおり(18)');
});

// ============================================================
// N-11 開始時キック(kickedAtStart)
// ============================================================
countGroup('N-11 開始時キック(kickedAtStart)', function () {
  var before = checked;

  // N-11a guests に kickedAtStart:true を1人含む
  (function () {
    LTS.rng.setSource(mulberry32(250000));
    var clk = { v: 250000 };
    var ml = createMemLink();
    var peerT = LTS.peertransport.createHostTransport({ host: ml.host, firstPeerId: 100 });
    var settings = makeSettings(3);
    var conns = [];
    conns.push(ml.connect());
    conns.push(ml.connect());
    ml.pump();
    var peers = peerT.peers();
    check(peers.length === 2, 'N-11a peers 2件 (実際=' + peers.length + ')');

    var guestClients = [];
    var g = 0;
    while (g < peers.length) {
      var conn = conns[g];
      var transport = LTS.peertransport.createClientTransport({ conn: conn });
      var client = LTS.client.create({
        transport: transport,
        sendAck: true,
        extrapolate: false,
        now: function () { return clk.v; }
      });
      guestClients.push({ transport: transport, client: client });
      g++;
    }
    ml.pump();

    var sess = LTS.netsession.createHost({
      settings: settings,
      peerTransport: peerT,
      guests: [
        { peerId: peers[0], yourIds: [1], kickedAtStart: true },
        { peerId: peers[1], yourIds: [2] }
      ],
      onEvent: function () {},
      onKick: function () {},
      syncMode: 'strict',
      now: function () { return clk.v; }
    });
    ml.pump();

    // init は両ゲストに届く（kickedAtStart ゲストにも init は送られる）
    g = 0;
    while (g < guestClients.length) {
      check(guestClients[g].client.inited === true, 'N-11a ゲスト' + g + ' client.inited===true (実際=' + guestClients[g].client.inited + ')');
      g++;
    }
    check(guestClients[0].client.syncApplied === 0, 'N-11a kickedAtStart ゲスト init直後 syncApplied===0 (実際=' + guestClients[0].client.syncApplied + ')');

    check(sess.host.stats.kicks === 1, 'N-11a host.stats.kicks===1 (実際=' + sess.host.stats.kicks + ')');
    check(sess.state.players[1].kicked === true, 'N-11a state.players[1].kicked===true');
    check(sess.state.players[2].kicked !== true, 'N-11a state.players[2].kicked!==true');
    check(sess.state.ended === false, 'N-11a ended===false (実際=' + sess.state.ended + ')');

    // playing になるまで進める
    var waited = 0;
    while (sess.state.phase !== 'playing' && waited < 500) {
      ml.frameTick();
      ml.pump();
      sess.tick();
      clk.v = clk.v + 33;
      ml.pump();
      g = 0;
      while (g < guestClients.length) {
        guestClients[g].client.tick();
        ml.pump();
        g++;
      }
      waited++;
    }
    check(sess.state.phase === 'playing', 'N-11a phase===playing (実際=' + sess.state.phase + ')');

    var appliedKickedAtPlay = guestClients[0].client.syncApplied;
    var appliedOtherAtPlay = guestClients[1].client.syncApplied;

    // 数十 tick 進める（playing 中、kickedAtStart ゲストへは sync が届かない）
    var f = 0;
    while (f < 60 && !sess.state.ended) {
      ml.frameTick();
      ml.pump();
      sess.tick();
      clk.v = clk.v + 33;
      ml.pump();
      g = 0;
      while (g < guestClients.length) {
        guestClients[g].client.tick();
        ml.pump();
        g++;
      }
      f++;
    }

    // playing 中、kickedAtStart ゲストへの sync は追加なし（ended の sync だけ届く可能性を許容）
    var deltaKicked = guestClients[0].client.syncApplied - appliedKickedAtPlay;
    check(deltaKicked === 0 || (deltaKicked === 1 && guestClients[0].client.view.ended), 'N-11a playing 中 kickedAtStart ゲストへ sync 追加なし (delta=' + deltaKicked + ' ended=' + guestClients[0].client.view.ended + ')');
    var deltaOther = guestClients[1].client.syncApplied - appliedOtherAtPlay;
    check(deltaOther > 0, 'N-11a playing 中他ゲストへ sync 追加あり (delta=' + deltaOther + ')');
    check(deltaKicked === 0 || deltaOther > 0, 'N-11a 空振り防止(syncApplied delta)');

    sess.destroy();
  })();

  check(checked - before > 0, 'N-11 チェック件数が0ではない');
});

// ============================================================
// N-12 ゲスト notifyReady / sendRoomSet（段階6-7a）
// ============================================================
countGroup('N-12 ゲスト notifyReady / sendRoomSet（段階6-7a）', function () {
  var before = checked;

  function readyCount(tr) {
    var n = 0; var k = 0;
    while (k < tr.sent.length) { if (tr.sent[k].type === 'ready') n++; k++; }
    return n;
  }
  function roomSetCount(tr) {
    var n = 0; var k = 0;
    while (k < tr.sent.length) { if (tr.sent[k].type === 'roomSet') n++; k++; }
    return n;
  }

  function newGuest() {
    var tr = makeRecordTransport();
    var guest = LTS.netsession.createGuest({
      transport: tr,
      name: 'ゲストN12',
      version: '0.0.0',
      now: function () { return 0; },
      onJoinResult: function () {}
    });
    return { tr: tr, guest: guest };
  }

  // ---- notifyReady ----

  // N-12a joining（welcome 前）：false、ready は送られない
  (function () {
    var t = newGuest();
    check(t.guest.status() === 'joining', 'N-12a status===joining');
    var r = t.guest.notifyReady('match-abc');
    check(r === false, 'N-12a joining notifyReady===false');
    check(readyCount(t.tr) === 0, 'N-12a joining ready が 0 通 (実際=' + readyCount(t.tr) + '通)');
  })();

  // N-12b welcome 後（waiting）：true、{type:'ready', matchId} が 1 通
  (function () {
    var t = newGuest();
    t.tr.deliverLatest({ type: 'welcome' });
    check(t.guest.status() === 'waiting', 'N-12b status===waiting');
    var before = t.tr.sent.length;
    var r = t.guest.notifyReady('match-abc');
    check(r === true, 'N-12b waiting notifyReady===true');
    check(t.tr.sent.length === before + 1, 'N-12b send が 1 通増える (before=' + before + ' after=' + t.tr.sent.length + ')');
    check(JSON.stringify(t.tr.sent[t.tr.sent.length - 1]) === JSON.stringify({ type: 'ready', matchId: 'match-abc' }), 'N-12b 最後の送信が {type:ready,matchId}');
    check(readyCount(t.tr) === 1, 'N-12b ready が 1 通 (実際=' + readyCount(t.tr) + '通)');
  })();

  // N-12c init 後（playing）：true
  (function () {
    var t = newGuest();
    t.tr.deliverLatest({ type: 'welcome' });
    t.tr.deliverLatest(initMsg());
    check(t.guest.status() === 'playing', 'N-12c status===playing');
    var before = t.tr.sent.length;
    var r = t.guest.notifyReady('match-xyz');
    check(r === true, 'N-12c playing notifyReady===true');
    check(t.tr.sent.length === before + 1, 'N-12c send が 1 通増える (before=' + before + ' after=' + t.tr.sent.length + ')');
    check(JSON.stringify(t.tr.sent[t.tr.sent.length - 1]) === JSON.stringify({ type: 'ready', matchId: 'match-xyz' }), 'N-12c 最後の送信が {type:ready,matchId}');
  })();

  // N-12d 2 回呼ぶと 2 通送られる
  (function () {
    var t = newGuest();
    t.tr.deliverLatest({ type: 'welcome' });
    t.tr.deliverLatest(initMsg());
    t.guest.notifyReady('match-a');
    t.guest.notifyReady('match-b');
    check(readyCount(t.tr) === 2, 'N-12d 2 回呼びで ready が 2 通 (実際=' + readyCount(t.tr) + '通)');
    check(JSON.stringify(t.tr.sent[t.tr.sent.length - 1]) === JSON.stringify({ type: 'ready', matchId: 'match-b' }), 'N-12d 2 通目 matchId=match-b');
  })();

  // N-12e destroy 後：false で送られない
  (function () {
    var t = newGuest();
    t.tr.deliverLatest({ type: 'welcome' });
    t.tr.deliverLatest(initMsg());
    t.guest.destroy();
    check(t.guest.status() === 'destroyed', 'N-12e status===destroyed');
    var before = t.tr.sent.length;
    var r = t.guest.notifyReady('match-abc');
    check(r === false, 'N-12e destroyed notifyReady===false');
    check(t.tr.sent.length === before, 'N-12e destroy 後 send しない (before=' + before + ' after=' + t.tr.sent.length + ')');
  })();

  // N-12f failed（reject 後）：false で送られない
  (function () {
    var t = newGuest();
    t.tr.deliverLatest({ type: 'reject', reason: 'version' });
    check(t.guest.status() === 'failed', 'N-12f status===failed');
    var before = t.tr.sent.length;
    var r = t.guest.notifyReady('match-abc');
    check(r === false, 'N-12f failed notifyReady===false');
    check(t.tr.sent.length === before, 'N-12f failed 後 send しない (before=' + before + ' after=' + t.tr.sent.length + ')');
  })();

  // N-12g ホスト死亡（client.linkState='hostDead'）：false で送られない
  (function () {
    var t = newGuest();
    t.tr.deliverLatest({ type: 'welcome' });
    check(t.guest.status() === 'waiting', 'N-12g status===waiting');
    var client = t.guest.client();
    client.linkState = 'hostDead';
    var before = t.tr.sent.length;
    var r = t.guest.notifyReady('match-abc');
    check(r === false, 'N-12g hostDead notifyReady===false');
    check(t.tr.sent.length === before, 'N-12g hostDead 後 send しない (before=' + before + ' after=' + t.tr.sent.length + ')');
  })();

  // N-12h transport.send が例外を投げる：false を返し、例外を外へ出さない
  (function () {
    var t = newGuest();
    t.tr.deliverLatest({ type: 'welcome' });
    t.tr.deliverLatest(initMsg());
    t.tr.setThrow(true);
    var before = t.tr.sent.length;
    var threw = false;
    var r = false;
    try { r = t.guest.notifyReady('match-abc'); } catch (e) { threw = true; }
    check(threw === false, 'N-12h 例外を外に出さない');
    check(r === false, 'N-12h send 例外時 notifyReady===false');
    check(t.tr.sent.length === before, 'N-12h 例外時 send しない (before=' + before + ' after=' + t.tr.sent.length + ')');
  })();

  // N-12i matchId が空・65文字・数値は false で送られない
  (function () {
    var t = newGuest();
    t.tr.deliverLatest({ type: 'welcome' });
    t.tr.deliverLatest(initMsg());
    var before = t.tr.sent.length;
    var longId = '';
    var k = 0;
    while (k < 65) { longId = longId + 'a'; k++; }
    check(longId.length === 65, 'N-12i 65文字 matchId を生成 (length=' + longId.length + ')');
    check(t.guest.notifyReady('') === false, 'N-12i 空 matchId false');
    check(t.guest.notifyReady(longId) === false, 'N-12i 65文字 matchId false');
    check(t.guest.notifyReady(12345) === false, 'N-12i 数値 matchId false');
    check(t.tr.sent.length === before, 'N-12i 不正 matchId で send しない (before=' + before + ' after=' + t.tr.sent.length + ')');
  })();

  // N-12j 送った {type:'ready', matchId} を LTS.validate.checkUp に通すと ok:true
  (function () {
    var t = newGuest();
    t.tr.deliverLatest({ type: 'welcome' });
    t.tr.deliverLatest(initMsg());
    t.guest.notifyReady('match-abc');
    var msg = t.tr.sent[t.tr.sent.length - 1];
    var bytes = JSON.stringify(msg).length;
    var vr = LTS.validate.checkUp(msg, bytes);
    check(vr.ok === true, 'N-12j checkUp({type:ready}) ok===true (reason=' + vr.reason + ')');
    check(msg.type === 'ready', 'N-12j 送信メッセージ type===ready');
    check(msg.matchId === 'match-abc', 'N-12j 送信メッセージ matchId===match-abc');
  })();

  // ---- sendRoomSet ----

  // N-12k {control:'wasd'} で true
  (function () {
    var t = newGuest();
    t.tr.deliverLatest({ type: 'welcome' });
    t.tr.deliverLatest(initMsg());
    var before = t.tr.sent.length;
    var r = t.guest.sendRoomSet({ control: 'wasd' });
    check(r === true, 'N-12k sendRoomSet({control:wasd})===true');
    check(t.tr.sent.length === before + 1, 'N-12k send が 1 通増える (before=' + before + ' after=' + t.tr.sent.length + ')');
    check(JSON.stringify(t.tr.sent[t.tr.sent.length - 1]) === JSON.stringify({ type: 'roomSet', control: 'wasd' }), 'N-12k 最後の送信が {type:roomSet,control:wasd}');
    check(Object.keys(t.tr.sent[t.tr.sent.length - 1]).length === 2, 'N-12k 送信キーは type/control のみ (keys=' + JSON.stringify(Object.keys(t.tr.sent[t.tr.sent.length - 1])) + ')');
  })();

  // N-12l {colorIdx:3} で true
  (function () {
    var t = newGuest();
    t.tr.deliverLatest({ type: 'welcome' });
    t.tr.deliverLatest(initMsg());
    var before = t.tr.sent.length;
    var r = t.guest.sendRoomSet({ colorIdx: 3 });
    check(r === true, 'N-12l sendRoomSet({colorIdx:3})===true');
    check(JSON.stringify(t.tr.sent[t.tr.sent.length - 1]) === JSON.stringify({ type: 'roomSet', colorIdx: 3 }), 'N-12l 最後の送信が {type:roomSet,colorIdx:3}');
    check(Object.keys(t.tr.sent[t.tr.sent.length - 1]).length === 2, 'N-12l 送信キーは type/colorIdx のみ (keys=' + JSON.stringify(Object.keys(t.tr.sent[t.tr.sent.length - 1])) + ')');
  })();

  // N-12m 両方で true、送信内容が msg のキーだけ（余計なキー無し）
  (function () {
    var t = newGuest();
    t.tr.deliverLatest({ type: 'welcome' });
    t.tr.deliverLatest(initMsg());
    var before = t.tr.sent.length;
    var r = t.guest.sendRoomSet({ control: 'arrows', colorIdx: 1 });
    check(r === true, 'N-12m sendRoomSet({control,colorIdx})===true');
    check(JSON.stringify(t.tr.sent[t.tr.sent.length - 1]) === JSON.stringify({ type: 'roomSet', control: 'arrows', colorIdx: 1 }), 'N-12m 最後の送信が {type:roomSet,control:arrows,colorIdx:1}');
    var keys = Object.keys(t.tr.sent[t.tr.sent.length - 1]);
    check(keys.length === 3, 'N-12m 送信キーは type/control/colorIdx のみ (keys=' + JSON.stringify(keys) + ')');
  })();

  // N-12n 空 {} は false で送られない
  (function () {
    var t = newGuest();
    t.tr.deliverLatest({ type: 'welcome' });
    t.tr.deliverLatest(initMsg());
    var before = t.tr.sent.length;
    var r = t.guest.sendRoomSet({});
    check(r === false, 'N-12n sendRoomSet({})===false');
    check(t.tr.sent.length === before, 'N-12n 空 {} で send しない (before=' + before + ' after=' + t.tr.sent.length + ')');
  })();

  // N-12o control:'a b'（空白含む）→ false
  (function () {
    var t = newGuest();
    t.tr.deliverLatest({ type: 'welcome' });
    t.tr.deliverLatest(initMsg());
    var before = t.tr.sent.length;
    var r = t.guest.sendRoomSet({ control: 'a b' });
    check(r === false, 'N-12o control:a b false');
    check(t.tr.sent.length === before, 'N-12o 不正 control で send しない (before=' + before + ' after=' + t.tr.sent.length + ')');
  })();

  // N-12p control:17文字 → false
  (function () {
    var t = newGuest();
    t.tr.deliverLatest({ type: 'welcome' });
    t.tr.deliverLatest(initMsg());
    var before = t.tr.sent.length;
    var longCtrl = '';
    var k = 0;
    while (k < 17) { longCtrl = longCtrl + 'a'; k++; }
    check(longCtrl.length === 17, 'N-12p 17文字 control を生成 (length=' + longCtrl.length + ')');
    var r = t.guest.sendRoomSet({ control: longCtrl });
    check(r === false, 'N-12p control:17文字 false');
    check(t.tr.sent.length === before, 'N-12p 17文字 control で send しない (before=' + before + ' after=' + t.tr.sent.length + ')');
  })();

  // N-12q colorIdx:6（>= ROOM_COLOR_COUNT=6）→ false
  (function () {
    var t = newGuest();
    t.tr.deliverLatest({ type: 'welcome' });
    t.tr.deliverLatest(initMsg());
    var before = t.tr.sent.length;
    var r = t.guest.sendRoomSet({ colorIdx: 6 });
    check(r === false, 'N-12q colorIdx:6 false');
    check(t.tr.sent.length === before, 'N-12q colorIdx:6 で send しない (before=' + before + ' after=' + t.tr.sent.length + ')');
  })();

  // N-12r colorIdx:1.5（小数）→ false
  (function () {
    var t = newGuest();
    t.tr.deliverLatest({ type: 'welcome' });
    t.tr.deliverLatest(initMsg());
    var before = t.tr.sent.length;
    var r = t.guest.sendRoomSet({ colorIdx: 1.5 });
    check(r === false, 'N-12r colorIdx:1.5 false');
    check(t.tr.sent.length === before, 'N-12r colorIdx:1.5 で send しない (before=' + before + ' after=' + t.tr.sent.length + ')');
  })();

  // N-12s colorIdx:'1'（文字列）→ false
  (function () {
    var t = newGuest();
    t.tr.deliverLatest({ type: 'welcome' });
    t.tr.deliverLatest(initMsg());
    var before = t.tr.sent.length;
    var r = t.guest.sendRoomSet({ colorIdx: '1' });
    check(r === false, 'N-12s colorIdx:"1" false');
    check(t.tr.sent.length === before, 'N-12s 文字列 colorIdx で send しない (before=' + before + ' after=' + t.tr.sent.length + ')');
  })();

  // N-12t null → false
  (function () {
    var t = newGuest();
    t.tr.deliverLatest({ type: 'welcome' });
    t.tr.deliverLatest(initMsg());
    var before = t.tr.sent.length;
    var r = t.guest.sendRoomSet(null);
    check(r === false, 'N-12t null false');
    check(t.tr.sent.length === before, 'N-12t null で send しない (before=' + before + ' after=' + t.tr.sent.length + ')');
  })();

  // N-12u joining/destroy/failed/hostDead/send例外 は false
  (function () {
    // joining
    var t1 = newGuest();
    check(t1.guest.sendRoomSet({ control: 'wasd' }) === false, 'N-12u joining sendRoomSet===false');
    check(roomSetCount(t1.tr) === 0, 'N-12u joining roomSet が 0 通 (実際=' + roomSetCount(t1.tr) + '通)');
    // destroy
    var t2 = newGuest();
    t2.tr.deliverLatest({ type: 'welcome' });
    t2.tr.deliverLatest(initMsg());
    t2.guest.destroy();
    check(t2.guest.sendRoomSet({ control: 'wasd' }) === false, 'N-12u destroyed sendRoomSet===false');
    check(roomSetCount(t2.tr) === 0, 'N-12u destroyed roomSet が 0 通 (実際=' + roomSetCount(t2.tr) + '通)');
    // failed
    var t3 = newGuest();
    t3.tr.deliverLatest({ type: 'reject', reason: 'version' });
    check(t3.guest.sendRoomSet({ control: 'wasd' }) === false, 'N-12u failed sendRoomSet===false');
    check(roomSetCount(t3.tr) === 0, 'N-12u failed roomSet が 0 通 (実際=' + roomSetCount(t3.tr) + '通)');
    // hostDead
    var t4 = newGuest();
    t4.tr.deliverLatest({ type: 'welcome' });
    t4.guest.client().linkState = 'hostDead';
    check(t4.guest.sendRoomSet({ control: 'wasd' }) === false, 'N-12u hostDead sendRoomSet===false');
    check(roomSetCount(t4.tr) === 0, 'N-12u hostDead roomSet が 0 通 (実際=' + roomSetCount(t4.tr) + '通)');
    // send 例外
    var t5 = newGuest();
    t5.tr.deliverLatest({ type: 'welcome' });
    t5.tr.deliverLatest(initMsg());
    t5.tr.setThrow(true);
    var threw = false;
    try { t5.guest.sendRoomSet({ control: 'wasd' }); } catch (e) { threw = true; }
    check(threw === false, 'N-12u 例外を外に出さない');
    check(roomSetCount(t5.tr) === 0, 'N-12u 例外時 roomSet が 0 通 (実際=' + roomSetCount(t5.tr) + '通)');
  })();

  // N-12v 送った roomSet を LTS.validate.checkUp に通すと ok:true（control のみ / colorIdx のみ / 両方）
  (function () {
    var t = newGuest();
    t.tr.deliverLatest({ type: 'welcome' });
    t.tr.deliverLatest(initMsg());
    t.guest.sendRoomSet({ control: 'wasd' });
    t.guest.sendRoomSet({ colorIdx: 3 });
    t.guest.sendRoomSet({ control: 'arrows', colorIdx: 0 });
    var n = 0;
    var k = 0;
    while (k < t.tr.sent.length) {
      var msg = t.tr.sent[k];
      if (msg.type === 'roomSet') {
        var bytes = JSON.stringify(msg).length;
        var vr = LTS.validate.checkUp(msg, bytes);
        check(vr.ok === true, 'N-12v checkUp({type:roomSet}) ok===true (reason=' + vr.reason + ')');
        n++;
      }
      k++;
    }
    check(n === 3, 'N-12v roomSet が 3 通 (実際=' + n + '通)');
  })();

  check(checked - before > 0, 'N-12 チェック件数が0ではない');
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