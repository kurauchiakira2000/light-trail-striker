// LIGHT-TRAIL Striker: ユーザー管理・戦績 API(段階7-B1)
// ice.gs の SHARED_KEY、json_ をそのまま使用する(再定義しない)。doGet は定義しない。
// 関数名・変数名は ice.gs と重複させない。

// 定数
var USERS_SHEET_ = 'users';
var MATCHES_SHEET_ = 'matches';
var MAX_BODY_LEN_ = 4096;
var MAX_MATCH_ROWS_ = 1000;
var ADMIN_PW_MIN_LEN_ = 16;
var NAME_MAX_WEIGHT_ = 12;
var NAME_MAX_RAW_LEN_ = 64;

var RE_REQ_ID_ = /^[A-Za-z0-9_-]{1,64}$/;
var RE_NEW_PASS_ = /^[\x21-\x7E]{4,64}$/;
var RE_RESERVED_NAME_ = /^ゲスト[0-9]+$|^cpu-[1-6]$/;

function openSpreadsheet_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('SHEET_ID');
  if (!id) throw new Error('SHEET_ID 未設定');
  return SpreadsheetApp.openById(id);
}

function getSheets_(ss) {
  var u = ss.getSheetByName(USERS_SHEET_);
  var m = ss.getSheetByName(MATCHES_SHEET_);
  if (!u || !m) throw new Error('シート未作成');
  return { users: u, matches: m };
}

function toStore_(v) {
  if (typeof v === 'string') return 's:' + v;
  return v;
}

function fromStore_(v) {
  if (typeof v === 'string' && v.indexOf('s:') === 0) return v.slice(2);
  return v;
}

function hashPassword_(salt, password) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + password, Utilities.Charset.UTF_8);
  var hex = '';
  for (var i = 0; i < bytes.length; i++) {
    var b = bytes[i] & 0xFF;
    hex += ('0' + b.toString(16)).slice(-2);
  }
  return hex;
}

function makeSalt_() {
  return Utilities.getUuid().replace(/-/g, '');
}

function resOk_(extra) {
  var obj = { ok: true };
  if (extra && typeof extra === 'object' && !Array.isArray(extra)) {
    for (var k in extra) obj[k] = extra[k];
  }
  return json_(obj);
}

function resErr_(error) {
  return json_({ ok: false, error: error });
}
function isSpace_(cp) {
  return cp === 0x20 ||
    (cp >= 0x09 && cp <= 0x0D) ||
    cp === 0x85 || cp === 0xA0 || cp === 0x1680 ||
    (cp >= 0x2000 && cp <= 0x200A) ||
    cp === 0x2028 || cp === 0x2029 || cp === 0x202F || cp === 0x205F || cp === 0x3000;
}

function isControl_(cp) {
  return (cp >= 0x00 && cp <= 0x1F) || (cp >= 0x7F && cp <= 0x9F);
}

function isInvisible_(cp) {
  return cp === 0x00AD || cp === 0x034F || cp === 0x115F || cp === 0x1160 ||
    cp === 0x3164 || cp === 0xFFA0 || cp === 0x180E ||
    (cp >= 0xE0000 && cp <= 0xE007F) ||
    (cp >= 0x200B && cp <= 0x200F) ||
    (cp >= 0x202A && cp <= 0x202E) ||
    (cp >= 0x2060 && cp <= 0x2064) ||
    (cp >= 0x2066 && cp <= 0x2069) ||
    cp === 0xFEFF;
}

function isPrivateUse_(cp) {
  return (cp >= 0xE000 && cp <= 0xF8FF) || (cp >= 0xF0000 && cp <= 0x10FFFF);
}

function charWeight_(cp) {
  if (cp <= 0xFF) return 1;
  if (cp >= 0xFF61 && cp <= 0xFF9F) return 1;
  if (cp >= 0xFFE8 && cp <= 0xFFEE) return 1;
  return 2;
}

