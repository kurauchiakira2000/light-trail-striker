"use strict";
/* ============================================================
 * transport.js - メモリ内トランスポート（通信用。段階4で障害注入対応）
 *  LoopbackHub を介してホストとクライアント間でメッセージをやり取りする。
 *  実際のネットワークは介さず、メモリ上のキューでシミュレートする。
 *  setFault / stall / disconnect / clearFaults / frameTick で、
 *  遅延・ジッタ・欠落・バースト停止・切断を決定論的に注入できる。
 *  障害を指定しなければ従来と完全に同じ挙動（deliverAt=now で即時配信）。
 * ============================================================ */
window.LTS = window.LTS || {};
LTS.transport = (function () {
    'use strict';
    // mulberry32: 32bit シード付き擬似乱数ジェネレータ（Hub 内障害用専用。LTS.rng は使わない）
    function mulberry32(s) {
        return function () {
            s |= 0;
            s = (s + 0x6D2B79F5) | 0;
            var t = Math.imul(s ^ (s >>> 15), 1 | s);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }
    // ホスト宛てキューとクライアント宛てキュー。
    // メッセージは send 時点で JSON.stringify して文字列で保持し、
    // 配信時に JSON.parse して渡す。これにより送信後に送信側がオブジェクトを
    // 書き換えても受信側に影響せず、同一参照が渡らない。
    var hostToHostQueue = []; // ホスト宛て
    var clientToClientQueue = []; // クライアント宛て
    var nextPeerId = 1; // 次に発行する peerId（1 から連番）
    var peerIds = []; // 接続済み peerId の一覧（昇順に保つ）
    var hostOnMessage = undefined;
    var clientCallbacks = {};
    // 新しい LoopbackHub インスタンスを作成する。
    // 毎回独立したキュー・peerId カウンタ・コールバックを持つ。
    function createHub(opts) {
        var seed = (opts && opts.seed !== undefined) ? opts.seed : 1;
        var hubRng = mulberry32(seed);
        // ホスト宛てキューとクライアント宛てキュー。
        // 各要素: { peerId, json, deliverAt }。deliverAt は now 以上で配信対象。
        var hostToHostQueue = []; // ホスト宛て (up)
        var clientToClientQueue = []; // クライアント宛て (down)
        var nextPeerId = 1; // 次に発行する peerId（1 から連番）
        var peerIds = []; // 接続済み peerId の一覧（昇順に保つ）
        var disconnected = {}; // 切断済み peerId
        var hostOnMessage = undefined;
        var hostOnPeerClose = undefined;
        var clientCallbacks = {};
        var clientOnClose = {};
        // 障害設定（per peer, per direction）。省略項目は 0。
        var peerFaults = {};
        var defaultFault = {
            up: { delayFrames: 0, jitterFrames: 0, dropRate: 0 },
            down: { delayFrames: 0, jitterFrames: 0, dropRate: 0 }
        };
        // Stall 解除時刻（per peer, per direction）。now < その値の間は配信保留。
        var peerStallUntil = {};
        // 最後に積んだ要素の deliverAt（per peer, per direction）。FIFO 維持用。
        var lastDeliverAt = {};
        // Hub 内部クロック（整数、初期値0）。frameTick() でインクリメント。pump() は進めない。
        var now = 0;
        // 指定ピア・方向の FaultSpec を取得
        function getFault(peerId, dir) {
            var pf = peerFaults[peerId];
            if (pf) {
                return pf[dir];
            }
            return defaultFault[dir];
        }
        // 指定ピアが接続中か（peerIds にあり、かつ未切断）
        function isConnected(peerId) {
            return peerIds.indexOf(peerId) >= 0 && !disconnected[peerId];
        }
        // 指定ピア・方向の deliverAt を計算する。破棄の場合は {drop: true} を返す。
        function computeDeliverAt(peerId, dir) {
            var fault = getFault(peerId, dir);
            var dropRate = fault.dropRate || 0;
            if (dropRate > 0 && hubRng() < dropRate) {
                return { deliverAt: 0, drop: true };
            }
            var delayFrames = fault.delayFrames || 0;
            var jitterFrames = fault.jitterFrames || 0;
            var base = now + delayFrames + (jitterFrames > 0 ? Math.floor(hubRng() * (jitterFrames + 1)) : 0);
            var last = lastDeliverAt[peerId] ? lastDeliverAt[peerId][dir] : 0;
            var deliverAt = Math.max(base, last);
            var stallUntil = peerStallUntil[peerId] ? peerStallUntil[peerId][dir] : 0;
            deliverAt = Math.max(deliverAt, stallUntil);
            if (!lastDeliverAt[peerId]) {
                lastDeliverAt[peerId] = { up: 0, down: 0 };
            }
            lastDeliverAt[peerId][dir] = deliverAt;
            return { deliverAt: deliverAt, drop: false };
        }
        // 指定ピア・方向の要素が今配信可能か
        function isDeliverableNow(deliverAt, peerId, dir) {
            if (deliverAt > now)
                return false;
            var stallUntil = peerStallUntil[peerId] ? peerStallUntil[peerId][dir] : 0;
            if (now < stallUntil)
                return false;
            return true;
        }
        // 指定ピアへ送信（クライアント宛てキューに積む）。存在しない/切断 peerId なら何もしない。
        function hostSend(peerId, msg) {
            if (!isConnected(peerId)) {
                return;
            }
            var result = computeDeliverAt(peerId, 'down');
            if (result.drop) {
                return;
            }
            clientToClientQueue.push({ peerId: peerId, json: JSON.stringify(msg), deliverAt: result.deliverAt });
        }
        // 接続中の全ピアへ送信（昇順）。
        function hostBroadcast(msg) {
            var json = JSON.stringify(msg);
            for (var i = 0; i < peerIds.length; i++) {
                var pid = peerIds[i];
                if (!isConnected(pid))
                    continue;
                var result = computeDeliverAt(pid, 'down');
                if (result.drop)
                    continue;
                clientToClientQueue.push({ peerId: pid, json: json, deliverAt: result.deliverAt });
            }
        }
        // ホスト宛てメッセージのコールバックを設定（1つだけ。後から呼ぶと置き換え）。
        function hostOnMessageSet(cb) {
            hostOnMessage = cb;
        }
        // ホスト側のピア切断コールバックを設定（1つだけ。後から呼ぶと置き換え）。
        function hostOnPeerCloseSet(cb) {
            hostOnPeerClose = cb;
        }
        // 接続済み peerId の昇順配列を返す（新しい配列を返すので、呼び出し側で書き換えても内部に影響しない）。
        function hostPeers() {
            var result = [];
            for (var i = 0; i < peerIds.length; i++) {
                if (!disconnected[peerIds[i]]) {
                    result.push(peerIds[i]);
                }
            }
            return result;
        }
        // 新しいクライアントを接続する。peerId は 1,2,3... と連番で発行する。
        function connect() {
            var peerId = nextPeerId;
            nextPeerId++;
            peerIds.push(peerId);
            peerIds.sort(function (a, b) { return a - b; });
            // デフォルト障害設定をコピー（'all' 設定済みの場合も適用される）
            peerFaults[peerId] = {
                up: { delayFrames: defaultFault.up.delayFrames, jitterFrames: defaultFault.up.jitterFrames, dropRate: defaultFault.up.dropRate },
                down: { delayFrames: defaultFault.down.delayFrames, jitterFrames: defaultFault.down.jitterFrames, dropRate: defaultFault.down.dropRate }
            };
            lastDeliverAt[peerId] = { up: 0, down: 0 };
            peerStallUntil[peerId] = { up: 0, down: 0 };
            var transport = {
                // ホスト宛てキューに {peerId, json} を積む。ハブが peerId を付与するので、
                // msg 内に peerId 項目があっても影響しない（なりすまし不可）。
                send: function (msg) {
                    if (!isConnected(peerId)) {
                        return;
                    }
                    var result = computeDeliverAt(peerId, 'up');
                    if (result.drop) {
                        return;
                    }
                    hostToHostQueue.push({ peerId: peerId, json: JSON.stringify(msg), deliverAt: result.deliverAt });
                },
                // そのクライアント宛てコールバックを設定（1つだけ）。
                onMessage: function (cb) {
                    clientCallbacks[peerId] = cb;
                },
                // クライアント側の切断コールバックを設定（1つだけ。後から呼ぶと置き換え）。
                onClose: function (cb) {
                    clientOnClose[peerId] = cb;
                }
            };
            return { peerId: peerId, transport: transport };
        }
        // キューにあるメッセージを配信し、配信した件数を返す。
        // pump 開始時点でのキューのうち deliverAt<=now のものだけを配信する。
        // 順序は、まずホスト宛て、次にクライアント宛て。各キュー内は送信順を保つ。
        // ピア単位の FIFO: あるピアで1件でも配信不可（未到達またはstall中）なら、そのピアをブロックし、
        // そのピアのその後の要素もすべて未配信に回す。ブロックされていないピアの要素だけ配信する。
        // コールバックが未設定の宛先のメッセージは捨てる（件数には数えない）。
        function pump() {
            // pump 開始時点でのキューのスナップショットを取得してからクリアする。
            var hostSnapshot = [];
            for (var i = 0; i < hostToHostQueue.length; i++) {
                hostSnapshot.push(hostToHostQueue[i]);
            }
            hostToHostQueue.length = 0;
            var clientSnapshot = [];
            for (var i = 0; i < clientToClientQueue.length; i++) {
                clientSnapshot.push(clientToClientQueue[i]);
            }
            clientToClientQueue.length = 0;
            var delivered = 0;
            var hostUndelivered = [];
            var clientUndelivered = [];
            // ピア単位のブロック済み集合（このpump内で配信不可となったピア）
            var blockedPeers = {};
            // まずホスト宛てを配信（ピア単位 FIFO）。
            for (var i = 0; i < hostSnapshot.length; i++) {
                var item = hostSnapshot[i];
                // そのピアがブロック済みか、または配信不可ならブロックして未配信へ
                if (blockedPeers[item.peerId] || !isDeliverableNow(item.deliverAt, item.peerId, 'up')) {
                    blockedPeers[item.peerId] = true;
                    hostUndelivered.push(item);
                    continue;
                }
                // ブロックされていない要素だけ配信。切断済みなら破棄（件数に数えない）。
                if (!isConnected(item.peerId)) {
                    continue;
                }
                if (hostOnMessage) {
                    hostOnMessage(item.peerId, JSON.parse(item.json));
                    delivered++;
                }
                // hostOnMessage が未設定ならホスト宛てメッセージは捨てる（件数に数えない）。
            }
            // 未配信をキューの先頭に戻す（再入分は次の pump へ）。
            hostToHostQueue = hostUndelivered.concat(hostToHostQueue);
            // ブロック済み集合をクリアしてクライアント宛て用に再利用
            blockedPeers = {};
            // 次にクライアント宛てを配信（ピア単位 FIFO）。
            for (var i = 0; i < clientSnapshot.length; i++) {
                var citem = clientSnapshot[i];
                if (blockedPeers[citem.peerId] || !isDeliverableNow(citem.deliverAt, citem.peerId, 'down')) {
                    blockedPeers[citem.peerId] = true;
                    clientUndelivered.push(citem);
                    continue;
                }
                if (!isConnected(citem.peerId)) {
                    continue;
                }
                var cb = clientCallbacks[citem.peerId];
                if (cb) {
                    cb(JSON.parse(citem.json));
                    delivered++;
                }
                // コールバック未設定なら捨てる（件数に数えない）。
            }
            // 未配信をキューの先頭に戻す。
            clientToClientQueue = clientUndelivered.concat(clientToClientQueue);
            return delivered;
        }
        // 両キューの合計未配信件数を返す（保留中も含む）。
        function pendingCount() {
            return hostToHostQueue.length + clientToClientQueue.length;
        }
        // 障害設定を上書きする。target が存在しない peerId なら何もしない。
        // 省略項目は 0。target='all' の場合は全ピア（既存＋将来接続分）に適用。
        function setFault(target, dir, f) {
            var dirs = dir === 'both' ? ['up', 'down'] : [dir];
            var spec = {
                delayFrames: f.delayFrames !== undefined ? f.delayFrames : 0,
                jitterFrames: f.jitterFrames !== undefined ? f.jitterFrames : 0,
                dropRate: f.dropRate !== undefined ? f.dropRate : 0
            };
            var applyToPeer = function (pid) {
                if (!peerFaults[pid]) {
                    peerFaults[pid] = { up: { delayFrames: 0, jitterFrames: 0, dropRate: 0 }, down: { delayFrames: 0, jitterFrames: 0, dropRate: 0 } };
                }
                for (var d = 0; d < dirs.length; d++) {
                    peerFaults[pid][dirs[d]] = { delayFrames: spec.delayFrames, jitterFrames: spec.jitterFrames, dropRate: spec.dropRate };
                }
            };
            if (target === 'all') {
                for (var d = 0; d < dirs.length; d++) {
                    defaultFault[dirs[d]] = { delayFrames: spec.delayFrames, jitterFrames: spec.jitterFrames, dropRate: spec.dropRate };
                }
                for (var i = 0; i < peerIds.length; i++) {
                    var pid = peerIds[i];
                    if (!disconnected[pid]) {
                        applyToPeer(pid);
                    }
                }
            }
            else {
                if (isConnected(target)) {
                    applyToPeer(target);
                }
            }
        }
        // now から frames の間、その方向の配信を保留する。
        function stall(peerId, dir, frames) {
            if (!isConnected(peerId))
                return;
            var dirs = dir === 'both' ? ['up', 'down'] : [dir];
            var until = now + frames;
            if (!peerStallUntil[peerId]) {
                peerStallUntil[peerId] = { up: 0, down: 0 };
            }
            for (var d = 0; d < dirs.length; d++) {
                peerStallUntil[peerId][dirs[d]] = Math.max(peerStallUntil[peerId][dirs[d]], until);
            }
        }
        // そのピアを永久に切断する。
        function disconnect(peerId) {
            if (!isConnected(peerId))
                return;
            var idx = peerIds.indexOf(peerId);
            if (idx >= 0) {
                peerIds.splice(idx, 1);
            }
            disconnected[peerId] = true;
            // キュー内の当該ピアの要素も破棄
            hostToHostQueue = hostToHostQueue.filter(function (item) { return item.peerId !== peerId; });
            clientToClientQueue = clientToClientQueue.filter(function (item) { return item.peerId !== peerId; });
            // 切断時に1回だけコールバックを呼ぶ
            if (hostOnPeerClose) {
                hostOnPeerClose(peerId);
            }
            if (clientOnClose[peerId]) {
                clientOnClose[peerId]();
            }
        }
        // 全ピアの遅延・ジッタ・欠落設定と stall を解除する。切断は元に戻さない。
        function clearFaults() {
            peerFaults = {};
            defaultFault = { up: { delayFrames: 0, jitterFrames: 0, dropRate: 0 }, down: { delayFrames: 0, jitterFrames: 0, dropRate: 0 } };
            peerStallUntil = {};
            // lastDeliverAt は初期化しない（FIFO履歴を維持）
            // disconnected はそのまま（元に戻さない）
        }
        // Hub 内部クロックを 1 進める。
        function frameTick() {
            now++;
        }
        var hub = {
            host: {
                send: hostSend,
                broadcast: hostBroadcast,
                onMessage: hostOnMessageSet,
                onPeerClose: hostOnPeerCloseSet,
                peers: hostPeers
            },
            connect: connect,
            pump: pump,
            pending: pendingCount,
            frameTick: frameTick,
            setFault: setFault,
            stall: stall,
            disconnect: disconnect,
            clearFaults: clearFaults
        };
        return hub;
    }
    return {
        createLoopbackHub: function (opts) {
            return createHub(opts);
        }
    };
})();
//# sourceMappingURL=transport.js.map