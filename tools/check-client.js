// tools/check-client.js — 使い方: node tools/check-client.js
'use strict';
const fs = require('fs');
const path = require('path');
const OUT_DIR = path.join(__dirname, '..', 'js');
const FILES = ['config.js', 'rules.js', 'rng.js', 'ai.js', 'game.js', 'driver.js', 'protocol.js', 'snapshot.js', 'transport.js', 'client.js'];
globalThis.window = globalThis;
globalThis.LTS = {};
for (const f of FILES) require(path.join(OUT_DIR, f));

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MAX_FRAMES = 30 * 60 * 10;
let violations = 0, checks = 0;
function check(cond, msg) {
  checks++;
  if (!cond) { if (violations < 20) console.log('✘ ' + msg); violations++; }
}

// (9) createGame を呼んでいないこと
{
  const src = fs.readFileSync(path.join(OUT_DIR, 'client.js'), 'utf8');
  if (src.indexOf('createGame') >= 0) {
    check(false, '(9) client.js に createGame が含まれている');
  } else {
    check(true, '(9) client.js に createGame が含まれていない');
  }
}

// ===== 試合シミュレーション =====
function runMatch(count, seed, mode, yourIdsList, inputSeed) {
  const hub = LTS.transport.createLoopbackHub();
  const clients = [];
  const hostSyncOks = [];

  for (let ci = 0; ci < count; ci++) {
    const conn = hub.connect();
    const client = LTS.client.create({ transport: conn.transport, sendAck: true });
    const yids = yourIdsList[ci] || [ci];
    client.yourIds = yids;
    clients.push({ conn, client, yids });
  }

  hub.host.onMessage(function (peerId, msg) {
    if (msg.type === 'syncOk') {
      let clientIdx = -1;
      for (let ci = 0; ci < clients.length; ci++) {
        if (clients[ci].conn.peerId === peerId) { clientIdx = ci; break; }
      }
      hostSyncOks.push({ clientIdx: clientIdx, frame: state.frame, playFrame: state.playFrame, cycle: state.cycle, input: msg.input });
    }
  });

  for (let ci = 0; ci < clients.length; ci++) {
    clients[ci].client.onEvent = function (ev, frame) { /* スキップ */ };
  }

  const players = [];
  for (let i = 0; i < count; i++) {
    players.push({ name: 'CPU-' + (i + 1), colorIdx: i, control: 'arrows', isHuman: false });
  }
  var state = LTS.game.createGame({ count, showPersonality: false, players });

  const staticPlayers = state.players.map(p => ({
    id: p.id, name: p.name, colorIdx: p.colorIdx, color: p.color, isHuman: p.isHuman
  }));

  for (let ci = 0; ci < clients.length; ci++) {
    hub.host.send(clients[ci].conn.peerId, {
      type: 'init', version: '0.0.0', players: staticPlayers,
      yourIds: clients[ci].yids, showPersonality: false
    });
  }
  hub.pump();

  for (let ci = 0; ci < clients.length; ci++) {
    var c = clients[ci];
    check(c.client.inited === true, '(1) inited===true count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ci);
    check(c.client.view.players.length === count, '(1) view.players 長 count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ci);
    var yidsOk = true;
    if (c.client.yourIds.length !== c.yids.length) yidsOk = false;
    else {
      for (var k = 0; k < c.yids.length; k++) {
        if (c.client.yourIds[k] !== c.yids[k]) { yidsOk = false; break; }
      }
    }
    check(yidsOk, '(1) yourIds 一致 count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ci);
  }

  var pendingEvents = [];
  var lastSyncFrame = -1;

  while (!state.ended && state.frame < MAX_FRAMES) {
    var beginOk = LTS.game.beginFrame(state);
    if (beginOk) {
      LTS.game.advance(state, LTS.driver.collectCommands(state));
      for (var i = 0; i < state.events.length; i++) {
        pendingEvents.push(state.events[i]);
      }
      state.events.length = 0;
    }

    var sendSync = false;
    if (mode === 'full') {
      sendSync = true;
    } else if (mode === 'cycle') {
      if (state.phase === 'countdown') {
        sendSync = true;
      } else if (state.phase === 'playing' && (state.playFrame - 1) % LTS.config.CYCLE_FRAMES === 0) {
        sendSync = true;
      } else if (state.ended) {
        sendSync = true;
      }
    }

    if (sendSync) {
      // 各クライアントごとに個別の acks と syncMsg を作成
      for (var ci = 0; ci < clients.length; ci++) {
        var cv = clients[ci].client.view;
        var acks = [];
        for (var pi = 0; pi < state.players.length; pi++) {
          var myPlayer = cv.players[pi];
          acks[pi] = {
            pathLen: myPlayer ? myPlayer.path.length : 0,
            spinLen: (myPlayer && myPlayer.spinCells !== null) ? myPlayer.spinCells.length : 0
          };
        }
        var syncMsg = {
          type: 'sync',
          cycle: state.cycle,
          frame: state.frame,
          playFrame: state.playFrame,
          countFrame: state.countFrame,
          phase: state.phase,
          ended: state.ended,
          winnerId: state.winner ? state.winner.id : null,
          full: false,
          players: LTS.snapshot.makePlayers(state, acks),
          events: pendingEvents.slice()
        };

        hub.host.send(clients[ci].conn.peerId, syncMsg);
      }
      pendingEvents = [];
      lastSyncFrame = state.frame;
    }

    hub.pump();

    for (var ci = 0; ci < clients.length; ci++) {
      if (inputSeed !== null) {
        var r = mulberry32(inputSeed + state.frame * 100 + ci)();
        var rel = r < 0.33 ? -1 : (r < 0.66 ? 0 : 1);
        clients[ci].client.setInput(rel);
      }
      clients[ci].client.tick();
    }

    hub.pump();

    for (var ci = 0; ci < clients.length; ci++) {
      var c = clients[ci];
      var shouldCheck = (mode === 'full') || (sendSync && lastSyncFrame === state.frame);
      if (shouldCheck) {
        var p = state.players[ci];
        var proj = LTS.snapshot.project(p);
        var v = c.client.view.players[ci];
        if (v) {
          if (JSON.stringify(v) !== JSON.stringify(proj) || c.client.view.frame !== state.frame || c.client.view.countFrame !== state.countFrame || c.client.view.ended !== state.ended || c.client.cycle !== state.cycle || c.client.phase !== state.phase) {
            console.log('DEBUG mismatch: count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ci + ' f=' + state.frame + ' view.frame=' + c.client.view.frame + ' view.countFrame=' + c.client.view.countFrame + ' view.ended=' + c.client.view.ended + ' client.cycle=' + c.client.cycle + ' client.phase=' + c.client.phase + ' state.frame=' + state.frame + ' state.countFrame=' + state.countFrame + ' state.ended=' + state.ended + ' state.cycle=' + state.cycle + ' state.phase=' + state.phase);
            console.log('  view.player=' + JSON.stringify(v));
            console.log('  project=' + JSON.stringify(proj));
          }
          check(JSON.stringify(v) === JSON.stringify(proj),
            '(2/3) view 不一致 count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ci + ' f=' + state.frame);
          check(c.client.view.frame === state.frame, '(2) view.frame 不一致 count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ci);
          check(c.client.view.countFrame === state.countFrame, '(2) view.countFrame 不一致 count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ci);
          check(c.client.view.ended === state.ended, '(2) view.ended 不一致 count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ci);
          check(c.client.cycle === state.cycle, '(2) client.cycle 不一致 count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ci);
          check(c.client.phase === state.phase, '(2) client.phase 不一致 count=' + count + ' seed=' + seed + ' mode=' + mode + ' ci=' + ci);
        }
      }
    }
  }

  var ackByCycle = {};
  for (var i = 0; i < hostSyncOks.length; i++) {
    var ack = hostSyncOks[i];
    check(ack.playFrame % 3 === 0, '(5) ack playFrame%3===0 count=' + count + ' seed=' + seed + ' mode=' + mode + ' pf=' + ack.playFrame);
    var cycKey = ack.clientIdx + '-' + ack.cycle;
    if (!ackByCycle[cycKey]) ackByCycle[cycKey] = 0;
    ackByCycle[cycKey]++;
  }
  for (var cyc in ackByCycle) {
    check(ackByCycle[cyc] === 1, '(5) client=' + cyc.split('-')[0] + ' cycle=' + cyc.split('-')[1] + ' の ack が 1回 count=' + count + ' seed=' + seed + ' mode=' + mode + ' 実際=' + ackByCycle[cyc]);
  }

  return { count, seed, mode, frame: state.frame, ended: state.ended };
}

// ===== メイン検証ループ =====
for (const count of [2, 4]) {
  for (let seed = 1; seed <= 3; seed++) {
    for (const mode of ['full', 'cycle']) {
      runMatch(count, seed, mode, [[0], [0, 1, 2, 3].slice(0, count)], seed * 1000);
      runMatch(count, seed, mode, [[0, 1, 2, 3].slice(0, count), [0, 1, 2, 3].slice(0, count)], seed * 1000 + 1);
    }
  }
}

console.log('検証項目数=' + checks + ' 違反=' + violations);
console.log(violations === 0 ? '✔ クライアントOK' : '✘ 違反あり');
process.exit(violations === 0 ? 0 : 1);