function checkName_(name) {
  if (typeof name !== 'string') return { ok: false, reason: 'not_string' };
  if (name.length === 0) return { ok: false, reason: 'empty' };
  if (name.length > NAME_MAX_RAW_LEN_) return { ok: false, reason: 'too_long' };
  var weight = 0;
  var len = name.length;
  var i = 0;
  while (i < len) {
    var c = name.charCodeAt(i);
    var cp;
    if (c >= 0xD800 && c <= 0xDBFF) {
      if (i + 1 < len) {
        var c2 = name.charCodeAt(i + 1);
        if (c2 >= 0xDC00 && c2 <= 0xDFFF) {
          cp = 0x10000 + (c - 0xD800) * 0x400 + (c2 - 0xDC00);
          i = i + 2;
        } else {
          return { ok: false, reason: 'lone_surrogate' };
        }
      } else {
        return { ok: false, reason: 'lone_surrogate' };
      }
    } else if (c >= 0xDC00 && c <= 0xDFFF) {
      return { ok: false, reason: 'lone_surrogate' };
    } else {
      cp = c;
      i = i + 1;
    }
    if (isSpace_(cp)) return { ok: false, reason: 'space' };
    if (isControl_(cp)) return { ok: false, reason: 'control' };
    if (isInvisible_(cp)) return { ok: false, reason: 'invisible' };
    if (isPrivateUse_(cp)) return { ok: false, reason: 'private_use' };
    weight = weight + charWeight_(cp);
  }
  if (weight > NAME_MAX_WEIGHT_) return { ok: false, reason: 'weight' };
  return { ok: true, reason: '', weight: weight };
}

function nameKey_(name) {
  return String(name).normalize('NFKC').toLowerCase();
}

function isReservedName_(nameKey) {
  return RE_RESERVED_NAME_.test(nameKey);
}

function getUserRow_(sheet, nameKey) {
  var data = sheet.getDataRange().getValues();
  for (var r = 1; r < data.length; r++) {
    if (fromStore_(data[r][1]) === nameKey) {
      return {
        row: r + 1,
        name: fromStore_(data[r][0]),
        nameKey: fromStore_(data[r][1]),
        salt: fromStore_(data[r][2]),
        hash: fromStore_(data[r][3]),
        games: data[r][4],
        wins: data[r][5],
        requestId: fromStore_(data[r][6]),
        createdAt: data[r][7]
      };
    }
  }
  return null;
}

function handleList_() {
  var ss = openSpreadsheet_();
  var sh = getSheets_(ss).users;
  var data = sh.getDataRange().getValues();
  var users = [];
  for (var r = 1; r < data.length; r++) {
    var nm = fromStore_(data[r][0]);
    if (typeof nm === 'string' && nm !== '') users.push(nm);
  }
  return resOk_({ users: users });
}

function handleRegister_(obj) {
  var name = obj.name;
  var password = obj.password;
  var requestId = obj.requestId;

  if (typeof name !== 'string') return resErr_('bad_request');
  var cn = checkName_(name);
  if (!cn.ok) return resErr_('bad_name');
  if (isReservedName_(nameKey_(name))) return resErr_('bad_name');

  if (typeof password !== 'string') return resErr_('bad_request');
  if (!RE_NEW_PASS_.test(password)) return resErr_('bad_password');

  if (typeof requestId !== 'string') return resErr_('bad_request');
  if (!RE_REQ_ID_.test(requestId)) return resErr_('bad_request');

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return resErr_('busy');
  try {
    var ss = openSpreadsheet_();
    var sh = getSheets_(ss).users;
    var nk = nameKey_(name);
    var existing = getUserRow_(sh, nk);
    if (existing) {
      if (existing.requestId === requestId &&
          hashPassword_(existing.salt, password) === existing.hash) {
        return resOk_({ name: existing.name });
      }
      return resErr_('name_taken');
    }
    var salt = makeSalt_();
    var hash = hashPassword_(salt, password);
    var now = Date.now();
    sh.appendRow([toStore_(name), toStore_(nk), toStore_(salt), toStore_(hash), 0, 0, toStore_(requestId), now]);
    SpreadsheetApp.flush();
    return resOk_({ name: name });
  } finally {
    try {
      SpreadsheetApp.flush();
    } finally {
      lock.releaseLock();
    }
  }
}

