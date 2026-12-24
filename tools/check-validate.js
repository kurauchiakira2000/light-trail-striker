'use strict';
const path = require('path');
const OUT_DIR = path.join(__dirname, '..', 'js');
globalThis.window = globalThis;
globalThis.LTS = {};
const FILES = ['config.js', 'netutil.js', 'validate.js'];
for (const f of FILES) {
  require(path.join(OUT_DIR, f));
}

let violations = 0;
let comparisons = 0;
var lastOk = null;
function fail(msg) {
  if (violations < 20) {
    console.log('✘ ' + msg);
  }
  violations++;
}
function ok(cond, msg) {
  comparisons++;
  if (!cond) {
    fail(msg);
  }
}
function checkUpValid(msg, bytes, label) {
  var r = LTS.validate.checkUp(msg, bytes);
  ok(r.ok === true, label + ' ok=true');
  ok(r.reason === '', label + ' reason empty');
  lastOk = r.ok;
}
function checkUpInvalid(msg, bytes, label) {
  var r = LTS.validate.checkUp(msg, bytes);
  ok(r.ok === false, label + ' ok=false');
  ok(typeof r.reason === 'string' && r.reason.length > 0, label + ' reason non-empty');
  lastOk = r.ok;
}
function checkDownValid(msg, bytes, label, opts) {
  var r = LTS.validate.checkDown(msg, bytes, opts);
  ok(r.ok === true, label + ' ok=true');
  ok(r.reason === '', label + ' reason empty');
  lastOk = r.ok;
}
function checkDownInvalid(msg, bytes, label, opts) {
  var r = LTS.validate.checkDown(msg, bytes, opts);
  ok(r.ok === false, label + ' ok=false');
  ok(typeof r.reason === 'string' && r.reason.length > 0, label + ' reason non-empty');
  lastOk = r.ok;
}

