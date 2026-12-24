/* =========================================================
   network.js : WebSocket (MQTT over WSS) 安定高速・自動再購読版
   ========================================================= */
(function () {
  const BROKER_URL = "wss://broker.emqx.io:8084/mqtt";
  const SS_CLIENT_ID_KEY = "haijin_quiz_client_id";

  function getPersistentClientId() {
    let cid = sessionStorage.getItem(SS_CLIENT_ID_KEY);
    if (!cid) {
      cid = "c_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
      sessionStorage.setItem(SS_CLIENT_ID_KEY, cid);
    }
    return cid;
  }

  async function passwordToRoomTopic(password) {
    const clean = (password || "").trim();
    const bytes = new TextEncoder().encode("haijin-quiz-ws-v2::" + clean);
    if (window.crypto && window.crypto.subtle) {
      const hashBuf = await window.crypto.subtle.digest("SHA-256", bytes);
      const hashArr = Array.from(new Uint8Array(hashBuf));
      const hex = hashArr.map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
      return "hsqz/v2/" + hex;
    }
    let hex = "";
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, "0");
    }
    return "hsqz/v2/" + hex.slice(0, 40);
  }

  class QuizNetwork {
    constructor() {
      this.client = null;
      this.peer = null;
      this.isHost = false;
      this.myPeerId = getPersistentClientId();
      this.roomPassword = "";
      this.roomTopic = "";

      this.onHostReceive = null;
      this.onGuestConnected = null;
      this.onGuestDisconnected = null;
      this.onClientReceive = null;
      this.onConnectionLost = null;
    }

    destroy() {
      if (this.client) {
        try { this.client.end(true); } catch (_) {}
        this.client = null;
      }
      this.peer = null;
      this.isHost = false;
      this.roomPassword = "";
      this.roomTopic = "";
    }

    isConnected() {
      return !!(
        this.client &&
        this.client.connected &&
        !this.client.disconnecting &&
        !this.client.disconnected
      );
    }

    _safePublish(topic, dataObj, qos = 0) {
      if (!this.isConnected()) return false;
      try {
        this.client.publish(topic, JSON.stringify(dataObj), { qos });
        return true;
      } catch (_) {
        return false;
      }
    }

    async createRoom(roomPassword) {
      this.destroy();
      if (!window.mqtt) {
        throw new Error("通信ライブラリ(mqtt.js)の読み込みに失敗しました。ページを再読み込みしてください。");
      }

      this.isHost = true;
      this.roomPassword = roomPassword.trim();
      this.roomTopic = await passwordToRoomTopic(this.roomPassword);
      const toHostTopic = `${this.roomTopic}/to_host`;
      const mqttId = `hq_${this.myPeerId}_host_${Math.random().toString(36).slice(2, 6)}`;

      const client = window.mqtt.connect(BROKER_URL, {
        clientId: mqttId,
        clean: true,
        keepalive: 25,
        connectTimeout: 10000,
        reconnectPeriod: 2000
      });
      this.client = client;
      this.peer = client;

      client.on("message", (topic, payloadBuf) => {
        if (topic !== toHostTopic) return;
        try {
          const envelope = JSON.parse(payloadBuf.toString());
          if (!envelope || !envelope.senderId) return;
          if (this.onHostReceive) {
            this.onHostReceive(envelope.senderId, envelope.msg);
          }
        } catch (_) {}
      });

      return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            this.destroy();
            reject(new Error("通信サーバーへの接続がタイムアウトしました。"));
          }
        }, 12000);

        client.on("connect", () => {
          // 初回および自動再接続のたびに必ず購読を張り直す
          client.subscribe(toHostTopic, { qos: 1 }, (err) => {
            if (!settled) {
              clearTimeout(timer);
              settled = true;
              if (err) reject(new Error("待機チャンネルの開設に失敗しました。"));
              else resolve(this.myPeerId);
            }
          });
        });

        client.on("error", (err) => {
          if (!settled) {
            clearTimeout(timer);
            settled = true;
            reject(new Error("通信エラー：" + (err && err.message ? err.message : "接続できませんでした")));
          }
        });
      });
    }

    async joinRoom(roomPassword, helloPayload) {
      this.destroy();
      if (!window.mqtt) {
        throw new Error("通信ライブラリ(mqtt.js)の読み込みに失敗しました。ページを再読み込みしてください。");
      }

      this.isHost = false;
      this.roomPassword = roomPassword.trim();
      this.roomTopic = await passwordToRoomTopic(this.roomPassword);
      const toAllTopic = `${this.roomTopic}/to_all`;
      const myTopic = `${this.roomTopic}/to_client/${this.myPeerId}`;
      const mqttId = `hq_${this.myPeerId}_guest_${Math.random().toString(36).slice(2, 6)}`;

      const client = window.mqtt.connect(BROKER_URL, {
        clientId: mqttId,
        clean: true,
        keepalive: 25,
        connectTimeout: 10000,
        reconnectPeriod: 2000
      });
      this.client = client;
      this.peer = client;

      let joined = false;

      client.on("message", (topic, payloadBuf) => {
        if (topic !== toAllTopic && topic !== myTopic) return;
        try {
          const msg = JSON.parse(payloadBuf.toString());
          if (this.onClientReceive) {
            this.onClientReceive(msg);
          }
        } catch (_) {}
      });

      return new Promise((resolve, reject) => {
        let settled = false;
        let retryInterval = null;

        const failTimer = setTimeout(() => {
          if (!settled) {
            settled = true;
            clearInterval(retryInterval);
            this.destroy();
            reject(new Error("そのパスワードの部屋が見つかりません。出題者が部屋を開いているか確認してください。"));
          }
        }, 12000);

        const origReceive = this.onClientReceive;
        const wrapCheck = (msg) => {
          if (!joined && msg && (msg.type === "WELCOME" || msg.type === "STATE_SYNC")) {
            joined = true;
            if (!settled) {
              settled = true;
              clearTimeout(failTimer);
              clearInterval(retryInterval);
              resolve(this.myPeerId);
            }
          }
          if (this.onClientReceive && this.onClientReceive !== wrapCheck) {
            this.onClientReceive(msg);
          } else if (origReceive) {
            origReceive(msg);
          }
        };

        // joinRoom内でmessage受信をフック
        client.removeAllListeners("message");
        client.on("message", (topic, payloadBuf) => {
          if (topic !== toAllTopic && topic !== myTopic) return;
          try {
            const msg = JSON.parse(payloadBuf.toString());
            if (!joined && msg && (msg.type === "WELCOME" || msg.type === "STATE_SYNC")) {
              joined = true;
              if (!settled) {
                settled = true;
                clearTimeout(failTimer);
                clearInterval(retryInterval);
                resolve(this.myPeerId);
              }
            }
            if (this.onClientReceive) {
              this.onClientReceive(msg);
            }
          } catch (_) {}
        });

        client.on("connect", () => {
          client.subscribe([toAllTopic, myTopic], { qos: 1 }, (err) => {
            if (err && !settled) {
              settled = true;
              clearTimeout(failTimer);
              clearInterval(retryInterval);
              reject(new Error("チャンネル参加に失敗しました。"));
              return;
            }
            // 初回入室、または再接続時にHELLOを再送して最新状態を取得
            this.sendToHost({ type: "HELLO", payload: helloPayload });
          });
        });

        retryInterval = setInterval(() => {
          if (joined) {
            clearInterval(retryInterval);
            return;
          }
          if (this.isConnected()) {
            this.sendToHost({ type: "HELLO", payload: helloPayload });
          }
        }, 2000);

        client.on("error", (err) => {
          if (!settled) {
            settled = true;
            clearTimeout(failTimer);
            clearInterval(retryInterval);
            reject(new Error("通信エラー：" + (err && err.message ? err.message : "接続できませんでした")));
          }
        });
      });
    }

    broadcast(msg) {
      if (!this.isHost) return false;
      return this._safePublish(`${this.roomTopic}/to_all`, msg, 0);
    }

    sendTo(peerId, msg) {
      if (!this.isHost) return false;
      return this._safePublish(`${this.roomTopic}/to_client/${peerId}`, msg, 1);
    }

    sendToHost(msg) {
      if (this.isHost) return false;
      return this._safePublish(`${this.roomTopic}/to_host`, { senderId: this.myPeerId, msg }, 1);
    }
  }

  window.quizNet = new QuizNetwork();
})();
