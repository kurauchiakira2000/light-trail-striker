/* 診断: 自軌道衝突・ジグザグの実態を計測（ASCII出力のみ） */
'use strict';
var M = require('./model.js');
var C = M.C;

// decide() をラップし、直近の判断履歴を記録する
var decHist = {};
var turnEvents = {};
var origDecide = Tron.ai.decide;
Tron.ai.decide = function (self, state) {
  var d = origDecide(self, state);
  if (!decHist[self.id]) decHist[self.id] = [];
  decHist[self.id].push({
    f: state.frame, d: d,
    sS: self.lastEvalStraightSafe, sT: self.lastEvalTurnSafe,
    safes: self.lastEvalSafes, areas: self.lastEvalAreas,
    ahead: self.lastEvalSelfAhead, cd: self.lastEvalInCd, em: self.lastEvalEmergency
  });
  if (decHist[self.id].length > 40) decHist[self.id].shift();
  // 旋回が確定したフレームを個別に記録（原因追跡用）
  if (d !== self.dir && self.lastEvalSafes) {
    if (!turnEvents[self.id]) turnEvents[self.id] = [];
    turnEvents[self.id].push({
      f: state.frame, from: self.dir, to: d,
      safes: self.lastEvalSafes.slice(), areas: self.lastEvalAreas.slice(),
      ahead: self.lastEvalSelfAhead.slice(), em: self.lastEvalEmergency
    });
  }
  return d;
};

function runGame(seed, n) {
  M.seedRandom(seed);
  var state = Tron.game.createGame(M.makeSettings(n));
  var hist = state.players.map(function () { return []; });   // 各プレイヤーの {(frame, fromDir, toDir)}
  var prevDirs = state.players.map(function (p) { return p.dir; });
  var lastTurnFrame = state.players.map(function () { return -999; });
  var crashInfo = [];
  var frames = 0;
  var stats = { turns: 0, legs: [], selfTrailCrash: 0, otherCrash: 0 };

  while (!state.ended && frames < 6000) {
    prevDirs = state.players.map(function (p) { return p.dir; });
    var before = state.crashLog ? state.crashLog.length : 0;
    Tron.game.step(state);
    frames++;
    if (state.crashLog && state.crashLog.length > before) {
      for (var ci = before; ci < state.crashLog.length; ci++) {
        var cl = state.crashLog[ci];
        var pi = cl.id;
        var recent = hist[pi].filter(function (h) { return h.frame > cl.frame - 120; });
        crashInfo.push({
          cause: cl.cause, frame: cl.frame, pi: pi,
          hitAge: cl.hitAge,
          leg: cl.frame - lastTurnFrame[pi],
          turns120: recent.length,
          seq: recent.map(function (h) { return h.toDir; }).join(''),
          turns: (turnEvents[pi] || []).filter(function (t) { return t.f > cl.frame - 200; }),
          hist: (decHist[pi] || []).slice(-8).map(function (h) {
            return 'f' + h.f + ':d' + h.d + ' cd=' + h.cd + ' em=' + h.em +
              ' safes=[' + h.safes.join(',') + ']' +
              ' areas=[' + h.areas.join(',') + ']' +
              ' ahead=[' + h.ahead.join(',') + ']';
          }).join(' ')
        });
        if (cl.cause === 'self-trail') stats.selfTrailCrash++;
        else stats.otherCrash++;
      }
    }
    state.players.forEach(function (p, i) {
      if (p.dir !== prevDirs[i]) {
        hist[i].push({ frame: frames, fromDir: prevDirs[i], toDir: p.dir });
        lastTurnFrame[i] = frames;
        stats.turns++;
      }
    });
  }
  return { crashInfo: crashInfo, stats: stats, frames: frames, state: state };
}

var tot = { self: 0, other: 0, turns: 0, games: 0, legs: [], crashSamples: [] };
for (var s = 1; s <= 20; s++) {
  var r = runGame(s * 7919, 4);
  tot.games++;
  tot.self += r.stats.selfTrailCrash;
  tot.other += r.stats.otherCrash;
  tot.turns += r.stats.turns;
  r.crashInfo.forEach(function (c) {
    if (c.cause === 'self-trail' && tot.crashSamples.length < 25) tot.crashSamples.push(c);
  });
}
tot.legs.sort(function (a, b) { return a - b; });
console.log('games=' + tot.games + ' turns=' + tot.turns +
  ' turns/game=' + (tot.turns / tot.games).toFixed(1));
console.log('selfTrailCrash=' + tot.self + ' otherCrash=' + tot.other);
console.log('--- self-trail crash samples (leg = frames since last turn, age = trail age) ---');
tot.crashSamples.forEach(function (c) {
  console.log('  p' + c.pi + ' f=' + c.frame + ' leg=' + c.leg + ' age=' + c.hitAge +
    ' turnsIn120f=' + c.turns120 + ' seq=' + c.seq);
  console.log('     hist: ' + c.hist);
  console.log('     turns: ' + c.turns.map(function (t) {
    return 'f' + t.f + ' ' + t.from + '->' + t.to + ' em=' + t.em +
      ' s=[' + t.safes.join(',') + '] a=[' + t.areas.join(',') + '] h=[' + t.ahead.join(',') + ']';
  }).join(' | '));
});
// hitAge の分布: TAIL_WINDOW(14)以下 = ゲーム側で非衝突のはず → モデル不整合の疑い
var ages = tot.crashSamples.map(function (c) { return c.hitAge; }).sort(function (a, b) { return a - b; });
var young = ages.filter(function (a) { return a <= 14; }).length;
console.log('self-trail hitAge: young(<=TAIL_WINDOW)=' + young + ' / ' + ages.length +
  '  min=' + ages[0] + ' max=' + ages[ages.length - 1]);
