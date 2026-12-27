// tools/check-gas-users.js — gas/users.gs の契約テスト(段階7-B1)
// src / js / index.html / 他の tools は変更しない。tools/check-gas-users.js のみ。
// process.exit は使わない。時計は使わない（fake タイマーは不要）。
'use strict';

const path = require('path');
const fs = require('fs');
const vm = require('vm');
const crypto = require('crypto');

const netsim = require('./netsim');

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
  return n;
}

// ================ LTS (netutil.checkName / nameKey 参照用) ================
netsim.loadLTS();
var C = LTS.config;
var checkNameTs = LTS.netutil.checkName;
var nameKeyTs = LTS.netutil.nameKey;




function makeFakeContentService() {
  return {
    createTextOutput: function (content) {
      return {
        setMimeType: function () { return this; },
        getContent: function () { return content; }
      };
    },
    MimeType: { JSON: 'application/json' }
  };
}

function makeFakeCacheService() {
  return {
    getScriptCache: function () {
      return {
        get: function (k) { return null; },
        put: function (k, v, sec) { /* no-op */ }
      };
    }
  };
}

function makeFakeUrlFetchApp() {
  return {
    fetch: function (url, opts) {
      throw new Error('fetch not available in test');
    }
  };
}

// ================ サンドボックス構築 ================

