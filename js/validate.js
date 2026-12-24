"use strict";
/* ============================================================
 * validate.js - 通信メッセージ検証（段階4-7a）
 *  受信メッセージの型・サイズ・頻度を検証する。
 *  例外を出さない（unknown を typeof / Array.isArray で段階的に絞る）。
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.validate = (function () {
    'use strict';
    var C = LTS.config;
    var MAX_PLAYERS = 6;
    var MAX_EVENTS = 200;
    var MAX_LEN = 6;
    var RATE_WINDOW_MS = 1000;
    var MAX_MATCH_ID_LEN = 64;
    // players 要素検証の上限（makePlayers の正常出力を超えない範囲で余裕を持たせる）
    // pathAdd: アリーナ最大セル数 70×70=4900 を超えない。上限 10000（約2倍の余裕）
    // spinCellsAdd: スピン最大フレーム数を大幅に超える。上限 1000
    var MAX_PATH_ADD = 10000;
    var MAX_SPIN_ADD = 1000;
    // pathAdd / spinCellsAdd の型チェックは先頭・末尾のみ（O(要素数) 以内、深い走査はしない）
    var MAX_ARRAY_ELEMENT_CHECK = 4;
    // hello の version 形式チェック（1〜4桁.1〜4桁.1〜4桁）
    var VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
    // 部屋の操作ID形式チェック（段階6-1b）
    var ROOM_CONTROL_RE = /^[A-Za-z0-9_-]+$/;
    // 孤立サロゲート判定（high のみ・low のみ）
    function isLoneSurrogate(s) {
        var len = s.length;
        for (var i = 0; i < len; i++) {
            var c = s.charCodeAt(i);
            if (c >= 0xD800 && c <= 0xDBFF) {
                if (i + 1 >= len || s.charCodeAt(i + 1) < 0xDC00 || s.charCodeAt(i + 1) > 0xDFFF) {
                    return true;
                }
                i++;
            }
            else if (c >= 0xDC00 && c <= 0xDFFF) {
                return true;
            }
        }
        return false;
    }
    // 緩い表示名チェック（控室名用）。空白は許す。制御文字・孤立サロゲートは不可。
    function isSafeDisplayName(name) {
        if (typeof name !== 'string')
            return false;
        if (name.length === 0 || name.length > C.NAME_MAX_RAW_LEN)
            return false;
        if (isLoneSurrogate(name))
            return false;
        var len = name.length;
        for (var i = 0; i < len; i++) {
            var cp = name.charCodeAt(i);
            if ((cp >= 0x00 && cp <= 0x1F) || (cp >= 0x7F && cp <= 0x9F))
                return false;
        }
        return true;
    }
    function isInteger(n) {
        return typeof n === 'number' && Number.isInteger(n);
    }
    function isRelInput(n) {
        return n === -1 || n === 0 || n === 1;
    }
    // 有限数値チェック（NaN / Infinity を除く）
    function isFiniteNum(n) {
        return typeof n === 'number' && isFinite(n);
    }
    // 有限整数チェック（NaN / Infinity / 小数 を除く）
    function isFiniteInt(n) {
        return typeof n === 'number' && Number.isInteger(n);
    }
    // SnapPlayer 1要素の検証（client を参照するフィールドのみ最小限に）
    function checkSnapPlayer(p) {
        if (p === null || typeof p !== 'object' || Array.isArray(p))
            return false;
        var pp = p;
        // 整数フィールド（0以上、有限）
        if (!isFiniteInt(pp.id) || pp.id < 0)
            return false;
        if (!isFiniteInt(pp.pathFrom) || pp.pathFrom < 0)
            return false;
        if (!isFiniteInt(pp.spinCellsFrom) || pp.spinCellsFrom < -1)
            return false;
        // 有限数値フィールド（整数でなくてもよい）
        if (!isFiniteNum(pp.x))
            return false;
        if (!isFiniteNum(pp.y))
            return false;
        if (!isFiniteNum(pp.dir))
            return false;
        if (!isFiniteNum(pp.spinMoved))
            return false;
        if (!isFiniteNum(pp.spinDist))
            return false;
        if (!isFiniteNum(pp.fadeT))
            return false;
        // null 許容の数値
        if (pp.spinCX !== null && !isFiniteNum(pp.spinCX))
            return false;
        if (pp.spinCY !== null && !isFiniteNum(pp.spinCY))
            return false;
        if (pp.spinStartFrame !== null && !isFiniteInt(pp.spinStartFrame))
            return false;
        // 文字列フィールド（state は列挙値のみ、personality/kimagureSub は null 許容文字列）
        if (typeof pp.state !== 'string')
            return false;
        if (pp.state !== 'ride' && pp.state !== 'spin' && pp.state !== 'explode' && pp.state !== 'fade' && pp.state !== 'gone')
            return false;
        if (pp.personality !== null && typeof pp.personality !== 'string')
            return false;
        if (pp.kimagureSub !== null && typeof pp.kimagureSub !== 'string')
            return false;
        // オブジェクト or null（expl）
        if (pp.expl !== null && typeof pp.expl !== 'object')
            return false;
        // 配列フィールド（Array かつ長さ上限）
        if (!Array.isArray(pp.pathAdd) || pp.pathAdd.length > MAX_PATH_ADD)
            return false;
        if (!Array.isArray(pp.spinCellsAdd) || pp.spinCellsAdd.length > MAX_SPIN_ADD)
            return false;
        // 配列の中身の最小チェック（先頭・末尾のみ、O(要素数) 以内、深い走査はしない）
        // pathAdd: client が copyPoint で .x/.y 参照 → 要素が object であること
        var pathAdd = pp.pathAdd;
        var pathLen = pathAdd.length;
        var pathHead = Math.min(pathLen, MAX_ARRAY_ELEMENT_CHECK);
        for (var j = 0; j < pathHead; j++) {
            if (pathAdd[j] === null || typeof pathAdd[j] !== 'object' || Array.isArray(pathAdd[j]))
                return false;
        }
        var pathStart = Math.max(pathLen - MAX_ARRAY_ELEMENT_CHECK, pathHead);
        for (var j = pathStart; j < pathLen; j++) {
            if (pathAdd[j] === null || typeof pathAdd[j] !== 'object' || Array.isArray(pathAdd[j]))
                return false;
        }
        // spinCellsAdd: client が number として push → 要素が number であること
        var spinAdd = pp.spinCellsAdd;
        var spinLen = spinAdd.length;
        var spinHead = Math.min(spinLen, MAX_ARRAY_ELEMENT_CHECK);
        for (var j = 0; j < spinHead; j++) {
            if (typeof spinAdd[j] !== 'number' || !isFinite(spinAdd[j]))
                return false;
        }
        var spinStart = Math.max(spinLen - MAX_ARRAY_ELEMENT_CHECK, spinHead);
        for (var j = spinStart; j < spinLen; j++) {
            if (typeof spinAdd[j] !== 'number' || !isFinite(spinAdd[j]))
                return false;
        }
        return true;
    }
    function checkLens(lens) {
        if (!Array.isArray(lens))
            return false;
        if (lens.length > MAX_LEN)
            return false;
        for (var i = 0; i < lens.length; i++) {
            var l = lens[i];
            if (l === null || typeof l !== 'object')
                return false;
            if (!isInteger(l.pathLen) || l.pathLen < 0)
                return false;
            if (!isInteger(l.spinLen) || l.spinLen < 0)
                return false;
        }
        return true;
    }
    // ホスト宛メッセージ（up）の検証
    function checkUp(msg, bytes) {
        if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) {
            return { ok: false, reason: 'not_object' };
        }
        var m = msg;
        if (typeof m.type !== 'string') {
            return { ok: false, reason: 'bad_type' };
        }
        if (typeof bytes !== 'number' || !Number.isInteger(bytes) || bytes < 0 || bytes > C.MAX_MSG_BYTES_UP) {
            return { ok: false, reason: 'too_large' };
        }
        var t = m.type;
        if (t === 'syncOk') {
            if (!isInteger(m.cycle))
                return { ok: false, reason: 'bad_cycle' };
            if (!isRelInput(m.input))
                return { ok: false, reason: 'bad_input' };
            if (m.lens !== undefined && !checkLens(m.lens))
                return { ok: false, reason: 'bad_lens' };
            return { ok: true, reason: '' };
        }
        if (t === 'keepAliveAck') {
            if (!isInteger(m.seq))
                return { ok: false, reason: 'bad_seq' };
            return { ok: true, reason: '' };
        }
        if (t === 'ready') {
            if (typeof m.matchId !== 'string')
                return { ok: false, reason: 'bad_matchId' };
            if (m.matchId.length > MAX_MATCH_ID_LEN)
                return { ok: false, reason: 'matchId_long' };
            return { ok: true, reason: '' };
        }
        if (t === 'hello') {
            if (typeof m.version !== 'string' || !VERSION_RE.test(m.version)) {
                return { ok: false, reason: 'bad_version' };
            }
            // netutil / checkName が無い場合はフォールバックせず拒否する（段階5-3）。
            if (!LTS.netutil || !LTS.netutil.checkName) {
                return { ok: false, reason: 'bad_name' };
            }
            var nc = LTS.netutil.checkName(m.name);
            if (!nc.ok)
                return { ok: false, reason: 'bad_name' };
            return { ok: true, reason: '' };
        }
        if (t === 'resync') {
            return { ok: true, reason: '' };
        }
        if (t === 'inRoom') {
            return { ok: true, reason: '' };
        }
        if (t === 'roomSet') {
            if (m.control === undefined && m.colorIdx === undefined) {
                return { ok: false, reason: 'bad_roomSet' };
            }
            if (m.control !== undefined) {
                var ctrl = m.control;
                if (typeof ctrl !== 'string' || ctrl.length < 1 || ctrl.length > 16 || !ROOM_CONTROL_RE.test(ctrl)) {
                    return { ok: false, reason: 'bad_control' };
                }
            }
            if (m.colorIdx !== undefined) {
                var cidx = m.colorIdx;
                if (!isInteger(cidx) || cidx < 0 || cidx >= C.ROOM_COLOR_COUNT) {
                    return { ok: false, reason: 'bad_colorIdx' };
                }
            }
            return { ok: true, reason: '' };
        }
        return { ok: false, reason: 'unknown_type' };
    }
    // ゲスト宛メッセージ（down）の検証
    function checkDown(msg, bytes, opts) {
        if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) {
            return { ok: false, reason: 'not_object' };
        }
        var m = msg;
        if (typeof m.type !== 'string') {
            return { ok: false, reason: 'bad_type' };
        }
        if (typeof bytes !== 'number' || !Number.isInteger(bytes) || bytes < 0 || bytes > C.MAX_MSG_BYTES_DOWN) {
            return { ok: false, reason: 'too_large' };
        }
        var t = m.type;
        if (t === 'welcome') {
            if (m.name !== undefined && !isSafeDisplayName(m.name))
                return { ok: false, reason: 'bad_name' };
            if (m.pending !== undefined && typeof m.pending !== 'boolean')
                return { ok: false, reason: 'bad_pending' };
            return { ok: true, reason: '' };
        }
        if (t === 'reject') {
            var r = m.reason;
            if (r === 'version' || r === 'full' || r === 'started' || r === 'duplicate') {
                return { ok: true, reason: '' };
            }
            return { ok: false, reason: 'bad_reject' };
        }
        if (t === 'init') {
            if (typeof m.version !== 'string' || !VERSION_RE.test(m.version))
                return { ok: false, reason: 'bad_version' };
            if (typeof m.showPersonality !== 'boolean')
                return { ok: false, reason: 'bad_showPersonality' };
            if (!Array.isArray(m.yourIds))
                return { ok: false, reason: 'bad_yourIds' };
            for (var i = 0; i < m.yourIds.length; i++) {
                var yid = m.yourIds[i];
                if (!isInteger(yid) || yid < 0 || yid > 5) {
                    return { ok: false, reason: 'bad_yourIds' };
                }
            }
            if (!Array.isArray(m.players) || m.players.length > MAX_PLAYERS) {
                return { ok: false, reason: 'bad_players' };
            }
            var players = m.players;
            var strict = !!(opts && opts.strictNames);
            for (var i = 0; i < players.length; i++) {
                var p = players[i];
                if (p === null || typeof p !== 'object' || Array.isArray(p))
                    return { ok: false, reason: 'bad_player' };
                var pp = p;
                var id = pp.id;
                if (!isInteger(id) || id < 0 || id > 5)
                    return { ok: false, reason: 'bad_player' };
                var ci = pp.colorIdx;
                if (!isInteger(ci) || ci < 0 || ci > 5)
                    return { ok: false, reason: 'bad_player' };
                if (typeof pp.color !== 'string' || !/^#[0-9A-Fa-f]{6}$/.test(pp.color))
                    return { ok: false, reason: 'bad_player' };
                if (typeof pp.isHuman !== 'boolean')
                    return { ok: false, reason: 'bad_player' };
                var nm = pp.name;
                var nameOk;
                if (strict) {
                    // netutil / checkName が無い場合はフォールバックせず nameOk=false にする（段階5-3）。
                    if (!LTS.netutil || !LTS.netutil.checkName) {
                        nameOk = false;
                    }
                    else {
                        nameOk = LTS.netutil.checkName(nm).ok;
                    }
                }
                else {
                    nameOk = isSafeDisplayName(nm);
                }
                if (!nameOk)
                    return { ok: false, reason: 'bad_player' };
            }
            return { ok: true, reason: '' };
        }
        if (t === 'sync') {
            if (!isInteger(m.cycle))
                return { ok: false, reason: 'bad_cycle' };
            if (!isInteger(m.frame))
                return { ok: false, reason: 'bad_frame' };
            if (!isInteger(m.playFrame))
                return { ok: false, reason: 'bad_playFrame' };
            if (!isInteger(m.countFrame))
                return { ok: false, reason: 'bad_countFrame' };
            if (typeof m.ended !== 'boolean')
                return { ok: false, reason: 'bad_ended' };
            if (!Array.isArray(m.players) || m.players.length > MAX_PLAYERS)
                return { ok: false, reason: 'bad_players' };
            var players = m.players;
            for (var i = 0; i < players.length; i++) {
                if (!checkSnapPlayer(players[i]))
                    return { ok: false, reason: 'bad_player' };
            }
            if (!Array.isArray(m.events) || m.events.length > MAX_EVENTS)
                return { ok: false, reason: 'bad_events' };
            if (m.phase !== 'countdown' && m.phase !== 'playing' && m.phase !== 'ended')
                return { ok: false, reason: 'bad_phase' };
            if (m.aborted !== undefined && typeof m.aborted !== 'boolean')
                return { ok: false, reason: 'bad_aborted' };
            if (m.pings !== undefined) {
                if (!Array.isArray(m.pings) || m.pings.length > 6)
                    return { ok: false, reason: 'bad_pings' };
                var pings = m.pings;
                for (var i = 0; i < pings.length; i++) {
                    if (!isInteger(pings[i]))
                        return { ok: false, reason: 'bad_pings' };
                }
            }
            return { ok: true, reason: '' };
        }
        if (t === 'hold') {
            if (!isInteger(m.cycle))
                return { ok: false, reason: 'bad_cycle' };
            return { ok: true, reason: '' };
        }
        if (t === 'keepAlive') {
            if (!isInteger(m.seq))
                return { ok: false, reason: 'bad_seq' };
            // 段階5-12e-1a: rtt があるときは、有限の数で 0 以上の整数でなければ拒否する
            if (m.rtt !== undefined) {
                if (!isFiniteInt(m.rtt) || m.rtt < 0) {
                    return { ok: false, reason: 'bad_rtt' };
                }
            }
            // 段階6-1b: pings があるときは、配列で長さ 6 以下、各要素が整数かつ -2 以上でなければ拒否する
            if (m.pings !== undefined) {
                if (!Array.isArray(m.pings) || m.pings.length > 6) {
                    return { ok: false, reason: 'bad_pings' };
                }
                var pings = m.pings;
                for (var i = 0; i < pings.length; i++) {
                    if (!isInteger(pings[i]) || pings[i] < -2) {
                        return { ok: false, reason: 'bad_pings' };
                    }
                }
            }
            return { ok: true, reason: '' };
        }
        if (t === 'readyCheck') {
            if (typeof m.matchId !== 'string')
                return { ok: false, reason: 'bad_matchId' };
            if (m.matchId.length > MAX_MATCH_ID_LEN)
                return { ok: false, reason: 'matchId_long' };
            return { ok: true, reason: '' };
        }
        if (t === 'startNotice') {
            if (!isInteger(m.sec) || m.sec < 1 || m.sec > 60)
                return { ok: false, reason: 'bad_sec' };
            return { ok: true, reason: '' };
        }
        if (t === 'roster') {
            if (!Array.isArray(m.names))
                return { ok: false, reason: 'bad_roster' };
            if (m.names.length < 1 || m.names.length > MAX_PLAYERS)
                return { ok: false, reason: 'bad_roster' };
            var names = m.names;
            for (var i = 0; i < names.length; i++) {
                if (!isSafeDisplayName(names[i]))
                    return { ok: false, reason: 'bad_roster' };
            }
            return { ok: true, reason: '' };
        }
        if (t === 'room') {
            if (typeof m.confirmed !== 'boolean')
                return { ok: false, reason: 'bad_room' };
            if (!isInteger(m.you) || m.you < -1 || m.you > 5)
                return { ok: false, reason: 'bad_room' };
            if (!Array.isArray(m.slots) || m.slots.length < 1 || m.slots.length > MAX_PLAYERS)
                return { ok: false, reason: 'bad_room' };
            if (m.you >= m.slots.length)
                return { ok: false, reason: 'bad_room' };
            var slots = m.slots;
            for (var j = 0; j < slots.length; j++) {
                var s = slots[j];
                if (s === null || typeof s !== 'object' || Array.isArray(s))
                    return { ok: false, reason: 'bad_room' };
                var ss = s;
                if (!isSafeDisplayName(ss.name))
                    return { ok: false, reason: 'bad_room' };
                if (ss.kind !== 'host' && ss.kind !== 'guest' && ss.kind !== 'cpu')
                    return { ok: false, reason: 'bad_room' };
                var ctrl = ss.control;
                if (typeof ctrl !== 'string' || ctrl.length < 1 || ctrl.length > 16 || !ROOM_CONTROL_RE.test(ctrl))
                    return { ok: false, reason: 'bad_room' };
                var cidx = ss.colorIdx;
                if (!isInteger(cidx) || cidx < 0 || cidx >= C.ROOM_COLOR_COUNT)
                    return { ok: false, reason: 'bad_room' };
                if (typeof ss.ready !== 'boolean')
                    return { ok: false, reason: 'bad_room' };
                var sroute = ss.route;
                if (sroute !== undefined && sroute !== 'direct' && sroute !== 'relay')
                    return { ok: false, reason: 'bad_room' };
            }
            if (!Array.isArray(m.pending) || m.pending.length > MAX_PLAYERS)
                return { ok: false, reason: 'bad_room' };
            var pend = m.pending;
            for (var j = 0; j < pend.length; j++) {
                var pe = pend[j];
                if (pe === null || typeof pe !== 'object' || Array.isArray(pe))
                    return { ok: false, reason: 'bad_room' };
                if (!isSafeDisplayName(pe.name))
                    return { ok: false, reason: 'bad_room' };
            }
            if (m.swapped !== undefined && typeof m.swapped !== 'boolean')
                return { ok: false, reason: 'bad_room' };
            return { ok: true, reason: '' };
        }
        if (t === 'roomKick') { // 余分なフィールドは無視する
            return { ok: true, reason: '' };
        }
        return { ok: false, reason: 'unknown_type' };
    }
    function createRateLimiter(now) {
        var records = {};
        return {
            allow: function (peerId) {
                var t = now();
                var key = String(peerId);
                var arr = records[key];
                if (!arr) {
                    arr = [];
                    records[key] = arr;
                }
                var cutoff = t - RATE_WINDOW_MS;
                var kept = 0;
                for (var i = 0; i < arr.length; i++) {
                    if (arr[i] > cutoff) {
                        arr[kept] = arr[i];
                        kept++;
                    }
                }
                arr.length = kept;
                if (kept >= C.INPUT_RATE_MAX_PER_SEC) {
                    return false;
                }
                arr.push(t);
                return true;
            }
        };
    }
    return {
        createRateLimiter: createRateLimiter,
        checkUp: checkUp,
        checkDown: checkDown
    };
})();
//# sourceMappingURL=validate.js.map