// ---- テストケース表: [label, fn, 期待ok] ----
var cases = [
  // ---- checkUp 正常系 ----
  ['(up) syncOk lensなし', function () { checkUpValid({ type: 'syncOk', cycle: 1, input: 0 }, 100, '(up) syncOk lensなし'); }, true],
  ['(up) syncOk lensあり', function () { checkUpValid({ type: 'syncOk', cycle: 2, input: 1, lens: [{ pathLen: 10, spinLen: 5 }] }, 100, '(up) syncOk lensあり'); }, true],
  ['(up) resync', function () { checkUpValid({ type: 'resync' }, 100, '(up) resync'); }, true],
  ['(up) inRoom ok', function () {
    var msg = { type: 'inRoom' };
    var bytes = JSON.stringify(msg).length;
    var r = LTS.validate.checkUp(msg, bytes);
    ok(r.ok === true, '(up) inRoom ok=true');
    ok(r.reason === '', '(up) inRoom reason=' + r.reason);
    lastOk = true;
  }, true],
  ['(up) inRoom too_large', function () {
    var msg = { type: 'inRoom' };
    var r = LTS.validate.checkUp(msg, LTS.config.MAX_MSG_BYTES_UP + 1);
    ok(r.ok === false, '(up) inRoom too_large ok=false');
    ok(r.reason === 'too_large', '(up) inRoom too_large reason=' + r.reason);
    lastOk = false;
  }, false],
  ['(up) inroom unknown_type', function () {
    var msg = { type: 'inroom' };
    var bytes = JSON.stringify(msg).length;
    var r = LTS.validate.checkUp(msg, bytes);
    ok(r.ok === false, '(up) inroom ok=false');
    ok(r.reason === 'unknown_type', '(up) inroom reason=' + r.reason);
    lastOk = false;
  }, false],
  ['(up) keepAliveAck', function () { checkUpValid({ type: 'keepAliveAck', seq: 5 }, 100, '(up) keepAliveAck'); }, true],
  ['(up) ready', function () { checkUpValid({ type: 'ready', matchId: 'abc123' }, 100, '(up) ready'); }, true],
  // ---- checkUp 異常系 ----
  ['(up) null', function () { checkUpInvalid(null, 100, '(up) null'); }, false],
  ['(up) undefined', function () { checkUpInvalid(undefined, 100, '(up) undefined'); }, false],
  ['(up) 数値', function () { checkUpInvalid(42, 100, '(up) 数値'); }, false],
  ['(up) 文字列', function () { checkUpInvalid('hello', 100, '(up) 文字列'); }, false],
  ['(up) 配列', function () { checkUpInvalid([1, 2, 3], 100, '(up) 配列'); }, false],
  ['(up) {}', function () { checkUpInvalid({}, 100, '(up) {}'); }, false],
  ['(up) type数値', function () { checkUpInvalid({ type: 123 }, 100, '(up) type数値'); }, false],
  ['(up) 未知type', function () { checkUpInvalid({ type: 'bogus' }, 100, '(up) 未知type'); }, false],
  ['(up) sync型', function () { checkUpInvalid({ type: 'sync', cycle: 1 }, 100, '(up) sync型'); }, false],
  ['(up) syncOk cycle小数', function () { checkUpInvalid({ type: 'syncOk', cycle: 1.5, input: 0 }, 100, '(up) syncOk cycle小数'); }, false],
  ['(up) syncOk cycle文字列', function () { checkUpInvalid({ type: 'syncOk', cycle: '1', input: 0 }, 100, '(up) syncOk cycle文字列'); }, false],
  ['(up) syncOk cycle NaN', function () { checkUpInvalid({ type: 'syncOk', cycle: NaN, input: 0 }, 100, '(up) syncOk cycle NaN'); }, false],
  ['(up) syncOk cycle Infinity', function () { checkUpInvalid({ type: 'syncOk', cycle: Infinity, input: 0 }, 100, '(up) syncOk cycle Infinity'); }, false],
  ['(up) syncOk input=2', function () { checkUpInvalid({ type: 'syncOk', cycle: 1, input: 2 }, 100, '(up) syncOk input=2'); }, false],
  ['(up) syncOk input文字列', function () { checkUpInvalid({ type: 'syncOk', cycle: 1, input: '1' }, 100, '(up) syncOk input文字列'); }, false],
  ['(up) syncOk input null', function () { checkUpInvalid({ type: 'syncOk', cycle: 1, input: null }, 100, '(up) syncOk input null'); }, false],
  ['(up) syncOk lens文字列', function () { checkUpInvalid({ type: 'syncOk', cycle: 1, input: 0, lens: 'notarray' }, 100, '(up) syncOk lens文字列'); }, false],
  ['(up) syncOk lens長さ7', function () { checkUpInvalid({ type: 'syncOk', cycle: 1, input: 0, lens: [{ pathLen: 1, spinLen: 1 }, { pathLen: 1, spinLen: 1 }, { pathLen: 1, spinLen: 1 }, { pathLen: 1, spinLen: 1 }, { pathLen: 1, spinLen: 1 }, { pathLen: 1, spinLen: 1 }, { pathLen: 1, spinLen: 1 }] }, 100, '(up) syncOk lens長さ7'); }, false],
  ['(up) syncOk lens要素null', function () { checkUpInvalid({ type: 'syncOk', cycle: 1, input: 0, lens: [null] }, 100, '(up) syncOk lens要素null'); }, false],
  ['(up) syncOk lens pathLen小数', function () { checkUpInvalid({ type: 'syncOk', cycle: 1, input: 0, lens: [{ pathLen: 1.5, spinLen: 1 }] }, 100, '(up) syncOk lens pathLen小数'); }, false],
  ['(up) syncOk lens pathLen負', function () { checkUpInvalid({ type: 'syncOk', cycle: 1, input: 0, lens: [{ pathLen: -1, spinLen: 1 }] }, 100, '(up) syncOk lens pathLen負'); }, false],
  ['(up) keepAliveAck seq無し', function () { checkUpInvalid({ type: 'keepAliveAck' }, 100, '(up) keepAliveAck seq無し'); }, false],
  ['(up) keepAliveAck seq文字列', function () { checkUpInvalid({ type: 'keepAliveAck', seq: '5' }, 100, '(up) keepAliveAck seq文字列'); }, false],
  ['(up) ready matchId数値', function () { checkUpInvalid({ type: 'ready', matchId: 123 }, 100, '(up) ready matchId数値'); }, false],
  ['(up) ready matchId長65', function () { checkUpInvalid({ type: 'ready', matchId: 'a'.repeat(65) }, 100, '(up) ready matchId長65'); }, false],
  ['(up) bytes MAX+1', function () { checkUpInvalid({ type: 'keepAliveAck', seq: 1 }, LTS.config.MAX_MSG_BYTES_UP + 1, '(up) bytes MAX+1'); }, false],
  // ---- checkDown 正常系 ----
  ['(down) init', function () { checkDownValid({ type: 'init', version: '1.0.0', players: [], yourIds: [0, 1], showPersonality: false }, 100, '(down) init'); }, true],
  ['(down) sync最小', function () { checkDownValid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [], events: [] }, 100, '(down) sync最小'); }, true],
  ['(down) hold', function () { checkDownValid({ type: 'hold', cycle: 1 }, 100, '(down) hold'); }, true],
  ['(down) keepAlive', function () { checkDownValid({ type: 'keepAlive', seq: 1 }, 100, '(down) keepAlive'); }, true],
  // ---- 段階5-12e-1a: keepAlive rtt 検証 ----
  ['(down) keepAlive rtt 0', function () { checkDownValid({ type: 'keepAlive', seq: 1, rtt: 0 }, 100, '(down) keepAlive rtt 0'); }, true],
  ['(down) keepAlive rtt 40', function () { checkDownValid({ type: 'keepAlive', seq: 1, rtt: 40 }, 100, '(down) keepAlive rtt 40'); }, true],
  ['(down) keepAlive rtt 小数', function () { checkDownInvalid({ type: 'keepAlive', seq: 1, rtt: 1.5 }, 100, '(down) keepAlive rtt 小数'); }, false],
  ['(down) keepAlive rtt 負', function () { checkDownInvalid({ type: 'keepAlive', seq: 1, rtt: -1 }, 100, '(down) keepAlive rtt 負'); }, false],
  ['(down) keepAlive rtt NaN', function () { checkDownInvalid({ type: 'keepAlive', seq: 1, rtt: NaN }, 100, '(down) keepAlive rtt NaN'); }, false],
  ['(down) keepAlive rtt 文字列', function () { checkDownInvalid({ type: 'keepAlive', seq: 1, rtt: '40' }, 100, '(down) keepAlive rtt 文字列'); }, false],
  ['(down) keepAlive rtt Infinity', function () { checkDownInvalid({ type: 'keepAlive', seq: 1, rtt: Infinity }, 100, '(down) keepAlive rtt Infinity'); }, false],
  ['(down) keepAlive rtt null', function () { checkDownInvalid({ type: 'keepAlive', seq: 1, rtt: null }, 100, '(down) keepAlive rtt null'); }, false],
  ['(down) readyCheck', function () { checkDownValid({ type: 'readyCheck', matchId: 'abc123' }, 100, '(down) readyCheck'); }, true],

  // ---- checkDown 異常系 ----
  ['(down) null', function () { checkDownInvalid(null, 100, '(down) null'); }, false],
  ['(down) 未知type', function () { checkDownInvalid({ type: 'unknown' }, 100, '(down) 未知type'); }, false],
  ['(down) syncOk型', function () { checkDownInvalid({ type: 'syncOk', cycle: 1, input: 0 }, 100, '(down) syncOk型'); }, false],
  ['(down) sync players長さ7', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [1, 2, 3, 4, 5, 6, 7], events: [] }, 100, '(down) sync players長さ7'); }, false],
  ['(down) sync players非配列', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: 'notarray', events: [] }, 100, '(down) sync players非配列'); }, false],
  ['(down) sync events長さ201', function () { var events201 = []; for (var i = 0; i < 201; i++) events201.push({ type: 'e' }); checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [], events: events201 }, 100, '(down) sync events長さ201'); }, false],
  ['(down) sync phase bogus', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'bogus', ended: false, winnerId: null, full: true, players: [], events: [] }, 100, '(down) sync phase bogus'); }, false],
  ['(down) sync cycle小数', function () { checkDownInvalid({ type: 'sync', cycle: 1.5, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [], events: [] }, 100, '(down) sync cycle小数'); }, false],
  ['(down) init yourIds文字列配列', function () { checkDownInvalid({ type: 'init', version: '1.0.0', players: [], yourIds: ['0', '1'], showPersonality: false }, 100, '(down) init yourIds文字列配列'); }, false],
  ['(down) hold cycle無し', function () { checkDownInvalid({ type: 'hold' }, 100, '(down) hold cycle無し'); }, false],
  ['(down) bytes MAX+1', function () { checkDownInvalid({ type: 'keepAlive', seq: 1 }, LTS.config.MAX_MSG_BYTES_DOWN + 1, '(down) bytes MAX+1'); }, false],
  // ---- checkDown sync 追加整数/boolean検証 (段階4-7a) ----
  ['(down) sync frame小数', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0.5, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [], events: [] }, 100, '(down) sync frame小数'); }, false],
  ['(down) sync playFrame文字列', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: '0', countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [], events: [] }, 100, '(down) sync playFrame文字列'); }, false],
  ['(down) sync countFrame NaN', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: NaN, phase: 'countdown', ended: false, winnerId: null, full: true, players: [], events: [] }, 100, '(down) sync countFrame NaN'); }, false],
  ['(down) sync ended文字列', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: 'false', winnerId: null, full: true, players: [], events: [] }, 100, '(down) sync ended文字列'); }, false],
  // ---- checkDown sync players 要素検証 (段階4-9c) ----
  ['(down) sync players要素null', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [null], events: [] }, 100, '(down) sync players要素null'); }, false],
  ['(down) sync players要素数値', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [42], events: [] }, 100, '(down) sync players要素数値'); }, false],
  ['(down) sync players要素配列', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [[1,2,3]], events: [] }, 100, '(down) sync players要素配列'); }, false],
  ['(down) sync players id文字列', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [{ id: '0', x: 0, y: 0, dir: 0, state: 'ride', spinCX: null, spinCY: null, spinMoved: 0, spinDist: 0, spinStartFrame: null, expl: null, fadeT: -1, personality: null, kimagureSub: null, pathFrom: 0, pathAdd: [], spinCellsFrom: 0, spinCellsAdd: [] }], events: [] }, 100, '(down) sync players id文字列'); }, false],
  ['(down) sync players x NaN', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [{ id: 0, x: NaN, y: 0, dir: 0, state: 'ride', spinCX: null, spinCY: null, spinMoved: 0, spinDist: 0, spinStartFrame: null, expl: null, fadeT: -1, personality: null, kimagureSub: null, pathFrom: 0, pathAdd: [], spinCellsFrom: 0, spinCellsAdd: [] }], events: [] }, 100, '(down) sync players x NaN'); }, false],
  ['(down) sync players x 文字列', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [{ id: 0, x: '0', y: 0, dir: 0, state: 'ride', spinCX: null, spinCY: null, spinMoved: 0, spinDist: 0, spinStartFrame: null, expl: null, fadeT: -1, personality: null, kimagureSub: null, pathFrom: 0, pathAdd: [], spinCellsFrom: 0, spinCellsAdd: [] }], events: [] }, 100, '(down) sync players x 文字列'); }, false],
  ['(down) sync players state 列挙外', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [{ id: 0, x: 0, y: 0, dir: 0, state: 'dead', spinCX: null, spinCY: null, spinMoved: 0, spinDist: 0, spinStartFrame: null, expl: null, fadeT: -1, personality: null, kimagureSub: null, pathFrom: 0, pathAdd: [], spinCellsFrom: 0, spinCellsAdd: [] }], events: [] }, 100, '(down) sync players state 列挙外'); }, false],
  ['(down) sync players pathAdd 非配列', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [{ id: 0, x: 0, y: 0, dir: 0, state: 'ride', spinCX: null, spinCY: null, spinMoved: 0, spinDist: 0, spinStartFrame: null, expl: null, fadeT: -1, personality: null, kimagureSub: null, pathFrom: 0, pathAdd: 'notarray', spinCellsFrom: 0, spinCellsAdd: [] }], events: [] }, 100, '(down) sync players pathAdd 非配列'); }, false],
  ['(down) sync players pathAdd 要素非オブジェクト', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [{ id: 0, x: 0, y: 0, dir: 0, state: 'ride', spinCX: null, spinCY: null, spinMoved: 0, spinDist: 0, spinStartFrame: null, expl: null, fadeT: -1, personality: null, kimagureSub: null, pathFrom: 0, pathAdd: [42], spinCellsFrom: 0, spinCellsAdd: [] }], events: [] }, 100, '(down) sync players pathAdd 要素非オブジェクト'); }, false],
  ['(down) sync players spinCellsAdd 非配列', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [{ id: 0, x: 0, y: 0, dir: 0, state: 'ride', spinCX: null, spinCY: null, spinMoved: 0, spinDist: 0, spinStartFrame: null, expl: null, fadeT: -1, personality: null, kimagureSub: null, pathFrom: 0, pathAdd: [], spinCellsFrom: 0, spinCellsAdd: 'notarray' }], events: [] }, 100, '(down) sync players spinCellsAdd 非配列'); }, false],
  ['(down) sync players spinCellsAdd 要素非数値', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [{ id: 0, x: 0, y: 0, dir: 0, state: 'ride', spinCX: null, spinCY: null, spinMoved: 0, spinDist: 0, spinStartFrame: null, expl: null, fadeT: -1, personality: null, kimagureSub: null, pathFrom: 0, pathAdd: [], spinCellsFrom: 0, spinCellsAdd: ['x'] }], events: [] }, 100, '(down) sync players spinCellsAdd 要素非数値'); }, false],
  ['(down) sync players 正常1件', function () { checkDownValid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [{ id: 0, x: 0, y: 0, dir: 0, state: 'ride', spinCX: null, spinCY: null, spinMoved: 0, spinDist: 0, spinStartFrame: null, expl: null, fadeT: -1, personality: null, kimagureSub: null, pathFrom: 0, pathAdd: [], spinCellsFrom: 0, spinCellsAdd: [] }], events: [] }, 100, '(down) sync players 正常1件'); }, true],
  // ---- 回帰テスト: spinCellsFrom -1 の正当性 (段階4-9c-fix2) ----
  ['(down) sync players spinCellsFrom -1 正当', function () { checkDownValid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [{ id: 0, x: 0, y: 0, dir: 0, state: 'ride', spinCX: null, spinCY: null, spinMoved: 0, spinDist: 0, spinStartFrame: null, expl: null, fadeT: -1, personality: null, kimagureSub: null, pathFrom: 0, pathAdd: [], spinCellsFrom: -1, spinCellsAdd: [] }], events: [] }, 100, '(down) sync players spinCellsFrom -1 正当'); }, true],
  ['(down) sync players spinCellsFrom -2 不正', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [{ id: 0, x: 0, y: 0, dir: 0, state: 'ride', spinCX: null, spinCY: null, spinMoved: 0, spinDist: 0, spinStartFrame: null, expl: null, fadeT: -1, personality: null, kimagureSub: null, pathFrom: 0, pathAdd: [], spinCellsFrom: -2, spinCellsAdd: [] }], events: [] }, 100, '(down) sync players spinCellsFrom -2 不正'); }, false],
  ['(down) sync players pathFrom -1 不正', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [{ id: 0, x: 0, y: 0, dir: 0, state: 'ride', spinCX: null, spinCY: null, spinMoved: 0, spinDist: 0, spinStartFrame: null, expl: null, fadeT: -1, personality: null, kimagureSub: null, pathFrom: -1, pathAdd: [], spinCellsFrom: -1, spinCellsAdd: [] }], events: [] }, 100, '(down) sync players pathFrom -1 不正'); }, false],
  ['(down) sync players state spin 数値スピン', function () { checkDownValid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [{ id: 0, x: 114, y: 96, dir: 0, state: 'spin', spinCX: 100, spinCY: 90, spinMoved: 0, spinDist: 0, spinStartFrame: 5, expl: null, fadeT: -1, personality: null, kimagureSub: null, pathFrom: 0, pathAdd: [], spinCellsFrom: -1, spinCellsAdd: [1, 2, 3] }], events: [] }, 100, '(down) sync players state spin 数値スピン'); }, true],
  ['(down) sync players expl オブジェクト', function () { checkDownValid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [{ id: 0, x: 0, y: 0, dir: 0, state: 'explode', spinCX: null, spinCY: null, spinMoved: 0, spinDist: 0, spinStartFrame: null, expl: { x: 100, y: 90, r: 10, max: 30, growing: true }, fadeT: -1, personality: null, kimagureSub: null, pathFrom: 0, pathAdd: [], spinCellsFrom: -1, spinCellsAdd: [] }], events: [] }, 100, '(down) sync players expl オブジェクト'); }, true],

  // ---- checkUp: hello 正常系 / 異常系 ----
  ['(up) hello 正常', function () { checkUpValid({ type: 'hello', version: '1.0.0', name: 'abc' }, 100, '(up) hello 正常'); }, true],
  ['(up) hello version数値', function () { checkUpInvalid({ type: 'hello', version: 123, name: 'abc' }, 100, '(up) hello version数値'); }, false],
  ['(up) hello version 1.0', function () { checkUpInvalid({ type: 'hello', version: '1.0', name: 'abc' }, 100, '(up) hello version 1.0'); }, false],
  ['(up) hello version a.b.c', function () { checkUpInvalid({ type: 'hello', version: 'a.b.c', name: 'abc' }, 100, '(up) hello version a.b.c'); }, false],
  ['(up) hello version 1.0.0.0', function () { checkUpInvalid({ type: 'hello', version: '1.0.0.0', name: 'abc' }, 100, '(up) hello version 1.0.0.0'); }, false],
  ['(up) hello version 5桁', function () { checkUpInvalid({ type: 'hello', version: '12345.0.0', name: 'abc' }, 100, '(up) hello version 5桁'); }, false],
  ['(up) hello name数値', function () { checkUpInvalid({ type: 'hello', version: '1.0.0', name: 42 }, 100, '(up) hello name数値'); }, false],
  ['(up) hello name空', function () { checkUpInvalid({ type: 'hello', version: '1.0.0', name: '' }, 100, '(up) hello name空'); }, false],
  ['(up) hello name空白入り', function () { checkUpInvalid({ type: 'hello', version: '1.0.0', name: 'a b' }, 100, '(up) hello name空白入り'); }, false],
  ['(up) hello name制御文字', function () { checkUpInvalid({ type: 'hello', version: '1.0.0', name: 'a\u0001b' }, 100, '(up) hello name制御文字'); }, false],
  ['(up) hello name重み13', function () { checkUpInvalid({ type: 'hello', version: '1.0.0', name: 'あいうえおかa' }, 100, '(up) hello name重み13'); }, false],
  ['(up) hello name孤立サロゲート', function () { checkUpInvalid({ type: 'hello', version: '1.0.0', name: 'a\uD800b' }, 100, '(up) hello name孤立サロゲート'); }, false],
  ['(up) hello name65文字', function () { checkUpInvalid({ type: 'hello', version: '1.0.0', name: 'a'.repeat(65) }, 100, '(up) hello name65文字'); }, false],
  ['(up) hello version欠落', function () { checkUpInvalid({ type: 'hello', name: 'abc' }, 100, '(up) hello version欠落'); }, false],
  ['(up) hello name欠落', function () { checkUpInvalid({ type: 'hello', version: '1.0.0' }, 100, '(up) hello name欠落'); }, false],

  // ---- checkDown: welcome / reject ----
  ['(down) welcome ok', function () { checkDownValid({ type: 'welcome' }, 100, '(down) welcome ok'); }, true],
  ['(down) reject version ok', function () { checkDownValid({ type: 'reject', reason: 'version' }, 100, '(down) reject version ok'); }, true],
  ['(down) reject full ok', function () { checkDownValid({ type: 'reject', reason: 'full' }, 100, '(down) reject full ok'); }, true],
  ['(down) reject started ok', function () { checkDownValid({ type: 'reject', reason: 'started' }, 100, '(down) reject started ok'); }, true],
  ['(down) reject reason不正', function () { checkDownInvalid({ type: 'reject', reason: 'bogus' }, 100, '(down) reject reason不正'); }, false],
  ['(down) reject reason欠落', function () { checkDownInvalid({ type: 'reject' }, 100, '(down) reject reason欠落'); }, false],
  ['(down) reject reason数値', function () { checkDownInvalid({ type: 'reject', reason: 42 }, 100, '(down) reject reason数値'); }, false],

  // ---- checkDown: init 拡張検証 ----
  ['(down) init 正常2人', function () { checkDownValid({ type: 'init', version: '1.0.0', players: [{ id: 0, name: 'プレイヤー1', colorIdx: 0, color: '#FF0055', isHuman: true }, { id: 1, name: 'CPU-1', colorIdx: 1, color: '#0099FF', isHuman: false }], yourIds: [0, 1], showPersonality: false }, 100, '(down) init 正常2人'); }, true],
  ['(down) init version数値', function () { checkDownInvalid({ type: 'init', version: 123, players: [], yourIds: [0], showPersonality: false }, 100, '(down) init version数値'); }, false],
  ['(down) init version 1.0', function () { checkDownInvalid({ type: 'init', version: '1.0', players: [], yourIds: [0], showPersonality: false }, 100, '(down) init version 1.0'); }, false],
  ['(down) init showPersonality文字列', function () { checkDownInvalid({ type: 'init', version: '1.0.0', players: [], yourIds: [0], showPersonality: 'yes' }, 100, '(down) init showPersonality文字列'); }, false],
  ['(down) init players 7人', function () { checkDownInvalid({ type: 'init', version: '1.0.0', players: Array.from({length: 7}, function(_,i){return {id:i,name:'P'+i,colorIdx:0,color:'#FF0055',isHuman:false};}), yourIds: [0], showPersonality: false }, 100, '(down) init players 7人'); }, false],
  ['(down) init player null', function () { checkDownInvalid({ type: 'init', version: '1.0.0', players: [null], yourIds: [0], showPersonality: false }, 100, '(down) init player null'); }, false],
  ['(down) init player id 6', function () { checkDownInvalid({ type: 'init', version: '1.0.0', players: [{ id: 6, name: 'P', colorIdx: 0, color: '#FF0055', isHuman: false }], yourIds: [0], showPersonality: false }, 100, '(down) init player id 6'); }, false],
  ['(down) init player id -1', function () { checkDownInvalid({ type: 'init', version: '1.0.0', players: [{ id: -1, name: 'P', colorIdx: 0, color: '#FF0055', isHuman: false }], yourIds: [0], showPersonality: false }, 100, '(down) init player id -1'); }, false],
  ['(down) init player id 1.5', function () { checkDownInvalid({ type: 'init', version: '1.0.0', players: [{ id: 1.5, name: 'P', colorIdx: 0, color: '#FF0055', isHuman: false }], yourIds: [0], showPersonality: false }, 100, '(down) init player id 1.5'); }, false],
  ['(down) init player colorIdx 6', function () { checkDownInvalid({ type: 'init', version: '1.0.0', players: [{ id: 0, name: 'P', colorIdx: 6, color: '#FF0055', isHuman: false }], yourIds: [0], showPersonality: false }, 100, '(down) init player colorIdx 6'); }, false],
  ['(down) init player color red', function () { checkDownInvalid({ type: 'init', version: '1.0.0', players: [{ id: 0, name: 'P', colorIdx: 0, color: 'red', isHuman: false }], yourIds: [0], showPersonality: false }, 100, '(down) init player color red'); }, false],
  ['(down) init player color #GGGGGG', function () { checkDownInvalid({ type: 'init', version: '1.0.0', players: [{ id: 0, name: 'P', colorIdx: 0, color: '#GGGGGG', isHuman: false }], yourIds: [0], showPersonality: false }, 100, '(down) init player color #GGGGGG'); }, false],
  ['(down) init player color #FFF', function () { checkDownInvalid({ type: 'init', version: '1.0.0', players: [{ id: 0, name: 'P', colorIdx: 0, color: '#FFF', isHuman: false }], yourIds: [0], showPersonality: false }, 100, '(down) init player color #FFF'); }, false],
  ['(down) init player isHuman 数値', function () { checkDownInvalid({ type: 'init', version: '1.0.0', players: [{ id: 0, name: 'P', colorIdx: 0, color: '#FF0055', isHuman: 1 }], yourIds: [0], showPersonality: false }, 100, '(down) init player isHuman 数値'); }, false],
  ['(down) init player name 数値', function () { checkDownInvalid({ type: 'init', version: '1.0.0', players: [{ id: 0, name: 42, colorIdx: 0, color: '#FF0055', isHuman: false }], yourIds: [0], showPersonality: false }, 100, '(down) init player name 数値'); }, false],
  ['(down) init player name 空', function () { checkDownInvalid({ type: 'init', version: '1.0.0', players: [{ id: 0, name: '', colorIdx: 0, color: '#FF0055', isHuman: false }], yourIds: [0], showPersonality: false }, 100, '(down) init player name 空'); }, false],
  ['(down) init player name 65文字', function () { checkDownInvalid({ type: 'init', version: '1.0.0', players: [{ id: 0, name: 'a'.repeat(65), colorIdx: 0, color: '#FF0055', isHuman: false }], yourIds: [0], showPersonality: false }, 100, '(down) init player name 65文字'); }, false],
  ['(down) init player name 制御文字', function () { checkDownInvalid({ type: 'init', version: '1.0.0', players: [{ id: 0, name: 'a\u0001b', colorIdx: 0, color: '#FF0055', isHuman: false }], yourIds: [0], showPersonality: false }, 100, '(down) init player name 制御文字'); }, false],
  ['(down) init player name 孤立サロゲート', function () { checkDownInvalid({ type: 'init', version: '1.0.0', players: [{ id: 0, name: 'a\uD800b', colorIdx: 0, color: '#FF0055', isHuman: false }], yourIds: [0], showPersonality: false }, 100, '(down) init player name 孤立サロゲート'); }, false],
  ['(down) init yourIds に 6', function () { checkDownInvalid({ type: 'init', version: '1.0.0', players: [], yourIds: [6], showPersonality: false }, 100, '(down) init yourIds に 6'); }, false],
  ['(down) init name 空白入り 緩い規則 ok', function () { checkDownValid({ type: 'init', version: '1.0.0', players: [{ id: 0, name: 'a b', colorIdx: 0, color: '#FF0055', isHuman: false }], yourIds: [0], showPersonality: false }, 100, '(down) init name 空白入り 緩い規則 ok'); }, true],
  ['(down) init name 空白入り strictNames 拒否', function () { checkDownInvalid({ type: 'init', version: '1.0.0', players: [{ id: 0, name: 'a b', colorIdx: 0, color: '#FF0055', isHuman: false }], yourIds: [0], showPersonality: false }, 100, '(down) init name 空白入り strictNames 拒否'); }, false, { strictNames: true }],
  ['(down) init name あいうえおかa 緩い規則 ok', function () { checkDownValid({ type: 'init', version: '1.0.0', players: [{ id: 0, name: 'あいうえおかa', colorIdx: 0, color: '#FF0055', isHuman: false }], yourIds: [0], showPersonality: false }, 100, '(down) init name あいうえおかa 緩い規則 ok'); }, true],
  ['(down) init name あいうえおかa strictNames 拒否', function () { checkDownInvalid({ type: 'init', version: '1.0.0', players: [{ id: 0, name: 'あいうえおかa', colorIdx: 0, color: '#FF0055', isHuman: false }], yourIds: [0], showPersonality: false }, 100, '(down) init name あいうえおかa strictNames 拒否'); }, false, { strictNames: true }],
  ['(down) init players空 ok', function () { checkDownValid({ type: 'init', version: '1.0.0', players: [], yourIds: [], showPersonality: false }, 100, '(down) init players空 ok'); }, true],

  // ---- checkDown: sync aborted / pings ----
  ['(down) sync aborted true ok', function () { checkDownValid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [], events: [], aborted: true }, 100, '(down) sync aborted true ok'); }, true],
  ['(down) sync aborted false ok', function () { checkDownValid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [], events: [], aborted: false }, 100, '(down) sync aborted false ok'); }, true],
  ['(down) sync aborted 文字列 拒否', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [], events: [], aborted: 'yes' }, 100, '(down) sync aborted 文字列 拒否'); }, false],
  ['(down) sync pings 空 ok', function () { checkDownValid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [], events: [], pings: [] }, 100, '(down) sync pings 空 ok'); }, true],
  ['(down) sync pings 負含む ok', function () { checkDownValid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [], events: [], pings: [10, -2, -1, 0] }, 100, '(down) sync pings 負含む ok'); }, true],
  ['(down) sync pings 7個 拒否', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [], events: [], pings: [1,2,3,4,5,6,7] }, 100, '(down) sync pings 7個 拒否'); }, false],
  ['(down) sync pings 文字列配列 拒否', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [], events: [], pings: ['a','b'] }, 100, '(down) sync pings 文字列配列 拒否'); }, false],
  ['(down) sync pings 小数 拒否', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [], events: [], pings: [1.5] }, 100, '(down) sync pings 小数 拒否'); }, false],
  ['(down) sync pings 非配列 拒否', function () { checkDownInvalid({ type: 'sync', cycle: 1, frame: 0, playFrame: 0, countFrame: 0, phase: 'countdown', ended: false, winnerId: null, full: true, players: [], events: [], pings: 'notarray' }, 100, '(down) sync pings 非配列 拒否'); }, false],

  // ---- 段階5-11c-2: startNotice / roster (checkDown) ----
  ['(down) startNotice sec=1 ok', function () { checkDownValid({ type: 'startNotice', sec: 1 }, 100, '(down) startNotice sec=1 ok'); }, true],
  ['(down) startNotice sec=5 ok', function () { checkDownValid({ type: 'startNotice', sec: 5 }, 100, '(down) startNotice sec=5 ok'); }, true],
  ['(down) startNotice sec=60 ok', function () { checkDownValid({ type: 'startNotice', sec: 60 }, 100, '(down) startNotice sec=60 ok'); }, true],
  ['(down) startNotice sec=0 bad_sec', function () { checkDownInvalid({ type: 'startNotice', sec: 0 }, 100, '(down) startNotice sec=0 bad_sec'); }, false],
  ['(down) startNotice sec=61 bad_sec', function () { checkDownInvalid({ type: 'startNotice', sec: 61 }, 100, '(down) startNotice sec=61 bad_sec'); }, false],
  ['(down) startNotice sec=1.5 bad_sec', function () { checkDownInvalid({ type: 'startNotice', sec: 1.5 }, 100, '(down) startNotice sec=1.5 bad_sec'); }, false],
  ['(down) startNotice sec=文字列 bad_sec', function () { checkDownInvalid({ type: 'startNotice', sec: '5' }, 100, '(down) startNotice sec=文字列 bad_sec'); }, false],
  ['(down) startNotice sec未指定 bad_sec', function () { checkDownInvalid({ type: 'startNotice' }, 100, '(down) startNotice sec未指定 bad_sec'); }, false],
  ['(down) roster 1名 ok', function () { checkDownValid({ type: 'roster', names: ['Alice'] }, 100, '(down) roster 1名 ok'); }, true],
  ['(down) roster 6名 ok', function () { checkDownValid({ type: 'roster', names: ['a','b','c','d','e','f'] }, 100, '(down) roster 6名 ok'); }, true],
  ['(down) roster 0名 bad_roster', function () { checkDownInvalid({ type: 'roster', names: [] }, 100, '(down) roster 0名 bad_roster'); }, false],
  ['(down) roster 7名 bad_roster', function () { checkDownInvalid({ type: 'roster', names: ['a','b','c','d','e','f','g'] }, 100, '(down) roster 7名 bad_roster'); }, false],
  ['(down) roster 非配列 bad_roster', function () { checkDownInvalid({ type: 'roster', names: 'notarray' }, 100, '(down) roster 非配列 bad_roster'); }, false],
  ['(down) roster 要素非文字列 bad_roster', function () { checkDownInvalid({ type: 'roster', names: ['a', 42] }, 100, '(down) roster 要素非文字列 bad_roster'); }, false],
  ['(down) roster 空文字 bad_roster', function () { checkDownInvalid({ type: 'roster', names: [''] }, 100, '(down) roster 空文字 bad_roster'); }, false],
  ['(down) roster 制御文字 bad_roster', function () { checkDownInvalid({ type: 'roster', names: ['a\u0001b'] }, 100, '(down) roster 制御文字 bad_roster'); }, false],
  ['(down) roster 孤立サロゲート bad_roster', function () { checkDownInvalid({ type: 'roster', names: ['a\uD800b'] }, 100, '(down) roster 孤立サロゲート bad_roster'); }, false],
  ['(down) roster NAME_MAX_RAW_LEN+1 bad_roster', function () { checkDownInvalid({ type: 'roster', names: ['a'.repeat(LTS.config.NAME_MAX_RAW_LEN + 1)] }, 100, '(down) roster NAME_MAX_RAW_LEN+1 bad_roster'); }, false],
  ['(down) roster 空白入り ok', function () { checkDownValid({ type: 'roster', names: ['a b'] }, 100, '(down) roster 空白入り ok'); }, true],
  ['(down) roster サイズ超過 too_large', function () { var bigNames = []; for (var k = 0; k < 6; k++) bigNames.push('x'.repeat(500)); checkDownInvalid({ type: 'roster', names: bigNames }, LTS.config.MAX_MSG_BYTES_DOWN + 1, '(down) roster サイズ超過 too_large'); }, false],
  ['(up) startNotice unknown_type', function () { checkUpInvalid({ type: 'startNotice', sec: 5 }, 100, '(up) startNotice unknown_type'); }, false],
  ['(up) roster unknown_type', function () { checkUpInvalid({ type: 'roster', names: ['a'] }, 100, '(up) roster unknown_type'); }, false],
  ['(down) inRoom unknown_type', function () {
    var msg = { type: 'inRoom' };
    var bytes = JSON.stringify(msg).length;
    var r = LTS.validate.checkDown(msg, bytes);
    ok(r.ok === false, '(down) inRoom ok=false');
    ok(r.reason === 'unknown_type', '(down) inRoom reason=' + r.reason);
    lastOk = false;
  }, false],
];
  // ---- 段階6-1b: roomSet / room / welcome / reject / keepAlive(pings) 追加ケース ----
  var cases61b = [];
  cases61b.push(
    // ---- up/roomSet 正常系 ----
    ['(up) roomSet control arrows ok', function () { checkUpValid({ type: 'roomSet', control: 'arrows' }, 100, '(up) roomSet control arrows ok'); }, true],
    ['(up) roomSet colorIdx 0 ok', function () { checkUpValid({ type: 'roomSet', colorIdx: 0 }, 100, '(up) roomSet colorIdx 0 ok'); }, true],
    ['(up) roomSet colorIdx 5 ok', function () { checkUpValid({ type: 'roomSet', colorIdx: 5 }, 100, '(up) roomSet colorIdx 5 ok'); }, true],
    ['(up) roomSet 両方 ok', function () { checkUpValid({ type: 'roomSet', control: 'wasd', colorIdx: 3 }, 100, '(up) roomSet 両方 ok'); }, true],
    // ---- up/roomSet 異常系 ----
    ['(up) roomSet 空 bad_roomSet', function () { checkUpInvalid({ type: 'roomSet' }, 100, '(up) roomSet 空 bad_roomSet'); }, false],
    ['(up) roomSet control空 bad_control', function () { checkUpInvalid({ type: 'roomSet', control: '' }, 100, '(up) roomSet control空 bad_control'); }, false],
    ['(up) roomSet control 17文字 bad_control', function () { checkUpInvalid({ type: 'roomSet', control: 'a'.repeat(17) }, 100, '(up) roomSet control 17文字 bad_control'); }, false],
    ['(up) roomSet control 空白 bad_control', function () { checkUpInvalid({ type: 'roomSet', control: 'a b' }, 100, '(up) roomSet control 空白 bad_control'); }, false],
    ['(up) roomSet control 数値 bad_control', function () { checkUpInvalid({ type: 'roomSet', control: 5 }, 100, '(up) roomSet control 数値 bad_control'); }, false],
    ['(up) roomSet control null bad_control', function () { checkUpInvalid({ type: 'roomSet', control: null }, 100, '(up) roomSet control null bad_control'); }, false],
    ['(up) roomSet colorIdx -1 bad_colorIdx', function () { checkUpInvalid({ type: 'roomSet', colorIdx: -1 }, 100, '(up) roomSet colorIdx -1 bad_colorIdx'); }, false],
    ['(up) roomSet colorIdx 6 bad_colorIdx', function () { checkUpInvalid({ type: 'roomSet', colorIdx: 6 }, 100, '(up) roomSet colorIdx 6 bad_colorIdx'); }, false],
    ['(up) roomSet colorIdx 小数 bad_colorIdx', function () { checkUpInvalid({ type: 'roomSet', colorIdx: 1.5 }, 100, '(up) roomSet colorIdx 小数 bad_colorIdx'); }, false],
    ['(up) roomSet colorIdx 文字列 bad_colorIdx', function () { checkUpInvalid({ type: 'roomSet', colorIdx: '1' }, 100, '(up) roomSet colorIdx 文字列 bad_colorIdx'); }, false],
    ['(up) roomSet colorIdx NaN bad_colorIdx', function () { checkUpInvalid({ type: 'roomSet', colorIdx: NaN }, 100, '(up) roomSet colorIdx NaN bad_colorIdx'); }, false],
    ['(up) roomSet colorIdx null bad_colorIdx', function () { checkUpInvalid({ type: 'roomSet', colorIdx: null }, 100, '(up) roomSet colorIdx null bad_colorIdx'); }, false],
    ['(up) room unknown_type', function () { checkUpInvalid({ type: 'room', confirmed: true, you: 0, slots: [{ name: 'P', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }], pending: [] }, 100, '(up) room unknown_type'); }, false],
    ['(up) roomSet CONTROLS 全id ok', function () {
      var controls = LTS.config.CONTROLS || [];
      ok(controls.length > 0, '(up) roomSet CONTROLS 存在');
      for (var k = 0; k < controls.length; k++) {
        var id = controls[k].id;
        checkUpValid({ type: 'roomSet', control: id }, 100, '(up) roomSet control ' + id);
      }
    }, true],
  );
  cases61b.push(
    // ---- down/room 正常系 ----
    ['(down) room you=0 1人 ok', function () { checkDownValid({ type: 'room', confirmed: false, you: 0, slots: [{ name: 'ホスト', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }], pending: [] }, 100, '(down) room you=0 1人 ok'); }, true],
    ['(down) room you=-1 pending2 ok', function () { checkDownValid({ type: 'room', confirmed: false, you: -1, slots: [{ name: 'A', kind: 'guest', control: 'wasd', colorIdx: 1, ready: false }, { name: 'B', kind: 'cpu', control: 'numpad', colorIdx: 2, ready: false }], pending: [{ name: 'C' }, { name: 'D' }] }, 100, '(down) room you=-1 pending2 ok'); }, true],
    ['(down) room 6人満員 ok', function () { checkDownValid({ type: 'room', confirmed: true, you: 5, slots: [
      { name: 'P0', kind: 'host', control: 'arrows', colorIdx: 0, ready: true },
      { name: 'P1', kind: 'guest', control: 'wasd', colorIdx: 1, ready: true },
      { name: 'P2', kind: 'guest', control: 'numpad', colorIdx: 2, ready: true },
      { name: 'P3', kind: 'guest', control: 'ijkl', colorIdx: 3, ready: true },
      { name: 'P4', kind: 'guest', control: 'gamepad', colorIdx: 4, ready: true },
      { name: 'P5', kind: 'guest', control: 'mouse', colorIdx: 5, ready: true }
    ], pending: [] }, 100, '(down) room 6人満員 ok'); }, true],
    ['(down) room swapped:true ok', function () { checkDownValid({ type: 'room', confirmed: true, you: 0, slots: [{ name: 'P', kind: 'guest', control: 'arrows', colorIdx: 1, ready: true }], pending: [], swapped: true }, 100, '(down) room swapped:true ok'); }, true],
    ['(down) room confirmed:true ok', function () { checkDownValid({ type: 'room', confirmed: true, you: 0, slots: [{ name: 'P', kind: 'host', control: 'dpad', colorIdx: 5, ready: false }], pending: [] }, 100, '(down) room confirmed:true ok'); }, true],
    // ---- down/room 異常系 ----
    ['(down) room confirmed 文字列 bad_room', function () { checkDownInvalid({ type: 'room', confirmed: 'yes', you: 0, slots: [{ name: 'P', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }], pending: [] }, 100, '(down) room confirmed 文字列 bad_room'); }, false],
    ['(down) room you=-2 bad_room', function () { checkDownInvalid({ type: 'room', confirmed: true, you: -2, slots: [{ name: 'P', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }], pending: [] }, 100, '(down) room you=-2 bad_room'); }, false],
    ['(down) room you=6 bad_room', function () { checkDownInvalid({ type: 'room', confirmed: true, you: 6, slots: [{ name: 'P', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }], pending: [] }, 100, '(down) room you=6 bad_room'); }, false],
    ['(down) room you=1 slots長1 bad_room', function () { checkDownInvalid({ type: 'room', confirmed: true, you: 1, slots: [{ name: 'P', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }], pending: [] }, 100, '(down) room you=1 slots長1 bad_room'); }, false],
    ['(down) room you 小数 bad_room', function () { checkDownInvalid({ type: 'room', confirmed: true, you: 1.5, slots: [{ name: 'P', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }], pending: [] }, 100, '(down) room you 小数 bad_room'); }, false],
  );
  cases61b.push(
    ['(down) room slots 空 bad_room', function () { checkDownInvalid({ type: 'room', confirmed: true, you: 0, slots: [], pending: [] }, 100, '(down) room slots 空 bad_room'); }, false],
    ['(down) room slots 空 you=-1 bad_room', function () { checkDownInvalid({ type: 'room', confirmed: true, you: -1, slots: [], pending: [] }, 100, '(down) room slots 空 you=-1 bad_room'); }, false],
    ['(down) room slots 7件 bad_room', function () { checkDownInvalid({ type: 'room', confirmed: true, you: 0, slots: [
      { name: 'P0', kind: 'host', control: 'arrows', colorIdx: 0, ready: true },
      { name: 'P1', kind: 'guest', control: 'wasd', colorIdx: 1, ready: true },
      { name: 'P2', kind: 'guest', control: 'numpad', colorIdx: 2, ready: true },
      { name: 'P3', kind: 'guest', control: 'ijkl', colorIdx: 3, ready: true },
      { name: 'P4', kind: 'guest', control: 'gamepad', colorIdx: 4, ready: true },
      { name: 'P5', kind: 'guest', control: 'mouse', colorIdx: 5, ready: true },
      { name: 'P6', kind: 'guest', control: 'swipe', colorIdx: 0, ready: true }
    ], pending: [] }, 100, '(down) room slots 7件 bad_room'); }, false],
    ['(down) room slots 非配列 bad_room', function () { checkDownInvalid({ type: 'room', confirmed: true, you: 0, slots: 'notarray', pending: [] }, 100, '(down) room slots 非配列 bad_room'); }, false],
    ['(down) room slot kind bot bad_room', function () { checkDownInvalid({ type: 'room', confirmed: true, you: 0, slots: [{ name: 'P', kind: 'bot', control: 'arrows', colorIdx: 0, ready: true }], pending: [] }, 100, '(down) room slot kind bot bad_room'); }, false],
    ['(down) room slot control 空 bad_room', function () { checkDownInvalid({ type: 'room', confirmed: true, you: 0, slots: [{ name: 'P', kind: 'host', control: '', colorIdx: 0, ready: true }], pending: [] }, 100, '(down) room slot control 空 bad_room'); }, false],
    ['(down) room slot colorIdx 6 bad_room', function () { checkDownInvalid({ type: 'room', confirmed: true, you: 0, slots: [{ name: 'P', kind: 'host', control: 'arrows', colorIdx: 6, ready: true }], pending: [] }, 100, '(down) room slot colorIdx 6 bad_room'); }, false],
    ['(down) room slot ready 文字列 bad_room', function () { checkDownInvalid({ type: 'room', confirmed: true, you: 0, slots: [{ name: 'P', kind: 'host', control: 'arrows', colorIdx: 0, ready: 'yes' }], pending: [] }, 100, '(down) room slot ready 文字列 bad_room'); }, false],
    ['(down) room slot name 空 bad_room', function () { checkDownInvalid({ type: 'room', confirmed: true, you: 0, slots: [{ name: '', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }], pending: [] }, 100, '(down) room slot name 空 bad_room'); }, false],
    ['(down) room slot name 制御文字 bad_room', function () { checkDownInvalid({ type: 'room', confirmed: true, you: 0, slots: [{ name: 'a\x01b', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }], pending: [] }, 100, '(down) room slot name 制御文字 bad_room'); }, false],
    ['(down) room slot null bad_room', function () { checkDownInvalid({ type: 'room', confirmed: true, you: 0, slots: [null], pending: [] }, 100, '(down) room slot null bad_room'); }, false],
    ['(down) room pending 7件 bad_room', function () { checkDownInvalid({ type: 'room', confirmed: true, you: 0, slots: [{ name: 'P', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }], pending: [{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }, { name: 'e' }, { name: 'f' }, { name: 'g' }] }, 100, '(down) room pending 7件 bad_room'); }, false],
    ['(down) room pending 非配列 bad_room', function () { checkDownInvalid({ type: 'room', confirmed: true, you: 0, slots: [{ name: 'P', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }], pending: 'notarray' }, 100, '(down) room pending 非配列 bad_room'); }, false],
    ['(down) room pending 要素 name 空 bad_room', function () { checkDownInvalid({ type: 'room', confirmed: true, you: 0, slots: [{ name: 'P', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }], pending: [{ name: '' }] }, 100, '(down) room pending 要素 name 空 bad_room'); }, false],
    ['(down) room swapped 文字列 bad_room', function () { checkDownInvalid({ type: 'room', confirmed: true, you: 0, slots: [{ name: 'P', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }], pending: [], swapped: 'yes' }, 100, '(down) room swapped 文字列 bad_room'); }, false],
    ['(down) room too_large bad', function () { checkDownInvalid({ type: 'room', confirmed: true, you: 0, slots: [{ name: 'P', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }], pending: [] }, LTS.config.MAX_MSG_BYTES_DOWN + 1, '(down) room too_large'); }, false],
    ['(up) room unknown_type (checkUp)', function () { checkUpInvalid({ type: 'room', confirmed: true, you: 0, slots: [{ name: 'P', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }], pending: [] }, 100, '(up) room unknown_type (checkUp)'); }, false],
    // ---- down/welcome ----
    ['(down) welcome ok', function () { checkDownValid({ type: 'welcome' }, 100, '(down) welcome ok'); }, true],
    ['(down) welcome name ゲスト2 ok', function () { checkDownValid({ type: 'welcome', name: 'ゲスト2' }, 100, '(down) welcome name ゲスト2 ok'); }, true],
    ['(down) welcome pending true ok', function () { checkDownValid({ type: 'welcome', pending: true }, 100, '(down) welcome pending true ok'); }, true],
    ['(down) welcome name 空 bad_name', function () { checkDownInvalid({ type: 'welcome', name: '' }, 100, '(down) welcome name 空 bad_name'); }, false],
    ['(down) welcome name 数値 bad_name', function () { checkDownInvalid({ type: 'welcome', name: 42 }, 100, '(down) welcome name 数値 bad_name'); }, false],
    ['(down) welcome name 制御文字 bad_name', function () { checkDownInvalid({ type: 'welcome', name: 'a\x01b' }, 100, '(down) welcome name 制御文字 bad_name'); }, false],
    ['(down) welcome pending 文字列 bad_pending', function () { checkDownInvalid({ type: 'welcome', pending: 'yes' }, 100, '(down) welcome pending 文字列 bad_pending'); }, false],
  );
  cases61b.push(
    // ---- down/reject ----
    ['(down) reject duplicate ok', function () { checkDownValid({ type: 'reject', reason: 'duplicate' }, 100, '(down) reject duplicate ok'); }, true],
    ['(down) reject bogus bad_reject', function () { checkDownInvalid({ type: 'reject', reason: 'bogus' }, 100, '(down) reject bogus bad_reject'); }, false],
    // ---- down/keepAlive pings ----
    ['(down) keepAlive pings 空 ok', function () { checkDownValid({ type: 'keepAlive', seq: 1, pings: [] }, 100, '(down) keepAlive pings 空 ok'); }, true],
    ['(down) keepAlive pings 負含む ok', function () { checkDownValid({ type: 'keepAlive', seq: 1, pings: [10, -2, -1, 0] }, 100, '(down) keepAlive pings 負含む ok'); }, true],
    ['(down) keepAlive pings 7個 bad_pings', function () { checkDownInvalid({ type: 'keepAlive', seq: 1, pings: [1, 2, 3, 4, 5, 6, 7] }, 100, '(down) keepAlive pings 7個 bad_pings'); }, false],
    ['(down) keepAlive pings -3 含む bad_pings', function () { checkDownInvalid({ type: 'keepAlive', seq: 1, pings: [10, -3] }, 100, '(down) keepAlive pings -3 含む bad_pings'); }, false],
    ['(down) keepAlive pings 小数 bad_pings', function () { checkDownInvalid({ type: 'keepAlive', seq: 1, pings: [1.5] }, 100, '(down) keepAlive pings 小数 bad_pings'); }, false],
    ['(down) keepAlive pings 文字列要素 bad_pings', function () { checkDownInvalid({ type: 'keepAlive', seq: 1, pings: ['a'] }, 100, '(down) keepAlive pings 文字列要素 bad_pings'); }, false],
    ['(down) keepAlive pings 非配列 bad_pings', function () { checkDownInvalid({ type: 'keepAlive', seq: 1, pings: 'notarray' }, 100, '(down) keepAlive pings 非配列 bad_pings'); }, false]
  );
  // 段階7-1b: room slots[].route の検証
  cases61b.push(
    ['(down) room slot route なし ok', function () { checkDownValid({ type: 'room', confirmed: true, you: 0, slots: [{ name: 'P', kind: 'host', control: 'arrows', colorIdx: 0, ready: true }], pending: [] }, 100, '(down) room slot route なし ok'); }, true],
    ['(down) room slot route direct ok', function () { checkDownValid({ type: 'room', confirmed: true, you: 0, slots: [{ name: 'P', kind: 'guest', control: 'arrows', colorIdx: 1, ready: true, route: 'direct' }], pending: [] }, 100, '(down) room slot route direct ok'); }, true],
    ['(down) room slot route relay ok', function () { checkDownValid({ type: 'room', confirmed: true, you: 0, slots: [{ name: 'P', kind: 'guest', control: 'arrows', colorIdx: 1, ready: true, route: 'relay' }], pending: [] }, 100, '(down) room slot route relay ok'); }, true],
    ['(down) room slot route bogus bad_room', function () { checkDownInvalid({ type: 'room', confirmed: true, you: 0, slots: [{ name: 'P', kind: 'guest', control: 'arrows', colorIdx: 1, ready: true, route: 'bogus' }], pending: [] }, 100, '(down) room slot route bogus bad_room'); }, false],
    ['(down) room slot route 数値 bad_room', function () { checkDownInvalid({ type: 'room', confirmed: true, you: 0, slots: [{ name: 'P', kind: 'guest', control: 'arrows', colorIdx: 1, ready: true, route: 5 }], pending: [] }, 100, '(down) room slot route 数値 bad_room'); }, false],
    ['(down) room slot route null bad_room', function () { checkDownInvalid({ type: 'room', confirmed: true, you: 0, slots: [{ name: 'P', kind: 'guest', control: 'arrows', colorIdx: 1, ready: true, route: null }], pending: [] }, 100, '(down) room slot route null bad_room'); }, false]
  );
  for (var j = 0; j < cases61b.length; j++) {
    cases.push(cases61b[j]);
  }
  // ---- 段階6-1b 追加ケース数のガード ----
  ok(cases61b.length === 67, '段階6-1b 追加ケース数=' + cases61b.length + ' 期待=67');

  // ---- 段階6-4d-1a: roomKick 追加ケース ----
  var cases64d1 = [];
  cases64d1.push(['(down) roomKick ok', function () { checkDownValid({ type: 'roomKick' }, 100, '(down) roomKick ok'); }, true], ['(down) roomKick 余分なフィールド ok', function () { checkDownValid({ type: 'roomKick', reason: 'kicked' }, 100, '(down) roomKick 余分なフィールド ok'); }, true], ['(down) roomKick too_large', function () { checkDownInvalid({ type: 'roomKick' }, LTS.config.MAX_MSG_BYTES_DOWN + 1, '(down) roomKick too_large'); }, false], ['(up) roomKick unknown_type', function () { checkUpInvalid({ type: 'roomKick' }, 100, '(up) roomKick unknown_type'); }, false]);
  for (var j = 0; j < cases64d1.length; j++) cases.push(cases64d1[j]);
  ok(cases64d1.length === 4, '段階6-4d-1a 追加ケース数=' + cases64d1.length + ' 期待=4');
