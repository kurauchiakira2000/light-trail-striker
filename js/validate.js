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
    function isInteger(n) {
        return typeof n === 'number' && Number.isInteger(n);
    }
    function isRelInput(n) {
        return n === -1 || n === 0 || n === 1;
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
        if (t === 'resync') {
            return { ok: true, reason: '' };
        }
        return { ok: false, reason: 'unknown_type' };
    }
    // ゲスト宛メッセージ（down）の検証
    function checkDown(msg, bytes) {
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
        if (t === 'init') {
            if (!Array.isArray(m.yourIds))
                return { ok: false, reason: 'bad_yourIds' };
            for (var i = 0; i < m.yourIds.length; i++) {
                if (!isInteger(m.yourIds[i]))
                    return { ok: false, reason: 'bad_yourIds' };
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
            if (!Array.isArray(m.events) || m.events.length > MAX_EVENTS)
                return { ok: false, reason: 'bad_events' };
            if (m.phase !== 'countdown' && m.phase !== 'playing' && m.phase !== 'ended')
                return { ok: false, reason: 'bad_phase' };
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
            return { ok: true, reason: '' };
        }
        if (t === 'readyCheck') {
            if (typeof m.matchId !== 'string')
                return { ok: false, reason: 'bad_matchId' };
            if (m.matchId.length > MAX_MATCH_ID_LEN)
                return { ok: false, reason: 'matchId_long' };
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