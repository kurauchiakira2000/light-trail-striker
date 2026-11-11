"use strict";
/* ============================================================
 * driver.js - プレイヤー入力 / AI 判定からコマンド配列を収集する
 * game.ts から LTS.input / LTS.ai への直接参照を排除し、ここで集約する。
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.driver = (function () {
    'use strict';
    // 全プレイヤー分のコマンド（targetDir）を p.id の昇順で返す。
    // p.state === 'ride' のときだけ入力/AI を評価し、それ以外は -1。
    // remote が指定されている場合、remote は人間入力・AI より優先され、
    // take は1frameに1回だけ呼ばれる。ride 以外では take しない
    // (入力が消費されず残るのを防ぐ)。
    function collectCommands(state, remote) {
        var commands = [];
        var C = LTS.config;
        for (var i = 0; i < state.players.length; i++) {
            var p = state.players[i];
            if (p.state !== 'ride') {
                commands.push(-1);
                continue;
            }
            // remote ネットワーク入力が指定され、かつこのプレイヤーを操作対象とする場合は
            // remote から入力を取り出す(人間入力・AI より優先)。
            if (remote && remote.has(p.id)) {
                var rel = remote.take(p.id);
                var targetDir = (rel === 0) ? -1 : (p.dir + (rel < 0 ? 3 : 1)) % 4;
                commands.push(targetDir);
                continue;
            }
            var targetDir = -1;
            if (p.isHuman) {
                var cmd = LTS.input.sample(p.id, p.control);
                if (cmd.dir >= 0)
                    targetDir = cmd.dir;
                else if (cmd.turn)
                    targetDir = (p.dir + (cmd.turn < 0 ? 3 : 1)) % 4;
            }
            else {
                // CPU: セル境界frameのみで判定（AI_BOUNDARY_ONLY=true のとき）
                if (C.AI_BOUNDARY_ONLY && !LTS.rules.atCellBoundary(p)) {
                    commands.push(-1);
                    continue;
                }
                // LTS.ai が存在しない場合のフォールバック：直進を維持
                if (typeof LTS.ai !== 'undefined' && typeof LTS.ai.decide !== 'undefined') {
                    targetDir = LTS.ai.decide(p, state);
                }
                else {
                    targetDir = p.dir; // AI なし: 直進維持
                }
            }
            commands.push(targetDir);
        }
        return commands;
    }
    return {
        collectCommands: collectCommands
    };
})();
//# sourceMappingURL=driver.js.map