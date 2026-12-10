"use strict";
/* ============================================================
 * netutil.js - ネットワーク用の純関数群（段階5-1）
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.netutil = (function () {
    'use strict';
    var C = LTS.config;
    var VERSION_RE = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/;
    // (1) 部屋コード生成（rand 省略時は crypto.getRandomValues か Math.random()）
    function generateRoomCode(rand) {
        var defaultRand = function () {
            if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
                var buf = new Uint32Array(1);
                crypto.getRandomValues(buf);
                return buf[0] / 4294967296;
            }
            return Math.random();
        };
        var r = rand !== undefined ? rand : defaultRand;
        var chars = C.ROOM_CODE_CHARS;
        var len = chars.length;
        var code = '';
        var i = 0;
        while (i < C.ROOM_CODE_LEN) {
            var idx = Math.floor(r() * len);
            if (isNaN(idx) || idx < 0) {
                idx = 0;
            }
            else if (idx >= len) {
                idx = len - 1;
            }
            code = code + chars.charAt(idx);
            i = i + 1;
        }
        return C.ROOM_CODE_PREFIX + code;
    }
    // (2) 部屋コード検証（長さ8・先頭LTS-・残り4文字が許容文字のみ）
    function isValidRoomCode(code) {
        if (typeof code !== 'string')
            return false;
        if (code.length !== C.ROOM_CODE_PREFIX.length + C.ROOM_CODE_LEN)
            return false;
        if (code.slice(0, C.ROOM_CODE_PREFIX.length) !== C.ROOM_CODE_PREFIX)
            return false;
        var chars = C.ROOM_CODE_CHARS;
        var i = C.ROOM_CODE_PREFIX.length;
        while (i < C.ROOM_CODE_PREFIX.length + C.ROOM_CODE_LEN) {
            if (chars.indexOf(code.charAt(i)) < 0)
                return false;
            i = i + 1;
        }
        return true;
    }
    // (3) 部屋コード正規化（trim → NFKC → toUpperCase、4桁ならプレフィックス付与）
    function normalizeRoomCode(input) {
        if (typeof input !== 'string')
            return null;
        if (input.length > 32)
            return null;
        var s = input.trim();
        s = s.normalize('NFKC');
        s = s.toUpperCase();
        if (s.length === C.ROOM_CODE_LEN) {
            s = C.ROOM_CODE_PREFIX + s;
        }
        if (isValidRoomCode(s)) {
            return s;
        }
        return null;
    }
    // (4) バージョン照合（メジャー.マイナーで比較。パッチは無視。不正形式は false）
    function parseMajorMinor(v) {
        var m = v.match(VERSION_RE);
        if (m === null)
            return null;
        return { major: parseInt(m[1], 10), minor: parseInt(m[2], 10) };
    }
    function isCompatibleVersion(a, b) {
        if (typeof a !== 'string' || typeof b !== 'string')
            return false;
        var pa = parseMajorMinor(a);
        var pb = parseMajorMinor(b);
        if (pa === null || pb === null)
            return false;
        return pa.major === pb.major && pa.minor === pb.minor;
    }
    // (5) 絶対入力→相対入力変換（dir を turn より優先。direction: 0=上,1=右,2=下,3=左）
    function toRelInput(cmd, curDir) {
        if (typeof curDir !== 'number' || !Number.isInteger(curDir) || curDir < 0 || curDir > 3) {
            curDir = 0;
        }
        if (typeof cmd.dir === 'number' && !isNaN(cmd.dir) && cmd.dir >= 0) {
            // driver.collectCommands と同様に dir を turn より優先
            if (Number.isInteger(cmd.dir) && cmd.dir <= 3) {
                var d = (cmd.dir - curDir + 4) % 4;
                if (d === 1)
                    return 1;
                if (d === 3)
                    return -1;
                return 0;
            }
            return 0;
        }
        var turn = cmd.turn;
        if (typeof turn !== 'number' || isNaN(turn))
            return 0;
        if (turn < 0)
            return -1;
        if (turn > 0)
            return 1;
        return 0;
    }
    // (6) RTT 移動平均（直近 windowSize 個の単純移動平均）
    function createRttAverager(windowSize) {
        var w = (typeof windowSize === 'number' && Number.isInteger(windowSize) && windowSize >= 1) ? windowSize : C.PING_WINDOW;
        var buf = [];
        return {
            add: function (ms) {
                if (typeof ms !== 'number' || !isFinite(ms) || ms < 0)
                    return false;
                buf.push(ms);
                if (buf.length > w)
                    buf.shift();
                return true;
            },
            average: function () {
                if (buf.length === 0)
                    return null;
                var sum = 0;
                var i = 0;
                while (i < buf.length) {
                    sum = sum + buf[i];
                    i = i + 1;
                }
                return sum / buf.length;
            },
            count: function () {
                return buf.length;
            },
            reset: function () {
                buf.length = 0;
            }
        };
    }
    // (7) ping バー数（0=応答なし/エラー、4=50ms以下、3=51〜100、2=101〜200、1=201以上）
    function pingBars(avgMs, silentMs, thresholds) {
        var t = thresholds || C.PING_BAR_THRESHOLDS_MS;
        if (typeof silentMs === 'number' && isFinite(silentMs) && silentMs >= C.PING_NO_RESPONSE_MS) {
            return 0;
        }
        if (typeof avgMs !== 'number' || !isFinite(avgMs) || avgMs < 0) {
            return 0;
        }
        var r = Math.round(avgMs);
        if (r <= t[0])
            return 4;
        if (r <= t[1])
            return 3;
        if (r <= t[2])
            return 2;
        return 1;
    }
    // (11) ping の表示用記述（バー数＋ラベル。純関数。ms が null / 非数 / NaN / Infinity / 負のときは 0 本・"測定待ち"）
    function describePing(ms) {
        if (typeof ms !== 'number' || !isFinite(ms) || ms < 0) {
            return { bars: 0, label: '測定待ち' };
        }
        var r = Math.round(ms);
        return { bars: pingBars(r), label: r + ' ms' };
    }
    // (12) 試合中の自分のスロットの ping からバーの本数を決める（描画しない場合は null）。
    // number でない / NaN / Infinity → null。-2（応答なし）→ 0（空のバーだけ描く）。
    // -2 以外の負の数 → null（対象外。描かない）。有限の 0 以上は pingBars(ping) に委譲（0ms は 4）。pingBars 内部で Math.round するためここでの丸めは不要。
    function matchPingBars(ping) {
        if (typeof ping !== 'number')
            return null;
        if (!isFinite(ping))
            return null;
        if (ping === -2)
            return 0;
        if (ping < 0)
            return null;
        return pingBars(ping);
    }
    // (13) 試合中のゲスト自スロットの ping バー表示判断。
    // kind が 'guest' でなく、ended === true、または linkState !== 'ok' のときは null（描かない）。
    // pings が配列でない、playerId が整数でない、または pings[playerId] が undefined（範囲外）でも null。
    // それ以外は matchPingBars(pings[playerId]) を返す（0..4 または null）。
    function matchPingBarsFor(kind, ended, linkState, pings, playerId) {
        if (kind !== 'guest')
            return null;
        if (ended === true)
            return null;
        if (linkState !== 'ok')
            return null;
        if (!Array.isArray(pings))
            return null;
        if (!Number.isInteger(playerId))
            return null;
        return matchPingBars(pings[playerId]);
    }
    // (8) 名前検証（サーバ・受信側共通。HTML エスケープは行わない）
    function isSpace(cp) {
        return cp === 0x20 ||
            (cp >= 0x09 && cp <= 0x0D) ||
            cp === 0x85 ||
            cp === 0xA0 ||
            cp === 0x1680 ||
            (cp >= 0x2000 && cp <= 0x200A) ||
            cp === 0x2028 ||
            cp === 0x2029 ||
            cp === 0x202F ||
            cp === 0x205F ||
            cp === 0x3000;
    }
    function isControl(cp) {
        return (cp >= 0x00 && cp <= 0x1F) || (cp >= 0x7F && cp <= 0x9F);
    }
    function isInvisible(cp) {
        return cp === 0x00AD ||
            cp === 0x034F ||
            cp === 0x115F ||
            cp === 0x1160 ||
            cp === 0x3164 ||
            cp === 0xFFA0 ||
            (cp >= 0xE0000 && cp <= 0xE007F) ||
            cp === 0x180E ||
            (cp >= 0x200B && cp <= 0x200F) ||
            (cp >= 0x202A && cp <= 0x202E) ||
            (cp >= 0x2060 && cp <= 0x2064) ||
            (cp >= 0x2066 && cp <= 0x2069) ||
            cp === 0xFEFF;
    }
    function isPrivateUse(cp) {
        return (cp >= 0xE000 && cp <= 0xF8FF) || (cp >= 0xF0000 && cp <= 0x10FFFF);
    }
    function charWeight(cp) {
        if (cp <= 0xFF)
            return 1;
        if (cp >= 0xFF61 && cp <= 0xFF9F)
            return 1;
        if (cp >= 0xFFE8 && cp <= 0xFFEE)
            return 1;
        return 2;
    }
    function checkName(name) {
        if (typeof name !== 'string') {
            return { ok: false, reason: 'not_string', weight: 0 };
        }
        if (name.length === 0) {
            return { ok: false, reason: 'empty', weight: 0 };
        }
        if (name.length > C.NAME_MAX_RAW_LEN) {
            return { ok: false, reason: 'too_long', weight: 0 };
        }
        var weight = 0;
        var len = name.length;
        var i = 0;
        while (i < len) {
            var c = name.charCodeAt(i);
            var cp;
            if (c >= 0xD800 && c <= 0xDBFF) {
                // サロゲートペアを1コードポイントとして結合。片端だけは lone_surrogate
                if (i + 1 < len) {
                    var c2 = name.charCodeAt(i + 1);
                    if (c2 >= 0xDC00 && c2 <= 0xDFFF) {
                        cp = 0x10000 + (c - 0xD800) * 0x400 + (c2 - 0xDC00);
                        i = i + 2;
                    }
                    else {
                        return { ok: false, reason: 'lone_surrogate', weight: 0 };
                    }
                }
                else {
                    return { ok: false, reason: 'lone_surrogate', weight: 0 };
                }
            }
            else if (c >= 0xDC00 && c <= 0xDFFF) {
                return { ok: false, reason: 'lone_surrogate', weight: 0 };
            }
            else {
                cp = c;
                i = i + 1;
            }
            if (isSpace(cp))
                return { ok: false, reason: 'space', weight: 0 };
            if (isControl(cp))
                return { ok: false, reason: 'control', weight: 0 };
            if (isInvisible(cp))
                return { ok: false, reason: 'invisible', weight: 0 };
            if (isPrivateUse(cp))
                return { ok: false, reason: 'private_use', weight: 0 };
            weight = weight + charWeight(cp);
        }
        if (weight > C.NAME_MAX_WEIGHT) {
            return { ok: false, reason: 'weight', weight: weight };
        }
        return { ok: true, reason: '', weight: weight };
    }
    // (9) 名前の同一性判定キー（NFKC 正規化 + 小文字。大文字小文字・全角半角を区別しない）
    function nameKey(name) {
        return String(name).normalize('NFKC').toLowerCase();
    }
    // (10) ホスト控室の状態文言を組み立てる（段階5-12d-3：ui.ts から移譲。純粋関数、DOM 非依存）
    // signalingLost===true かつ status が open / starting のときだけ、文言の末尾に追加文言を足す。
    var HOST_STATUS_SIGNALING_SUFFIX = '（通信サーバーに再接続中。新しい参加者は、再接続まで入れません）';
    function buildHostStatusText(state) {
        var statusText;
        if (state.status === 'opening') {
            statusText = '部屋を開設しています…';
        }
        else if (state.status === 'open') {
            if (state.guests.length === 0) {
                statusText = 'ゲストの参加を待っています';
            }
            else {
                statusText = 'ゲスト ' + state.guests.length + ' 人が参加中。オンライン対戦を開始できます';
            }
        }
        else if (state.status === 'starting') {
            statusText = 'まもなく試合を開始します…';
        }
        else if (state.status === 'playing') {
            statusText = '試合中です';
        }
        else if (state.status === 'failed') {
            statusText = '部屋を開設できませんでした';
        }
        else if (state.status === 'closed') {
            statusText = '閉じました';
        }
        else {
            statusText = '';
        }
        // 5-12d-3: シグナリング再接続中は open / starting の状態文言の末尾に追加文言を足す
        if (state.signalingLost && (state.status === 'open' || state.status === 'starting')) {
            statusText = statusText + HOST_STATUS_SIGNALING_SUFFIX;
        }
        return statusText;
    }
    // (14) ゲスト名の重複解決（段階6-1a）
    function resolveGuestName(name, used) {
        if (typeof name !== 'string' || !checkName(name).ok) {
            return { ok: false, reason: 'invalid' };
        }
        var usedList = [];
        if (Array.isArray(used)) {
            var u = 0;
            while (u < used.length) {
                var el = used[u];
                if (typeof el === 'string') {
                    usedList.push(el);
                }
                u = u + 1;
            }
        }
        var keySet = {};
        var us = 0;
        while (us < usedList.length) {
            keySet[nameKey(usedList[us])] = true;
            us = us + 1;
        }
        var key = nameKey(name);
        if (!keySet[key]) {
            return { ok: true, name: name, changed: false };
        }
        var guestRe = /^ゲスト[1-9]\d*$/;
        if (guestRe.test(key)) {
            var n = 1;
            while (keySet[nameKey('ゲスト' + n)]) {
                n = n + 1;
            }
            return { ok: true, name: 'ゲスト' + n, changed: true };
        }
        return { ok: false, reason: 'duplicate' };
    }
    // (15) 色の入れ替え（段階6-1a）
    function swapColor(colors, slot, wanted) {
        if (!Array.isArray(colors)) {
            return { ok: false };
        }
        if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 0 || slot >= colors.length) {
            return { ok: false };
        }
        if (typeof wanted !== 'number' || !Number.isInteger(wanted) || wanted < 0 || wanted >= C.ROOM_COLOR_COUNT) {
            return { ok: false };
        }
        var len = colors.length;
        var copy = [];
        var i = 0;
        while (i < len) {
            copy.push(colors[i]);
            i = i + 1;
        }
        if (wanted === colors[slot]) {
            return { ok: true, colors: copy, changed: false, swappedSlot: -1 };
        }
        var j = 0;
        var found = -1;
        while (j < len) {
            if (j !== slot && colors[j] === wanted) {
                found = j;
                break;
            }
            j = j + 1;
        }
        if (found >= 0) {
            var tmp = copy[slot];
            copy[slot] = copy[found];
            copy[found] = tmp;
            return { ok: true, colors: copy, changed: true, swappedSlot: found };
        }
        copy[slot] = wanted;
        return { ok: true, colors: copy, changed: true, swappedSlot: -1 };
    }
    // (16) ゲスト側の受け入れ可能人数（段階6-1a）
    function guestCapacity(n) {
        if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) {
            return 0;
        }
        var r = C.ROOM_MAX_PLAYERS - n;
        return r < 0 ? 0 : r;
    }
    // (17) 部屋が満席か（段階6-1a）
    function isRoomFull(participants, pending, capacity) {
        if (typeof participants !== 'number' || !Number.isInteger(participants) || participants < 0) {
            return true;
        }
        if (typeof pending !== 'number' || !Number.isInteger(pending) || pending < 0) {
            return true;
        }
        if (typeof capacity !== 'number' || !Number.isInteger(capacity) || capacity < 0) {
            return true;
        }
        return participants + pending >= capacity;
    }
    // (18) 試合ID生成（段階6-1a）
    var MATCH_ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
    function makeMatchId(rand) {
        var defaultRand = function () {
            if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
                var buf = new Uint32Array(1);
                crypto.getRandomValues(buf);
                return buf[0] / 4294967296;
            }
            return Math.random();
        };
        var r = rand !== undefined ? rand : defaultRand;
        var chars = MATCH_ID_CHARS;
        var clen = chars.length;
        var id = '';
        var i = 0;
        while (i < C.MATCH_ID_LEN) {
            var idx = Math.floor(r() * clen);
            if (isNaN(idx) || idx < 0) {
                idx = 0;
            }
            else if (idx >= clen) {
                idx = clen - 1;
            }
            id = id + chars.charAt(idx);
            i = i + 1;
        }
        return id;
    }
    // (19) 操作IDの妥当性（段階6-1a）
    function isValidControl(control, allowedIds) {
        if (typeof control !== 'string') {
            return false;
        }
        if (control === 'cpu') {
            return true;
        }
        if (Array.isArray(allowedIds)) {
            var k = 0;
            while (k < allowedIds.length) {
                if (allowedIds[k] === control) {
                    return true;
                }
                k = k + 1;
            }
        }
        return false;
    }
    // (20) 戦績記録の構築（段階6-1a）
    function buildMatchRecord(input) {
        if (input === null || typeof input !== 'object' || Array.isArray(input)) {
            return null;
        }
        var obj = input;
        var matchId = obj.matchId;
        if (typeof matchId !== 'string' || matchId.length < 1 || matchId.length > 64) {
            return null;
        }
        if (obj.aborted !== true && obj.aborted !== false) {
            return null;
        }
        var abortedFlag = obj.aborted;
        var winnerId = obj.winnerId;
        if (winnerId !== null && (typeof winnerId !== 'number' || !Number.isInteger(winnerId))) {
            return null;
        }
        var players = obj.players;
        if (!Array.isArray(players)) {
            return null;
        }
        var entries = [];
        var i = 0;
        while (i < players.length) {
            var p = players[i];
            if (p === null || typeof p !== 'object' || Array.isArray(p)) {
                return null;
            }
            var id = p.id;
            if (typeof id !== 'number' || !Number.isInteger(id)) {
                return null;
            }
            if (typeof p.name !== 'string') {
                return null;
            }
            if (p.isHuman !== true && p.isHuman !== false) {
                return null;
            }
            if (p.isGuestAccount !== true && p.isGuestAccount !== false) {
                return null;
            }
            if (p.kicked !== true && p.kicked !== false) {
                return null;
            }
            var counted = !abortedFlag && p.isHuman && !p.isGuestAccount && !p.kicked;
            entries.push({ id: id, name: p.name, counted: counted, won: counted && winnerId === id });
            i = i + 1;
        }
        var anyCounted = false;
        var e = 0;
        while (e < entries.length) {
            if (entries[e].counted) {
                anyCounted = true;
                break;
            }
            e = e + 1;
        }
        var recordable = !abortedFlag && anyCounted;
        return {
            matchId: matchId,
            aborted: abortedFlag,
            winnerId: abortedFlag ? null : winnerId,
            entries: entries,
            recordable: recordable
        };
    }
    return {
        generateRoomCode: generateRoomCode,
        isValidRoomCode: isValidRoomCode,
        normalizeRoomCode: normalizeRoomCode,
        isCompatibleVersion: isCompatibleVersion,
        toRelInput: toRelInput,
        createRttAverager: createRttAverager,
        pingBars: pingBars,
        matchPingBars: matchPingBars,
        matchPingBarsFor: matchPingBarsFor,
        checkName: checkName,
        nameKey: nameKey,
        describePing: describePing,
        buildHostStatusText: buildHostStatusText,
        resolveGuestName: resolveGuestName,
        swapColor: swapColor,
        guestCapacity: guestCapacity,
        isRoomFull: isRoomFull,
        makeMatchId: makeMatchId,
        isValidControl: isValidControl,
        buildMatchRecord: buildMatchRecord
    };
})();
//# sourceMappingURL=netutil.js.map