for (var i = 0; i < cases.length; i++) {
  lastOk = null;  // 各ケース関数が必ず判定ヘルパーを呼ぶことを保証
  var c = cases[i];
  var expectOk = c[2];
  var opts = c.length >= 4 ? c[3] : null;
  // opts をこのケースの checkDownValid/checkDownInvalid にバインド
  var origCheckDownValid = checkDownValid;
  var origCheckDownInvalid = checkDownInvalid;
  checkDownValid = function (msg, bytes, label) { origCheckDownValid(msg, bytes, label, opts); };
  checkDownInvalid = function (msg, bytes, label) { origCheckDownInvalid(msg, bytes, label, opts); };
  c[1]();
  checkDownValid = origCheckDownValid;
  checkDownInvalid = origCheckDownInvalid;
  ok(lastOk !== null, c[0] + ": 判定ヘルパーが呼ばれたこと (lastOk=" + lastOk + ")");
  ok(lastOk === expectOk, c[0] + ":" + expectOk + ":" + lastOk);
}

// ---- netutil 不在フォールバック廃止（段階5-3）----
{
  var saved = LTS.netutil;
  LTS.netutil = undefined;
  try {
    // (a) netutil 不在で hello 正常（version '1.0.0'、name 'abc'）が拒否される（ok===false）
    var rA = LTS.validate.checkUp({ type: 'hello', version: '1.0.0', name: 'abc' }, 100);
    ok(rA.ok === false, '(netutil無し) hello 拒否 ok=false');
    ok(rA.reason === 'bad_name', '(netutil無し) hello reason=bad_name');
    // (b) netutil 不在で init 正常（name 'CPU-1'）が strictNames:true では拒否される
    var rB = LTS.validate.checkDown({
      type: 'init', version: '1.0.0',
      players: [{ id: 0, name: 'CPU-1', colorIdx: 0, color: '#FF0000', isHuman: false }],
      yourIds: [0], showPersonality: false
    }, 100, { strictNames: true });
    ok(rB.ok === false, '(netutil無し) init strictNames 拒否 ok=false');
    ok(rB.reason === 'bad_player', '(netutil無し) init strictNames reason=bad_player');
    // (c) netutil 不在でも init 正常が strictNames なし（緩い）では ok
    var rC = LTS.validate.checkDown({
      type: 'init', version: '1.0.0',
      players: [{ id: 0, name: 'CPU-1', colorIdx: 0, color: '#FF0000', isHuman: false }],
      yourIds: [0], showPersonality: false
    }, 100);
    ok(rC.ok === true, '(netutil無し) init 緩い ok=true');
  } finally {
    LTS.netutil = saved;
  }
  ok(LTS.netutil === saved, 'netutil 復元確認（saved と同一参照）');
}