function createSandbox() {
  var lockCheckingEnabled = false;
  var writeOpInProgress = false;
  var locked = false;
  var busy = false;
  var writeCount = 0;
  var flushCount = 0;
  var accessViolations = 0;
  var releaseWithoutFlushViolations = 0;
  var lockAccessCount = 0;
  var errorCalls = [];

  var consoleSvc = {
    log: console.log.bind(console),
    error: function () {
      var msg = '';
      var i = 0;
      while (i < arguments.length) {
        if (i > 0) msg = msg + ' ';
        msg = msg + String(arguments[i]);
        i = i + 1;
      }
      errorCalls.push(msg);
    }
  };

  function makeFakePropertiesService() {
    var store = {};
    return {
      getScriptProperties: function () {
        return {
          getProperty: function (k) { return store[k] === undefined ? null : store[k]; },
          setProperty: function (k, v) { store[k] = v; },
          deleteProperty: function (k) { delete store[k]; }
        };
      },
      getStore: function () { return store; }
    };
  }

  function makeFakeSpreadsheetApp() {
    var spreadsheets = {};
    var nextId = 1;
    return {
      create: function (name) {
        var id = 'ss_' + String(nextId++);
        var ss = makeFakeSpreadsheet(id);
        spreadsheets[id] = ss;
        return ss;
      },
      openById: function (id) {
        return spreadsheets[id] || null;
      },
      flush: function () {
        if (lockCheckingEnabled && writeOpInProgress) flushCount = writeCount;
      },
      getSpreadsheets: function () { return spreadsheets; }
    };
  }

  function makeFakeSpreadsheet(id) {
    var sheets = {};
    return {
      getId: function () { return id; },
      getSheetByName: function (name) { return sheets[name] || null; },
      insertSheet: function (name) {
        if (sheets[name]) return sheets[name];
        sheets[name] = makeFakeSheet(name);
        return sheets[name];
      }
    };
  }

  var uuidSeq = 0;
  var sandbox = {
    console: consoleSvc,
    globalThis: null,
    PropertiesService: null,
    SpreadsheetApp: null,
    LockService: null,
    Utilities: {
      getUuid: function () {
        uuidSeq = uuidSeq + 1;
        var buf = Buffer.alloc(16);
        buf.writeUInt32BE(uuidSeq, 0);
        var i = 4;
        while (i < 16) { buf[i] = (uuidSeq * 7 + i * 3) & 0xFF; i = i + 1; }
        return buf.toString('hex');
      },
      computeDigest: function (algorithm, data, charset) {
        var payload = data;
        if (charset !== sandbox.Utilities.Charset.UTF_8) {
          var replaced = '';
          var i = 0;
          while (i < data.length) {
            var cc = data.charCodeAt(i);
            replaced = replaced + (cc < 0x80 ? data[i] : '?');
            i = i + 1;
          }
          payload = replaced;
        }
        var hash = crypto.createHash('sha256').update(payload, 'utf8').digest();
        var signed = [];
        for (var i = 0; i < hash.length; i++) {
          var b = hash[i];
          if (b >= 128) b = b - 256;
          signed.push(b);
        }
        return signed;
      },
      Charset: { UTF_8: 'UTF-8' },
      DigestAlgorithm: { SHA_256: 'SHA-256' }
    },
    ContentService: null,
    CacheService: null,
    UrlFetchApp: null
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  var propsSvc = makeFakePropertiesService();
  var ssApp = makeFakeSpreadsheetApp();
  var lockSvc = makeFakeLockService();
  var contentSvc = makeFakeContentService();
  var cacheSvc = makeFakeCacheService();
  var urlFetchApp = makeFakeUrlFetchApp();

  sandbox.PropertiesService = propsSvc;
  sandbox.SpreadsheetApp = ssApp;
  sandbox.LockService = lockSvc;
  sandbox.ContentService = contentSvc;
  sandbox.CacheService = cacheSvc;
  sandbox.UrlFetchApp = urlFetchApp;

  return {
    sandbox: sandbox,
    propsSvc: propsSvc,
    ssApp: ssApp,
    lockSvc: lockSvc,
    setLockCheck: function (b) { lockCheckingEnabled = b; },
    getLockStats: function () {
      return {
        accessViolations: accessViolations,
        releaseWithoutFlushViolations: releaseWithoutFlushViolations,
        lockAccessCount: lockAccessCount,
        writeCount: writeCount,
        flushCount: flushCount
      };
    },
    getErrorCalls: function () { return errorCalls; }
  };

  function makeFakeSheet(name) {
    var rows = [];
    var throwOnWrite = false;

    function convertCell_(v) {
      if (typeof v === 'string') {
        if (v.indexOf('=') === 0) {
          try { return eval(v.slice(1)); } catch (e) { return v; }
        }
        if (/^-?\d+$/.test(v)) return Number(v);
        if (/^-?\d+\.\d+$/.test(v)) return Number(v);
        if (/^\d{1,4}\/\d{1,2}$/.test(v)) return new Date(v);
      }
      return v;
    }

    function noteAccess_() {
      if (lockCheckingEnabled && writeOpInProgress) {
        lockAccessCount = lockAccessCount + 1;
        if (!locked) accessViolations = accessViolations + 1;
      }
    }
    function noteWrite_() {
      if (lockCheckingEnabled && writeOpInProgress) writeCount = writeCount + 1;
    }

    return {
      getName: function () { return name; },
      getDataRange: function () {
        noteAccess_();
        return { getValues: function () { return rows; } };
      },
      getRange: function (row, col, numRows, numCols) {
        var nr = numRows === undefined ? 1 : numRows;
        var nc = numCols === undefined ? 1 : numCols;
        return {
          setValue: function (v) {
            if (throwOnWrite) throw new Error('write blocked');
            noteAccess_(); noteWrite_();
            rows[row - 1] = rows[row - 1] || [];
            rows[row - 1][col - 1] = convertCell_(v);
          },
          setValues: function (values) {
            if (throwOnWrite) throw new Error('write blocked');
            noteAccess_(); noteWrite_();
            var i = 0;
            while (i < values.length) {
              var tr = row - 1 + i;
              rows[tr] = rows[tr] || [];
              var j = 0;
              while (j < values[i].length) {
                rows[tr][col - 1 + j] = convertCell_(values[i][j]);
                j = j + 1;
              }
              i = i + 1;
            }
          },
          getValue: function () {
            noteAccess_();
            return rows[row - 1] && rows[row - 1][col - 1];
          }
        };
      },
      appendRow: function (values) {
        if (throwOnWrite) throw new Error('write blocked');
        noteAccess_(); noteWrite_();
        rows.push(values.map(convertCell_));
      },
      deleteRow: function (row) {
        if (throwOnWrite) throw new Error('write blocked');
        noteAccess_(); noteWrite_();
        rows.splice(row - 1, 1);
      },
      setThrowOnWrite: function (b) { throwOnWrite = b; },
      getRows: function () { return rows; }
    };
  };

  function makeFakeLockService() {
    var instance = {
      tryLock: function (timeout) {
        if (busy) return false;
        if (locked) return false;
        locked = true;
        return true;
      },
      releaseLock: function () {
        if (lockCheckingEnabled && writeOpInProgress && writeCount !== flushCount) {
          releaseWithoutFlushViolations = releaseWithoutFlushViolations + 1;
        }
        locked = false;
      },
      setWriteOp: function (b) { writeOpInProgress = b; },
      setBusy: function (b) { busy = b; },
      isLocked: function () { return locked; }
    };
    return {
      getScriptLock: function () { return instance; }
    };
  };

}


function loadGas(sandbox) {
  var iceCode = fs.readFileSync(path.join(__dirname, '..', 'gas', 'ice.gs'), 'utf8');
  var usersCode = fs.readFileSync(path.join(__dirname, '..', 'gas', 'users.gs'), 'utf8');
  vm.runInContext(iceCode, sandbox, 'gas/ice.gs');
  vm.runInContext(usersCode, sandbox, 'gas/users.gs');
}

var postDoPostViolations = [];
var actionAccessCounts = { register: 0, changePassword: 0, delete: 0, addResult: 0 };

function doPost(sandbox, bodyString) {
  var e = { postData: { contents: bodyString } };
  var action = null;
  if (typeof bodyString === 'string') {
    try { action = JSON.parse(bodyString).action; } catch (err) { action = null; }
  }
  var isWrite = (action === 'register' || action === 'changePassword' || action === 'delete' || action === 'addResult');
  var lock = lockSvc.getScriptLock();
  var beforeAccess = ctx.getLockStats().lockAccessCount;
  if (isWrite) lock.setWriteOp(true);
  try {
    var result = sandbox.doPost(e);
    var content = result.getContent ? result.getContent() : result.toString();
    return JSON.parse(content);
  } finally {
    if (isWrite) {
      lock.setWriteOp(false);
      var st = ctx.getLockStats();
      if (st.writeCount !== st.flushCount) {
        postDoPostViolations.push('doPost 終了時に未flush書き込みあり (action=' + String(action) + ')');
      }
      actionAccessCounts[action] = (actionAccessCounts[action] || 0) + (st.lockAccessCount - beforeAccess);
    }
  }
}

function doGet(sandbox, key, action) {
  var e = { parameter: { key: key, action: action } };
  var result = sandbox.doGet(e);
  var content = result.getContent ? result.getContent() : result.toString();
  return JSON.parse(content);
}

// ================ テスト実行 ================

var ctx = createSandbox();
var sandbox = ctx.sandbox;
var propsSvc = ctx.propsSvc;
var ssApp = ctx.ssApp;
var lockSvc = ctx.lockSvc;

loadGas(sandbox);

// テスト前の初期化: setupUsers を呼んでスプレッドシートとシートを作成
// setupUsers はロックを使用しないため、lockCheckingEnabled=false の間に行う(検査対象外)
ctx.setLockCheck(false);
sandbox.setupUsers();
var sheetId = propsSvc.getScriptProperties().getProperty('SHEET_ID');
check(typeof sheetId === 'string' && sheetId.length > 0, 'setupUsers: SHEET_ID が設定される');

// doPost 経由の register/changePassword/delete/addResult のシート読み書きと flush のみ検査対象
ctx.setLockCheck(true);

// ================ グループ 1: 共通 ================

countGroup('G1 共通エラー', function () {
  // bad_request: 本文なし
  var r = doPost(sandbox, undefined);
  check(r.ok === false && r.error === 'bad_request', 'G1-1 本文なし → bad_request');

  // bad_request: 空文字列
  r = doPost(sandbox, '');
  check(r.ok === false && r.error === 'bad_request', 'G1-2 空文字列 → bad_request');

  // bad_request: 4096 ちょうど (余分な項目で長さ調整) → 成功
  var base = JSON.stringify({ key: 'LTS', action: 'list', pad: '' });
  var padLen = sandbox.MAX_BODY_LEN_ - base.length;
  var pad = '';
  var pi = 0;
  while (pi < padLen) { pad = pad + 'x'; pi = pi + 1; }
  var body4096 = JSON.stringify({ key: 'LTS', action: 'list', pad: pad });
  check(body4096.length === sandbox.MAX_BODY_LEN_, 'G1-3a body 長さは 4096');
  r = doPost(sandbox, body4096);
  check(r.ok === true, 'G1-3b 4096 文字ちょうど → 成功 (error=' + r.error + ')');
  // bad_request: 4097 超過 (正しい JSON、pad で長さ調整)
  var base4097 = JSON.stringify({ key: 'LTS', action: 'list', pad: '' });
  var pad4097 = '';
  var p4 = 0;
  var target4097 = 4097 - base4097.length;
  while (p4 < target4097) { pad4097 = pad4097 + 'x'; p4 = p4 + 1; }
  var body4097 = JSON.stringify({ key: 'LTS', action: 'list', pad: pad4097 });
  check(body4097.length === 4097, 'G1-3c body 長さは 4097');
  r = doPost(sandbox, body4097);
  check(r.ok === false && r.error === 'bad_request', 'G1-3c 4097 文字 → bad_request');

  // bad_request: JSON でない
  r = doPost(sandbox, 'not json');
  check(r.ok === false && r.error === 'bad_request', 'G1-4 JSON でない → bad_request');

  // bad_request: プレーンなオブジェクトでない(配列)
  r = doPost(sandbox, JSON.stringify([1, 2, 3]));
  check(r.ok === false && r.error === 'bad_request', 'G1-5 配列 → bad_request');

  // bad_request: contents が文字列でない
  r = sandbox.doPost({ postData: { contents: 42 } });
  var c = r.getContent ? r.getContent() : r.toString();
  var p = JSON.parse(c);
  check(p.ok === false && p.error === 'bad_request', 'G1-6 contents 非文字列 → bad_request');

  // bad_key
  r = doPost(sandbox, JSON.stringify({ key: 'WRONG', action: 'list' }));
  check(r.ok === false && r.error === 'bad_key', 'G1-7 bad_key');

  // bad_action
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'bogus' }));
  check(r.ok === false && r.error === 'bad_action', 'G1-8 bad_action');

  // server_error: SHEET_ID なしで書き込み系(シート未作成の状態で)
  var ctx2 = createSandbox();
  var sandbox2 = ctx2.sandbox;
  loadGas(sandbox2);
  r = doPost(sandbox2, JSON.stringify({ key: 'LTS', action: 'list' }));
  check(r.ok === false && r.error === 'server_error', 'G1-9 SHEET_ID なし → server_error');
});

