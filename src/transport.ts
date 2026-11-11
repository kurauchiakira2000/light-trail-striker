/* ============================================================
 * transport.js - メモリ内トランスポート（通信用。未使用・挙動不変）
 *  LoopbackHub を介してホストとクライアント間でメッセージをやり取りする。
 *  実際のネットワークは介さず、メモリ上のキューでシミュレートする。
 *  段階4で遅延・欠落・切断を差し込む位置は pump() である（実装はしない）。
 * ============================================================ */
window.LTS = window.LTS || {};

LTS.transport = (function () {
  'use strict';

  // ホスト宛てキューとクライアント宛てキュー。
  // メッセージは send 時点で JSON.stringify して文字列で保持し、
  // 配信時に JSON.parse して渡す。これにより送信後に送信側がオブジェクトを
  // 書き換えても受信側に影響せず、同一参照が渡らない。
  var hostToHostQueue: { peerId: number; json: string }[] = [];   // ホスト宛て
  var clientToClientQueue: { peerId: number; json: string }[] = [];  // クライアント宛て

  var nextPeerId: number = 1;             // 次に発行する peerId（1 から連番）
  var peerIds: number[] = [];             // 接続済み peerId の一覧（昇順に保つ）
  var hostOnMessage: ((peerId: number, msg: LTS.Msg) => void) | undefined = undefined;
  var clientCallbacks: { [peerId: number]: ((msg: LTS.Msg) => void) | undefined } = {};

  // 新しい LoopbackHub インスタンスを作成する。
  // 毎回独立したキュー・peerId カウンタ・コールバックを持つ。
  function createHub(): LTS.LoopbackHub {
    // ホスト宛てキューとクライアント宛てキュー。
    // メッセージは send 時点で JSON.stringify して文字列で保持し、
    // 配信時に JSON.parse して渡す。これにより送信後に送信側がオブジェクトを
    // 書き換えても受信側に影響せず、同一参照が渡らない。
    var hostToHostQueue: { peerId: number; json: string }[] = [];   // ホスト宛て
    var clientToClientQueue: { peerId: number; json: string }[] = [];  // クライアント宛て

    var nextPeerId: number = 1;             // 次に発行する peerId（1 から連番）
    var peerIds: number[] = [];             // 接続済み peerId の一覧（昇順に保つ）
    var hostOnMessage: ((peerId: number, msg: LTS.Msg) => void) | undefined = undefined;
    var clientCallbacks: { [peerId: number]: ((msg: LTS.Msg) => void) | undefined } = {};

    // 指定ピアへ送信（クライアント宛てキューに積む）。存在しない peerId なら何もしない。
    function hostSend(peerId: number, msg: LTS.Msg): void {
      if (peerIds.indexOf(peerId) < 0) {
        return;
      }
      clientToClientQueue.push({ peerId: peerId, json: JSON.stringify(msg) });
    }

    // 接続中の全ピアへ送信（昇順）。
    function hostBroadcast(msg: LTS.Msg): void {
      var json = JSON.stringify(msg);
      for (var i = 0; i < peerIds.length; i++) {
        clientToClientQueue.push({ peerId: peerIds[i], json: json });
      }
    }

    // ホスト宛てメッセージのコールバックを設定（1つだけ。後から呼ぶと置き換え）。
    function hostOnMessageSet(cb: (peerId: number, msg: LTS.Msg) => void): void {
      hostOnMessage = cb;
    }

    // 接続済み peerId の昇順配列を返す（新しい配列を返すので、呼び出し側で書き換えても内部に影響しない）。
    function hostPeers(): number[] {
      var result: number[] = [];
      for (var i = 0; i < peerIds.length; i++) {
        result.push(peerIds[i]);
      }
      return result;
    }

    // 新しいクライアントを接続する。peerId は 1,2,3... と連番で発行する。
    function connect(): { peerId: number; transport: LTS.ClientTransport } {
      var peerId: number = nextPeerId;
      nextPeerId++;
      peerIds.push(peerId);
      peerIds.sort(function (a, b) { return a - b; });

      var transport: LTS.ClientTransport = {
        // ホスト宛てキューに {peerId, json} を積む。ハブが peerId を付与するので、
        // msg 内に peerId 項目があっても影響しない（なりすまし不可）。
        send: function (msg: LTS.Msg): void {
          hostToHostQueue.push({ peerId: peerId, json: JSON.stringify(msg) });
        },
        // そのクライアント宛てコールバックを設定（1つだけ）。
        onMessage: function (cb: (msg: LTS.Msg) => void): void {
          clientCallbacks[peerId] = cb;
        }
      };
      return { peerId: peerId, transport: transport };
    }

    // キューにあるメッセージを配信し、配信した件数を返す。
    // pump 開始時点でキューにあるメッセージだけを対象とし、
    // 配信中に送信されたメッセージは次の pump で配信する。
    // 順序は、まずホスト宛て、次にクライアント宛て。各キュー内は送信順を保つ。
    // コールバックが未設定の宛先のメッセージは捨てる（件数には数えない）。
    function pump(): number {
      // pump 開始時点でのキューのスナップショットを取得してからクリアする。
      var hostSnapshot: { peerId: number; json: string }[] = [];
      for (var i = 0; i < hostToHostQueue.length; i++) {
        hostSnapshot.push(hostToHostQueue[i]);
      }
      hostToHostQueue.length = 0;

      var clientSnapshot: { peerId: number; json: string }[] = [];
      for (var i = 0; i < clientToClientQueue.length; i++) {
        clientSnapshot.push(clientToClientQueue[i]);
      }
      clientToClientQueue.length = 0;

      var delivered: number = 0;

      // まずホスト宛てを配信。
      if (hostOnMessage) {
        for (var i = 0; i < hostSnapshot.length; i++) {
          var item = hostSnapshot[i];
          hostOnMessage(item.peerId, JSON.parse(item.json) as LTS.Msg);
          delivered++;
        }
      }
      // hostOnMessage が未設定ならホスト宛てメッセージは捨てる（件数に数えない）。

      // 次にクライアント宛てを配信（各キュー内は送信順を保つ）。
      for (var i = 0; i < clientSnapshot.length; i++) {
        var citem = clientSnapshot[i];
        var cb = clientCallbacks[citem.peerId];
        if (cb) {
          cb(JSON.parse(citem.json) as LTS.Msg);
          delivered++;
        }
        // コールバック未設定なら捨てる（件数に数えない）。
      }

      return delivered;
    }

    // 両キューの合計未配信件数を返す。
    function pendingCount(): number {
      return hostToHostQueue.length + clientToClientQueue.length;
    }

    var hub: LTS.LoopbackHub = {
      host: {
        send: hostSend,
        broadcast: hostBroadcast,
        onMessage: hostOnMessageSet,
        peers: hostPeers
      },
      connect: connect,
      pump: pump,
      pending: pendingCount
    };
    return hub;
  }

  return {
    createLoopbackHub: function (): LTS.LoopbackHub {
      return createHub();
    }
  };
})();
