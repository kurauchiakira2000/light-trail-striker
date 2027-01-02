"use strict";
/* ============================================================
 * users.ts - ユーザー管理の状態管理（段階7-B3a）
 * LTS.users を公開する。ユーザー管理画面で使う状態と操作をまとめる。
 * 現時点ではどこからも呼ばない（未使用・挙動不変）。画面は作らない。
 * 依存: LTS.config, LTS.netutil, LTS.api。DOM、localStorage、console は使わない。
 * パスワードを状態に保存しない。
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.users = (function () {
    'use strict';
    var LTS = window.LTS;
    var config = LTS.config;
    var netutil = LTS.netutil;
    var RE_RESERVED_NAME = /^ゲスト[0-9]+$|^cpu-[1-6]$/;
    var RE_NEW_PASSWORD = /^[\x21-\x7E]{4,64}$/;
    function isReservedNameKey(nameKey) {
        return RE_RESERVED_NAME.test(nameKey);
    }
    function isZeroOrMoreInt(v) {
        return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= 0;
    }
    // サーバの error から users 側のコードへ変換。
    // name_taken, not_found, auth_failed, bad_name, bad_password はそのまま、それ以外は server。
    function serverErrorCode(error) {
        if (error === 'name_taken' || error === 'not_found' || error === 'auth_failed' ||
            error === 'bad_name' || error === 'bad_password') {
            return error;
        }
        return 'server';
    }
    function removeNameByNameKey(list, name) {
        var nk = netutil.nameKey(name);
        for (var i = list.length - 1; i >= 0; i = i - 1) {
            if (netutil.nameKey(list[i]) === nk) {
                list.splice(i, 1);
            }
        }
    }
    // requestId 生成: ^[A-Za-z0-9_-]{1,64}$
    function makeRequestId(random) {
        var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
        var n = 16 + Math.floor(random() * 16); // 16〜31文字
        var s = '';
        for (var i = 0; i < n; i = i + 1) {
            s = s + chars.charAt(Math.floor(random() * chars.length));
        }
        return s;
    }
    // ---------------- LTS.users.detectMaxJoined ----------------
    // userAgent がスマホ系に一致せず finePointer が true なら ROOM_MAX_PLAYERS、それ以外は 1。
    // env 省略時は navigator.userAgent と window.matchMedia('(pointer: fine)')。取得できない場合は 1。
    function detectMaxJoined(env) {
        var ua = null;
        var fine = false;
        if (env !== undefined) {
            ua = env.userAgent;
            fine = !!env.finePointer;
        }
        else {
            var nav = typeof navigator !== 'undefined' ? navigator : undefined;
            ua = nav && typeof nav.userAgent === 'string' ? nav.userAgent : null;
            var mm = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(pointer: fine)') : undefined;
            fine = mm ? !!mm.matches : false;
        }
        if (typeof ua !== 'string' || ua.match(/Android|iPhone|iPad|iPod|Mobile/i)) {
            return 1;
        }
        if (fine === true && config && typeof config.ROOM_MAX_PLAYERS === 'number') {
            return config.ROOM_MAX_PLAYERS;
        }
        return 1;
    }
    // ---------------- LTS.users.minCount ----------------
    // 参加人数の下限：2 と joinedCount の大きい方。ROOM_MAX_PLAYERS を超えない。
    function minCount(joinedCount) {
        var c = Math.max(2, joinedCount);
        if (c > config.ROOM_MAX_PLAYERS)
            c = config.ROOM_MAX_PLAYERS;
        return c;
    }
    // ---------------- LTS.users.assignSlots ----------------
    // joinedNames（参加順）から長さ count の {name, joined} 配列を作る。
    // count は minCount(joinedNames.length) 以上 ROOM_MAX_PLAYERS 以下に丸める。
    // 先頭から joinedNames を入れて joined:true、残りは CPU-1, CPU-2… で joined:false。
    // 入力の joinedNames は書き換えない。
    function assignSlots(joinedNames, count) {
        var c = count;
        var min = minCount(joinedNames.length);
        if (c < min)
            c = min;
        if (c > config.ROOM_MAX_PLAYERS)
            c = config.ROOM_MAX_PLAYERS;
        var out = [];
        var i = 0;
        while (i < c) {
            if (i < joinedNames.length) {
                out.push({ name: joinedNames[i], joined: true });
            }
            else {
                out.push({ name: 'CPU-' + (i - joinedNames.length + 1), joined: false });
            }
            i = i + 1;
        }
        return out;
    }
    // ---------------- LTS.users.resolveControls ----------------
    // preferred: 参加順の記憶する操作タイプ(なければ null)。同じ長さの配列を返し、入力は書き換えない。
    // 'cpu' はそのまま(何人でも可)。1巡目で config.CONTROLS の id であり、前の人が使っていないものをそのまま採用し、
    // 2巡目で残り(null / 重複 / 不明な id) に順に割り当てる。isTouch で添字 0 かつ touch が未使用なら touch、
    // それ以外は CONTROLS の順で最初の未使用。
    // 2巡に分けるのは、新しい人が後ろの人の記憶している操作を奪わないため。
    function resolveControls(preferred, isTouch) {
        var n = preferred.length;
        var out = [];
        var assigned = [];
        var i = 0;
        while (i < n) {
            out.push('');
            assigned.push(false);
            i = i + 1;
        }
        var used = {};
        // 1巡目: 記憶のある操作をそのまま採用('cpu' は何人でも可)
        i = 0;
        while (i < n) {
            var p = preferred[i];
            var cid = null;
            var k = 0;
            while (k < config.CONTROLS.length) {
                if (config.CONTROLS[k].id === p) {
                    cid = p;
                    break;
                }
                k = k + 1;
            }
            if (p === 'cpu') {
                out[i] = 'cpu';
                assigned[i] = true;
                used['cpu'] = true;
            }
            else if (cid && !used[cid]) {
                out[i] = cid;
                assigned[i] = true;
                used[cid] = true;
            }
            i = i + 1;
        }
        // 2巡目: 残りに順に割り当てる
        i = 0;
        while (i < n) {
            if (assigned[i]) {
                i = i + 1;
                continue;
            }
            if (isTouch && i === 0 && !used['touch']) {
                out[i] = 'touch';
                used['touch'] = true;
            }
            else {
                var k2 = 0;
                while (k2 < config.CONTROLS.length) {
                    var cid2 = config.CONTROLS[k2].id;
                    if (!used[cid2]) {
                        out[i] = cid2;
                        used[cid2] = true;
                        break;
                    }
                    k2 = k2 + 1;
                }
            }
            assigned[i] = true;
            i = i + 1;
        }
        return out;
    }
    // ---------------- LTS.users.errorText ----------------
    function errorText(code) {
        switch (code) {
            case 'busy': return '通信中です。しばらく待ってからもう一度お試しください。';
            case 'not_ready': return 'まだ準備ができていません。一覧の読み込みを待ってからお試しください。';
            case 'offline': return 'オフラインです。サーバーとの通信ができません。';
            case 'destroyed': return 'この画面は閉じられました。';
            case 'full': return '定員に達しているため参加できません。';
            case 'already_joined': return 'この名前はすでに参加しています。';
            case 'joined': return '参加中のため削除できません。先に参加を取り消してください。';
            case 'not_joined': return 'この名前は参加していません。';
            case 'bad_name': return '使用できない名前です。';
            case 'bad_password': return 'パスワードは半角英数記号の4〜64文字にしてください。';
            case 'mismatch': return 'パスワードが一致しません。';
            case 'name_taken': return 'この名前はすでに登録されています。';
            case 'not_found': return '登録されていない名前です。';
            case 'auth_failed': return 'パスワードが間違っています。';
            case 'unavailable': return 'サーバーが一時的に利用できません。';
            case 'cancelled': return '通信が取り消されました。';
            case 'server': return 'サーバーエラーが発生しました。';
            default: return '不明なエラーです。';
        }
    }
    // ゲスト参加に使う名前。joinedNames がちょうど1人のときだけその名前、それ以外は null。
    // 純関数（入力は書き換えない）。
    function guestJoinName(joinedNames) {
        return joinedNames.length === 1 ? joinedNames[0] : null;
    }
    // ---------------- LTS.users.hostSlots（段階7-B8b） ----------------
    // ホストのローカルプレイヤー行を作る純関数（入力の players は書き換えない）。
    // 行数 L は joinedCount を 1 以上 ROOM_MAX_PLAYERS - 1 以下に丸め、players.length 以下にした値。
    // players の先頭 L 件を使う。
    // control は resolveControls(先頭 L 件の control, isTouch) の結果。
    // colorIdx は 0 以上 ROOM_COLOR_COUNT 未満の整数で前の行が使っていなければそのまま。
    // それ以外は、ほかの行が指定している色を奪わないように、未使用の最小の色にする。
    function hostSlots(players, joinedCount, isTouch) {
        var maxLen = config.ROOM_MAX_PLAYERS - 1;
        var l = joinedCount;
        if (typeof l !== 'number' || !isFinite(l))
            l = 1;
        l = Math.floor(l);
        if (l < 1)
            l = 1;
        if (l > maxLen)
            l = maxLen;
        if (l > players.length)
            l = players.length;
        // 先頭 L 件の control を resolveControls に渡す（文字列でない値は null として扱う）
        var preferred = [];
        var i = 0;
        while (i < l) {
            var p = players[i];
            var ctrl = p ? p.control : null;
            preferred.push(typeof ctrl === 'string' ? ctrl : null);
            i = i + 1;
        }
        var controls = resolveControls(preferred, isTouch);
        // 1巡目: 有効な色で前の行が使っていないものをそのまま採用する。
        // あわせて「ほかの行が指定している色」を reserved に入れて、2巡目で奪わないようにする。
        var reserved = {};
        var colors = [];
        i = 0;
        while (i < l) {
            var row = players[i];
            var ci = row ? row.colorIdx : undefined;
            if (typeof ci === 'number' && isFinite(ci) && Math.floor(ci) === ci && ci >= 0 && ci < config.ROOM_COLOR_COUNT) {
                reserved[ci] = true;
                colors.push(ci);
            }
            else {
                colors.push(-1); // 未採用（2巡目で割り当てる）
            }
            i = i + 1;
        }
        var used = {};
        i = 0;
        while (i < l) {
            var want = colors[i];
            if (want >= 0 && !used[want]) {
                used[want] = true;
            }
            else {
                colors[i] = -1; // 重複は 2巡目で割り当てる
            }
            i = i + 1;
        }
        // 2巡目: 残りに reserved（ほかの行が指定している色）と used を避けた最小の色を割り当てる。
        i = 0;
        while (i < l) {
            if (colors[i] < 0) {
                var k = 0;
                while (k < config.ROOM_COLOR_COUNT && (used[k] || reserved[k])) {
                    k = k + 1;
                }
                if (k >= config.ROOM_COLOR_COUNT) {
                    // 全色が埋まった場合（通常は起こらない）は未使用の最小の色、それも無ければ 0
                    k = 0;
                    while (k < config.ROOM_COLOR_COUNT && used[k]) {
                        k = k + 1;
                    }
                    if (k >= config.ROOM_COLOR_COUNT)
                        k = 0;
                }
                colors[i] = k;
                used[k] = true;
                reserved[k] = true;
            }
            i = i + 1;
        }
        var out = [];
        i = 0;
        while (i < l) {
            var pr = players[i];
            out.push({
                name: pr && typeof pr.name === 'string' ? pr.name : '',
                control: controls[i],
                colorIdx: colors[i]
            });
            i = i + 1;
        }
        return out;
    }
    // ---------------- LTS.users.hostDisplay（段階7-B8b） ----------------
    // ホストの操作タイプ配列から試合表示用の { playerIds, humanControls } を作る純関数。
    // 添字 i の control が 'cpu' 以外なら i を playerIds に入れ、humanControls[i] に control を入れる。
    // 全員が 'cpu' の場合は観戦表示として playerIds=[0]、humanControls={}。入力は書き換えない。
    function hostDisplay(controls) {
        var playerIds = [];
        var humanControls = {};
        var i = 0;
        while (i < controls.length) {
            var c = controls[i];
            if (typeof c === 'string' && c !== 'cpu') {
                playerIds.push(i);
                humanControls[i] = c;
            }
            i = i + 1;
        }
        if (playerIds.length === 0) {
            return { playerIds: [0], humanControls: {} };
        }
        return { playerIds: playerIds, humanControls: humanControls };
    }
    // ---------------- LTS.users.localRecordInput（段階7-B6a） ----------------
    // ローカル試合の GameState から戦績記録の入力(MatchRecordInput)を作る。
    // 各項目の作り方は netlobby.ts の buildLastMatchRecord と同じ。
    // state.ended が true でなければ null。入力の state は書き換えない。
    function localRecordInput(matchId, state) {
        if (!state || state.ended !== true)
            return null;
        var players = state.players;
        var inputs = [];
        var i = 0;
        while (i < players.length) {
            var p = players[i];
            inputs.push({
                id: p.id,
                name: p.name,
                isHuman: p.isHuman === true,
                isGuestAccount: /^ゲスト[0-9]+$/.test(p.name),
                kicked: p.kicked === true
            });
            i = i + 1;
        }
        return {
            matchId: matchId,
            aborted: state.aborted === true,
            winnerId: state.winner ? state.winner.id : null,
            players: inputs
        };
    }
    // ---------------- LTS.users.resultParams（段階7-B6a） ----------------
    // MatchRecord から addResult の { matchId, players: [{ name, win }] } を作る。
    // players は counted が true の人だけ(win は won)。
    // record が null、recordable が false、matchId が空、対象が0人の場合は null。
    // 入力の record は書き換えない。
    function resultParams(record) {
        if (!record)
            return null;
        if (record.recordable !== true)
            return null;
        if (typeof record.matchId !== 'string' || record.matchId.length === 0)
            return null;
        var players = [];
        var i = 0;
        while (i < record.entries.length) {
            var e = record.entries[i];
            if (e.counted === true) {
                players.push({ name: e.name, win: e.won === true });
            }
            i = i + 1;
        }
        if (players.length === 0)
            return null;
        return { matchId: record.matchId, players: players };
    }
    // ---------------- LTS.users.statsNames（段階7-B6b） ----------------
    // 戦績取得の対象にする名前の配列（最大6件）。「ゲストN」「CPU-N」は除く（nameKey で判定）。
    // 純関数（入力の joinedNames は書き換えない）。
    var STATS_MAX_NAMES = 6; // stats で一度に問い合わせる名前の上限（GAS 側の上限と同じ）
    function statsNames(joinedNames) {
        var out = [];
        var i = 0;
        while (i < joinedNames.length && out.length < STATS_MAX_NAMES) {
            var nm = joinedNames[i];
            if (typeof nm === 'string' && !RE_RESERVED_NAME.test(netutil.nameKey(nm))) {
                out.push(nm);
            }
            i = i + 1;
        }
        return out;
    }
    // ---------------- LTS.users.statsText（段階7-B6b） ----------------
    // 控室のプレイヤー行に出す戦績の文言。
    // joined が false、または名前が「ゲストN」なら空文字。
    // stats に netutil.nameKey が一致する要素があれば「{games}戦{wins}勝」、なければ「—」。
    // games と wins が 0 以上の整数でない要素は無視する。入力の stats は書き換えない。
    var RE_GUEST_NAME = /^ゲスト[0-9]+$/;
    function statsText(name, joined, stats) {
        if (joined !== true)
            return '';
        if (typeof name !== 'string')
            return '';
        var nk = netutil.nameKey(name);
        if (RE_GUEST_NAME.test(nk))
            return '';
        if (!Array.isArray(stats))
            return '—';
        var i = 0;
        while (i < stats.length) {
            var e = stats[i];
            if (e && typeof e.name === 'string' && netutil.nameKey(e.name) === nk &&
                isZeroOrMoreInt(e.games) && isZeroOrMoreInt(e.wins)) {
                return e.games + '戦' + e.wins + '勝';
            }
            i = i + 1;
        }
        return '—';
    }
    // ---------------- LTS.users.create ----------------
    function create(opts) {
        var maxJoined = opts.maxJoined;
        var api = opts.api || LTS.api;
        var random = opts.random || function () { return Math.random(); };
        var mode = 'loading';
        var names = [];
        var joined = [];
        var busy = false;
        var destroyed = false;
        var pendingHandle = null;
        var pendingDone = null;
        var pendingGen = 0;
        // 通信ごとの世代番号。応答が古い世代・destroy後・非busyなら無視する。
        var generation = 0;
        // register の結果が unavailable/cancelled だったとき、同じ nameKey の次の register で再利用する requestId の予約
        var reservedRequest = null;
        // done を必ず1回だけ呼ぶ（destroy 後は呼ばない）。done の例外は握りつぶす。
        // busy は done 呼び出し前に戻すので、api.call が done を同期で呼んでも busy は残らない。
        function finish(result) {
            if (destroyed)
                return;
            busy = false;
            pendingHandle = null;
            pendingGen = 0;
            var done = pendingDone;
            pendingDone = null;
            if (done) {
                try {
                    done(result);
                }
                catch (e) { /* done の例外は握りつぶす */ }
            }
        }
        function fail(code, done) {
            if (!done)
                return;
            var d = done;
            try {
                d({ ok: false, code: code });
            }
            catch (e) { /* 握りつぶす */ }
        }
        // loadList 用の前処理。loadList は loading でも実行可能（初回読み込み）。
        // destroyed なら done を呼ばず即座に終了（後始末は destroy 側で行う）。
        function beginLoadList(done) {
            if (destroyed)
                return null;
            if (busy)
                return 'busy';
            if (mode === 'offline')
                return 'offline';
            return null;
        }
        // 通信を開始する共通の前処理（login/register/changePassword/remove 用）。loading 中は not_ready。
        function begin(done) {
            if (destroyed)
                return null;
            if (busy)
                return 'busy';
            if (mode === 'loading')
                return 'not_ready';
            if (mode === 'offline')
                return 'offline';
            return null;
        }
        // api.call をラップ。pendingHandle/pendingDone を記録し、応答は onResult で処理する。
        function callApi(action, params, onResult, done) {
            if (!api) {
                fail('unavailable', done);
                return;
            }
            var gen = ++generation;
            busy = true;
            pendingDone = done;
            pendingGen = gen;
            var handle = api.call(action, params, function (result) {
                // 古い世代、destroy 後、busy でない時に届いた応答は無視する
                if (destroyed || !busy || gen !== generation)
                    return;
                onResult(result);
            }, {});
            // api.call から戻った時点で世代が同じで busy の場合だけ pendingHandle へ代入する
            if (!destroyed && busy && gen === generation) {
                pendingHandle = handle;
            }
        }
        // ---------------- loadList ----------------
        function loadList(done) {
            if (destroyed)
                return;
            var code = beginLoadList(done);
            if (code) {
                fail(code, done);
                return;
            }
            callApi('list', {}, function (result) {
                if (result.ok) {
                    var data = result.data;
                    var users = data && data.users;
                    if (!Array.isArray(users)) {
                        // 応答の形が不正。初期の loading なら offline へ。
                        if (mode === 'loading')
                            mode = 'offline';
                        finish({ ok: false, code: 'server' });
                        return;
                    }
                    var next = [];
                    for (var i = 0; i < users.length; i = i + 1) {
                        var nm = users[i];
                        if (typeof nm === 'string' && netutil.checkName(nm).ok) {
                            next.push(nm);
                        }
                    }
                    names = next;
                    if (mode === 'loading')
                        mode = 'online';
                    finish({ ok: true });
                }
                else {
                    var c;
                    if (result.reason === 'unavailable')
                        c = 'unavailable';
                    else if (result.reason === 'cancelled')
                        c = 'cancelled';
                    else
                        c = 'server';
                    // 初回の loadList 失敗なら offline。オンライン後の失敗は mode/names を変えない。
                    // cancelled なら mode は変えない。
                    if (result.reason !== 'cancelled' && mode === 'loading')
                        mode = 'offline';
                    finish({ ok: false, code: c });
                }
            }, done);
        }
        // ---------------- login ----------------
        function login(name, password, done) {
            if (destroyed)
                return;
            var code = begin(done);
            if (code) {
                fail(code, done);
                return;
            }
            if (typeof password !== 'string' || password.length < 1 || password.length > 64) {
                fail('auth_failed', done);
                return;
            }
            var nameKey = netutil.nameKey(name);
            for (var i = 0; i < joined.length; i = i + 1) {
                if (netutil.nameKey(joined[i].name) === nameKey) {
                    fail('already_joined', done);
                    return;
                }
            }
            if (joined.length >= maxJoined) {
                fail('full', done);
                return;
            }
            callApi('login', { name: name, password: password }, function (result) {
                if (result.ok) {
                    var data = result.data;
                    var nm = data && data.name;
                    var games = data && data.games;
                    var wins = data && data.wins;
                    // name(checkName 可)、games/wins(0 以上の整数) が不正なら server
                    if (typeof nm !== 'string' || !netutil.checkName(nm).ok ||
                        !isZeroOrMoreInt(games) || !isZeroOrMoreInt(wins)) {
                        finish({ ok: false, code: 'server' });
                        return;
                    }
                    // 応答を受けた時点でも already_joined / full をもう一度確認
                    var nk = netutil.nameKey(nm);
                    for (var i = 0; i < joined.length; i = i + 1) {
                        if (netutil.nameKey(joined[i].name) === nk) {
                            finish({ ok: false, code: 'already_joined' });
                            return;
                        }
                    }
                    if (joined.length >= maxJoined) {
                        finish({ ok: false, code: 'full' });
                        return;
                    }
                    joined.push({ name: nm, guest: false, games: games, wins: wins });
                    finish({ ok: true });
                }
                else {
                    var c;
                    if (result.reason === 'unavailable')
                        c = 'unavailable';
                    else if (result.reason === 'cancelled')
                        c = 'cancelled';
                    else {
                        c = serverErrorCode(result.error);
                        if (c === 'not_found')
                            removeNameByNameKey(names, name);
                    }
                    finish({ ok: false, code: c });
                }
            }, done);
        }
        // ---------------- register ----------------
        function register(name, password, confirm, done) {
            if (destroyed)
                return;
            var code = begin(done);
            if (code) {
                fail(code, done);
                return;
            }
            // name: checkName が不可、または nameKey が ^ゲスト[0-9]+$ か ^cpu-[1-6]$ なら bad_name
            if (!netutil.checkName(name).ok || isReservedNameKey(netutil.nameKey(name))) {
                fail('bad_name', done);
                return;
            }
            // 新しいパスワード: ^[\x21-\x7E]{4,64}$ でなければ bad_password。confirm と違えば mismatch。
            if (!RE_NEW_PASSWORD.test(password)) {
                fail('bad_password', done);
                return;
            }
            if (password !== confirm) {
                fail('mismatch', done);
                return;
            }
            var nk = netutil.nameKey(name);
            var reqId;
            if (reservedRequest && reservedRequest.nameKey === nk) {
                reqId = reservedRequest.requestId; // 予約済みの requestId を再利用
            }
            else {
                reqId = makeRequestId(random);
                reservedRequest = { nameKey: nk, requestId: reqId };
            }
            callApi('register', { name: name, password: password, requestId: reqId }, function (result) {
                if (result.ok) {
                    // 同じ nameKey を取り除いてから names へ追加する
                    removeNameByNameKey(names, name);
                    names.push(name);
                    reservedRequest = null;
                    finish({ ok: true });
                }
                else {
                    var c;
                    if (result.reason === 'unavailable')
                        c = 'unavailable';
                    else if (result.reason === 'cancelled')
                        c = 'cancelled';
                    else {
                        c = serverErrorCode(result.error);
                        reservedRequest = null; // それ以外の結果なら予約を捨てる
                    }
                    // unavailable/cancelled なら予約はそのまま（同じ nameKey の次の register で再利用）
                    finish({ ok: false, code: c });
                }
            }, done);
        }
        // ---------------- changePassword ----------------
        function changePassword(name, password, newPassword, confirm, done) {
            if (destroyed)
                return;
            var code = begin(done);
            if (code) {
                fail(code, done);
                return;
            }
            // 現在のパスワード: 1〜64 文字でなければ auth_failed
            if (typeof password !== 'string' || password.length < 1 || password.length > 64) {
                fail('auth_failed', done);
                return;
            }
            if (!RE_NEW_PASSWORD.test(newPassword)) {
                fail('bad_password', done);
                return;
            }
            if (newPassword !== confirm) {
                fail('mismatch', done);
                return;
            }
            callApi('changePassword', { name: name, password: password, newPassword: newPassword }, function (result) {
                if (result.ok) {
                    finish({ ok: true });
                }
                else {
                    var c;
                    if (result.reason === 'unavailable')
                        c = 'unavailable';
                    else if (result.reason === 'cancelled')
                        c = 'cancelled';
                    else {
                        c = serverErrorCode(result.error);
                        if (c === 'not_found')
                            removeNameByNameKey(names, name);
                    }
                    finish({ ok: false, code: c });
                }
            }, done);
        }
        // ---------------- remove ----------------
        function remove(name, password, done) {
            if (destroyed)
                return;
            var code = begin(done);
            if (code) {
                fail(code, done);
                return;
            }
            if (typeof password !== 'string' || password.length < 1 || password.length > 64) {
                fail('auth_failed', done);
                return;
            }
            // 参加中なら joined
            var nk = netutil.nameKey(name);
            var inJoined = false;
            for (var i = 0; i < joined.length; i = i + 1) {
                if (netutil.nameKey(joined[i].name) === nk) {
                    inJoined = true;
                    break;
                }
            }
            if (inJoined) {
                fail('joined', done);
                return;
            }
            callApi('delete', { name: name, password: password }, function (result) {
                if (result.ok) {
                    removeNameByNameKey(names, name);
                    finish({ ok: true });
                }
                else {
                    var c;
                    if (result.reason === 'unavailable')
                        c = 'unavailable';
                    else if (result.reason === 'cancelled')
                        c = 'cancelled';
                    else {
                        c = serverErrorCode(result.error);
                        if (c === 'not_found')
                            removeNameByNameKey(names, name);
                    }
                    finish({ ok: false, code: c });
                }
            }, done);
        }
        // ---------------- addGuest ----------------
        // 「ゲストN」の N は、joined で使われていない最小の番号。
        // 通信中やオフラインでも使える。
        function addGuest() {
            if (destroyed)
                return { ok: false, code: 'destroyed' };
            var used = {};
            for (var i = 0; i < joined.length; i = i + 1) {
                used[joined[i].name] = true;
            }
            var n = 1;
            while (used['ゲスト' + n]) {
                n = n + 1;
            }
            if (joined.length >= maxJoined) {
                return { ok: false, code: 'full' };
            }
            joined.push({ name: 'ゲスト' + n, guest: true, games: 0, wins: 0 });
            return { ok: true };
        }
        // ---------------- leave ----------------
        // 通信中やオフラインでも使える。
        function leave(name) {
            if (destroyed)
                return { ok: false, code: 'destroyed' };
            var nk = netutil.nameKey(name);
            var idx = -1;
            for (var i = 0; i < joined.length; i = i + 1) {
                if (netutil.nameKey(joined[i].name) === nk) {
                    idx = i;
                    break;
                }
            }
            if (idx < 0)
                return { ok: false, code: 'not_joined' };
            joined.splice(idx, 1);
            return { ok: true };
        }
        // ---------------- cancel ----------------
        // 実行中の通信を取り消す。その done は cancelled。
        function cancel() {
            if (!busy || !pendingHandle)
                return;
            var gen = pendingGen;
            if (pendingHandle.cancel)
                pendingHandle.cancel();
            // 後も同じ世代で busy なら、cancelled で finish する
            if (!destroyed && busy && gen === generation) {
                var done = pendingDone;
                busy = false;
                pendingHandle = null;
                pendingGen = 0;
                pendingDone = null;
                if (done) {
                    try {
                        done({ ok: false, code: 'cancelled' });
                    }
                    catch (e) { /* 握りつぶす */ }
                }
            }
        }
        // ---------------- destroy ----------------
        // 取り消して、以後の操作は destroyed を返す。destroy 後は done を呼ばない。
        function destroy() {
            destroyed = true;
            if (busy && pendingHandle) {
                if (pendingHandle.cancel)
                    pendingHandle.cancel();
                busy = false;
                pendingHandle = null;
                pendingGen = 0;
                pendingDone = null;
            }
        }
        // ---------------- state ----------------
        // 毎回コピーを返す。ゲストの games と wins は 0。
        function state() {
            var copy = [];
            for (var i = 0; i < joined.length; i = i + 1) {
                var e = joined[i];
                copy.push({ name: e.name, guest: e.guest, games: e.games, wins: e.wins });
            }
            return {
                mode: mode,
                names: names.slice(),
                joined: copy,
                busy: busy,
                maxJoined: maxJoined
            };
        }
        // ---------------- filterNames ----------------
        // netutil.nameKey 同士の部分一致。空文字は全件。
        function filterNames(text) {
            if (text === '')
                return names.slice();
            var key = netutil.nameKey(text);
            var out = [];
            for (var i = 0; i < names.length; i = i + 1) {
                if (netutil.nameKey(names[i]).indexOf(key) >= 0) {
                    out.push(names[i]);
                }
            }
            return out;
        }
        var store = {
            state: state,
            filterNames: filterNames,
            loadList: loadList,
            login: login,
            register: register,
            changePassword: changePassword,
            remove: remove,
            addGuest: addGuest,
            leave: leave,
            cancel: cancel,
            destroy: destroy
        };
        return store;
    }
    return {
        detectMaxJoined: detectMaxJoined,
        errorText: errorText,
        create: create,
        minCount: minCount,
        assignSlots: assignSlots,
        resolveControls: resolveControls,
        guestJoinName: guestJoinName,
        hostSlots: hostSlots,
        hostDisplay: hostDisplay,
        localRecordInput: localRecordInput,
        resultParams: resultParams,
        statsNames: statsNames,
        statsText: statsText
    };
})();
//# sourceMappingURL=users.js.map