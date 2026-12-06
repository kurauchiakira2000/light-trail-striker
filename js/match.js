"use strict";
/* ============================================================
 * match.ts - 試合ハンドル（段階5-9a）
 * LTS.GameSession / LTS.NetGuestSession を LTS.MatchHandle に包む。
 * main.ts・ui.ts は変更しない。
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.match = (function () {
    'use strict';
    // session.state に基づく hasEnded/result/resultShown/markResultShown を作成する。
    // createLocal と createHost でまったく同じ挙動にする（M-1 / M-6 が保証）。
    function makeStateBound(session) {
        return {
            hasEnded: function () { return session.state.ended; },
            result: function () {
                return {
                    aborted: !!session.state.aborted,
                    winnerName: session.state.winner ? session.state.winner.name : null
                };
            },
            resultShown: function () { return session.state.resultShown; },
            markResultShown: function () { session.state.resultShown = true; }
        };
    }
    // ローカル試合用ハンドルを作成する。
    // session は LTS.session.create() で作った GameSession。
    function createLocal(session) {
        var s = makeStateBound(session);
        return {
            kind: 'local',
            canPause: true,
            canRetry: true,
            recordsStats: true,
            session: session,
            phase: function () { return 'playing'; },
            tick: function () { session.tick(); },
            view: function () { return session.view; },
            linkState: function () { return session.client.linkState; },
            pings: function () { return []; },
            hasEnded: s.hasEnded,
            result: s.result,
            resultShown: s.resultShown,
            markResultShown: s.markResultShown,
            destroy: function () { }
        };
    }
    // ゲスト試合用ハンドルを作成する。
    // guest は LTS.netsession.createGuest() で作った NetGuestSession。
    // opts.readInput があると、playing 中に毎フレーム入力を注入する。
    function createGuest(guest, opts) {
        var resultShown = false;
        var readInput = opts && opts.readInput;
        // ownsGuest: 未指定または true なら MatchHandle.destroy() で guest.destroy() を呼ぶ。
        // false なら destroy() は何もしない（guest の破棄は呼び出し側が行う）。
        var ownsGuest = !(opts && opts.ownsGuest === false);
        return {
            kind: 'guest',
            canPause: false,
            canRetry: false,
            recordsStats: false,
            session: null,
            phase: function () { return guest.status(); },
            tick: function () {
                if (readInput && guest.status() === 'playing') {
                    guest.setInput(readInput());
                }
                guest.tick();
            },
            view: function () { return guest.view(); },
            linkState: function () {
                var c = guest.client();
                if (c === null)
                    return 'ok';
                return c.linkState;
            },
            pings: function () {
                var c = guest.client();
                if (c === null)
                    return [];
                // client.pings のコピーを返す（毎回新しい配列。呼び出し側の変更は内部に影響しない）。
                return c.pings.slice();
            },
            hasEnded: function () {
                var c = guest.client();
                if (c === null)
                    return false;
                var v = guest.view(); // client !== null なので view は非 null
                // kicked は終端状態。キックされたゲストはホストの試合の継続に関わらず、ここで終了扱いにして控室へ戻れるようにする
                return (v !== null && v.ended) || c.aborted || c.linkState === 'hostDead' || c.linkState === 'kicked';
            },
            result: function () {
                var c = guest.client();
                var aborted = c !== null && (c.aborted || c.linkState === 'hostDead' || c.linkState === 'kicked'); // kicked も終了扱い（hasEnded と同じ）
                var winnerName = null;
                if (!aborted && c !== null && c.winnerId !== null) {
                    var v = guest.view(); // client !== null なので view は非 null
                    if (v !== null && v.players[c.winnerId]) {
                        winnerName = v.players[c.winnerId].name;
                    }
                }
                return { aborted: aborted, winnerName: winnerName };
            },
            resultShown: function () { return resultShown; },
            markResultShown: function () { resultShown = true; },
            destroy: function () { if (ownsGuest) {
                guest.destroy();
            } }
        };
    }
    // ホスト試合用ハンドルを作成する。
    // session は LTS.netsession.createHost() で作った NetHostSession。
    // ホスト端末は全ゲストの試合を握っているため一時停止不可、再戦は netsession の作り直しが必要で不可、
    // ネット対戦の戦績の扱いは後の段階で決定するため recordsStats は false。
    function createHost(session) {
        var s = makeStateBound(session);
        return {
            kind: 'host',
            canPause: false,
            canRetry: false,
            recordsStats: false,
            session: session,
            phase: function () { return 'playing'; },
            tick: function () { session.tick(); },
            view: function () { return session.view; },
            linkState: function () { return session.client.linkState; },
            pings: function () { return []; },
            hasEnded: s.hasEnded,
            result: s.result,
            resultShown: s.resultShown,
            markResultShown: s.markResultShown,
            destroy: function () { session.destroy(); }
        };
    }
    return {
        createLocal: createLocal,
        createGuest: createGuest,
        createHost: createHost
    };
})();
//# sourceMappingURL=match.js.map