countGroup('G1b doGet ice 従来どおり', function () {
  // doGet は ice.gs のもの。key チェック
  var r = doGet(sandbox, 'WRONG', 'ice');
  check(r.ok === false && r.error === 'bad_key', 'G1b-1 doGet bad_key');

  r = doGet(sandbox, 'LTS', 'bogus');
  check(r.ok === false && r.error === 'bad_action', 'G1b-2 doGet bad_action');

  // iceServers_ はフェッチ失敗 → server_error
  r = doGet(sandbox, 'LTS', 'ice');
  check(r.ok === false && r.error === 'server_error', 'G1b-3 doGet ice フェッチ失敗 → server_error');
});

// ================ グループ 2: 名前検証 ================

countGroup('G2 名前検証(checkName / nameKey 一致)', function () {
  var cases = [
    '',                                   // 空
    '   ',                                // 空白
    '\t',                                 // 制御文字(タブ)
    'a\u3000b',                           // 全角空白
    'a\u0001b',                           // 制御文字
    'a\u00ADb',                           // 軟ハイフン(不可視)
    '\uFEFFb',                            // BOM(不可視)
    'a\uE000b',                           // 私用領域
    'a\uD800b',                           // 片側サロゲート
    'a\u{1F600}b',                        // 絵文字(サロゲートペア)
    'aaaaaaaaaaaa',                       // 半角12文字(体重み12、OK)
    'aaaaaaaaaaaaa',                      // 半角13文字(体重み13、NG)
    'あいうえおかa',                      // 全角6文字(体重み12、OK)
    'あいうえおかaa'                      // 全角6+半角2(体重み14、NG)
  ];

  for (var i = 0; i < cases.length; i++) {
    var input = cases[i];
    var tsResult = checkNameTs(input);
    var gasResult = sandbox.checkName_(input);
    check(tsResult.ok === gasResult.ok, 'G2-' + (i + 1) + ' checkName 一致: ' + JSON.stringify(input) + ' TS ok=' + tsResult.ok + ' GAS ok=' + gasResult.ok);
  }

  var nameCases = ['Alice', 'ALICE', 'ｱﾘｽ', 'アリス', 'ゲスト1', 'CPU-1'];
  for (var i = 0; i < nameCases.length; i++) {
    var n = nameCases[i];
    check(sandbox.nameKey_(n) === nameKeyTs(n), 'G2-nameKey-' + (i + 1) + ' nameKey 一致: ' + n);
  }

  check(C.NAME_MAX_WEIGHT === 12, 'G2 LTS.config.NAME_MAX_WEIGHT=12');
  check(C.NAME_MAX_RAW_LEN === 64, 'G2 LTS.config.NAME_MAX_RAW_LEN=64');
});

// ================ グループ 3: 予約名 ================