function handleLogin_(obj) {
  var name = obj.name;
  var password = obj.password;

  if (typeof name !== 'string') return resErr_('bad_request');
  if (typeof password !== 'string' || password.length < 1 || password.length > 64) return resErr_('bad_request');

  var ss = openSpreadsheet_();
  var sh = getSheets_(ss).users;
  var nk = nameKey_(name);
  var user = getUserRow_(sh, nk);
  if (!user) return resErr_('not_found');
  if (hashPassword_(user.salt, password) !== user.hash) return resErr_('auth_failed');
  return resOk_({ name: user.name, games: user.games, wins: user.wins });
}

function handleChangePassword_(obj) {
  var name = obj.name;
  var password = obj.password;
  var newPassword = obj.newPassword;

  if (typeof name !== 'string') return resErr_('bad_request');
  if (typeof password !== 'string' || password.length < 1 || password.length > 64) return resErr_('bad_request');
  if (typeof newPassword !== 'string') return resErr_('bad_request');
  if (!RE_NEW_PASS_.test(newPassword)) return resErr_('bad_password');

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return resErr_('busy');
  try {
    var ss = openSpreadsheet_();
    var sh = getSheets_(ss).users;
    var nk = nameKey_(name);
    var user = getUserRow_(sh, nk);
    if (!user) return resErr_('not_found');

    var oldMatch = (hashPassword_(user.salt, password) === user.hash);
    var newMatch = (hashPassword_(user.salt, newPassword) === user.hash);

    if (!oldMatch && !newMatch) return resErr_('auth_failed');
    if (oldMatch && !newMatch) {
      var salt = makeSalt_();
      var hash = hashPassword_(salt, newPassword);
      sh.getRange(user.row, 3, 1, 2).setValues([[toStore_(salt), toStore_(hash)]]);
      SpreadsheetApp.flush();
    }
    return resOk_({});
  } finally {
    try {
      SpreadsheetApp.flush();
    } finally {
      lock.releaseLock();
    }
  }
}

function handleDelete_(obj) {
  var name = obj.name;
  var password = obj.password;

  if (typeof name !== 'string') return resErr_('bad_request');
  if (typeof password !== 'string' || password.length < 1 || password.length > 64) return resErr_('bad_request');

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return resErr_('busy');
  try {
    var ss = openSpreadsheet_();
    var sh = getSheets_(ss).users;
    var nk = nameKey_(name);
    var user = getUserRow_(sh, nk);
    if (!user) return resErr_('not_found');

    var pwMatch = (hashPassword_(user.salt, password) === user.hash);
    var adminMatch = false;
    var adminPw = PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD');
    if (adminPw && typeof adminPw === 'string' &&
        adminPw.length >= ADMIN_PW_MIN_LEN_ && password === adminPw) {
      adminMatch = true;
    }
    if (!pwMatch && !adminMatch) return resErr_('auth_failed');

    sh.deleteRow(user.row);
    SpreadsheetApp.flush();
    return resOk_({});
  } finally {
    try {
      SpreadsheetApp.flush();
    } finally {
      lock.releaseLock();
    }
  }
}

function handleStats_(obj) {
  var names = obj.names;
  if (!Array.isArray(names) || names.length < 1 || names.length > 6) return resErr_('bad_request');
  for (var i = 0; i < names.length; i++) {
    if (typeof names[i] !== 'string') return resErr_('bad_request');
  }

  var ss = openSpreadsheet_();
  var sh = getSheets_(ss).users;
  var data = sh.getDataRange().getValues();
  var map = Object.create(null);
  for (var r = 1; r < data.length; r++) {
    var nk = fromStore_(data[r][1]);
    map[nk] = { name: fromStore_(data[r][0]), games: data[r][4], wins: data[r][5] };
  }
  var out = [];
  for (var i = 0; i < names.length; i++) {
    var nk = nameKey_(names[i]);
    var u = map[nk];
    if (u) out.push({ name: u.name, games: u.games, wins: u.wins });
  }
  return resOk_({ users: out });
}

