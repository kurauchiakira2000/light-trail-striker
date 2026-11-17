"use strict";
/* ============================================================
 * Hub + client(sendAck:false, extrapolate:false) + host(syncEveryFrame:true, ackRequired:false, remoteControl:false) によるローカル単独プレイ用セッション。main.ts から使用。ネットワーク対応時の土台。
 *
 * ホスト端末は毎frame sync のクライアントを介して描画する。
 * 人間入力は driver が直接読む(remote 不使用)。
 *
 * 責務:
 *  - LoopbackHub を介してホストとクライアントを1対1で接続する。
 *  - host.create で GameHost を作り、client.create で GameClient を作る。
 *  - client を host より先に作る(host.create が init を送るため、受信側が先に登録されている必要がある)。
 *  - tick() は hub.pump() → host.tick() → hub.pump() → client.tick() の順で1frame進める。
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.session = (function () {
    'use strict';
    // ゲームセッションを作成する。
    // opts.settings は LTS.game.createGame にそのまま渡す。
    function create(opts) {
        var hub = LTS.transport.createLoopbackHub();
        var conn = hub.connect();
        // client を host より先に作る(host.create が init を送信するため)
        var client = LTS.client.create({
            transport: conn.transport,
            sendAck: false,
            extrapolate: false,
            onEvent: opts.onEvent
        });
        var settings = opts.settings;
        var count = settings.count;
        var ids = [];
        for (var i = 0; i < count; i++) {
            ids.push(i);
        }
        var host = LTS.host.create({
            transport: hub.host,
            settings: settings,
            peers: [{ peerId: conn.peerId, yourIds: ids, syncEveryFrame: true, ackRequired: false, remoteControl: false }]
        });
        // init を配送
        hub.pump();
        // 1frame進める
        function tick() {
            hub.pump();
            host.tick();
            hub.pump();
            client.tick();
        }
        return {
            host: host,
            client: client,
            state: host.state,
            view: client.view,
            tick: tick
        };
    }
    return {
        create: create
    };
})();
//# sourceMappingURL=session.js.map