countGroup('G3 予約名', function () {
  var reserved = ['ゲスト1', 'ｹﾞｽﾄ1', 'ゲスト１', 'CPU-1', 'ｃｐｕ－6', 'ゲスト7'];
  for (var i = 0; i < reserved.length; i++) {
    var n = reserved[i];
    var r = doPost(sandbox, JSON.stringify({
      key: 'LTS', action: 'register', name: n, password: 'Abcd1234', requestId: 'req-' + i
    }));
    check(r.ok === false && r.error === 'bad_name', 'G3-' + (i + 1) + ' 予約名拒否: ' + n + ' (error=' + r.error + ')');
  }

  var okNames = ['CPU-7', 'ゲストA', 'CPU-10', 'cpu-8'];
  for (var i = 0; i < okNames.length; i++) {
    var n = okNames[i];
    var r = doPost(sandbox, JSON.stringify({
      key: 'LTS', action: 'register', name: n, password: 'Abcd1234', requestId: 'req-ok-' + i
    }));
    check(r.ok === true && r.name === n, 'G3-ok-' + (i + 1) + ' 予約名以外登録可: ' + n + ' (error=' + r.error + ')');
  }
});
// ================ テストヘルパ ================
var sheetId = propsSvc.getScriptProperties().getProperty('SHEET_ID');
check(typeof sheetId === 'string' && sheetId.length > 0, 'G0 sheetId が取得できる');

function usersSheet() {
  return ssApp.getSpreadsheets()[sheetId].getSheetByName('users');
}
function matchesSheet() {
  return ssApp.getSpreadsheets()[sheetId].getSheetByName('matches');
}
function registerReq(name, password, requestId) {
  return doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'register', name: name, password: password, requestId: requestId }));
}
function loginReq(name, password) {
  return doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'login', name: name, password: password }));
}

// ================ グループ 4: パスワード ================
countGroup('G4 パスワード', function () {
  var before = checked;
  var r = registerReq('Pw3', 'abc', 'rpw-3');
  check(r.ok === false && r.error === 'bad_password', 'G4-1 3文字 → bad_password');
  r = registerReq('Pw4', 'abcd', 'rpw-4');
  check(r.ok === true && r.name === 'Pw4', 'G4-2 4文字 → 成功');
  var p64 = '';
  var i = 0;
  while (i < 64) { p64 = p64 + 'a'; i = i + 1; }
  r = registerReq('Pw64', p64, 'rpw-64');
  check(r.ok === true && r.name === 'Pw64', 'G4-3 64文字 → 成功');
  r = registerReq('Pw65', p64 + 'b', 'rpw-65');
  check(r.ok === false && r.error === 'bad_password', 'G4-4 65文字 → bad_password');
  r = registerReq('PwSpace', ' ', 'rpw-sp');
  check(r.ok === false && r.error === 'bad_password', 'G4-5 空白パスワード → bad_password');
  r = registerReq('PwZenkaku', 'あいうえお', 'rpw-z');
  check(r.ok === false && r.error === 'bad_password', 'G4-6 全角 → bad_password');
  check(checked - before === 6, 'G4 チェック件数が期待どおり(6)');
});

// ================ グループ 5: register ================
countGroup('G5 register', function () {
  var before = checked;
  var beforeCount = usersSheet().getRows().length;
  var r = registerReq('Alice', 'Abcd1234', 'req-alice');
  check(r.ok === true && r.name === 'Alice', 'G5-1 登録成功 登録時表記を返す');
  r = registerReq('ALICE', 'Abcd1234', 'req-alice-upper');
  check(r.ok === false && r.error === 'name_taken', 'G5-2 大文字違い → name_taken');
  r = registerReq('ａｌｉｃｅ', 'Abcd1234', 'req-alice-fw');
  check(r.ok === false && r.error === 'name_taken', 'G5-3 全角アルファベット違い → name_taken');
  r = registerReq('Alice', 'Abcd1234', 'req-alice');
  check(r.ok === true && r.name === 'Alice', 'G5-4 同一 requestId の再送 → 成功');
  check(usersSheet().getRows().length === beforeCount + 1, 'G5-5 行数は再送後も+1のまま');
  r = registerReq('Alice', 'XyZz1234', 'req-alice');
  check(r.ok === false && r.error === 'name_taken', 'G5-6 同一 requestId でもパスワード違い → name_taken');
  check(checked - before === 6, 'G5 チェック件数が期待どおり(6)');
});
// ================ グループ 6: 保存内容 ================
countGroup('G6 保存内容', function () {
  var before = checked;
  var us = usersSheet();
  var beforeCount = us.getRows().length;
  var r = registerReq('HashUser', 'Passw0rd!', 'rh1');
  check(r.ok === true, 'G6-1 登録成功');
  var rows = us.getRows();
  check(rows.length === beforeCount + 1, 'G6-2 データ行が1行増える');
  var row = rows[rows.length - 1];
  check(row[0] === 's:HashUser', 'G6-3 name 列は s: 接頭辞');
  check(typeof row[2] === 'string' && row[2].indexOf('s:') === 0, 'G6-4 salt 列は s: 接頭辞');
  check(typeof row[3] === 'string' && row[3].indexOf('s:') === 0, 'G6-5 hash 列は s: 接頭辞');
  var salt = row[2].slice(2);
  var hash = row[3].slice(2);
  var expectedHash = crypto.createHash('sha256').update(salt + 'Passw0rd!', 'utf8').digest('hex');
  check(hash === expectedHash, 'G6-6 hash は Node SHA-256(salt+password) と一致');
  check(/^[0-9a-f]{64}$/.test(hash), 'G6-7 hash は64桁小文字16進');
  check(/^[0-9a-f]{32}$/.test(salt), 'G6-8 salt は32桁16進');
  var plainFound = false;
  var ci = 0;
  while (ci < row.length) { if (row[ci] === 'Passw0rd!') plainFound = true; ci = ci + 1; }
  check(!plainFound, 'G6-9 平文パスワードはどのセルにもない');
  r = registerReq('HashUser2', 'Passw0rd!', 'rh2');
  check(r.ok === true, 'G6-10 2人目登録成功');
  var rows2 = us.getRows();
  var salt2 = rows2[rows2.length - 1][2].slice(2);
  check(salt2 !== salt, 'G6-11 ユーザーごとに salt が異なる');
  var special = ['=1+1', '1/2', '007', "'a"];
  var si = 0;
  while (si < special.length) {
    var nm = special[si];
    r = registerReq(nm, 'Special1!', 'reqsp-' + si);
    check(r.ok === true && r.name === nm, 'G6-12 特殊名前登録 ' + JSON.stringify(nm));
    var lr = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'list' }));
    var found = false;
    var li = 0;
    while (li < lr.users.length) { if (lr.users[li] === nm) found = true; li = li + 1; }
    check(found, 'G6-13 list でそのまま返却 ' + JSON.stringify(nm));
    var logr = loginReq(nm, 'Special1!');
    check(logr.ok === true && logr.name === nm, 'G6-14 login でそのまま返却 ' + JSON.stringify(nm));
    si = si + 1;
  }
  check(checked - before === 11 + special.length * 3, 'G6 チェック件数が期待どおり(' + (11 + special.length * 3) + ')');
});

