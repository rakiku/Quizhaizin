/* =========================================================
   network.js : WebSocket (MQTT over WSS) 安定高速通信エンジン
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
      this.peer = null; // 互換用フラグ（接続中判定）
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

    _connectBroker(clientSuffix) {
      return new Promise((resolve, reject) => {
        if (!window.mqtt) {
          return reject(new Error("通信ライブラリ(mqtt.js)の読み込みに失敗しました。ページを再読み込みしてください。"));
        }
        const mqttId = `hq_${this.myPeerId}_${clientSuffix}_${Math.random().toString(36).slice(2, 6)}`;
        const client = window.mqtt.connect(BROKER_URL, {
          clientId: mqttId,
          clean: true,
          keepalive: 25,
          connectTimeout: 10000,
          reconnectPeriod: 2000
        });
        this.client = client;
        this.peer = client;
        let settled = false;

        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            try { client.end(true); } catch (_) {}
            reject(new Error("通信サーバーへの接続がタイムアウトしました。"));
          }
        }, 12000);

        client.on("connect", () => {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            resolve(client);
          }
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

    // 出題者：部屋を作成
    async createRoom(roomPassword) {
      this.destroy();
      this.isHost = true;
      this.roomPassword = roomPassword.trim();
      this.roomTopic = await passwordToRoomTopic(this.roomPassword);

      const client = await this._connectBroker("host");
      const toHostTopic = `${this.roomTopic}/to_host`;

      await new Promise((resolve, reject) => {
        client.subscribe(toHostTopic, { qos: 1 }, (err) => {
          if (err) reject(new Error("待機チャンネルの開設に失敗しました。"));
          else resolve();
        });
      });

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

      return this.myPeerId;
    }

    // 参加者：部屋パスワードで入室
    async joinRoom(roomPassword, helloPayload) {
      this.destroy();
      this.isHost = false;
      this.roomPassword = roomPassword.trim();
      this.roomTopic = await passwordToRoomTopic(this.roomPassword);

      const client = await this._connectBroker("guest");
      const toAllTopic = `${this.roomTopic}/to_all`;
      const myTopic = `${this.roomTopic}/to_client/${this.myPeerId}`;

      await new Promise((resolve, reject) => {
        client.subscribe([toAllTopic, myTopic], { qos: 1 }, (err) => {
          if (err) reject(new Error("チャンネル参加に失敗しました。"));
          else resolve();
        });
      });

      return new Promise((resolve, reject) => {
        let joined = false;
        let retryInterval = null;

        const failTimer = setTimeout(() => {
          if (!joined) {
            clearInterval(retryInterval);
            this.destroy();
            reject(new Error("そのパスワードの部屋が見つかりません。出題者が部屋を開いているか確認してください。"));
          }
        }, 9000);

        client.on("message", (topic, payloadBuf) => {
          if (topic !== toAllTopic && topic !== myTopic) return;
          try {
            const msg = JSON.parse(payloadBuf.toString());
            if (!joined && (msg.type === "WELCOME" || msg.type === "STATE_SYNC")) {
              joined = true;
              clearTimeout(failTimer);
              clearInterval(retryInterval);
              resolve(this.myPeerId);
            }
            if (this.onClientReceive) {
              this.onClientReceive(msg);
            }
          } catch (_) {}
        });

        const sendHello = () => {
          if (joined || !this.client || !this.client.connected) return;
          this.sendToHost({ type: "HELLO", payload: helloPayload });
        };

        sendHello();
        retryInterval = setInterval(sendHello, 2200);
      });
    }

    broadcast(msg) {
      if (!this.isHost || !this.client || !this.client.connected) return;
      try {
        this.client.publish(`${this.roomTopic}/to_all`, JSON.stringify(msg), { qos: 0 });
      } catch (_) {}
    }

    sendTo(peerId, msg) {
      if (!this.isHost || !this.client || !this.client.connected) return;
      try {
        this.client.publish(`${this.roomTopic}/to_client/${peerId}`, JSON.stringify(msg), { qos: 1 });
      } catch (_) {}
    }

    sendToHost(msg) {
      if (this.isHost || !this.client || !this.client.connected) return;
      try {
        const envelope = { senderId: this.myPeerId, msg };
        this.client.publish(`${this.roomTopic}/to_host`, JSON.stringify(envelope), { qos: 1 });
      } catch (_) {}
    }
  }

  window.quizNet = new QuizNetwork();
})();
