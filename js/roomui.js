"use strict";
/* ============================================================
 * roomui.js - 部屋画面コンポーネント（段階6-9a：未使用・挙動不変）
 *  buildView(): 純関数。DOM・時計・乱数に触れない。例外を投げない。
 *  create()/render()/show()/hide()/destroy(): DOM 操作（ブラウザのみ。node では create を呼ばない）。
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.roomui = (function () {
    'use strict';
    var C = LTS.config;
    // ui.ts の slotLabel と同じ書式（i は 0 始まり → 1 始まりの表示番号）
    function slotLabel(i) {
        return 'プレイヤー' + (i + 1);
    }
    // ui.ts の PING_BAR_* と同値（重複は意図。ui.ts 側の変更に追従すること）
    var PING_BAR_ON = '#4CAF50'; // TODO(dup): ui.ts の PING_BAR_ON と同値
    var PING_BAR_OFF = '#555'; // TODO(dup): ui.ts の PING_BAR_OFF と同値
    var PING_BAR_HEIGHTS = [4, 7, 10, 13]; // TODO(dup): ui.ts の PING_BAR_HEIGHTS と同値
    function colorHexOf(colorIdx) {
        if (typeof colorIdx !== 'number' || !Number.isInteger(colorIdx))
            return '#888888';
        var neon = C.NEON;
        if (colorIdx < 0 || colorIdx >= neon.length)
            return '#888888';
        return neon[colorIdx];
    }
    function nameOf(slot) {
        var n = slot.name;
        if (slot.control === 'cpu' && slot.kind !== 'cpu') {
            // netlobby.launch のホスト側書式と同一：名前 + '(CPU)'（半角括弧、空白なし）
            n = n + '(CPU)';
        }
        return n;
    }
    function pingOf(input, i) {
        var pm = input.pingMs;
        if (!Array.isArray(pm) || i >= pm.length)
            return null;
        var v = pm[i];
        if (typeof v === 'number' && isFinite(v))
            return v;
        return null;
    }
    // 段階7-B6c: 行に出す戦績の文言。input.statsTexts の同じ添字の文字列。
    // 未指定・範囲外・文字列でない場合は ''（LTS.users は参照しない）。
    function statsTextOf(input, i) {
        var st = input.statsTexts;
        if (!Array.isArray(st) || i >= st.length)
            return '';
        var v = st[i];
        if (typeof v === 'string')
            return v;
        return '';
    }
    // ================= buildView（純関数） =================
    // 入力（slots / pending / pingMs）を書き換えず、戻り値は常に新しいオブジェクト。
    function buildView(input) {
        var slots = input.slots;
        var n = slots.length;
        var rows = [];
        var i = 0;
        while (i < n) {
            var slot = slots[i];
            var row = {
                slotIndex: i,
                label: slotLabel(i),
                name: nameOf(slot),
                colorHex: colorHexOf(slot.colorIdx),
                control: slot.control,
                ready: slot.ready === true,
                isSelf: input.you === i,
                pingBars: null,
                pingText: '—',
                routeText: '',
                statsText: statsTextOf(input, i),
                showKick: false
            };
            if (slot.kind === 'host') {
                row.pingBars = null;
                row.pingText = '—';
            }
            else {
                var desc = LTS.netutil.describePing(pingOf(input, i));
                var bars = desc.bars;
                if (bars < 0)
                    bars = 0;
                if (bars > 4)
                    bars = 4;
                row.pingBars = bars; // describePing / clamp により 0〜4 が保証済み
                row.pingText = desc.label;
            }
            // ゲスト行のみ経路表示。direct→'直接'、relay→'中継'、未指定/不正値→'—'。host・cpu 行は ''。
            var routeText = '';
            if (slot.kind === 'guest') {
                var route = slot.route;
                if (route === 'direct')
                    routeText = '直接';
                else if (route === 'relay')
                    routeText = '中継';
                else
                    routeText = '—';
            }
            row.routeText = routeText;
            if (input.role === 'host' && slot.kind === 'guest' && input.busy === false) {
                row.showKick = true;
            }
            rows.push(row);
            i++;
        }
        // pendingTexts（ホストのみ、到着順を保持）
        var pendingTexts = [];
        if (input.role === 'host') {
            var p = 0;
            while (p < input.pending.length) {
                pendingTexts.push(input.pending[p].name + 'が、ルーム参加を希望しています。');
                p++;
            }
        }
        // notice（優先順: kicked > pendingJoin > swapped）
        var notice = null;
        if (input.kicked === true) {
            notice = 'ホストにより退出させられました';
        }
        else if (input.pendingJoin === true) {
            notice = 'ルームへの参加を要求しています...';
        }
        else if (input.swapped === true) {
            notice = 'あなたのカラーが変更されました';
        }
        // ゲスト参加者数（ホストの confirmEnabled で使用）
        var guestCount = 0;
        var k = 0;
        while (k < n) {
            if (slots[k].kind === 'guest')
                guestCount++;
            k++;
        }
        var buttons;
        if (input.role === 'host') {
            buttons = {
                confirm: !input.confirmed,
                unconfirm: input.confirmed,
                start: input.confirmed,
                leave: true,
                cancelRequest: false,
                startEnabled: input.confirmed === true && input.busy === false,
                confirmEnabled: input.busy === false && guestCount >= 1,
                controlEnabled: input.busy !== true // ホストは準備確認中・試合中以外は操作タイプ/色を変更可能
            };
        }
        else {
            var leave = input.pendingJoin !== true;
            var cancelRequest = input.pendingJoin === true;
            if (input.kicked === true) {
                leave = true;
                cancelRequest = false;
            }
            buttons = {
                confirm: false,
                unconfirm: false,
                start: false,
                leave: leave,
                cancelRequest: cancelRequest,
                startEnabled: false,
                confirmEnabled: false,
                controlEnabled: input.pendingJoin !== true && input.kicked !== true && input.busy === false
            };
        }
        return { rows: rows, pendingTexts: pendingTexts, notice: notice, buttons: buttons };
    }
    // ================= DOM（ブラウザのみ。node では create を呼ばない） =================
    var roomEl = null; // #room section
    var codeEl = null; // 部屋コード表示
    var noticeEl = null; // notice 行
    var rowsEl = null; // 行一覧コンテナ
    var pendingEl = null; // 参加要求一覧コンテナ
    var ownEl = null; // 自分の設定コンテナ（ゲストのみ）
    var controlSelect = null; // 操作タイプ select（option は create 内で 1 回だけ構築）
    var colorSelect = null; // 色 select
    var btnConfirm = null;
    var btnUnconfirm = null;
    var btnStart = null;
    var btnLeave = null;
    var btnCancel = null;
    function ensureDom() {
        if (roomEl)
            return roomEl;
        var app = document.getElementById('app'); // index.html に #app が存在（create はブラウザのみ呼び出し）
        var el = document.createElement('section');
        el.id = 'room';
        el.className = 'screen hidden';
        app.appendChild(el);
        roomEl = el;
        return el;
    }
    function create(opts) {
        var el = ensureDom();
        // 二重生成を避けるため、中身を一度クリアしてから構築し直す（create は基本 1 回だけ呼ばれる想定）
        el.innerHTML = '';
        // 部屋コード行
        var codeRow = document.createElement('div');
        codeRow.className = 'room-code';
        var codeLabel = document.createElement('span');
        codeLabel.textContent = '部屋コード: ';
        codeEl = document.createElement('span');
        codeEl.className = 'room-code-value';
        codeRow.appendChild(codeLabel);
        codeRow.appendChild(codeEl);
        el.appendChild(codeRow);
        // notice 行
        noticeEl = document.createElement('p');
        noticeEl.className = 'room-notice';
        el.appendChild(noticeEl);
        // 行一覧コンテナ
        rowsEl = document.createElement('div');
        rowsEl.className = 'room-rows';
        el.appendChild(rowsEl);
        // 参加要求一覧コンテナ（ホストのみ表示）
        pendingEl = document.createElement('div');
        pendingEl.className = 'room-pending';
        el.appendChild(pendingEl);
        // 自分の設定コンテナ（ゲストのみ表示）
        ownEl = document.createElement('div');
        ownEl.className = 'room-own';
        var ownLabel = document.createElement('span');
        ownLabel.textContent = '自分の設定 ';
        ownEl.appendChild(ownLabel);
        var csel = document.createElement('select');
        csel.className = 'room-control';
        // ゲスト画面かつタッチ端末のみ touch + cpu に絞る。それ以外（ホスト / node / isTouch=false）は CONTROLS 全件+cpu。
        // LTS.input が無い場合も例外を出さない。
        var isTouch = false;
        if (typeof LTS.input !== 'undefined' && LTS.input !== null && typeof LTS.input.isTouch === 'boolean') {
            isTouch = LTS.input.isTouch;
        }
        var touchOnly = opts.role === 'guest' && isTouch;
        if (touchOnly) {
            // CONTROLS から id==='touch' の1件
            var ti = 0;
            while (ti < C.CONTROLS.length) {
                if (C.CONTROLS[ti].id === 'touch') {
                    var ot = document.createElement('option');
                    ot.value = 'touch';
                    ot.textContent = C.CONTROLS[ti].label;
                    csel.appendChild(ot);
                    break;
                }
                ti = ti + 1;
            }
        }
        else {
            var c = 0;
            while (c < C.CONTROLS.length) {
                var cc = C.CONTROLS[c];
                var opt = document.createElement('option');
                opt.value = cc.id;
                opt.textContent = cc.label;
                csel.appendChild(opt);
                c = c + 1;
            }
        }
        // 'cpu' は C.CONTROLS に含まれないため、最後に option として追加する（host / guest 共通）
        var optCpu = document.createElement('option');
        optCpu.value = 'cpu';
        optCpu.textContent = '自動操縦(CPU)';
        csel.appendChild(optCpu);
        csel.addEventListener('change', function () {
            if (opts.onSetOwn)
                opts.onSetOwn({ control: csel.value });
        });
        controlSelect = csel;
        ownEl.appendChild(csel);
        var ksel = document.createElement('select');
        ksel.className = 'room-color';
        var x = 0;
        while (x < C.NEON.length) {
            var ox = document.createElement('option');
            ox.value = String(x);
            ox.textContent = C.NEON_NAMES[x] + '（' + C.NEON[x] + '）';
            ksel.appendChild(ox);
            x++;
        }
        ksel.addEventListener('change', function () {
            if (opts.onSetOwn)
                opts.onSetOwn({ colorIdx: parseInt(ksel.value, 10) });
        });
        colorSelect = ksel;
        ownEl.appendChild(ksel);
        el.appendChild(ownEl);
        // ボタン群
        var btns = document.createElement('div');
        btns.className = 'room-buttons';
        btnConfirm = document.createElement('button');
        btnConfirm.type = 'button';
        btnConfirm.className = 'room-btn neon-btn';
        btnConfirm.textContent = '確定する';
        btnConfirm.addEventListener('click', function () { if (opts.onConfirm)
            opts.onConfirm(); });
        btns.appendChild(btnConfirm);
        btnUnconfirm = document.createElement('button');
        btnUnconfirm.type = 'button';
        btnUnconfirm.className = 'room-btn neon-btn secondary';
        btnUnconfirm.textContent = '確定を解除する';
        btnUnconfirm.addEventListener('click', function () { if (opts.onUnconfirm)
            opts.onUnconfirm(); });
        btns.appendChild(btnUnconfirm);
        btnStart = document.createElement('button');
        btnStart.type = 'button';
        btnStart.className = 'room-btn neon-btn';
        btnStart.textContent = 'ゲームスタート';
        btnStart.addEventListener('click', function () { if (opts.onStart)
            opts.onStart(); });
        btns.appendChild(btnStart);
        btnLeave = document.createElement('button');
        btnLeave.type = 'button';
        btnLeave.className = 'room-btn neon-btn secondary';
        btnLeave.textContent = '退室する';
        btnLeave.addEventListener('click', function () { if (opts.onLeave)
            opts.onLeave(); });
        btns.appendChild(btnLeave);
        btnCancel = document.createElement('button');
        btnCancel.type = 'button';
        btnCancel.className = 'room-btn neon-btn secondary';
        btnCancel.textContent = '参加要求を取り消す';
        btnCancel.addEventListener('click', function () { if (opts.onCancelRequest)
            opts.onCancelRequest(); });
        btns.appendChild(btnCancel);
        el.appendChild(btns);
        function renderInput(input) {
            if (!roomEl)
                return;
            var view = buildView(input);
            // 部屋コード（外部由来の文字列は textContent のみ）
            if (codeEl)
                codeEl.textContent = input.roomCode !== null ? input.roomCode : '—';
            // notice（表示のみ。swapped のタイマーは持たず、消す責務は呼び出し側）
            if (noticeEl) {
                noticeEl.textContent = view.notice !== null ? view.notice : '';
                noticeEl.classList.toggle('hidden', view.notice === null);
            }
            // フォーカス中の select の値は全再描画で上書きしない
            var focused = document.activeElement;
            // 行一覧（全再描画）
            if (rowsEl) {
                rowsEl.innerHTML = '';
                var r = 0;
                while (r < view.rows.length) {
                    var row = view.rows[r];
                    var rowEl = document.createElement('div');
                    rowEl.className = 'room-row';
                    var band = document.createElement('span');
                    band.className = 'room-color-band';
                    band.style.backgroundColor = row.colorHex;
                    rowEl.appendChild(band);
                    var label = document.createElement('span');
                    label.className = 'room-label';
                    label.textContent = row.label;
                    rowEl.appendChild(label);
                    var name = document.createElement('span');
                    name.className = 'room-name';
                    name.textContent = row.name;
                    rowEl.appendChild(name);
                    // 戦績（statsText が '' でない行だけ。room-name の直後、準備OK と ping より前）
                    if (row.statsText !== '') {
                        var stats = document.createElement('span');
                        stats.className = 'room-stats';
                        stats.textContent = row.statsText;
                        rowEl.appendChild(stats);
                    }
                    if (row.ready) {
                        var ready = document.createElement('span');
                        ready.className = 'room-ready';
                        ready.textContent = '準備OK';
                        rowEl.appendChild(ready);
                    }
                    // ping バー 4 本 + ラベル
                    var pingWrap = document.createElement('div');
                    pingWrap.className = 'room-ping';
                    var bi = 0;
                    while (bi < 4) {
                        var bar = document.createElement('span');
                        bar.className = 'room-ping-bar';
                        bar.style.height = PING_BAR_HEIGHTS[bi] + 'px';
                        bar.style.backgroundColor = (row.pingBars !== null && bi < row.pingBars) ? PING_BAR_ON : PING_BAR_OFF;
                        pingWrap.appendChild(bar);
                        bi++;
                    }
                    var pingText = document.createElement('span');
                    pingText.className = 'room-ping-text';
                    pingText.textContent = row.pingText;
                    pingWrap.appendChild(pingText);
                    rowEl.appendChild(pingWrap);
                    // 経路表示（routeText が '' でない行だけ。ping 表示の直後に追加）
                    if (row.routeText !== '') {
                        var routeSpan = document.createElement('span');
                        routeSpan.className = 'room-route';
                        routeSpan.textContent = row.routeText;
                        rowEl.appendChild(routeSpan);
                    }
                    if (row.showKick) {
                        var kick = document.createElement('button');
                        kick.type = 'button';
                        kick.className = 'room-kick neon-btn secondary';
                        kick.textContent = 'キック';
                        (function (idx) {
                            kick.addEventListener('click', function () { if (opts.onKick)
                                opts.onKick(idx); });
                        })(row.slotIndex);
                        rowEl.appendChild(kick);
                    }
                    rowsEl.appendChild(rowEl);
                    r++;
                }
            }
            // 参加要求一覧（ホストのみ）
            if (pendingEl) {
                pendingEl.innerHTML = '';
                var p = 0;
                while (p < view.pendingTexts.length) {
                    var item = document.createElement('div');
                    item.className = 'room-pending-item';
                    item.textContent = view.pendingTexts[p];
                    pendingEl.appendChild(item);
                    p++;
                }
                pendingEl.classList.toggle('hidden', view.pendingTexts.length === 0);
            }
            // 自分の設定（ホストでも you が範囲内なら slots[you] を自分のスロットとする）
            var selfSlot = null;
            if (typeof input.you === 'number' && input.you >= 0 && input.you < input.slots.length) {
                selfSlot = input.slots[input.you];
            }
            if (ownEl) {
                ownEl.classList.toggle('hidden', selfSlot === null);
            }
            var disabledOwn = (selfSlot === null) || input.busy === true || input.pendingJoin === true || input.kicked === true;
            if (controlSelect) {
                // option は create 内で 1 回だけ構築済み（'cpu' も含む）。render では値の反映と有効/無効だけ行う。
                if (controlSelect !== focused && selfSlot)
                    controlSelect.value = selfSlot.control;
                controlSelect.disabled = disabledOwn;
            }
            if (colorSelect) {
                if (colorSelect !== focused && selfSlot)
                    colorSelect.value = String(selfSlot.colorIdx);
                colorSelect.disabled = disabledOwn;
            }
            // ボタンの表示 / 有効・無効
            function setBtn(btn, show, disabled) {
                if (!btn)
                    return;
                btn.classList.toggle('hidden', !show);
                btn.disabled = disabled;
            }
            setBtn(btnConfirm, view.buttons.confirm, !view.buttons.confirmEnabled);
            setBtn(btnUnconfirm, view.buttons.unconfirm, !view.buttons.confirmEnabled);
            setBtn(btnStart, view.buttons.start, !view.buttons.startEnabled);
            setBtn(btnLeave, view.buttons.leave, false);
            setBtn(btnCancel, view.buttons.cancelRequest, false);
        }
        function show() {
            if (roomEl)
                roomEl.classList.remove('hidden');
        }
        function hide() {
            if (roomEl)
                roomEl.classList.add('hidden');
        }
        function destroy() {
            if (roomEl && roomEl.parentNode)
                roomEl.parentNode.removeChild(roomEl);
            roomEl = null;
            codeEl = null;
            noticeEl = null;
            rowsEl = null;
            pendingEl = null;
            ownEl = null;
            controlSelect = null;
            colorSelect = null;
            btnConfirm = null;
            btnUnconfirm = null;
            btnStart = null;
            btnLeave = null;
            btnCancel = null;
        }
        return { show: show, hide: hide, render: renderInput, destroy: destroy };
    }
    return { buildView: buildView, create: create };
})();
//# sourceMappingURL=roomui.js.map