// ================ グループ 7: login / changePassword ================
countGroup('G7 login / changePassword', function () {
  var before = checked;
  // パスワード '????' で登録した人に 'ああああ' で login → auth_failed (computeDigest の UTF-8 検証)
  var r = registerReq('DigestUser', '????', 'rdgst');
  check(r.ok === true && r.name === 'DigestUser', 'G7-0 ???? 登録成功');
  r = loginReq('DigestUser', 'ああああ');
  check(r.ok === false && r.error === 'auth_failed', 'G7-1 ああああ login → auth_failed');
  registerReq('CryptoUser', 'oldPass123!', 'rc1');
  r = loginReq('CryptoUser', 'wrong');
  check(r.ok === false && r.error === 'auth_failed', 'G7-2 間違ったパスワード → auth_failed');
  r = loginReq('NoOne', 'x');
  check(r.ok === false && r.error === 'not_found', 'G7-3 存在しない → not_found');
  r = loginReq('CryptoUser', 'oldPass123!');
  check(r.ok === true && r.name === 'CryptoUser' && r.games === 0 && r.wins === 0, 'G7-4 正しいログイン');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'changePassword', name: 'CryptoUser', password: 'wrong', newPassword: 'newPass123!' }));
  check(r.ok === false && r.error === 'auth_failed', 'G7-5 間違った旧パスワード → auth_failed');
  // 変更前にも平文パスワードはどのセルにもない (saltBefore もここで取得)
  var us = usersSheet();
  var rows = us.getRows();
  var ci = 1;
  var cu = null;
  while (ci < rows.length) {
    if (sandbox.fromStore_(rows[ci][1]) === sandbox.nameKey_('CryptoUser')) { cu = rows[ci]; break; }
    ci = ci + 1;
  }
  var saltBefore = cu[2].slice(2);
  var plainFound = false;
  var cj = 0;
  while (cj < cu.length) { if (cu[cj] === 'oldPass123!') plainFound = true; cj = cj + 1; }
  check(!plainFound, 'G7-7 平文パスワードはどのセルにもない');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'changePassword', name: 'CryptoUser', password: 'oldPass123!', newPassword: 'newPass123!' }));
  check(r.ok === true, 'G7-8 変更成功 (salt 更新)');
  var cu2 = null;
  ci = 1;
  while (ci < rows.length) {
    if (sandbox.fromStore_(rows[ci][1]) === sandbox.nameKey_('CryptoUser')) { cu2 = rows[ci]; break; }
    ci = ci + 1;
  }
  check(saltBefore !== cu2[2].slice(2), 'G7-9 salt が変更される');
  plainFound = false;
  cj = 0;
  while (cj < cu2.length) { if (cu2[cj] === 'newPass123!') plainFound = true; cj = cj + 1; }
  check(!plainFound, 'G7-10 新パスワードの平文はどのセルにもない');
  r = loginReq('CryptoUser', 'oldPass123!');
  check(r.ok === false && r.error === 'auth_failed', 'G7-11 旧パスワードは使えなくなる');
  r = loginReq('CryptoUser', 'newPass123!');
  check(r.ok === true, 'G7-12 新パスワードでログイン成功');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'changePassword', name: 'CryptoUser', password: 'againwrong', newPassword: 'newPass123!' }));
  check(r.ok === true, 'G7-13 再送 password 不一致 newPassword 一致 → 成功');
  r = loginReq('CryptoUser', 'againwrong');
  check(r.ok === false && r.error === 'auth_failed', 'G7-14 再送後 適当なパスワードは使えない');
  r = loginReq('CryptoUser', 'newPass123!');
  check(r.ok === true, 'G7-15 再送後 新パスワードはそのまま使える');
  check(checked - before === 15, 'G7 チェック件数が期待どおり(15)');
});
// ================ グループ 8: delete ================
countGroup('G8 delete', function () {
  var before = checked;
  registerReq('DelUser', 'delPass123!', 'rd1');
  var r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'delete', name: 'DelUser', password: 'wrong' }));
  check(r.ok === false && r.error === 'auth_failed', 'G8-1 間違ったパスワード → auth_failed');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'delete', name: 'DelUser', password: 'delPass123!' }));
  check(r.ok === true, 'G8-2 本人削除成功');
  r = registerReq('DelUser', 'delPass123!', 'rd2');
  check(r.ok === true, 'G8-3 削除後同名登録成功');
  r = loginReq('DelUser', 'delPass123!');
  check(r.ok === true && r.games === 0 && r.wins === 0, 'G8-4 削除後戦績は0');
  propsSvc.getScriptProperties().deleteProperty('ADMIN_PASSWORD');
  registerReq('AdminUser', 'aup1234', 'ra1');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'delete', name: 'AdminUser', password: 'someadminpw' }));
  check(r.ok === false && r.error === 'auth_failed', 'G8-5 ADMIN_PASSWORD 未設定 → auth_failed');
  propsSvc.getScriptProperties().setProperty('ADMIN_PASSWORD', '123456789012345');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'delete', name: 'AdminUser', password: '123456789012345' }));
  check(r.ok === false && r.error === 'auth_failed', 'G8-6 15文字特別パスワード → auth_failed');
  propsSvc.getScriptProperties().setProperty('ADMIN_PASSWORD', 'AdminPass123456!');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'delete', name: 'AdminUser', password: 'AdminPass123456!' }));
  check(r.ok === true, 'G8-7 16文字以上特別パスワード → 削除成功');
  r = loginReq('AdminUser', 'aup1234');
  check(r.ok === false && r.error === 'not_found', 'G8-8 削除後は not_found');
  check(checked - before === 8, 'G8 チェック件数が期待どおり(8)');
});
// ================ グループ 9: stats / addResult ================
countGroup('G9 stats / addResult', function () {
  var before = checked;
  registerReq('StatA', 'pwA1234!', 'rsa');
  registerReq('StatB', 'pwB1234!', 'rsb');
  registerReq('StatC', 'pwC1234!', 'rsc');
  var r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'stats', names: ['StatA', 'StatB', 'Nope'] }));
  check(r.ok === true, 'G9-1 stats ok');
  check(r.users.length === 2, 'G9-2 stats 存在する人のみ');
  var mA = null; var mB = null;
  var ui = 0;
  while (ui < r.users.length) {
    if (r.users[ui].name === 'StatA') mA = r.users[ui];
    if (r.users[ui].name === 'StatB') mB = r.users[ui];
    ui = ui + 1;
  }
  check(mA !== null && mA.games === 0 && mA.wins === 0, 'G9-3 StatA 初期 0/0');
  check(mB !== null && mB.games === 0 && mB.wins === 0, 'G9-4 StatB 初期 0/0');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'stats', names: [] }));
  check(r.ok === false && r.error === 'bad_request', 'G9-5 stats names空 → bad_request');
  var seven = []; var sj = 0; while (sj < 7) { seven.push('n' + sj); sj = sj + 1; }
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'stats', names: seven }));
  check(r.ok === false && r.error === 'bad_request', 'G9-6 stats names7件 → bad_request');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'stats', names: [123] }));
  check(r.ok === false && r.error === 'bad_request', 'G9-7 stats names非文字列 → bad_request');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'addResult', matchId: 'm1', players: [{ name: 'StatA', win: true }, { name: 'StatB', win: false }] }));
  check(r.ok === true && r.applied === true && r.updated === 2, 'G9-8 addResult m1 applied updated=2');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'addResult', matchId: 'm1', players: [{ name: 'StatA', win: true }, { name: 'StatB', win: false }] }));
  check(r.ok === true && r.applied === false && r.updated === 0, 'G9-9 m1 二重記録 → applied:false updated:0');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'addResult', matchId: 'm2', players: [{ name: 'StatA', win: false }, { name: 'GhostX', win: false }] }));
  check(r.ok === true && r.applied === true && r.updated === 1, 'G9-10 m2 存在しない名前無視 updated=1');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'addResult', matchId: 'm3', players: [{ name: 'StatA', win: true }, { name: 'StatB', win: true }] }));
  check(r.ok === false && r.error === 'bad_request', 'G9-11 win2件 → bad_request');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'addResult', matchId: 'm4', players: [{ name: 'StatA', win: true }, { name: 'stata', win: false }] }));
  check(r.ok === false && r.error === 'bad_request', 'G9-12 nameKey重複 → bad_request');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'addResult', matchId: 'm5', players: [{ name: 'StatA', win: 'yes' }] }));
  check(r.ok === false && r.error === 'bad_request', 'G9-13 win文字列 → bad_request');
  // 不正 addResult の後、matches の行数と全員の戦績が変わらないこと
  var mrowsBeforeBad = matchesSheet().getRows().length;
  var sSnap = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'stats', names: ['StatA', 'StatB'] }));
  check(sSnap.ok === true, 'G9-14 stats スナップショット ok');
  var aSnap = null; var bSnap = null;
  var k3 = 0;
  while (k3 < sSnap.users.length) {
    if (sSnap.users[k3].name === 'StatA') aSnap = sSnap.users[k3];
    if (sSnap.users[k3].name === 'StatB') bSnap = sSnap.users[k3];
    k3 = k3 + 1;
  }
  var m3Found = false;
  var mk = 1;
  var mrows = matchesSheet().getRows();
  while (mk < mrows.length) { if (mrows[mk][0] === 's:m3') m3Found = true; mk = mk + 1; }
  check(!m3Found, 'G9-15 不正addResultは記録されない');
  check(matchesSheet().getRows().length === mrowsBeforeBad, 'G9-16 不正 addResult 後 matches 行数不変');
  var sAfter = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'stats', names: ['StatA', 'StatB'] }));
  check(sAfter.ok === true, 'G9-17 stats 再取得 ok');
  var aAfter = null; var bAfter = null;
  k3 = 0;
  while (k3 < sAfter.users.length) {
    if (sAfter.users[k3].name === 'StatA') aAfter = sAfter.users[k3];
    if (sAfter.users[k3].name === 'StatB') bAfter = sAfter.users[k3];
    k3 = k3 + 1;
  }
  check(aAfter !== null && aAfter.games === aSnap.games && aAfter.wins === aSnap.wins, 'G9-18 StatA 戦績不変');
  check(bAfter !== null && bAfter.games === bSnap.games && bAfter.wins === bSnap.wins, 'G9-19 StatB 戦績不変');
  // プロトタイプ汚染対策: constructor / __proto__
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'stats', names: ['constructor'] }));
  check(r.ok === true && r.users.length === 0, 'G9-20 constructor 未登録 → stats で返らず');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'addResult', matchId: 'mc1', players: [{ name: 'constructor', win: false }] }));
  check(r.ok === true && r.applied === true && r.updated === 0, 'G9-21 constructor addResult applied:true updated:0');
  r = registerReq('__proto__', 'pwProto1234!', 'rproto');
  check(r.ok === true && r.name === '__proto__', 'G9-22 __proto__ 登録成功');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'stats', names: ['__proto__'] }));
  check(r.ok === true && r.users.length === 1 && r.users[0].name === '__proto__', 'G9-23 __proto__ stats で返る');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'addResult', matchId: 'mc2', players: [{ name: '__proto__', win: true }] }));
  check(r.ok === true && r.applied === true && r.updated === 1, 'G9-24 __proto__ addResult updated:1');
  var mj = 0;
  while (mj < 1001) {
    doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'addResult', matchId: 'match-' + String(mj), players: [{ name: 'StatA', win: false }] }));
    mj = mj + 1;
  }
  mrows = matchesSheet().getRows();
  check(mrows.length - 1 === 1000, 'G9-25 matches 行数1000');
  var match0Found = false;
  var match1Found = false;
  mk = 1;
  while (mk < mrows.length) {
    if (mrows[mk][0] === 's:match-0') match0Found = true;
    if (mrows[mk][0] === 's:match-1') match1Found = true;
    mk = mk + 1;
  }
  check(!match0Found, 'G9-26 最古 match-0 が削除される');
  check(match1Found, 'G9-27 match-1 が最古として残る');
  check(mrows[1][0] === 's:match-1', 'G9-28 残り最古は match-1');
  check(checked - before === 28, 'G9 チェック件数が期待どおり(28)');
});

