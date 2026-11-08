'use strict';
// 再現テスト: 他機軌跡への平行重ね衝突
var M = require('./model.js');
var Tron = global.Tron;
var C = Tron.config;

function runParallelOverlap(redY, greenY) {
  // P0=赤(右), P1=緑(右)。緑が先にy=greenYで軌跡を敷き、赤がy=redYで平行に重ねる
  var st = Tron.game.createGame({
    count: 2, showPersonality: false,
    players: [
      { name: 'P0-赤', colorIdx: 0, control: 'none', isHuman: false },
      { name: 'P1-緑', colorIdx: 2, control: 'none', isHuman: false }
    ]
  });
  var red = st.players[0], green = st.players[1];
  red.dir = 1; green.dir = 1;
  red.x = 100; red.y = redY;
  green.x = 100; green.y = greenY;
  st.phase = 'playing';

  // 緑を先に30フレーム進めて軌跡を敷く（赤はその場で待機＝動かさない）
  for (var i = 0; i < 30; i++) {
    var saveRx = red.x, saveRy = red.y;
    Tron.game.step(st);
    red.x = saveRx; red.y = saveRy;
  }

  // 赤をgreenYの軌跡上に平行移動させる（20フレーム）
  var crashed = false;
  var crashFrame = -1, crashCause = '';
  for (var j = 0; j < 20; j++) {
    var saveGx = green.x, saveGy = green.y;
    Tron.game.step(st);
    if (red.state !== 'ride') { crashed = true; crashFrame = st.frame; crashCause = red.state; break; }
    green.x = saveGx; green.y = saveGy;
  }
  return { crashed: crashed, crashFrame: crashFrame, cause: crashCause,
    redPos: {x: red.x, y: red.y}, state: red.state };
}

// ケースA: 同じy（完全重ね）
var a = runParallelOverlap(100, 100);
console.log('ケースA 同じy=100: crashed=' + a.crashed + ' frame=' + a.crashFrame + ' cause=' + a.cause + ' red=(' + a.redPos.x + ',' + a.redPos.y + ')');

// ケースB: 1pxずれ（red y=101, green y=100）
var b = runParallelOverlap(101, 100);
console.log('ケースB red=101 green=100: crashed=' + b.crashed + ' frame=' + b.crashFrame + ' cause=' + b.cause + ' red=(' + b.redPos.x + ',' + b.redPos.y + ')');

// ケースC: 3pxずれ（red y=103, green y=100）
var c = runParallelOverlap(103, 100);
console.log('ケースC red=103 green=100: crashed=' + c.crashed + ' frame=' + c.crashFrame + ' cause=' + c.cause + ' red=(' + c.redPos.x + ',' + c.redPos.y + ')');

// ケースD: 5pxずれ（red y=105, green y=100）
var d = runParallelOverlap(105, 100);
console.log('ケースD red=105 green=100: crashed=' + d.crashed + ' frame=' + d.crashFrame + ' cause=' + d.cause + ' red=(' + d.redPos.x + ',' + d.redPos.y + ')');