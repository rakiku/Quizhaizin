/* =========================================================
   network.js : PeerJS (WebRTC P2P) 部屋パスワード通信エンジン
   ========================================================= */
(function () {
  // どんな文字（日本語含む）の合言葉でもPeerJSで使える安全なIDへ変換
  async function passwordToPeerId(password) {
    const clean = (password || "").trim();
    const bytes = new TextEncoder().encode("haijin-quiz-room::" + clean);
    if (window.crypto && window.crypto.subtle) {
      const hashBuf = await window.crypto.subtle.digest("SHA-256", bytes);
      const hashArr = Array.from(new Uint8Array(hashBuf));
      const hex = hashArr.map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
      return "hsqz_" + hex;
    }
    // フォールバック（非HTTPS環境用）
    let hex = "";
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, "0");
    }
    return "hsqz_" + hex.slice(0, 40);
  }

  const PEER_CONFIG = {
    config: {
      iceServers: [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun1.l.google.com:19302" }
      ]
    }
  };

  class QuizNetwork {
    constructor() {
      this.peer = null;
      this.isHost = false;
      this.myPeerId = "";
      this.roomPassword = "";
      this.hostConn = null;
      this.guestConns = new Map(); // peerId -> DataConnection

      // イベントコールバック（app.js側から登録）
      this.onHostReceive = null;     // (senderPeerId, msg)
      this.onGuestConnected = null;  // (peerId)
      this.onGuestDisconnected = null; // (peerId)
      this.onClientReceive = null;   // (msg)
      this.onConnectionLost = null;  // (reason)
    }

    destroy() {
      if (this.hostConn) {
        try { this.hostConn.close(); } catch (_) {}
        this.hostConn = null;
      }
      this.guestConns.forEach((conn) => {
        try { conn.close(); } catch (_) {}
      });
      this.guestConns.clear();
      if (this.peer) {
        try { this.peer.destroy(); } catch (_) {}
        this.peer = null;
      }
      this.isHost = false;
      this.myPeerId = "";
      this.roomPassword = "";
    }

    // 出題者：部屋を作成
    async createRoom(roomPassword) {
      this.destroy();
      const targetId = await passwordToPeerId(roomPassword);
      this.isHost = true;
      this.roomPassword = roomPassword.trim();

      return new Promise((resolve, reject) => {
        const peer = new Peer(targetId, PEER_CONFIG);
        this.peer = peer;
        let settled = false;

        peer.on("open", (id) => {
          settled = true;
          this.myPeerId = id;
          resolve(id);
        });

        peer.on("connection", (conn) => {
          this._setupHostGuestConn(conn);
        });

        peer.on("error", (err) => {
          if (!settled) {
            settled = true;
            if (err && err.type === "unavailable-id") {
              reject(new Error("この部屋のパスワードは現在ほかの部屋で使用中です。別のパスワードにしてください。"));
            } else {
              reject(new Error("部屋の作成に失敗しました：" + (err.message || err.type)));
            }
          } else {
            console.warn("Host Peer error:", err);
          }
        });
      });
    }

    _setupHostGuestConn(conn) {
      conn.on("open", () => {
        this.guestConns.set(conn.peer, conn);
        if (this.onGuestConnected) this.onGuestConnected(conn.peer);
      });

      conn.on("data", (data) => {
        if (this.onHostReceive) {
          this.onHostReceive(conn.peer, data);
        }
      });

      const handleClose = () => {
        this.guestConns.delete(conn.peer);
        if (this.onGuestDisconnected) this.onGuestDisconnected(conn.peer);
      };

      conn.on("close", handleClose);
      conn.on("error", handleClose);
    }

    // 参加者：部屋パスワードで入室
    async joinRoom(roomPassword, helloPayload) {
      this.destroy();
      const hostPeerId = await passwordToPeerId(roomPassword);
      this.isHost = false;
      this.roomPassword = roomPassword.trim();

      return new Promise((resolve, reject) => {
        const peer = new Peer(undefined, PEER_CONFIG);
        this.peer = peer;
        let settled = false;

        const timeoutTimer = setTimeout(() => {
          if (!settled) {
            settled = true;
            this.destroy();
            reject(new Error("部屋が見つからないか、接続がタイムアウトしました。パスワードを確認してください。"));
          }
        }, 12000);

        peer.on("open", (myId) => {
          this.myPeerId = myId;
          const conn = peer.connect(hostPeerId, { reliable: true });
          this.hostConn = conn;

          conn.on("open", () => {
            clearTimeout(timeoutTimer);
            if (!settled) {
              settled = true;
              conn.send({ type: "HELLO", payload: helloPayload });
              resolve(myId);
            }
          });

          conn.on("data", (data) => {
            if (this.onClientReceive) this.onClientReceive(data);
          });

          conn.on("close", () => {
            if (this.onConnectionLost) this.onConnectionLost("出題者との接続が切断されました。");
          });

          conn.on("error", (err) => {
            if (!settled) {
              clearTimeout(timeoutTimer);
              settled = true;
              reject(new Error("接続エラー：" + (err.message || "入室できませんでした")));
            }
          });
        });

        peer.on("error", (err) => {
          clearTimeout(timeoutTimer);
          if (!settled) {
            settled = true;
            if (err && err.type === "peer-unavailable") {
              reject(new Error("そのパスワードの部屋は見つかりません。出題者が部屋を作成済みか確認してください。"));
            } else {
              reject(new Error("通信エラー：" + (err.message || err.type)));
            }
          }
        });
      });
    }

    // ホスト → 全員へ送信
    broadcast(msg) {
      if (!this.isHost) return;
      this.guestConns.forEach((conn) => {
        if (conn.open) {
          try { conn.send(msg); } catch (_) {}
        }
      });
    }

    // ホスト → 特定ゲストへ送信
    sendTo(peerId, msg) {
      if (!this.isHost) return;
      const conn = this.guestConns.get(peerId);
      if (conn && conn.open) {
        try { conn.send(msg); } catch (_) {}
      }
    }

    // ゲスト → ホストへ送信
    sendToHost(msg) {
      if (this.isHost) return;
      if (this.hostConn && this.hostConn.open) {
        try { this.hostConn.send(msg); } catch (_) {}
      }
    }
  }

  window.quizNet = new QuizNetwork();
})();