// ================ グループ 10: 排他 ================
countGroup('G10 排他', function () {
  var before = checked;
  // 4書き込み系の例外テスト用ユーザーを登録
  registerReq('CpwUser', 'cpwPass1234!', 'rcpw');
  registerReq('DelUser2', 'delPass1234!', 'rd2a');
  registerReq('AddUser', 'addPass1234!', 'rad1');
  lockSvc.getScriptLock().setBusy(true);
  var us = usersSheet();
  var ms = matchesSheet();
  function sheetSnapshot() {
    return { users: JSON.stringify(us.getRows()), matches: JSON.stringify(ms.getRows()) };
  }
  // 4書き込み系は busy で、users/matches の全セルが実行前と同じ
  var snap = sheetSnapshot();
  var r = registerReq('BusyUser', 'busyPass1234!', 'rbusy');
  check(r.ok === false && r.error === 'busy', 'G10-1 register ロック中 → busy');
  check(JSON.stringify(us.getRows()) === snap.users && JSON.stringify(ms.getRows()) === snap.matches, 'G10-2 register busy 中はデータ不変');
  snap = sheetSnapshot();
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'changePassword', name: 'CpwUser', password: 'cpwPass1234!', newPassword: 'CpwNew1234!' }));
  check(r.ok === false && r.error === 'busy', 'G10-3 changePassword ロック中 → busy');
  check(JSON.stringify(us.getRows()) === snap.users && JSON.stringify(ms.getRows()) === snap.matches, 'G10-4 changePassword busy 中はデータ不変');
  snap = sheetSnapshot();
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'delete', name: 'DelUser2', password: 'delPass1234!' }));
  check(r.ok === false && r.error === 'busy', 'G10-5 delete ロック中 → busy');
  check(JSON.stringify(us.getRows()) === snap.users && JSON.stringify(ms.getRows()) === snap.matches, 'G10-6 delete busy 中はデータ不変');
  snap = sheetSnapshot();
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'addResult', matchId: 'mbusy', players: [{ name: 'AddUser', win: false }] }));
  check(r.ok === false && r.error === 'busy', 'G10-7 addResult ロック中 → busy');
  check(JSON.stringify(us.getRows()) === snap.users && JSON.stringify(ms.getRows()) === snap.matches, 'G10-8 addResult busy 中はデータ不変');
  // 3読み込み系はロック中でも成功
  r = loginReq('CpwUser', 'cpwPass1234!');
  check(r.ok === true, 'G10-9 login ロック中でも成功');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'list' }));
  check(r.ok === true, 'G10-10 list ロック中でも成功');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'stats', names: ['CpwUser'] }));
  check(r.ok === true, 'G10-11 stats ロック中でも成功');
  lockSvc.getScriptLock().setBusy(false);
  // 書き込み例外後にロックが解放される (4つそれぞれ)
  us.setThrowOnWrite(true);
  r = registerReq('ThrowUser', 'throwPass1234!', 'rthrow');
  check(r.ok === false && r.error === 'server_error', 'G10-12 register 書き込み例外 → server_error');
  check(lockSvc.getScriptLock().isLocked() === false, 'G10-13 register 例外後ロック解放');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'changePassword', name: 'CpwUser', password: 'cpwPass1234!', newPassword: 'CpwNew1234!' }));
  check(r.ok === false && r.error === 'server_error', 'G10-14 changePassword 書き込み例外 → server_error');
  check(lockSvc.getScriptLock().isLocked() === false, 'G10-15 changePassword 例外後ロック解放');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'delete', name: 'DelUser2', password: 'delPass1234!' }));
  check(r.ok === false && r.error === 'server_error', 'G10-16 delete 書き込み例外 → server_error');
  check(lockSvc.getScriptLock().isLocked() === false, 'G10-17 delete 例外後ロック解放');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'addResult', matchId: 'mthrow', players: [{ name: 'AddUser', win: false }] }));
  check(r.ok === false && r.error === 'server_error', 'G10-18 addResult 書き込み例外 → server_error');
  check(lockSvc.getScriptLock().isLocked() === false, 'G10-19 addResult 例外後ロック解放');
  us.setThrowOnWrite(false);
  check(checked - before === 19, 'G10 チェック件数が期待どおり(19)');
});

