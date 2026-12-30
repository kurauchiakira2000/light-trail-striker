"use strict";
/* ============================================================
 * usersui.ts - ユーザー管理画面コンポーネント（段階7-B3b：未使用・挙動不変）
 *  buildView(): 純関数。DOM・時計・乱数に触れない。例外を投げない。
 *  create()/show()/hide()/destroy(): DOM 操作（ブラウザのみ。node では create を呼ばない）。
 *  依存: LTS.netutil (nameKey)、LTS.users (errorText)。store とダイアログは引数で受け取る。
 *  localStorage と console は使わない。パスワードを変数に保持し続けない。
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.usersui = (function () {
    'use strict';
    // netutil.js と users.js は usersui.js の直前に読み込まれる（index.html の script 順）
    var netutil = LTS.netutil; // LTS.Netutil。usersui.js 読込時点で既に存在する
    var users = LTS.users; // LTS.UsersModule。usersui.js 読込時点で既に存在する
    // ================= buildView（純関数） =================
    // 入力を書き換えず、戻り値は常に新しいオブジェクト。DOM・時計・乱数に触れない。
    function buildView(input) {
        var state = input.state;
        var filtered = input.filtered;
        var rawSelected = input.selected;
        var screen = input.screen;
        var names = state.names;
        var joined = state.joined;
        var mode = state.mode;
        var busy = state.busy;
        var maxJoined = state.maxJoined;
        // 選択の解決: state.names に同一の nameKey を持つ名前がなければ null
        var selected = null;
        if (rawSelected !== null) {
            var sk = netutil.nameKey(rawSelected); // rawSelected はここで string に絞り込まれる
            var i = 0;
            while (i < names.length) {
                if (netutil.nameKey(names[i]) === sk) {
                    selected = rawSelected;
                    break;
                }
                i = i + 1;
            }
        }
        // 指定した名前が参加中か（nameKey で同一性判定）
        function isJoinedName(name) {
            var nk = netutil.nameKey(name);
            var j = 0;
            while (j < joined.length) {
                if (netutil.nameKey(joined[j].name) === nk)
                    return true;
                j = j + 1;
            }
            return false;
        }
        var selectedJoined = selected !== null && isJoinedName(selected);
        var joinedLen = joined.length;
        var hasSpace = joinedLen < maxJoined;
        // rows: filtered の各名前
        var rows = [];
        var r = 0;
        while (r < filtered.length) {
            var nm = filtered[r];
            rows.push({
                name: nm,
                joined: isJoinedName(nm),
                selected: selected !== null && netutil.nameKey(nm) === netutil.nameKey(selected) // selected は string に絞り込み済み
            });
            r = r + 1;
        }
        // joinedRows: 参加順のコピー（外部書き換えの影響を受けない新しい配列）
        var joinedRows = [];
        var j = 0;
        while (j < joined.length) {
            joinedRows.push({ name: joined[j].name, guest: joined[j].guest });
            j = j + 1;
        }
        // password 画面で selected が null になる場合は main
        var viewScreen = screen;
        if (viewScreen === 'password' && selected === null) {
            viewScreen = 'main';
        }
        // message: 優先順 offline > loading > busy
        var message;
        if (mode === 'offline') {
            message = 'Google Apps Scriptに接続できないため、ゲストのみでプレイできます。';
        }
        else if (mode === 'loading') {
            message = 'ユーザー一覧を読み込んでいます…';
        }
        else if (busy === true) {
            message = '通信中です…';
        }
        else {
            message = '';
        }
        var online = mode === 'online';
        var notBusy = busy !== true;
        var enabled = {
            list: online,
            filter: online,
            newUser: online && notBusy,
            join: online && notBusy && selected !== null && !selectedJoined && hasSpace,
            changePassword: online && notBusy && selected !== null,
            remove: online && notBusy && selected !== null && !selectedJoined,
            guest: hasSpace, // mode と busy に関係なく、定員に空きがあれば true
            goLobby: joinedLen >= 1,
            submit: online && notBusy
        };
        return {
            rows: rows,
            joinedRows: joinedRows,
            selected: selected,
            screen: viewScreen,
            message: message,
            enabled: enabled
        };
    }
    // ================= DOM（ブラウザのみ。node では create を呼ばない） =================
    var el = null; // #users section
    var destroyed = false; // destroy 後は true。以後の done では何もしない。
    var errorEl = null; // 共通エラー表示
    // メイン画面
    var messageEl = null;
    var filterInput = null;
    var joinedListEl = null;
    var rowsListEl = null;
    var selectedArea = null;
    var selNameEl = null;
    var selPassInput = null;
    var btnJoin = null;
    var btnChangePassword = null;
    var btnRemove = null;
    // 登録画面
    var screenRegister = null;
    var regNameInput = null;
    var regPassInput = null;
    var regConfirmInput = null;
    var btnRegister = null;
    var btnRegBack = null;
    // パスワード変更画面
    var screenPassword = null;
    var curPassInput = null;
    var newPassInput = null;
    var newConfirmInput = null;
    var btnChange = null;
    var btnPwBack = null;
    // 下部共通ボタン
    var btnNewUser = null;
    var btnGuest = null;
    var btnGoLobby = null;
    var currentSelected = null;
    var currentScreen = 'main';
    var composing = false; // IME 変換中は true（Enter の変換中無視に使用）
    function ensureDom() {
        if (el)
            return el;
        var app = document.getElementById('app'); // index.html に #app が存在（create はブラウザのみ呼び出し）
        el = document.createElement('section');
        el.id = 'users';
        el.className = 'screen hidden';
        app.appendChild(el);
        return el;
    }
    function clearError() {
        if (errorEl)
            errorEl.textContent = '';
    }
    function showError(code) {
        if (!errorEl)
            return;
        errorEl.textContent = users.errorText(code);
    }
    function clearPasswords() {
        if (selPassInput)
            selPassInput.value = '';
        if (regPassInput)
            regPassInput.value = '';
        if (regConfirmInput)
            regConfirmInput.value = '';
        if (curPassInput)
            curPassInput.value = '';
        if (newPassInput)
            newPassInput.value = '';
        if (newConfirmInput)
            newConfirmInput.value = '';
    }
    // DOM は最初に 1 回だけ構築する。再描画では一覧・文言・有効無効のみ書き換える。
    function buildDom() {
        var root = ensureDom();
        root.innerHTML = ''; // 空にする目的のみ innerHTML を使用
        // 共通エラー表示
        errorEl = document.createElement('p');
        errorEl.className = 'users-error';
        root.appendChild(errorEl);
        var wrap = document.createElement('div');
        wrap.className = 'users-wrap';
        root.appendChild(wrap);
        // ---- メイン画面 ----
        var screenMain = document.createElement('div');
        screenMain.className = 'users-panel users-main';
        wrap.appendChild(screenMain);
        var title = document.createElement('h2');
        title.className = 'users-title';
        title.textContent = 'ユーザー管理';
        screenMain.appendChild(title);
        messageEl = document.createElement('p');
        messageEl.className = 'users-message';
        screenMain.appendChild(messageEl);
        // 参加中の一覧（各行に「参加取消」）
        var joinedSection = document.createElement('div');
        joinedSection.className = 'users-section';
        var joinedLabel = document.createElement('h3');
        joinedLabel.className = 'users-section-title';
        joinedLabel.textContent = '参加中';
        joinedSection.appendChild(joinedLabel);
        joinedListEl = document.createElement('ul');
        joinedListEl.className = 'users-list users-joined-list';
        joinedSection.appendChild(joinedListEl);
        screenMain.appendChild(joinedSection);
        // 絞り込み欄（再描画で作り直さないためフォーカスが外れない）
        var filterSection = document.createElement('div');
        filterSection.className = 'users-section';
        var filterLabel = document.createElement('label');
        filterLabel.className = 'users-label';
        filterLabel.textContent = '名前で絞り込み';
        filterSection.appendChild(filterLabel);
        filterInput = document.createElement('input');
        filterInput.type = 'text';
        filterInput.className = 'users-filter';
        filterInput.autocomplete = 'off';
        filterSection.appendChild(filterInput);
        screenMain.appendChild(filterSection);
        // 登録ユーザー一覧（縦スクロール。参加中の名前の左に「参加」）
        var rowsSection = document.createElement('div');
        rowsSection.className = 'users-section';
        var rowsLabel = document.createElement('h3');
        rowsLabel.className = 'users-section-title';
        rowsLabel.textContent = '登録ユーザー';
        rowsSection.appendChild(rowsLabel);
        var rowsWrap = document.createElement('div');
        rowsWrap.className = 'users-rows-wrap';
        rowsListEl = document.createElement('ul');
        rowsListEl.className = 'users-list users-rows-list';
        rowsWrap.appendChild(rowsListEl);
        rowsSection.appendChild(rowsWrap);
        screenMain.appendChild(rowsSection);
        // 選択中の操作欄（パスワード欄、「参加する」「パスワード変更」「ユーザー削除」）
        selectedArea = document.createElement('div');
        selectedArea.className = 'users-selected';
        var selLabel = document.createElement('p');
        selLabel.className = 'users-label';
        selLabel.textContent = '選択中';
        selectedArea.appendChild(selLabel);
        selNameEl = document.createElement('span');
        selNameEl.className = 'users-selected-name';
        selectedArea.appendChild(selNameEl);
        selPassInput = document.createElement('input');
        selPassInput.type = 'password';
        selPassInput.className = 'users-pass';
        selPassInput.placeholder = 'パスワード';
        selPassInput.autocomplete = 'new-password';
        selectedArea.appendChild(selPassInput);
        btnJoin = document.createElement('button');
        btnJoin.type = 'button';
        btnJoin.className = 'users-btn neon-btn';
        btnJoin.textContent = '参加する';
        selectedArea.appendChild(btnJoin);
        btnChangePassword = document.createElement('button');
        btnChangePassword.type = 'button';
        btnChangePassword.className = 'users-btn neon-btn secondary';
        btnChangePassword.textContent = 'パスワード変更';
        selectedArea.appendChild(btnChangePassword);
        btnRemove = document.createElement('button');
        btnRemove.type = 'button';
        btnRemove.className = 'users-btn neon-btn secondary';
        btnRemove.textContent = 'ユーザー削除';
        selectedArea.appendChild(btnRemove);
        screenMain.appendChild(selectedArea);
        // 下部ボタン（「新規ユーザー」「ゲスト」「控室へ移動」）
        var bottom = document.createElement('div');
        bottom.className = 'users-bottom';
        btnNewUser = document.createElement('button');
        btnNewUser.type = 'button';
        btnNewUser.className = 'users-btn neon-btn users-newuser';
        btnNewUser.textContent = '新規\nユーザー';
        bottom.appendChild(btnNewUser);
        btnGuest = document.createElement('button');
        btnGuest.type = 'button';
        btnGuest.className = 'users-btn neon-btn';
        btnGuest.textContent = 'ゲスト';
        bottom.appendChild(btnGuest);
        btnGoLobby = document.createElement('button');
        btnGoLobby.type = 'button';
        btnGoLobby.className = 'users-btn neon-btn secondary';
        btnGoLobby.textContent = '控室へ移動';
        bottom.appendChild(btnGoLobby);
        screenMain.appendChild(bottom);
        // ---- 登録画面 ----
        screenRegister = document.createElement('div');
        screenRegister.className = 'users-panel users-register hidden';
        wrap.appendChild(screenRegister);
        var regTitle = document.createElement('h2');
        regTitle.className = 'users-title';
        regTitle.textContent = '新規ユーザー登録';
        screenRegister.appendChild(regTitle);
        var regNameLabel = document.createElement('label');
        regNameLabel.className = 'users-label';
        regNameLabel.textContent = 'ユーザー名';
        screenRegister.appendChild(regNameLabel);
        regNameInput = document.createElement('input');
        regNameInput.type = 'text';
        regNameInput.className = 'users-input';
        regNameInput.autocomplete = 'off';
        screenRegister.appendChild(regNameInput);
        var regPassLabel = document.createElement('label');
        regPassLabel.className = 'users-label';
        regPassLabel.textContent = 'パスワード';
        screenRegister.appendChild(regPassLabel);
        regPassInput = document.createElement('input');
        regPassInput.type = 'password';
        regPassInput.className = 'users-input users-pass';
        regPassInput.autocomplete = 'new-password';
        screenRegister.appendChild(regPassInput);
        var regConfirmLabel = document.createElement('label');
        regConfirmLabel.className = 'users-label';
        regConfirmLabel.textContent = 'パスワードの確認';
        screenRegister.appendChild(regConfirmLabel);
        regConfirmInput = document.createElement('input');
        regConfirmInput.type = 'password';
        regConfirmInput.className = 'users-input users-pass';
        regConfirmInput.autocomplete = 'new-password';
        screenRegister.appendChild(regConfirmInput);
        var regBtns = document.createElement('div');
        regBtns.className = 'users-btn-row';
        screenRegister.appendChild(regBtns);
        btnRegister = document.createElement('button');
        btnRegister.type = 'button';
        btnRegister.className = 'users-btn neon-btn';
        btnRegister.textContent = '登録';
        regBtns.appendChild(btnRegister);
        btnRegBack = document.createElement('button');
        btnRegBack.type = 'button';
        btnRegBack.className = 'users-btn neon-btn secondary';
        btnRegBack.textContent = '戻る';
        regBtns.appendChild(btnRegBack);
        // ---- パスワード変更画面 ----
        screenPassword = document.createElement('div');
        screenPassword.className = 'users-panel users-password hidden';
        wrap.appendChild(screenPassword);
        var pwTitle = document.createElement('h2');
        pwTitle.className = 'users-title';
        pwTitle.textContent = 'パスワード変更';
        screenPassword.appendChild(pwTitle);
        var curLabel = document.createElement('label');
        curLabel.className = 'users-label';
        curLabel.textContent = '現在のパスワード';
        screenPassword.appendChild(curLabel);
        curPassInput = document.createElement('input');
        curPassInput.type = 'password';
        curPassInput.className = 'users-input users-pass';
        curPassInput.autocomplete = 'current-password';
        screenPassword.appendChild(curPassInput);
        var newLabel = document.createElement('label');
        newLabel.className = 'users-label';
        newLabel.textContent = '新しいパスワード';
        screenPassword.appendChild(newLabel);
        newPassInput = document.createElement('input');
        newPassInput.type = 'password';
        newPassInput.className = 'users-input users-pass';
        newPassInput.autocomplete = 'new-password';
        screenPassword.appendChild(newPassInput);
        var newConfirmLabel = document.createElement('label');
        newConfirmLabel.className = 'users-label';
        newConfirmLabel.textContent = 'パスワードの確認';
        screenPassword.appendChild(newConfirmLabel);
        newConfirmInput = document.createElement('input');
        newConfirmInput.type = 'password';
        newConfirmInput.className = 'users-input users-pass';
        newConfirmInput.autocomplete = 'new-password';
        screenPassword.appendChild(newConfirmInput);
        var pwBtns = document.createElement('div');
        pwBtns.className = 'users-btn-row';
        screenPassword.appendChild(pwBtns);
        btnChange = document.createElement('button');
        btnChange.type = 'button';
        btnChange.className = 'users-btn neon-btn';
        btnChange.textContent = '変更';
        pwBtns.appendChild(btnChange);
        btnPwBack = document.createElement('button');
        btnPwBack.type = 'button';
        btnPwBack.className = 'users-btn neon-btn secondary';
        btnPwBack.textContent = '戻る';
        pwBtns.appendChild(btnPwBack);
    }
    function setSelected(name) {
        currentSelected = name;
        if (selPassInput)
            selPassInput.value = ''; // 選択の変更でパスワード欄を空にする
        render();
    }
    function showScreen(screen) {
        currentScreen = screen;
        clearError(); // 画面の切り替えでエラー表示を消す
        clearPasswords();
        if (screenMainRef)
            screenMainRef.classList.toggle('hidden', screen !== 'main');
        if (screenRegister)
            screenRegister.classList.toggle('hidden', screen !== 'register');
        if (screenPassword)
            screenPassword.classList.toggle('hidden', screen !== 'password');
        render();
    }
    // screenMain は buildDom のローカル変数のため、ここで参照保持する
    var screenMainRef = null;
    function render() {
        if (destroyed || !el)
            return;
        var state = storeRef.state();
        // mode が前回通知した値から変わったら onModeChange を呼ぶ（非表示中の render でも呼ぶ）
        if (state.mode !== notifiedMode) {
            notifiedMode = state.mode;
            if (onModeChangeRef)
                onModeChangeRef(state.mode);
        }
        var filterText = filterInput ? filterInput.value : '';
        var filtered = storeRef.filterNames(filterText);
        var view = buildView({ state: state, filtered: filtered, selected: currentSelected, screen: currentScreen });
        // currentSelected を view.selected に合わせる（state.names にない場合は null）
        if (currentSelected !== view.selected) {
            currentSelected = view.selected;
            if (selPassInput)
                selPassInput.value = ''; // パスワード欄を空にする
        }
        // currentScreen が view.screen と違う場合は画面を切り替え、パスワード欄を空にする。
        // render を再帰呼び出ししない。エラー表示は消さない。
        if (currentScreen !== view.screen) {
            currentScreen = view.screen;
            clearPasswords();
            if (screenMainRef)
                screenMainRef.classList.toggle('hidden', currentScreen !== 'main');
            if (screenRegister)
                screenRegister.classList.toggle('hidden', currentScreen !== 'register');
            if (screenPassword)
                screenPassword.classList.toggle('hidden', currentScreen !== 'password');
        }
        // 文言
        if (messageEl)
            messageEl.textContent = view.message;
        // 参加中の一覧
        if (joinedListEl) {
            joinedListEl.innerHTML = ''; // 一覧の再構築（innerHTML は空にする目的）
            var j = 0;
            while (j < view.joinedRows.length) {
                var entry = view.joinedRows[j];
                var li = document.createElement('li');
                li.textContent = entry.name;
                var btnLeave = document.createElement('button');
                btnLeave.type = 'button';
                btnLeave.className = 'users-btn neon-btn secondary';
                btnLeave.textContent = '参加取消';
                (function (nm) {
                    btnLeave.addEventListener('click', function (ev) {
                        ev.stopPropagation();
                        if (destroyed)
                            return;
                        clearError();
                        var res = storeRef.leave(nm);
                        if (!res.ok)
                            showError(res.code);
                        render();
                    });
                })(entry.name);
                li.appendChild(btnLeave);
                joinedListEl.appendChild(li);
                j = j + 1;
            }
        }
        // 登録ユーザー一覧
        if (rowsListEl) {
            rowsListEl.innerHTML = ''; // 一覧の再構築（innerHTML は空にする目的）
            var r = 0;
            while (r < view.rows.length) {
                var row = view.rows[r];
                var li = document.createElement('li');
                if (row.selected)
                    li.className = 'selected';
                if (row.joined) {
                    var chip = document.createElement('span');
                    chip.className = 'users-chip';
                    chip.textContent = '参加';
                    li.appendChild(chip);
                }
                var nameSpan = document.createElement('span');
                nameSpan.textContent = row.name;
                li.appendChild(nameSpan);
                li.addEventListener('click', (function (nm) {
                    return function () {
                        if (destroyed)
                            return;
                        clearError(); // 選択を変えたらエラー表示を消す
                        setSelected(currentSelected === nm ? null : nm);
                    };
                })(row.name));
                rowsListEl.appendChild(li);
                r = r + 1;
            }
        }
        // 選択中の操作欄
        if (selectedArea && selNameEl && selPassInput && btnJoin && btnChangePassword && btnRemove) {
            selectedArea.classList.toggle('hidden', currentSelected === null);
            if (currentSelected !== null) {
                selNameEl.textContent = currentSelected;
            }
            btnJoin.disabled = !view.enabled.join;
            btnChangePassword.disabled = !view.enabled.changePassword;
            btnRemove.disabled = !view.enabled.remove;
        }
        // 下部ボタン
        if (btnNewUser)
            btnNewUser.disabled = !view.enabled.newUser;
        if (btnGuest)
            btnGuest.disabled = !view.enabled.guest;
        if (btnGoLobby)
            btnGoLobby.disabled = !view.enabled.goLobby;
        if (btnRegister)
            btnRegister.disabled = !view.enabled.submit;
        if (btnChange)
            btnChange.disabled = !view.enabled.submit;
        if (filterInput)
            filterInput.disabled = !view.enabled.filter;
    }
    // storeRef / showDialogRef / onGoLobbyRef は create で設定される
    var storeRef;
    var showDialogRef;
    var onGoLobbyRef;
    var onQuitRef;
    var onModeChangeRef;
    var notifiedMode = null;
    // サーバー利用不可の共通ダイアログ。リトライで同じ操作を再実行、キャンセルで onQuit を呼ぶ。
    function showUnavailableDialog(retry) {
        var active = document.activeElement;
        if (active instanceof HTMLElement)
            active.blur();
        showDialogRef({
            message: 'サーバーに接続できません。',
            buttons: [{ label: 'リトライ', primary: true }, { label: 'キャンセル' }],
            onChoose: function (index) {
                if (destroyed)
                    return;
                if (index === 0) {
                    retry();
                }
                else {
                    if (onQuitRef)
                        onQuitRef();
                }
            }
        });
    }
    function doJoin() {
        if (currentSelected === null || !selPassInput)
            return;
        clearError(); // 次の操作でエラー表示を消す
        var name = currentSelected;
        var password = selPassInput.value; // ダイアログが閉じるまでの間だけ保持
        selPassInput.value = ''; // 操作の実行直後に空にする（変数に保持し続けない）
        var attempt = function () {
            storeRef.login(name, password, function (r) {
                if (destroyed)
                    return;
                render();
                if (r.ok)
                    return;
                var st = storeRef.state();
                if (r.code === 'unavailable' && st.mode !== 'offline') {
                    showUnavailableDialog(function () { attempt(); });
                }
                else {
                    showError(r.code);
                }
            });
            render(); // 通信を始めた直後に再描画（busy 反映）
        };
        attempt();
    }
    function doRegister() {
        if (!regNameInput || !regPassInput || !regConfirmInput)
            return;
        clearError();
        var name = regNameInput.value;
        var pass = regPassInput.value;
        var confirm = regConfirmInput.value;
        // ユーザー名欄は空にしない（登録成功時と「新規ユーザー」で開く時に空にする）
        regPassInput.value = '';
        regConfirmInput.value = '';
        var attempt = function () {
            storeRef.register(name, pass, confirm, function (r) {
                if (destroyed)
                    return;
                render();
                if (r.ok) {
                    if (regNameInput)
                        regNameInput.value = ''; // 登録成功時にユーザー名を空にする
                    showScreen('main');
                }
                else {
                    var st = storeRef.state();
                    if (r.code === 'unavailable' && st.mode !== 'offline') {
                        showUnavailableDialog(function () { attempt(); });
                    }
                    else {
                        showError(r.code);
                    }
                }
            });
            render();
        };
        attempt();
    }
    function doChangePassword() {
        if (currentSelected === null || !curPassInput || !newPassInput || !newConfirmInput)
            return;
        clearError();
        var name = currentSelected;
        var cur = curPassInput.value;
        var npw = newPassInput.value;
        var conf = newConfirmInput.value;
        curPassInput.value = '';
        newPassInput.value = '';
        newConfirmInput.value = '';
        var attempt = function () {
            storeRef.changePassword(name, cur, npw, conf, function (r) {
                if (destroyed)
                    return;
                render();
                if (r.ok) {
                    showScreen('main');
                    if (messageEl)
                        messageEl.textContent = 'パスワードを変更しました';
                }
                else {
                    var st = storeRef.state();
                    if (r.code === 'unavailable' && st.mode !== 'offline') {
                        showUnavailableDialog(function () { attempt(); });
                    }
                    else {
                        showError(r.code);
                    }
                }
            });
            render();
        };
        attempt();
    }
    function doRemove() {
        if (currentSelected === null || !selPassInput)
            return;
        clearError();
        var name = currentSelected;
        var password = selPassInput.value; // ダイアログが閉じるまでの間だけ保持
        selPassInput.value = '';
        if (password.length < 1) {
            // パスワード欄が空: 送信せず auth_failed の文言を表示
            showError('auth_failed');
            return;
        }
        var attempt = function () {
            storeRef.remove(name, password, function (r) {
                if (destroyed)
                    return;
                render();
                if (r.ok)
                    return;
                var st = storeRef.state();
                if (r.code === 'unavailable' && st.mode !== 'offline') {
                    showUnavailableDialog(function () { attempt(); });
                }
                else if (r.code === 'not_found') {
                    // 削除できたものとして扱い、エラーは表示しない
                }
                else {
                    showError(r.code);
                }
            });
            render(); // 通信を始めた直後に再描画
        };
        showDialogRef({
            message: name + 'を削除しますか？戦績も消去されます。',
            buttons: [{ label: 'はい', primary: true }, { label: 'いいえ' }],
            onChoose: function (index) {
                if (destroyed)
                    return;
                if (index === 0) {
                    // はいの場合だけ削除を実行（パスワードは確認中のみ保持）
                    attempt();
                }
            }
        });
    }
    function doGuest() {
        clearError();
        var res = storeRef.addGuest();
        if (!res.ok)
            showError(res.code);
        render();
    }
    function wireEvents() {
        if (!el)
            return;
        // 絞り込み入力（再描画のみ。input 要素は作り直さないためフォーカスが外れない）
        if (filterInput) {
            filterInput.addEventListener('input', function () {
                if (destroyed)
                    return;
                render();
            });
        }
        // 登録画面
        if (btnRegister)
            btnRegister.addEventListener('click', function () { if (destroyed)
                return; doRegister(); });
        if (btnRegBack)
            btnRegBack.addEventListener('click', function () { if (destroyed)
                return; showScreen('main'); });
        // パスワード変更画面
        if (btnChange)
            btnChange.addEventListener('click', function () { if (destroyed)
                return; doChangePassword(); });
        if (btnPwBack)
            btnPwBack.addEventListener('click', function () { if (destroyed)
                return; showScreen('main'); });
        // 選択中の操作
        if (btnJoin)
            btnJoin.addEventListener('click', function () { if (destroyed)
                return; doJoin(); });
        if (btnChangePassword)
            btnChangePassword.addEventListener('click', function () { if (destroyed)
                return; showScreen('password'); });
        if (btnRemove)
            btnRemove.addEventListener('click', function () { if (destroyed)
                return; doRemove(); });
        // 下部ボタン
        if (btnNewUser)
            btnNewUser.addEventListener('click', function () { if (destroyed)
                return; if (regNameInput)
                regNameInput.value = ''; showScreen('register'); });
        if (btnGuest)
            btnGuest.addEventListener('click', function () { if (destroyed)
                return; doGuest(); });
        if (btnGoLobby)
            btnGoLobby.addEventListener('click', function () {
                if (destroyed)
                    return;
                var st = storeRef.state();
                if (st.busy === true && st.mode === 'online') {
                    storeRef.cancel(); // オンラインで通信中なら取り消してから控室へ
                }
                // mode が loading のときは取り消さない
                onGoLobbyRef();
            });
        // Enter で実行（main はパスワード欄で参加、他の画面は実行ボタン。変換中は無視）
        el.addEventListener('keydown', function (ev) {
            if (destroyed)
                return;
            if (ev.key !== 'Enter')
                return;
            if (ev.isComposing || composing)
                return;
            var active = document.activeElement;
            if (currentScreen === 'main') {
                if (active === selPassInput) {
                    ev.preventDefault();
                    doJoin();
                }
            }
            else if (currentScreen === 'register') {
                if (active === regNameInput || active === regPassInput || active === regConfirmInput) {
                    ev.preventDefault();
                    doRegister();
                }
            }
            else if (currentScreen === 'password') {
                if (active === curPassInput || active === newPassInput || active === newConfirmInput) {
                    ev.preventDefault();
                    doChangePassword();
                }
            }
        });
        el.addEventListener('compositionstart', function () { composing = true; });
        el.addEventListener('compositionend', function () { composing = false; });
    }
    function create(opts) {
        storeRef = opts.store;
        showDialogRef = opts.showDialog;
        onGoLobbyRef = opts.onGoLobby;
        onQuitRef = opts.onQuit;
        onModeChangeRef = opts.onModeChange;
        notifiedMode = null; // 再作成時は最初の render で mode を通知し直す
        destroyed = false;
        currentSelected = null;
        currentScreen = 'main';
        composing = false;
        buildDom();
        // screenMain は buildDom のローカル変数のため、ここで参照保持する
        if (el) {
            var mainPanel = el.querySelector('.users-main');
            screenMainRef = mainPanel instanceof HTMLElement ? mainPanel : null;
        }
        wireEvents();
        return {
            show: show,
            hide: hide,
            destroy: destroy
        };
        function show() {
            if (!el || destroyed)
                return;
            el.classList.remove('hidden');
            render();
            var st = storeRef.state();
            if (st.busy !== true && (st.mode === 'loading' || st.mode === 'online')) {
                var onLoadListDone = function (r) {
                    if (destroyed)
                        return;
                    render();
                    if (!r.ok) {
                        var st2 = storeRef.state();
                        if (r.code === 'unavailable' && st2.mode !== 'offline') {
                            showUnavailableDialog(function () { storeRef.loadList(onLoadListDone); });
                        }
                        else if (st2.mode !== 'offline' && r.code !== 'cancelled') {
                            showError(r.code);
                        }
                    }
                };
                storeRef.loadList(onLoadListDone);
                render(); // 通信を始めた直後に再描画（busy 反映）
            }
        }
        function hide() {
            if (!el)
                return;
            el.classList.add('hidden');
            clearPasswords(); // hide でパスワード欄を空にする。通信は取り消さない。
        }
        function destroy() {
            destroyed = true;
            if (el && el.parentNode)
                el.parentNode.removeChild(el);
            el = null;
            screenMainRef = null;
            errorEl = null;
            messageEl = null;
            filterInput = null;
            joinedListEl = null;
            rowsListEl = null;
            selectedArea = null;
            selNameEl = null;
            selPassInput = null;
            btnJoin = null;
            btnChangePassword = null;
            btnRemove = null;
            screenRegister = null;
            regNameInput = null;
            regPassInput = null;
            regConfirmInput = null;
            btnRegister = null;
            btnRegBack = null;
            screenPassword = null;
            curPassInput = null;
            newPassInput = null;
            newConfirmInput = null;
            btnChange = null;
            btnPwBack = null;
            btnNewUser = null;
            btnGuest = null;
            btnGoLobby = null;
            // store は破棄しない（呼び出し側が所有）
        }
    }
    return { buildView: buildView, create: create };
})();
//# sourceMappingURL=usersui.js.map