// ---- rate limiter ----
{
  var clock = 0;
  var rl = LTS.validate.createRateLimiter(function () { return clock; });
  var allowed = 0;
  for (var i = 0; i < 40; i++) {
    if (rl.allow(1)) allowed++;
  }
  ok(allowed === 40, '(rate) 同一時刻40件 allow=true (allowed=' + allowed + ')');
  ok(rl.allow(1) === false, '(rate) 41件目 false');
  clock += 1001;
  ok(rl.allow(1) === true, '(rate) 1001ms後 再許可 true');
  var allowed2 = 0;
  for (var i = 0; i < 40; i++) {
    if (rl.allow(2)) allowed2++;
  }
  ok(allowed2 === 40, '(rate) 1001ms後 40件通る (allowed2=' + allowed2 + ')');
}

// ---- 例外なし ----
var exThrown = false;
try {
  LTS.validate.checkUp(null, 100);
  LTS.validate.checkUp({ type: 'bogus' }, 100);
  LTS.validate.checkDown(null, 100);
  LTS.validate.checkDown({ type: 'unknown' }, 100);
  LTS.validate.createRateLimiter(function () { return 0; }).allow(1);
} catch (e) {
  exThrown = true;
}
ok(exThrown === false, '全入力で例外なし');

// ---- 結果 ----
console.log('検証項目数=' + comparisons + ' 違反=' + violations);
if (violations === 0) {
  console.log('✔ 検証OK');
  process.exit(0);
} else {
  console.log('✘ 違反あり');
  process.exit(1);
}