// ================ グループ 11: setupUsers ================
countGroup('G11 setupUsers', function () {
  var before = checked;
  registerReq('PersistUser', 'persistPass123!', 'rp1');
  sandbox.setupUsers();
  sandbox.setupUsers();
  var r = loginReq('PersistUser', 'persistPass123!');
  check(r.ok === true && r.name === 'PersistUser', 'G11-1 setupUsers 複数回後もデータ残る');
  check(typeof propsSvc.getScriptProperties().getProperty('SHEET_ID') === 'string', 'G11-2 SHEET_ID 保持');
  check(usersSheet().getRows().length >= 2, 'G11-3 ユーザーシートにデータ残存');
  check(checked - before === 3, 'G11 チェック件数が期待どおり(3)');
});

countGroup('G12 ロック中読み書きと flush 検査', function () {
  var before = checked;
  var st = ctx.getLockStats();
  check(st.accessViolations === 0, 'G12-1 ロック取得外のシートアクセス違反なし');
  check(st.releaseWithoutFlushViolations === 0, 'G12-2 解放時に未flush書き込みなし');
  check(st.lockAccessCount >= 1, 'G12-3 ロック中アクセス検査が1回以上実行された');
  check(postDoPostViolations.length === 0, 'G12-4 doPost 終了時に未flush書き込みなし');
  check(actionAccessCounts.register >= 1, 'G12-5 register の実行中にシート検査が1回以上実行された');
  check(actionAccessCounts.changePassword >= 1, 'G12-6 changePassword の実行中にシート検査が1回以上実行された');
  check(actionAccessCounts.delete >= 1, 'G12-7 delete の実行中にシート検査が1回以上実行された');
  check(actionAccessCounts.addResult >= 1, 'G12-8 addResult の実行中にシート検査が1回以上実行された');
  check(checked - before === 8, 'G12 チェック件数が期待どおり(8)');
});

