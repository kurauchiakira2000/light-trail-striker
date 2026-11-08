"use strict";
/* ============================================================
 * ui.js - 控室（ロビー）/ 結果画面 / 戦績管理
 *  7.1 参加人数(2〜6) / 名前・操作タイプ・ネオンカラー・人間/CPU
 *      戦績（勝利数）表示 / 個性の表示ON/OFF / ゲームスタート
 * ============================================================ */
window.Tron = window.Tron || {};
Tron.ui = (function () {
    'use strict';
    var C = Tron.config;
    var STORE_KEY = 'tron3rd_next_wins_v1';
    var els;
    var rowData = []; // スロット毎の設定（人数変更時も保持）
    var onStartCb = null;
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
                li.innerHTML = n + ' <b>' + w[n] + '</b> 勝';
                els.winsList.appendChild(li);
            });
        }
        // 各行の勝利数も更新
        Array.prototype.forEach.call(document.querySelectorAll('.player-row'), function (row) {
            var nameInput = row.querySelector('.row-name');
            if (!nameInput)
                return;
            var b = row.querySelector('.row-wins b');
            if (b)
                b.textContent = (w[nameInput.value] || 0);
        });
    }
    /* ---------------- プレイヤー行の生成 ---------------- */
    function defaultData(i) {
        var isTouch = Tron.input.isTouch;
        return {
            name: (i === 0 ? 'プレイヤー1' : 'CPU' + i),
            isHuman: i === 0,
            control: (i === 0 && isTouch) ? 'swipe' : C.CONTROLS[i % 6].id,
            colorIdx: i % C.NEON.length
        };
    }
    function controlOptions(selected) {
        return C.CONTROLS.map(function (c) {
            return '<option value="' + c.id + '"' + (c.id === selected ? ' selected' : '') + '>' + c.label + '</option>';
        }).join('');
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
    function buildRows(count) {
        els.rows.innerHTML = '';
        for (var i = 0; i < count; i++) {
            if (!rowData[i])
                rowData[i] = defaultData(i);
            var d = rowData[i];
            var row = document.createElement('div');
            row.className = 'player-row';
            row.style.setProperty('--row-color', C.NEON[d.colorIdx]);
            row.innerHTML =
                '<span class="slot-label">プレイヤー' + (i + 1) + '</span>' +
                    '<input type="text" class="row-name" maxlength="12" value="' + escapeHtml(d.name) + '">' +
                    '<select class="row-control">' + controlOptions(d.control) + '</select>' +
                    '<select class="row-color">' + colorOptions(d.colorIdx) + '</select>' +
                    '<select class="row-type">' +
                    '<option value="human"' + (d.isHuman ? ' selected' : '') + '>人間</option>' +
                    '<option value="cpu"' + (!d.isHuman ? ' selected' : '') + '>CPU</option>' +
                    '</select>' +
                    '<span class="row-wins">勝利 <b>0</b></span>';
            els.rows.appendChild(row);
            bindRow(row, i);
        }
        refreshWins();
    }
    function bindRow(row, i) {
        var nameEl = row.querySelector('.row-name');
        var ctrlEl = row.querySelector('.row-control');
        var colorEl = row.querySelector('.row-color');
        var typeEl = row.querySelector('.row-type');
        nameEl.addEventListener('input', function () {
            rowData[i].name = nameEl.value;
            var w = getWins();
            var b = row.querySelector('.row-wins b');
            if (b)
                b.textContent = String(w[nameEl.value] || 0);
        });
        ctrlEl.addEventListener('change', function () { rowData[i].control = ctrlEl.value; });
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
        typeEl.addEventListener('change', function () {
            var wasHuman = rowData[i].isHuman;
            rowData[i].isHuman = typeEl.value === 'human';
            if (wasHuman !== rowData[i].isHuman) {
                // 既定名のときだけ種別に合わせて付け替える
                var cur = rowData[i].name;
                var defHuman = 'プレイヤー' + (i + 1), defCpu = 'CPU' + i;
                if (cur === defHuman || cur === defCpu) {
                    var nn = rowData[i].isHuman ? defHuman : defCpu;
                    rowData[i].name = nn;
                    nameEl.value = nn;
                    var w = getWins();
                    var b = row.querySelector('.row-wins b');
                    if (b)
                        b.textContent = String(w[nn] || 0);
                }
            }
        });
    }
    /* ---------------- 設定の収集 ---------------- */
    function getSettings() {
        var count = parseInt(els.count.value, 10);
        var players = [];
        for (var i = 0; i < count; i++) {
            var d = rowData[i] || defaultData(i);
            players.push({
                name: d.name || ('プレイヤー' + (i + 1)),
                colorIdx: d.colorIdx,
                control: d.control,
                isHuman: d.isHuman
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
    /* ---------------- 初期化 ---------------- */
    function init(opts) {
        onStartCb = opts.onStart;
        els = {
            lobby: document.getElementById('lobby'),
            stage: document.getElementById('stage'),
            count: document.getElementById('playerCount'),
            showPersonality: document.getElementById('showPersonality'),
            rows: document.getElementById('playerRows'),
            winsList: document.getElementById('winsList'),
            startBtn: document.getElementById('startBtn'),
            result: document.getElementById('resultOverlay'),
            resultText: document.getElementById('resultText'),
            retryBtn: document.getElementById('retryBtn'),
            backBtn: document.getElementById('backLobbyBtn')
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
            showLobby();
            if (Tron.main && Tron.main.stop)
                Tron.main.stop();
        });
        buildRows(parseInt(els.count.value, 10));
        refreshWins();
    }
    return {
        init: init,
        getSettings: getSettings,
        showLobby: showLobby,
        showStage: showStage,
        setResult: setResult,
        showResult: showResult,
        hideResult: hideResult,
        recordWin: recordWin
    };
})();
//# sourceMappingURL=ui.js.map