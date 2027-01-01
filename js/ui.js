"use strict";
/* ============================================================
 * ui.js - 控室（ロビー）/ 結果画面 / 戦績管理
 *  7.1 参加人数(2〜6) / 名前・操作タイプ・ネオンカラー・人間/CPU
 *      戦績（勝利数）表示 / 個性の表示ON/OFF / ゲームスタート
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.ui = (function () {
    'use strict';
    var C = LTS.config;
    var STORE_KEY = 'lts_wins_v1';
    var els;
    var rowData = []; // スロット毎の設定（人数変更時も保持）
    var joinedNames = []; // setJoined で設定された参加者名（参加順）。初期は空。
    var controlByName = Object.create(null); // 参加ユーザーの操作タイプを名前キーで保持（順番が変わっても引き継ぐ）
    var onStartCb = null;
    var onHostOpenCb = null; // #onlineHostBtn クリック
    var onHostStartCb = null; // #hostStartBtn クリック
    var onHostCloseCb = null; // #hostCloseBtn クリック
    var onGuestOpenCb = null; // #onlineGuestBtn クリック
    var onGuestJoinCb = null; // #guestJoinBtn クリック
    var onGuestCloseCb = null; // #guestCloseBtn クリック
    /* ---------------- 通知表示（消失通知 / リンク通知：遅延DOM生成）--------------- */
    var noticeBox = null; // 「{name}消失」行の積み重ねコンテナ
    var linkBox = null; // リンク状態通知（常時表示用）
    var startBox = null; // ゲスト向け開始予告ボックス（遅延生成）
    var msgBox = null; // 開始時名前検証の一時メッセージボックス（遅延生成）
    var msgBoxTimer = null; // showMessage の自動非表示タイマー ID
    var vanishTimers = []; // 消失通知の setTimeout ID 配列
    var heldHostCountdown = null; // setHostCountdown の直前値（重複更新防止）
    var linkState = null; // 現在表示中のリンク状態
    var styleInserted = false; // <style id="ltsNoticeStyle"> 挿入済みフラグ
    /* ダイアログ（段階6-9a。遅延生成の全画面オーバーレイ＋パネル） */
    var dialogEl = null; // #ltsDialogOverlay（開いている間は null ではない）
    /* ゲスト控室パネル：自分の ping 表示（段階5-12e-2。最初の1回だけ要素を作り、以降は使い回し） */
    var guestPingBox = null; // ping 表示コンテナ（#guestPanel の末尾に追加）
    var guestPingBars = []; // バー用 span 4本（高さを段階的に変え、下揃え）
    var guestPingLabel = null; // 「NN ms」／「測定待ち」ラベル
    var PING_BAR_ON = '#4CAF50'; // 点灯色
    var PING_BAR_OFF = '#555'; // 消灯色
    var PING_BAR_HEIGHTS = [4, 7, 10, 13]; // バーの高さ(px)
    /* ---------------- 戦績（localStorage） ---------------- */
    function getWins() {
        try {
            var raw = localStorage.getItem(STORE_KEY);
            return raw ? JSON.parse(raw) : {};
        }
        catch (e) {
            return {};
        }
    }
    function setWins(obj) {
        try {
            localStorage.setItem(STORE_KEY, JSON.stringify(obj));
        }
        catch (e) { /* noop */ }
    }
    function recordWin(name) {
        var w = getWins();
        w[name] = (w[name] || 0) + 1;
        setWins(w);
        refreshWins();
    }
    function refreshWins() {
        var w = getWins();
        var names = Object.keys(w).filter(function (n) { return w[n] > 0; });
        names.sort(function (a, b) { return w[b] - w[a]; });
        els.winsList.innerHTML = '';
        if (!names.length) {
            var li0 = document.createElement('li');
            li0.textContent = 'まだ勝利記録がありません';
            els.winsList.appendChild(li0);
        }
        else {
            names.forEach(function (n) {
                var li = document.createElement('li');
                li.textContent = n + ' ';
                var b = document.createElement('b');
                b.textContent = String(w[n]);
                li.appendChild(b);
                li.appendChild(document.createTextNode(' 勝'));
                els.winsList.appendChild(li);
            });
        }
        // 各行の勝利数も更新
        Array.prototype.forEach.call(document.querySelectorAll('.player-row'), function (row) {
            var nameEl = row.querySelector('.row-name');
            if (!nameEl)
                return;
            var b = row.querySelector('.row-wins b');
            if (b)
                b.textContent = String(w[nameEl.textContent] || 0);
        });
    }
    /* ---------------- プレイヤー行の生成 ---------------- */
    // スロット i の行データを新規作成する。joinedNames に基づき、参加ユーザー行 or CPU 行を返す。
    // 既存の rowData[i]（色など）は保持せず、ここで初めて作る場合だけ呼ばれる。
    function makeRowData(i) {
        if (i < joinedNames.length) {
            var name = joinedNames[i];
            // 操作タイプは buildRows で resolveControls により一括割り当て済み。未設定なら CONTROLS 先頭(防御的)。
            var control = controlByName[name];
            if (typeof control !== 'string')
                control = C.CONTROLS[0].id;
            return {
                name: name,
                isHuman: control !== 'cpu',
                control: control,
                colorIdx: i % C.NEON.length,
                joined: true
            };
        }
        // CPU 行
        return {
            name: 'CPU-' + (i - joinedNames.length + 1),
            isHuman: false,
            control: 'cpu',
            colorIdx: i % C.NEON.length,
            joined: false
        };
    }
    // 参加者の名前一覧を設定し、プレイヤー行を作り直す。初期値は空。
    // 参加人数の選択肢：minCount 未満は disabled。現在値が下回る場合は minCount にする。
    function setJoined(names) {
        joinedNames = names.slice();
        var min = (typeof LTS.users === 'object' && LTS.users !== null) ? LTS.users.minCount(joinedNames.length) : 2;
        var opts = els.count.options;
        var i = 0;
        while (i < opts.length) {
            var v = parseInt(opts[i].value, 10);
            opts[i].disabled = v < min;
            i = i + 1;
        }
        var cur = parseInt(els.count.value, 10);
        if (cur < min) {
            els.count.value = String(min);
            cur = min;
        }
        buildRows(cur);
    }
    function controlOptions(selected) {
        return C.CONTROLS.map(function (c) {
            return '<option value="' + c.id + '"' + (c.id === selected ? ' selected' : '') + '>' + c.label + '</option>';
        }).join('');
    }
    // 操作タイプの option 文字列（CONTROLS 全件＋「自動操縦(CPU)」）。参加ユーザー行用。
    // disabled[id] === true かつ id !== selected の option は disabled にする('cpu' は常に選べる)。
    function controlOptionsCpu(selected, disabled) {
        var s = '';
        var c = 0;
        while (c < C.CONTROLS.length) {
            var id = C.CONTROLS[c].id;
            var dis = (disabled[id] && id !== selected) ? ' disabled' : '';
            s = s + '<option value="' + id + '"' + (id === selected ? ' selected' : '') + dis + '>' + escapeHtml(C.CONTROLS[c].label) + '</option>';
            c = c + 1;
        }
        s = s + '<option value="cpu"' + (selected === 'cpu' ? ' selected' : '') + '>自動操縦(CPU)</option>';
        return s;
    }
    function colorOptions(selected) {
        return C.NEON.map(function (hex, i) {
            return '<option value="' + i + '"' + (i === selected ? ' selected' : '') + '>' +
                C.NEON_NAMES[i] + '（' + hex + '）</option>';
        }).join('');
    }
    function escapeHtml(s) {
        return String(s).replace(/[&<>"]/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; // TODO(type): c は置換対象文字のみなので未定義キーはありえない
        });
    }
    // スロット（プレイヤー行）のラベル。i は 0 始まりの添字を受け取り、1 始まりの表示番号を返す
    function slotLabel(i) {
        return 'プレイヤー' + (i + 1);
    }
    function buildRows(count) {
        // 参加者の操作タイプを重複なく割り当て直し、controlByName に書き戻す(joinedNames の参加順)。
        // LTS.users が未公開のときは何もしない(controlByName の既存値を使う)。
        if (LTS.users && typeof LTS.users.resolveControls === 'function') {
            var preferred = [];
            var j = 0;
            while (j < joinedNames.length) {
                preferred.push(controlByName[joinedNames[j]] || null);
                j = j + 1;
            }
            var resolved = LTS.users.resolveControls(preferred, !!LTS.input && LTS.input.isTouch);
            j = 0;
            while (j < resolved.length) {
                controlByName[joinedNames[j]] = resolved[j];
                j = j + 1;
            }
        }
        els.rows.innerHTML = '';
        for (var i = 0; i < count; i++) {
            var d = makeRowData(i);
            if (rowData[i]) {
                d.colorIdx = rowData[i].colorIdx; // 前の rowData[i] の色インデックスだけ引き継ぐ
            }
            rowData[i] = d;
            var row = document.createElement('div');
            row.className = 'player-row';
            row.style.setProperty('--row-color', C.NEON[d.colorIdx]);
            // スロット名
            var slotEl = document.createElement('span');
            slotEl.className = 'slot-label';
            slotEl.textContent = slotLabel(i);
            row.appendChild(slotEl);
            // 名前（span、textContent。外部由来の文字列なので innerHTML は使わない）
            var nameEl = document.createElement('span');
            nameEl.className = 'row-name';
            nameEl.textContent = d.name;
            row.appendChild(nameEl);
            // 操作タイプ：参加ユーザーは CONTROLS 全件＋「自動操縦(CPU)」の選択、CPU 行は「CPU」表示のみ
            if (d.joined) {
                var ctrlEl = document.createElement('select');
                ctrlEl.className = 'row-control';
                // 他の参加ユーザー行が使っている操作は disabled にする('cpu' は常に選べ、現在値は disabled にしない)
                var disabled = {};
                var jj = 0;
                while (jj < joinedNames.length) {
                    if (jj !== i) {
                        var c = controlByName[joinedNames[jj]];
                        if (typeof c === 'string' && c !== 'cpu')
                            disabled[c] = true;
                    }
                    jj = jj + 1;
                }
                ctrlEl.innerHTML = controlOptionsCpu(d.control, disabled); // option の中身は config の定数のみ
                ctrlEl.value = d.control;
                row.appendChild(ctrlEl);
            }
            else {
                var cpuEl = document.createElement('span');
                cpuEl.className = 'row-cpu-label';
                cpuEl.textContent = 'CPU';
                row.appendChild(cpuEl);
            }
            // ネオンカラー
            var colorEl = document.createElement('select');
            colorEl.className = 'row-color';
            colorEl.innerHTML = colorOptions(d.colorIdx);
            row.appendChild(colorEl);
            // 勝利数
            var winsEl = document.createElement('span');
            winsEl.className = 'row-wins';
            winsEl.textContent = '勝利 ';
            var b = document.createElement('b');
            b.textContent = '0';
            winsEl.appendChild(b);
            row.appendChild(winsEl);
            els.rows.appendChild(row);
            bindRow(row, i);
        }
        refreshWins();
    }
    // 全参加ユーザー行の select の disabled を現在の選択状態に合わせて更新する(行は作り直さない)。
    // 他の参加ユーザー行が使っている操作は disabled にする('cpu' は常に選べ、現在値は disabled にしない)。
    function refreshControlDisabled() {
        var rows = document.querySelectorAll('.player-row');
        var n = rows.length;
        var vals = [];
        var r = 0;
        while (r < n) {
            var ctrl0 = rows[r].querySelector('.row-control');
            vals.push(ctrl0 ? ctrl0.value : '');
            r = r + 1;
        }
        r = 0;
        while (r < n) {
            var row = rows[r];
            var ctrl = row.querySelector('.row-control');
            if (!ctrl) {
                r = r + 1;
                continue;
            }
            var sel = ctrl.value;
            var opts = ctrl.options;
            var o = 0;
            while (o < opts.length) {
                var opt = opts[o];
                var v = opt.value;
                var dis = false;
                if (v !== 'cpu' && v !== sel) {
                    var j = 0;
                    while (j < n) {
                        if (j !== r && vals[j] === v) {
                            dis = true;
                            break;
                        }
                        j = j + 1;
                    }
                }
                opt.disabled = dis;
                o = o + 1;
            }
            r = r + 1;
        }
    }
    function bindRow(row, i) {
        var nameEl = row.querySelector('.row-name');
        var ctrlEl = row.querySelector('.row-control');
        var colorEl = row.querySelector('.row-color');
        // 参加ユーザーの操作タイプ変更：名前をキーにメモリ（controlByName）へ保持する
        if (ctrlEl) {
            ctrlEl.addEventListener('change', function (e) {
                var target = e.target;
                var v = target.value;
                rowData[i].control = v;
                rowData[i].isHuman = v !== 'cpu';
                if (rowData[i].joined) {
                    controlByName[rowData[i].name] = v;
                }
                // 操作を変更したら、全部の行の disabled を更新する(行は作り直さない)
                refreshControlDisabled();
            });
        }
        colorEl.addEventListener('change', function () {
            var newIdx = parseInt(colorEl.value, 10);
            var oldIdx = rowData[i].colorIdx;
            if (newIdx === oldIdx)
                return;
            // ネオンカラーは重複不可 → 衝突した行と入替える
            Array.prototype.forEach.call(document.querySelectorAll('.player-row'), function (other, j) {
                if (j === i)
                    return;
                var oc = other.querySelector('.row-color');
                if (oc && parseInt(oc.value, 10) === newIdx) {
                    oc.value = String(oldIdx);
                    rowData[j].colorIdx = oldIdx;
                    other.style.setProperty('--row-color', C.NEON[oldIdx]);
                }
            });
            rowData[i].colorIdx = newIdx;
            row.style.setProperty('--row-color', C.NEON[newIdx]);
        });
    }
    /* ---------------- 設定の収集 ---------------- */
    function getSettings() {
        var count = parseInt(els.count.value, 10);
        var players = [];
        for (var i = 0; i < count; i++) {
            var d = rowData[i] || makeRowData(i);
            players.push({
                name: d.name,
                colorIdx: d.colorIdx,
                control: d.control,
                // 操作が cpu 以外なら isHuman:true、cpu（CPU 行含む）なら isHuman:false、control:'cpu'
                isHuman: d.control !== 'cpu',
                joined: d.joined
            });
        }
        return {
            count: count,
            showPersonality: els.showPersonality.checked,
            players: players
        };
    }
    /* ---------------- 画面切り替え ---------------- */
    function showLobby() {
        els.lobby.classList.remove('hidden');
        els.stage.classList.add('hidden');
        hideResult();
        refreshWins();
    }
    function showStage() {
        els.lobby.classList.add('hidden');
        els.stage.classList.remove('hidden');
    }
    function setResult(text) { els.resultText.textContent = text; }
    function showResult() { els.result.classList.remove('hidden'); }
    function hideResult() { els.result.classList.add('hidden'); }
    function setRetryVisible(visible) {
        if (!els.retryBtn)
            return;
        els.retryBtn.style.display = visible ? '' : 'none';
    }
    /* ---------------- 初期化 ---------------- */
    function init(opts) {
        onStartCb = opts.onStart;
        onHostOpenCb = opts.onHostOpen || null;
        onHostStartCb = opts.onHostStart || null;
        onHostCloseCb = opts.onHostClose || null;
        onGuestOpenCb = opts.onGuestOpen || null;
        onGuestJoinCb = opts.onGuestJoin || null;
        onGuestCloseCb = opts.onGuestClose || null;
        els = {
            lobby: document.getElementById('lobby'),
            stage: document.getElementById('stage'),
            count: document.getElementById('playerCount'),
            showPersonality: document.getElementById('showPersonality'),
            rows: document.getElementById('playerRows'),
            globalRow: document.querySelector('.global-row'),
            winsList: document.getElementById('winsList'),
            startBtn: document.getElementById('startBtn'),
            result: document.getElementById('resultOverlay'),
            resultText: document.getElementById('resultText'),
            retryBtn: document.getElementById('retryBtn'),
            backBtn: document.getElementById('backLobbyBtn'),
            /* ホスト控室パネルの要素（index.html に #lobby 内で定義済み） */
            onlineHostBtn: document.getElementById('onlineHostBtn'), // index.html に存在
            hostPanel: document.getElementById('hostPanel'), // index.html に存在
            hostRoomCode: document.getElementById('hostRoomCode'), // index.html に存在
            hostCopyBtn: document.getElementById('hostCopyBtn'), // index.html に存在
            hostStatus: document.getElementById('hostStatus'), // index.html に存在
            hostError: document.getElementById('hostError'), // index.html に存在
            hostCountdown: document.getElementById('hostCountdown'), // index.html に存在
            hostGuestList: document.getElementById('hostGuestList'), // index.html に存在
            hostStartBtn: document.getElementById('hostStartBtn'), // index.html に存在
            hostCloseBtn: document.getElementById('hostCloseBtn'), // index.html に存在
            /* ゲスト控室パネルの要素（index.html に #lobby 内で定義済み） */
            onlineGuestBtn: document.getElementById('onlineGuestBtn'), // index.html に存在
            guestPanel: document.getElementById('guestPanel'), // index.html に存在
            guestRoomCode: document.getElementById('guestRoomCode'), // index.html に存在
            guestName: document.getElementById('guestName'), // index.html に存在
            guestControl: document.getElementById('guestControl'), // index.html に存在
            guestStatus: document.getElementById('guestStatus'), // index.html に存在
            guestError: document.getElementById('guestError'), // index.html に存在
            guestJoinBtn: document.getElementById('guestJoinBtn'), // index.html に存在
            guestCloseBtn: document.getElementById('guestCloseBtn'), // index.html に存在
            guestRoster: document.getElementById('guestRoster') // index.html に存在
        };
        els.count.addEventListener('change', function () {
            buildRows(parseInt(els.count.value, 10));
        });
        els.startBtn.addEventListener('click', function () {
            if (onStartCb)
                onStartCb(getSettings());
        });
        els.retryBtn.addEventListener('click', function () {
            if (onStartCb)
                onStartCb(getSettings());
        });
        els.backBtn.addEventListener('click', function () {
            if (LTS.main && LTS.main.backToLobby)
                LTS.main.backToLobby();
        });
        // ホスト控室パネルのイベント（ロジックは持たせず、コールバックを呼ぶだけ）
        els.onlineHostBtn.addEventListener('click', function () {
            if (onHostOpenCb)
                onHostOpenCb();
        });
        els.hostStartBtn.addEventListener('click', function () {
            if (onHostStartCb)
                onHostStartCb(getSettings());
        });
        els.hostCloseBtn.addEventListener('click', function () {
            if (onHostCloseCb)
                onHostCloseCb();
        });
        // ゲスト控室パネルのイベント（ロジックは持たせず、コールバックを呼ぶだけ）
        els.onlineGuestBtn.addEventListener('click', function () {
            if (onGuestOpenCb)
                onGuestOpenCb();
        });
        els.guestJoinBtn.addEventListener('click', function () {
            if (onGuestJoinCb)
                onGuestJoinCb(els.guestRoomCode.value, els.guestControl.value);
        });
        els.guestCloseBtn.addEventListener('click', function () {
            if (onGuestCloseCb)
                onGuestCloseCb();
        });
        els.hostCopyBtn.addEventListener('click', function () {
            copyHostRoomCode();
        });
        // ゲスト操作選択肢を生成。タッチ端末では touch のみ、それ以外は従来どおり CONTROLS 全件。
        // 外部由来の文字列は innerHTML に入れず textContent で設定する。
        if (LTS.input && LTS.input.isTouch) {
            els.guestControl.innerHTML = '';
            var touchCtrl = null;
            var ti = 0;
            while (ti < C.CONTROLS.length) {
                if (C.CONTROLS[ti].id === 'touch') {
                    touchCtrl = C.CONTROLS[ti];
                    break;
                }
                ti = ti + 1;
            }
            var opt = document.createElement('option');
            opt.value = 'touch';
            opt.textContent = touchCtrl !== null ? touchCtrl.label : 'タッチ操作';
            els.guestControl.appendChild(opt);
            els.guestControl.value = 'touch';
        }
        else {
            els.guestControl.innerHTML = controlOptions('arrows');
        }
        buildRows(parseInt(els.count.value, 10));
        refreshWins();
    }
    /* ---------------- 通知表示（消失通知 / リンク通知） ---------------- */
    function ensureDom() {
        // 二重生成しない
        if (noticeBox)
            return;
        // <style> を head へ1つだけ挿入
        if (!styleInserted) {
            var style = document.createElement('style');
            style.id = 'ltsNoticeStyle';
            style.textContent =
                '#ltsNoticeBox{position:fixed;pointer-events:none;z-index:40;user-select:none;bottom:12px;left:50%;transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;gap:4px;}' +
                    '#ltsLinkBox{position:fixed;pointer-events:none;z-index:40;user-select:none;top:8px;left:50%;transform:translateX(-50%);}' +
                    '#ltsLinkBox.hidden{display:none!important;}' +
                    '#ltsStartBox{position:fixed;pointer-events:none;z-index:40;user-select:none;top:48px;left:50%;transform:translateX(-50%);display:flex;align-items:center;justify-content:center;}' +
                    '#ltsStartBox.hidden{display:none!important;}' +
                    '#ltsMsgBox{position:fixed;pointer-events:none;z-index:40;user-select:none;top:88px;left:50%;transform:translateX(-50%);display:flex;align-items:center;justify-content:center;}' +
                    '#ltsMsgBox.hidden{display:none!important;}' +
                    '.ltsNoticeRow{background:rgba(0,0,0,0.75);color:#fff;padding:4px 10px;border-radius:4px;font-size:12px;line-height:1.4;text-shadow:0 0 6px rgba(0,0,0,0.9);}' +
                    '.ltsLinkMsg{background:rgba(0,0,0,0.85);color:#fff;padding:8px 16px;border-radius:4px;font-size:15px;font-weight:bold;text-shadow:0 0 8px rgba(0,0,0,0.9);}';
            document.head.appendChild(style);
            styleInserted = true;
        }
        noticeBox = document.createElement('div');
        noticeBox.id = 'ltsNoticeBox';
        document.body.appendChild(noticeBox);
        linkBox = document.createElement('div');
        linkBox.id = 'ltsLinkBox';
        linkBox.className = 'hidden';
        document.body.appendChild(linkBox);
        startBox = document.createElement('div');
        startBox.id = 'ltsStartBox';
        startBox.className = 'ltsLinkMsg hidden';
        document.body.appendChild(startBox);
        msgBox = document.createElement('div');
        msgBox.id = 'ltsMsgBox';
        msgBox.className = 'ltsLinkMsg hidden';
        document.body.appendChild(msgBox);
    }
    function showVanishNotice(name) {
        ensureDom();
        if (!noticeBox)
            return;
        var box = noticeBox; // 以降 box は null でない（ensureDom で生成済み）
        // 同時表示は最大3件。4件目追加時に最古の行とそのタイマーを先に削除
        if (box.children.length >= 3) {
            var oldest = box.children[0];
            var oldTimer = parseInt(oldest.getAttribute('data-timer') || '0', 10);
            if (oldTimer)
                clearTimeout(oldTimer);
            var oldIdx = vanishTimers.indexOf(oldTimer);
            if (oldIdx >= 0)
                vanishTimers.splice(oldIdx, 1);
            box.removeChild(oldest);
        }
        var row = document.createElement('div');
        row.className = 'ltsNoticeRow';
        row.textContent = name + '消失'; // textContent で設定（innerHTML は使わない）
        box.appendChild(row);
        var timer = setTimeout(function () {
            if (row.parentNode === box) {
                box.removeChild(row);
            }
            var idx = vanishTimers.indexOf(timer);
            if (idx >= 0)
                vanishTimers.splice(idx, 1);
        }, C.VANISH_NOTICE_SEC * 1000);
        row.setAttribute('data-timer', String(timer));
        vanishTimers.push(timer);
    }
    function showLinkNotice(state) {
        ensureDom();
        if (!linkBox)
            return;
        // 同じ state の再呼び出しは何もしない。別の state なら文言を差し替える
        if (linkState === state)
            return;
        var text;
        if (state === 'lost') {
            text = '通信が途切れました';
        }
        else if (state === 'kicked') {
            text = '通信が切断されました';
        }
        else {
            text = 'ホストとの接続が失われました';
        }
        linkBox.textContent = text;
        linkBox.classList.remove('hidden');
        linkState = state;
    }
    function hideLinkNotice() {
        if (!linkBox)
            return;
        linkBox.classList.add('hidden');
        linkState = null;
    }
    // 開始予告ボックスの表示/非表示。sec が null なら非表示にしてテキストを空にする。
    function setStartNotice(sec) {
        ensureDom();
        if (!startBox)
            return;
        if (sec === null) {
            startBox.classList.add('hidden');
            startBox.textContent = '';
        }
        else {
            startBox.textContent = sec + '秒後に次のゲームを開始します。';
            startBox.classList.remove('hidden');
        }
    }
    function clearNotices() {
        // startBox の非表示（DOM 未生成でも例外を出さない。noticeBox の早期returnより前に置く）
        if (startBox) {
            startBox.classList.add('hidden');
            startBox.textContent = '';
        }
        // DOM 未生成でも例外を出さない（何もしない）
        if (!noticeBox || !linkBox)
            return;
        vanishTimers.forEach(function (t) { clearTimeout(t); });
        vanishTimers = [];
        noticeBox.innerHTML = '';
        hideLinkNotice();
    }
    // 開始時の名前検証メッセージ。4000ms で自動非表示（textContent で設定、innerHTML は使わない）。
    function showMessage(text) {
        ensureDom();
        if (!msgBox)
            return;
        // 直前のタイマーがあれば破棄してから新しいタイマーを張る
        if (msgBoxTimer !== null) {
            clearTimeout(msgBoxTimer);
            msgBoxTimer = null;
        }
        msgBox.textContent = text;
        msgBox.classList.remove('hidden');
        msgBoxTimer = setTimeout(function () {
            msgBoxTimer = null;
            if (msgBox) {
                msgBox.classList.add('hidden');
                msgBox.textContent = '';
            }
        }, 4000);
    }
    // 開始時の名前検証メッセージを非表示にする。DOM 未生成なら何もしない（例外なし・冪等）。
    // ensureDom は呼ばない。msgBoxTimer があれば破棄し、msgBox があれば hidden を付けて textContent を空にする。
    function hideMessage() {
        if (msgBoxTimer !== null) {
            clearTimeout(msgBoxTimer);
            msgBoxTimer = null;
        }
        if (msgBox) {
            msgBox.classList.add('hidden');
            msgBox.textContent = '';
        }
    }
    /* ---------------- ホスト控室パネル：エラー文言 ---------------- */
    // netlobby.ts / peerlink.ts が出しうる error 文字列に対応する表示文言（ui.ts 内非公開関数）
    function hostErrorText(code) {
        switch (code) {
            case 'closed': return '控室は既に閉じています';
            case 'not-open': return '控室の準備ができていません';
            case 'no-guests': return 'ゲストが参加していません';
            case 'too-many-guests': return '参加人数の設定が、ゲストの人数より少ないです。人数を増やしてください';
            case 'unavailable-id': return '部屋コードが重複しました。もう一度お試しください';
            case 'signaling-disconnected': return '通信サーバーとの接続が切れました。開設をやめて、もう一度お試しください';
            case 'disconnected': return '通信が切断されました';
            case 'network': return 'ネットワークエラーが発生しました';
            default: return '通信エラーが発生しました（「' + code + '」）';
        }
    }
    /* ---------------- ゲスト控室パネル：エラー文言 ---------------- */
    // peerlink.ts onError / netsession.createGuest の onJoinResult reason に対応する表示文言
    function guestErrorText(code) {
        if (code === null)
            return '';
        switch (code) {
            case 'invalid-room': return '部屋コードが正しくありません';
            case 'invalid-name': return '名前が使えません（空白は不可。全角は6文字まで）';
            case 'host-lost': return 'ホストとの接続が失われました';
            case 'join-failed': return '参加に失敗しました';
            case 'version': return 'ゲームのバージョンが違います';
            case 'full': return '部屋が満席です';
            case 'started': return 'すでに試合が始まっています';
            // 段階7-B7: 保留中の参加要求が重複名で拒否されたとき
            case 'duplicate': return '同じ名前のユーザーが既に参加しています。';
            case 'closed': return '部屋は閉じています';
            case 'peer-unavailable': return '部屋が見つかりません。コードを確認してください';
            // 段階7-3c: 接続失敗系はすべて「接続できません」（host-lost は参加成立後の切断なので除く）
            case 'connect-failed':
            case 'timeout':
            case 'network':
            case 'server-error':
            case 'socket-error':
            case 'socket-closed':
            case 'disconnected':
            case 'webrtc':
                return '接続できません';
            case 'connect-timeout':
                return '接続できません(同じネットワークの端末同士の場合は、ブラウザの「付近のデバイス」の許可を確認してください)';
            default: return '通信エラーが発生しました（「' + code + '」）';
        }
    }
    /* ---------------- ホスト控室パネル：クリップボードコピー ---------------- */
    // コピーボタンの既定テキスト（#hostCopyBtn の初期テキストと index.html で「コピー」）
    var COPY_BTN_TEXT = 'コピー';
    // コピーボタン一時表示のタイマー ID（連打対策で保持し、hideHostPanel でも破棄する）
    var copyBtnTimer = null;
    function setCopyBtnText(text) {
        // 直前のタイマーを破棄してから新しいタイマーを張る（連打対策）
        if (copyBtnTimer !== null) {
            clearTimeout(copyBtnTimer);
            copyBtnTimer = null;
        }
        els.hostCopyBtn.textContent = text;
        copyBtnTimer = setTimeout(function () {
            els.hostCopyBtn.textContent = COPY_BTN_TEXT;
            copyBtnTimer = null;
        }, 1500);
    }
    function copyHostRoomCode() {
        var code = els.hostRoomCode.value;
        if (!code)
            return;
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            navigator.clipboard.writeText(code).then(function () {
                setCopyBtnText('コピーしました');
            }, function () {
                // clipboard.writeText が失敗した → フォールバック
                tryCopyFallback();
            });
        }
        else {
            tryCopyFallback();
        }
        function tryCopyFallback() {
            els.hostRoomCode.select();
            try {
                if (document.execCommand('copy')) {
                    setCopyBtnText('コピーしました');
                }
                else {
                    setCopyBtnText('Ctrl+C でコピー');
                }
            }
            catch (e) {
                setCopyBtnText('Ctrl+C でコピー');
            }
        }
    }
    /* ---------------- ホスト控室パネル：表示制御 ---------------- */
    function showHostPanel() {
        els.hostPanel.classList.remove('hidden');
        els.startBtn.classList.add('hidden');
        els.onlineHostBtn.classList.add('hidden');
        els.onlineGuestBtn.classList.add('hidden');
    }
    function hideHostPanel() {
        // コピー表示のタイマーが残っていれば破棄し、ボタン文字を既定に戻す
        if (copyBtnTimer !== null) {
            clearTimeout(copyBtnTimer);
            copyBtnTimer = null;
        }
        els.hostCopyBtn.textContent = COPY_BTN_TEXT;
        els.hostPanel.classList.add('hidden');
        els.startBtn.classList.remove('hidden');
        els.onlineHostBtn.classList.remove('hidden');
        els.onlineGuestBtn.classList.remove('hidden');
        els.hostRoomCode.value = '';
        els.hostStatus.textContent = '';
        els.hostError.textContent = '';
        els.hostGuestList.innerHTML = '';
        els.hostStartBtn.disabled = true;
        // ホストカウントダウンをクリアし、保持値も戻す
        els.hostCountdown.textContent = '';
        heldHostCountdown = null;
    }
    function updateHostPanel(state) {
        // a) 部屋コード
        els.hostRoomCode.value = state.roomId !== null ? state.roomId : '';
        // b) 状態文言（NetHostLobbyState['status'] の全6値を列挙して網羅。文言の組み立ては LTS.netutil に委譲）
        els.hostStatus.textContent = LTS.netutil.buildHostStatusText(state);
        // c) エラー文言
        els.hostError.textContent = state.error !== null ? hostErrorText(state.error) : '';
        // d) ゲスト一覧（li を作り直し、表示は「スロット名: ゲスト名」。ゲスト名は textContent で設定）
        els.hostGuestList.innerHTML = '';
        state.guests.forEach(function (guest, k) {
            var li = document.createElement('li');
            // ゲスト k は players[k+1] を担当。slotLabel は 0 始まり添字を受け取り、1 始まりの表示番号を返す
            li.textContent = slotLabel(k + 1) + ': ' + guest.name; // innerHTML は使わない（XSS 防止）
            els.hostGuestList.appendChild(li);
        });
        // e) 開始ボタンの disabled: status==='open' かつ guests.length>=1 のときだけ false
        els.hostStartBtn.disabled = !(state.status === 'open' && state.guests.length >= 1);
    }
    // ホストカウントダウン表示。値が同じときは DOM を更新しない（毎フレーム呼ばれるため）。
    // sec が null のときはテキストを空にする。
    function setHostCountdown(sec) {
        if (heldHostCountdown === sec)
            return;
        heldHostCountdown = sec;
        if (sec === null) {
            els.hostCountdown.textContent = '';
        }
        else {
            els.hostCountdown.textContent = sec + '秒後に次のゲームを開始します。';
        }
    }
    /* ---------------- ゲスト控室パネル：表示制御 ---------------- */
    function showGuestPanel() {
        els.guestPanel.classList.remove('hidden');
        els.startBtn.classList.add('hidden');
        els.onlineHostBtn.classList.add('hidden');
        els.onlineGuestBtn.classList.add('hidden');
        // ゲスト控室表示中は設定欄（人数・個性・プレイヤー行）を非表示にする
        els.globalRow.classList.add('hidden');
        els.rows.classList.add('hidden');
        // 入力欄と参加ボタンを有効にし、ステータス・エラーを空にする（待機状態）。値は残す。
        els.guestRoomCode.disabled = false;
        els.guestControl.disabled = false;
        els.guestJoinBtn.disabled = false;
        els.guestStatus.textContent = '';
        els.guestError.textContent = '';
    }
    function hideGuestPanel() {
        els.guestPanel.classList.add('hidden');
        els.startBtn.classList.remove('hidden');
        els.onlineHostBtn.classList.remove('hidden');
        els.onlineGuestBtn.classList.remove('hidden');
        // ゲスト控室非表示時に設定欄を元に戻す
        els.globalRow.classList.remove('hidden');
        els.rows.classList.remove('hidden');
        // 開始予告ボックスを非表示にする（DOM 未生成でも例外を出さない）
        if (startBox) {
            startBox.classList.add('hidden');
            startBox.textContent = '';
        }
        els.guestStatus.textContent = '';
        els.guestError.textContent = '';
        // 入力欄と参加ボタンを有効に戻す。値は残してよい。
        els.guestRoomCode.disabled = false;
        els.guestControl.disabled = false;
        els.guestJoinBtn.disabled = false;
    }
    function updateGuestPanel(state) {
        // f-1) ping 表示の遅延生成（最初の1回だけ。以降は同じ要素を使い回す）
        if (guestPingBox === null || guestPingLabel === null) {
            guestPingBox = document.createElement('div');
            guestPingBox.style.display = 'inline-flex';
            guestPingBox.style.alignItems = 'flex-end';
            guestPingBox.style.gap = '2px';
            var bi = 0;
            while (bi < 4) {
                var bar = document.createElement('span');
                bar.style.width = '4px';
                bar.style.height = PING_BAR_HEIGHTS[bi] + 'px';
                bar.style.backgroundColor = PING_BAR_OFF;
                guestPingBars.push(bar);
                guestPingBox.appendChild(bar);
                bi++;
            }
            guestPingLabel = document.createElement('span');
            guestPingLabel.style.marginLeft = '6px';
            guestPingBox.appendChild(guestPingLabel);
            // 親要素は控室パネル(#guestPanel)。既存の最後の子要素（参加/やめるボタン行）の後ろに追加し、
            // 既存の文言・要素・表示ロジックを変更しない。待機中だけ表示される補足情報のため末尾が適切。
            els.guestPanel.appendChild(guestPingBox);
        }
        // a) 状態文言（NetGuestLobbyState['status'] の全6値を列挙して網羅）
        var statusText;
        if (state.status === 'connecting') {
            statusText = '接続しています…';
        }
        else if (state.status === 'joining') {
            statusText = '参加手続き中…';
        }
        else if (state.status === 'waiting') {
            statusText = 'ホストの開始を待っています…';
        }
        else if (state.status === 'playing') {
            statusText = '試合を開始します…';
        }
        else if (state.status === 'failed') {
            statusText = '参加に失敗しました';
        }
        else if (state.status === 'closed') {
            statusText = '参加をやめました';
        }
        else {
            statusText = '';
        }
        els.guestStatus.textContent = statusText;
        // b) エラー文言
        els.guestError.textContent = guestErrorText(state.error);
        // d) ゲスト名簿の描画（#guestRoster）。roster が空のときは li を作らない。
        els.guestRoster.innerHTML = '';
        state.roster.forEach(function (name, i) {
            var li = document.createElement('li');
            // ゲスト i は players[i] を担当。slotLabel は 0 始まり添字を受け取り、1 始まりの表示番号を返す。
            // ホストが プレイヤー1（i===0 の roster[0] はホスト名）となりうる。
            li.textContent = slotLabel(i) + ': ' + name; // innerHTML は使わない（外部由来の文字列は textContent で設定）
            els.guestRoster.appendChild(li);
        });
        // e) 開始予告の表示/非表示
        setStartNotice(state.startNoticeSec);
        // c) 入力欄・操作選択・参加ボタンの disabled
        // connecting/joining/waiting/playing は disabled、failed/closed は有効（失敗後に入力し直して再挑戦できる）
        var disabled = (state.status === 'connecting' || state.status === 'joining' || state.status === 'waiting' || state.status === 'playing');
        els.guestRoomCode.disabled = disabled;
        els.guestControl.disabled = disabled;
        els.guestJoinBtn.disabled = disabled;
        // f-2) ping 表示の更新（waiting のときだけ表示。それ以外は非表示）
        // state.pingMs が undefined でも describePing は null 扱いで落ちない（LTS.netutil は index.html で netutil.js より前に読み込まれる）
        var desc = LTS.netutil.describePing(state.pingMs);
        if (state.status === 'waiting') {
            var pi = 0;
            while (pi < 4) {
                guestPingBars[pi].style.backgroundColor = (pi < desc.bars) ? PING_BAR_ON : PING_BAR_OFF;
                pi++;
            }
            guestPingLabel.textContent = desc.label;
            guestPingBox.style.display = 'inline-flex';
        }
        else {
            guestPingBox.style.display = 'none';
        }
    }
    // 段階7-B7: ゲスト名（#guestName は span）を textContent に設定する
    function setGuestName(name) {
        els.guestName.textContent = name;
    }
    return {
        init: init,
        getSettings: getSettings,
        showLobby: showLobby,
        showStage: showStage,
        setResult: setResult,
        showResult: showResult,
        hideResult: hideResult,
        recordWin: recordWin,
        setJoined: setJoined,
        showVanishNotice: showVanishNotice,
        showLinkNotice: showLinkNotice,
        hideLinkNotice: hideLinkNotice,
        clearNotices: clearNotices,
        showMessage: showMessage,
        hideMessage: hideMessage,
        setRetryVisible: setRetryVisible,
        /* ホスト控室パネル（段階5-10b-3-3c） */
        showHostPanel: showHostPanel,
        hideHostPanel: hideHostPanel,
        updateHostPanel: updateHostPanel,
        setHostCountdown: setHostCountdown,
        /* ゲスト控室パネル（段階5-10b-3-4b） */
        showGuestPanel: showGuestPanel,
        hideGuestPanel: hideGuestPanel,
        updateGuestPanel: updateGuestPanel,
        setGuestName: setGuestName,
        /* ダイアログ（段階6-9a） */
        showDialog: showDialog,
        closeDialog: closeDialog
    };
    /* ---------------- ダイアログ（段階6-9a：遅延DOM生成）--------------- */
    // ダイアログ DOM を1つだけ遅延生成する。すでに生成済みなら何もしない。
    function ensureDialogDom() {
        if (dialogEl)
            return;
        var overlay = document.createElement('div');
        overlay.id = 'ltsDialogOverlay';
        overlay.className = 'dialog-overlay hidden';
        var panel = document.createElement('div');
        panel.className = 'dialog-panel';
        var msg = document.createElement('div');
        msg.id = 'ltsDialogMessage';
        msg.className = 'dialog-message';
        var btns = document.createElement('div');
        btns.id = 'ltsDialogButtons';
        btns.className = 'dialog-buttons';
        panel.appendChild(msg);
        panel.appendChild(btns);
        overlay.appendChild(panel);
        document.body.appendChild(overlay);
        dialogEl = overlay;
    }
    // message は textContent で設定。buttons は opts.buttons の順に作成し、
    // primary は neon-btn、それ以外は neon-btn secondary とする。
    // すでにダイアログが開いていれば、古い方は onChoose を呼ばずに閉じて置き換える。
    // buttons が空なら何もしない（例外なし）。
    function showDialog(opts) {
        if (!opts.buttons || opts.buttons.length === 0)
            return;
        // 置き換え：古いダイアログは onChoose を呼ばずに閉じる
        closeDialog();
        ensureDialogDom();
        if (!dialogEl)
            return;
        dialogEl.classList.remove('hidden');
        var msgEl = document.getElementById('ltsDialogMessage');
        var btnContainer = document.getElementById('ltsDialogButtons');
        // ensureDialogDom で生成済みのため null はありえない
        if (!msgEl || !btnContainer)
            return;
        msgEl.textContent = opts.message;
        btnContainer.innerHTML = '';
        var b = 0;
        while (b < opts.buttons.length) {
            var spec = opts.buttons[b];
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.textContent = spec.label;
            if (spec.primary === true) {
                btn.className = 'neon-btn';
            }
            else {
                btn.className = 'neon-btn secondary';
            }
            (function (index) {
                btn.addEventListener('click', function () {
                    closeDialog();
                    if (opts.onChoose)
                        opts.onChoose(index);
                });
            })(b);
            btnContainer.appendChild(btn);
            b++;
        }
    }
    // 開いていなければ何もしない。冪等。
    function closeDialog() {
        if (!dialogEl)
            return;
        dialogEl.classList.add('hidden');
        var msgEl = document.getElementById('ltsDialogMessage');
        if (msgEl)
            msgEl.textContent = '';
        var btnContainer = document.getElementById('ltsDialogButtons');
        if (btnContainer)
            btnContainer.innerHTML = '';
    }
})();
//# sourceMappingURL=ui.js.map