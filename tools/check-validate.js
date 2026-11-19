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
function checkDownValid(msg, bytes, label) {
  var r = LTS.validate.checkDown(msg, bytes);
  ok(r.ok === true, label + ' ok=true');
  ok(r.reason === '', label + ' reason empty');
  lastOk = r.ok;
}
function checkDownInvalid(msg, bytes, label) {
  var r = LTS.validate.checkDown(msg, bytes);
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
];
for (var i = 0; i < cases.length; i++) {
  lastOk = null;  // 各ケース関数が必ず判定ヘルパーを呼ぶことを保証
  cases[i][1]();
  ok(lastOk !== null, cases[i][0] + ": 判定ヘルパーが呼ばれたこと (lastOk=" + lastOk + ")");
  ok(lastOk === cases[i][2], cases[i][0] + ":" + cases[i][2] + ":" + lastOk);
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