function handleAddResult_(obj) {
  var matchId = obj.matchId;
  var players = obj.players;

  if (typeof matchId !== 'string') return resErr_('bad_request');
  if (!RE_REQ_ID_.test(matchId)) return resErr_('bad_request');
  if (!Array.isArray(players) || players.length < 1 || players.length > 6) return resErr_('bad_request');

  var winCount = 0;
  var nameKeys = [];
  for (var i = 0; i < players.length; i++) {
    var p = players[i];
    if (!p || typeof p !== 'object' || Array.isArray(p)) return resErr_('bad_request');
    if (typeof p.name !== 'string') return resErr_('bad_request');
    if (typeof p.win !== 'boolean') return resErr_('bad_request');
    if (p.win) winCount = winCount + 1;
    var nk = nameKey_(p.name);
    if (nameKeys.indexOf(nk) >= 0) return resErr_('bad_request');
    nameKeys.push(nk);
  }
  if (winCount > 1) return resErr_('bad_request');

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return resErr_('busy');
  try {
    var ss = openSpreadsheet_();
    var sh = getSheets_(ss).users;
    var msh = getSheets_(ss).matches;

    var mData = msh.getDataRange().getValues();
    for (var r = 1; r < mData.length; r++) {
      if (fromStore_(mData[r][0]) === matchId) {
        return resOk_({ applied: false, updated: 0 });
      }
    }

    var now = Date.now();
    msh.appendRow([toStore_(matchId), now]);

    mData = msh.getDataRange().getValues();
    while (mData.length - 1 > MAX_MATCH_ROWS_) {
      msh.deleteRow(2);
      mData = msh.getDataRange().getValues();
    }

    var uData = sh.getDataRange().getValues();
    var userMap = Object.create(null);
    for (var ur = 1; ur < uData.length; ur++) {
      var unk = fromStore_(uData[ur][1]);
      userMap[unk] = {
        row: ur + 1,
        games: uData[ur][4],
        wins: uData[ur][5]
      };
    }

    var updated = 0;
    for (var i = 0; i < players.length; i++) {
      var nk = nameKey_(players[i].name);
      var u = userMap[nk];
      if (!u) continue;
      updated = updated + 1;
      sh.getRange(u.row, 5).setValue((u.games || 0) + 1);
      if (players[i].win) {
        sh.getRange(u.row, 6).setValue((u.wins || 0) + 1);
      }
    }
    SpreadsheetApp.flush();
    return resOk_({ applied: true, updated: updated });
  } finally {
    try {
      SpreadsheetApp.flush();
    } finally {
      lock.releaseLock();
    }
  }
}

function doPost(e) {
  var raw = undefined;
  if (e && e.postData && typeof e.postData.contents === 'string') {
    raw = e.postData.contents;
  }
  if (typeof raw !== 'string') return resErr_('bad_request');
  if (raw.length === 0 || raw.length > MAX_BODY_LEN_) return resErr_('bad_request');

  var obj;
  try {
    obj = JSON.parse(raw);
  } catch (err) {
    return resErr_('bad_request');
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return resErr_('bad_request');

  if (obj.key !== SHARED_KEY) return resErr_('bad_key');

  var action = obj.action;
  if (typeof action !== 'string') return resErr_('bad_action');

  try {
    switch (action) {
      case 'list': return handleList_();
      case 'register': return handleRegister_(obj);
      case 'login': return handleLogin_(obj);
      case 'changePassword': return handleChangePassword_(obj);
      case 'delete': return handleDelete_(obj);
      case 'stats': return handleStats_(obj);
      case 'addResult': return handleAddResult_(obj);
      default: return resErr_('bad_action');
    }
  } catch (err) {
    console.error('doPost error action=' + String(action) + ' message=' + (err && typeof err === 'object' && err.message ? err.message : String(err)));
    return resErr_('server_error');
  }
}

function setupUsers() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('SHEET_ID');
  var ss;
  if (!id) {
    ss = SpreadsheetApp.create('LIGHT-TRAIL Striker ユーザー管理');
    id = ss.getId();
    props.setProperty('SHEET_ID', id);
  } else {
    ss = SpreadsheetApp.openById(id);
  }
  var u = ss.getSheetByName(USERS_SHEET_);
  if (!u) {
    u = ss.insertSheet(USERS_SHEET_);
    u.appendRow(['name', 'nameKey', 'salt', 'hash', 'games', 'wins', 'requestId', 'createdAt']);
  }
  var m = ss.getSheetByName(MATCHES_SHEET_);
  if (!m) {
    m = ss.insertSheet(MATCHES_SHEET_);
    m.appendRow(['matchId', 'at']);
  }
}