// LIGHT-TRAIL Striker: TURN 認証情報の配布(段階7-3a)
var SHARED_KEY = 'LTS';
var CACHE_SEC = 3600;

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.key !== SHARED_KEY) return json_({ ok: false, error: 'bad_key' });
  if (p.action !== 'ice') return json_({ ok: false, error: 'bad_action' });
  try {
    return json_({ ok: true, iceServers: iceServers_() });
  } catch (err) {
    console.error(err.message);
    return json_({ ok: false, error: 'server_error' });
  }
}

function iceServers_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('ice');
  if (hit) return JSON.parse(hit);
  var p = PropertiesService.getScriptProperties();
  var res;
  try {
    res = UrlFetchApp.fetch('https://' + p.getProperty('METERED_DOMAIN') +
      '/api/v1/turn/credentials?apiKey=' +
      encodeURIComponent(p.getProperty('METERED_API_KEY')),
      { muteHttpExceptions: true });
  } catch (e) {
    throw new Error('metered_fetch_failed');  // 例外文にはキー入りの URL が含まれるため出さない
  }
  if (res.getResponseCode() !== 200) throw new Error('metered_http_' + res.getResponseCode());
  var list = JSON.parse(res.getContentText()).filter(function (s) {
    return s.username && s.credential;  // TURN だけを返す
  });
  if (list.length === 0) throw new Error('metered_no_turn');
  cache.put('ice', JSON.stringify(list), CACHE_SEC);
  return list;
}

// 動作確認用(認証情報は表示しない)
function check() {
  iceServers_().forEach(function (s) { console.log(s.urls); });
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}