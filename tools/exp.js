/* tools/exp.js - 設定 overrides を比較する実験ハーネス
 *
 * Tron.config は参照オブジェクトなので、実行時に書き換えて即座に反映できる。
 * 指標:
 *   - 2人CPUゲーム: クラッシュ総数 / 軌跡衝突 / 直前3回同方向連続のクラッシュ
 *   - 2..6人 bench: 総クラッシュ / self-trail / other-trail / AVOIDABLE
 */
'use strict';
var M = require('./model.js');
var C = M.C;
var Tron = global.Tron;

function freshStats() {
  return { turn: 0, emerg: 0, hold: 0, margin: 0, seedBlocked: 0 };
}

// ---- 2人パターン計測 ----
function twoPlayerStats(seedList) {
  var turns = {};
  var origDecide = Tron.ai.decide;
  Tron.ai.decide = function (self, state) {
    var prev = self._lc;
    var chosen = origDecide(self, state);
    self._lc = chosen;
    if (prev === undefined) prev = self.dir;
    if (chosen !== prev) {
      if (!turns[self.id]) turns[self.id] = [];
      turns[self.id].push({ from: prev, to: chosen });
    }
    return chosen;
  };
  var res = { crashes: 0, trail: 0, same3: 0, same3trail: 0, frames: 0, games: 0 };
  seedList.forEach(function (seed) {
    M.seedRandom(seed);
    turns = {};
    var state = Tron.game.createGame(M.makeSettings(2));
    var f = 0;
    while (!state.ended && f < 8000) { Tron.game.step(state); f++; }
    res.frames += f; res.games++;
    (state.crashLog || []).forEach(function (cl) {
      var cause = String(cl.cause).replace(/:\d+$/, '');
      res.crashes++;
      if (cause === 'other-trail' || cause === 'self-trail') res.trail++;
      var t = (turns[cl.id] || []).slice(-3);
      if (t.length === 3) {
        var sg = t.map(function (x) { return (x.to - x.from + 4) % 4; });
        if (sg[0] === sg[1] && sg[1] === sg[2] && (sg[0] === 1 || sg[0] === 3)) {
          res.same3++;
          if (cause === 'other-trail' || cause === 'self-trail') res.same3trail++;
        }
      }
    });
  });
  Tron.ai.decide = origDecide;
  return res;
}

// ---- bench 相当（全人数） ----
function benchStats(seedBase, gamesPerN) {
  var res = { crashes: 0, self: 0, other: 0, bike: 0, wall: 0, expl: 0, avoid: 0, total: 0, games: 0, frames: 0 };
  for (var n = 2; n <= 6; n++) {
    for (var g = 0; g < gamesPerN; g++) {
      var seed = (seedBase + n * 100003 + g * 7919) >>> 0;
      M.seedRandom(seed);
      var state = Tron.game.createGame(M.makeSettings(n));
      var f = 0, seen = 0;
      while (!state.ended && f < 18000) {
        Tron.game.step(state); f++;
        if (state.crashLog && state.crashLog.length > seen) {
          for (var ci = seen; ci < state.crashLog.length; ci++) {
            var cl = state.crashLog[ci];
            seen = ci + 1;
            var cause = String(cl.cause).replace(/:\d+$/, '');
            res.crashes++; res.total++;
            if (cause === 'self-trail') res.self++;
            else if (cause === 'other-trail') res.other++;
            else if (cause === 'other-bike') res.bike++;
            else if (cause === 'wall') res.wall++;
            else if (cause === 'explosion') res.expl++;
            var p = state.players[cl.id];
            if (p && p.lastDecisionDir >= 0 && p.lastDecisionDir === cl.dir &&
                p.lastEvalTurnSafe >= C.AI_LOOKAHEAD) res.avoid++;
          }
        }
      }
      res.frames += f; res.games++;
    }
  }
  return res;
}

var SEEDS2 = [];
for (var s = 0; s < 40; s++) SEEDS2.push(100000000 + s * 7919);

// variants: [name, overrideObj]
var variants = [];
variants.push(['base', {}]);
var argv = process.argv.slice(2);
if (argv.length) {
  // コマンドライン: name:key=val,key=val ...
  argv.forEach(function (spec) {
    var parts = spec.split(':');
    var name = parts[0];
    var ov = {};
    parts.slice(1).join(':').split(',').forEach(function (kv) {
      var a = kv.split('=');
      ov[a[0]] = parseFloat(a[1]);
    });
    variants.push([name, ov]);
  });
}

variants.forEach(function (v) {
  var name = v[0], ov = v[1];
  var saved = {};
  Object.keys(ov).forEach(function (k) { saved[k] = C[k]; C[k] = ov[k]; });
  var t2 = twoPlayerStats(SEEDS2);
  var b = benchStats(20260101, 12);
  console.log('--- ' + name + ' ' + JSON.stringify(ov) + ' ---');
  console.log('  2P: crashes=' + t2.crashes + ' trail=' + t2.trail +
    ' same3=' + t2.same3 + ' same3trail=' + t2.same3trail +
    ' avgFrames=' + Math.round(t2.frames / t2.games));
  console.log('  ALL: total=' + b.total + ' self=' + b.self + ' other=' + b.other +
    ' bike=' + b.bike + ' wall=' + b.wall + ' expl=' + b.expl +
    ' AVOID=' + b.avoid + ' avgFrames=' + Math.round(b.frames / b.games));
  Object.keys(saved).forEach(function (k) { C[k] = saved[k]; });
});