countGroup('G13 bad_request 拡張', function () {
  var before = checked;
  var r;
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'register', name: 123, password: 'Abcd1234', requestId: 'req-n' }));
  check(r.ok === false && r.error === 'bad_request', 'G13-1 name 数値 → bad_request');
  r = registerReq('ReqIdUser', 'Abcd1234', '');
  check(r.ok === false && r.error === 'bad_request', 'G13-2 requestId 空 → bad_request');
  var id65 = ''; var k = 0; while (k < 65) { id65 = id65 + 'x'; k = k + 1; }
  r = registerReq('ReqIdUser2', 'Abcd1234', id65);
  check(r.ok === false && r.error === 'bad_request', 'G13-3 requestId 65文字 → bad_request');
  r = registerReq('ReqIdUser3', 'Abcd1234', 'a b');
  check(r.ok === false && r.error === 'bad_request', 'G13-4 requestId 空白入り → bad_request');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'addResult', matchId: '', players: [{ name: 'StatA', win: false }] }));
  check(r.ok === false && r.error === 'bad_request', 'G13-5 matchId 空 → bad_request');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'addResult', matchId: id65, players: [{ name: 'StatA', win: false }] }));
  check(r.ok === false && r.error === 'bad_request', 'G13-6 matchId 65文字 → bad_request');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'addResult', matchId: 'm x', players: [{ name: 'StatA', win: false }] }));
  check(r.ok === false && r.error === 'bad_request', 'G13-7 matchId 空白入り → bad_request');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'addResult', matchId: 'mp0', players: [] }));
  check(r.ok === false && r.error === 'bad_request', 'G13-8 players 0件 → bad_request');
  var sevenPlayers = []; k = 0; while (k < 7) { sevenPlayers.push({ name: 'n' + k, win: false }); k = k + 1; }
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'addResult', matchId: 'mp7', players: sevenPlayers }));
  check(r.ok === false && r.error === 'bad_request', 'G13-9 players 7件 → bad_request');
  r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'addResult', matchId: 'mpn', players: [null] }));
  check(r.ok === false && r.error === 'bad_request', 'G13-10 players 要素 null → bad_request');
  var p65 = ''; k = 0; while (k < 65) { p65 = p65 + 'z'; k = k + 1; }
  r = loginReq('StatA', p65);
  check(r.ok === false && r.error === 'bad_request', 'G13-11 login password 65文字 → bad_request');
  check(checked - before === 11, 'G13 チェック件数が期待どおり(11)');
});

countGroup('G14 changePassword / server_error', function () {
  var before = checked;
  var r = doPost(sandbox, JSON.stringify({ key: 'LTS', action: 'changePassword', name: 'CryptoUser', password: 'oldPass123!', newPassword: 'abc' }));
  check(r.ok === false && r.error === 'bad_password', 'G14-1 newPassword 3文字 → bad_password');
  var calls = ctx.getErrorCalls();
  var foundServerError = false;
  var ei = 0;
  while (ei < calls.length) { if (calls[ei].indexOf('write blocked') >= 0) foundServerError = true; ei = ei + 1; }
  check(foundServerError, 'G14-2 server_error 時に console.error が呼ばれる');
  var pwLeaked = false;
  ei = 0;
  while (ei < calls.length) {
    var m = calls[ei];
    if (m.indexOf('throwPass1234!') >= 0 || m.indexOf('delPass1234!') >= 0 || m.indexOf('addPass1234!') >= 0 || m.indexOf('cpwPass1234!') >= 0) pwLeaked = true;
    ei = ei + 1;
  }
  check(!pwLeaked, 'G14-3 console.error にパスワードが含まれない');
  check(checked - before === 3, 'G14 チェック件数が期待どおり(3)');
});

countGroup('G15 定数一致', function () {
  var before = checked;
  check(sandbox.NAME_MAX_WEIGHT_ === C.NAME_MAX_WEIGHT, 'G15-1 NAME_MAX_WEIGHT_ === LTS.config.NAME_MAX_WEIGHT');
  check(sandbox.NAME_MAX_RAW_LEN_ === C.NAME_MAX_RAW_LEN, 'G15-2 NAME_MAX_RAW_LEN_ === LTS.config.NAME_MAX_RAW_LEN');
  check(checked - before === 2, 'G15 チェック件数が期待どおり(2)');
});

// ================ サマリー ================
console.log('検証項目数=' + checked + ' 違反=' + violations);
if (violations === 0) {
  console.log('✔ gas/users.gs OK');
} else {
  console.log('✘ 違反あり');
}
