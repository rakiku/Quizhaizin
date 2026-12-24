### 修正 3 / 3：`app.js`（画像自動再圧縮・1枚ずつ分割送信・欠損自動補完付き 完全版）

`app.js` を **`Ctrl + A` で全選択して削除してから**、以下を丸ごと貼り付けて保存してください。

```javascript
/* =========================================================
   app.js : 廃人サバ クイズ メインコントローラー（画像分割送信・完全版）
   ========================================================= */
(function () {
  if (window.__HAIJIN_QUIZ_APP_LOADED__) return;
  window.__HAIJIN_QUIZ_APP_LOADED__ = true;

  const AVATARS = ["😀", "😎", "🦊", "🐱", "🐼", "🐸", "🦁", "🐰", "🐲", "👻", "🤖", "🌟"];
  const TEAM_COLORS = ["#ef4444", "#3b82f6", "#10b981", "#f59e0b", "#a855f7", "#ec4899"];

  // ---------------- ローカルUI状態 ----------------
  const ui = {
    currentView: "view-top",
    selectedJoinAvatar: AVATARS[0],
    makerAuthorId: null,
    makerAuthorName: "",
    makerGenre: "bomber",
    editingQuestionId: null,
    editingSteps: [],
    pendingPasswordCallback: null,
    changePwTargetAuthorId: null,
    launcherAuthorId: null,
    leagueJudgeMode: "correct",
    myLeagueSlotIdx: 0,
    lastLeagueRoundKey: "",
    timerInterval: null,
    troccoResolveTimeout: null,
    dragSrcPlayerIdx: null,
    pendingSwapFromPeerId: null,
    lastBomberTurnIdx: -1,
    renderedBomberQuestionKey: "",
    renderedLeagueOpenedSet: new Set(),
    hostSourceQuestion: null,
    // 画像アセットキャッシュ & 分割送信管理
    assetMap: new Map(), // key -> dataUrl
    assetRequestTimer: null,
    troccoAnimOffset: 0,
    troccoAnimRaf: null,
    troccoFallProgress: 0
  };

  function createInitialRoomState(roomPass, hostName) {
    return {
      roomPassword: roomPass,
      hostName: hostName || "出題者",
      phase: "lobby",
      teamMode: "coop",
      teams: [
        { id: "team_1", name: "チャレンジチーム", color: TEAM_COLORS[0], score: 0 }
      ],
      participants: [],
      game: null
    };
  }

  let roomState = createInitialRoomState("", "出題者");

  // ---------------- DOMユーティリティ ----------------
  const $ = (id) => document.getElementById(id);
  const show = (el) => el && el.classList.remove("hidden");
  const hide = (el) => el && el.classList.add("hidden");

  function toast(msg, type = "info") {
    const container = $("toast-container");
    const div = document.createElement("div");
    div.className = `toast ${type}`;
    div.textContent = msg;
    container.appendChild(div);
    setTimeout(() => div.remove(), 3400);
  }

  function switchView(viewId) {
    document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
    const target = $(viewId);
    if (target) target.classList.add("active");
    ui.currentView = viewId;
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openModal(id) { show($(id)); }
  function closeModal(id) { hide($(id)); }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function getMyRoleInRoom() {
    if (window.quizNet.isHost) return "host";
    const me = roomState.participants.find((p) => p.peerId === window.quizNet.myPeerId);
    return me ? me.role : "spectator";
  }

  function getActivePlayers() {
    return roomState.participants.filter((p) => p.role === "player");
  }

  function buildSnakeOrder(playerCount, totalSlots) {
    if (playerCount <= 0) return Array(totalSlots).fill(0);
    const order = [];
    let dir = 1;
    let idx = 0;
    for (let s = 0; s < totalSlots; s++) {
      order.push(idx);
      if (playerCount > 1) {
        if (dir === 1 && idx === playerCount - 1) dir = -1;
        else if (dir === -1 && idx === 0) dir = 1;
        else idx += dir;
      }
    }
    return order;
  }

  // ---------------- 画像軽量化 ＆ 分割送信ヘルパー ----------------
  function recompressDataUrlIfHeavy(dataUrl, maxWidth = 420, quality = 0.58) {
    return new Promise((resolve) => {
      if (!dataUrl || typeof dataUrl !== "string") return resolve("");
      if (dataUrl.startsWith("data:image/svg+xml") || dataUrl.length < 24000) {
        return resolve(dataUrl);
      }
      const img = new Image();
      img.onerror = () => resolve(dataUrl);
      img.onload = () => {
        let w = img.width;
        let h = img.height;
        if (w > maxWidth || h > maxWidth) {
          if (w >= h) {
            h = Math.round((h * maxWidth) / w);
            w = maxWidth;
          } else {
            w = Math.round((w * maxWidth) / h);
            h = maxWidth;
          }
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.src = dataUrl;
    });
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  // 1枚ずつ間隔を空けて送信（WebSocketサイズ上限・切断対策）
  async function streamAssetsSequentially(roundToken, keys, targetPeerId = null) {
    for (const key of keys) {
      if (!roomState.game || roomState.game.roundToken !== roundToken) return;
      const dataUrl = ui.assetMap.get(key);
      if (!dataUrl) continue;
      const msg = { type: "ASSET_DATA", roundToken, key, dataUrl };
      if (targetPeerId) window.quizNet.sendTo(targetPeerId, msg);
      else window.quizNet.broadcast(msg);
      await sleep(130);
    }
  }

  function applyAssetToDom(key, dataUrl) {
    document.querySelectorAll(`[data-asset-slot="${key}"]`).forEach((slotEl) => {
      slotEl.innerHTML = `<img src="${dataUrl}" alt="画像" style="max-width:100%; max-height:170px; object-fit:contain;">`;
    });
  }

  function renderAssetSlotHtml(key, altText = "画像", extraImgClass = "") {
    if (!key) return "";
    const url = ui.assetMap.get(key);
    if (url) {
      return `<div data-asset-slot="${key}"><img src="${url}" alt="${escapeHtml(altText)}" class="${extraImgClass}"></div>`;
    }
    return `<div data-asset-slot="${key}" style="min-height:110px;display:flex;align-items:center;justify-content:center;color:#94a3b8;font-size:0.85rem;">🖼️ 読込中...</div>`;
  }

  function scheduleMissingAssetCheck(roundToken, requiredKeys) {
    if (window.quizNet.isHost) return;
    const missing = requiredKeys.filter((k) => k && !ui.assetMap.has(k));
    if (!missing.length) return;
    clearTimeout(ui.assetRequestTimer);
    ui.assetRequestTimer = setTimeout(() => {
      if (!roomState.game || roomState.game.roundToken !== roundToken) return;
      const stillMissing = requiredKeys.filter((k) => k && !ui.assetMap.has(k));
      if (stillMissing.length) {
        window.quizNet.sendToHost({
          type: "REQUEST_ASSETS",
          roundToken,
          keys: stillMissing
        });
      }
    }, 1800);
  }

  // ---------------- 初期化 ----------------
  function init() {
    bindHeaderAndModals();
    bindTopAndAuthFlow();
    bindMakerFlow();
    bindLobbyFlow();
    bindGameControls();
    initLeagueCanvas();
    startTrocco3DLoop();
    renderJoinAvatarSelector();
    refreshGitHubRepoDisplay();

    window.githubStore.fetchMembers().catch(() => {});
  }

  // =========================================================
  // ヘッダー & モーダル
  // =========================================================
  function bindHeaderAndModals() {
    document.querySelectorAll("[data-close]").forEach((el) => {
      el.addEventListener("click", () => closeModal(el.getAttribute("data-close")));
    });

    $("btn-brand-home").addEventListener("click", () => {
      if (window.quizNet.peer) {
        if (!confirm("現在の部屋から退出してトップ画面に戻りますか？")) return;
        leaveRoomToTop();
      } else {
        window.githubStore.resetMasterMode();
        switchView("view-top");
      }
    });

    $("btn-toggle-sound").addEventListener("click", () => {
      const next = !window.soundEngine.enabled;
      window.soundEngine.setEnabled(next);
      $("btn-toggle-sound").textContent = next ? "🔊 音ON" : "🔇 音OFF";
      if (next) window.soundEngine.play("click");
    });

    $("btn-open-github-modal").addEventListener("click", () => {
      refreshGitHubRepoDisplay();
      $("input-gh-token").value = window.githubStore.getToken();
      openModal("modal-github");
    });

    $("btn-save-gh-token").addEventListener("click", async () => {
      const token = $("input-gh-token").value.trim();
      const owner = $("input-gh-owner").value.trim();
      const repo = $("input-gh-repo").value.trim();
      const branch = $("input-gh-branch").value.trim();
      window.githubStore.setToken(token);
      if (owner || repo || branch) {
        window.githubStore.setRepoOverride(owner, repo, branch);
      }
      refreshGitHubRepoDisplay();
      try {
        await window.githubStore.testConnection();
        toast("GitHubと正常に接続できました！", "success");
        closeModal("modal-github");
        await window.githubStore.fetchMembers();
        if (ui.currentView === "view-maker-authors") renderAuthorDirectory();
      } catch (err) {
        toast(err.message, "error");
      }
    });

    $("btn-clear-gh-token").addEventListener("click", () => {
      window.githubStore.setToken("");
      $("input-gh-token").value = "";
      toast("トークンを削除しました。");
    });

    $("btn-leave-room").addEventListener("click", () => {
      if (confirm("部屋から退出しますか？")) leaveRoomToTop();
    });

    $("btn-modal-pw-submit").addEventListener("click", () => {
      const val = $("input-modal-pw").value;
      if (ui.pendingPasswordCallback) ui.pendingPasswordCallback(val);
    });
    $("input-modal-pw").addEventListener("keydown", (e) => {
      if (e.key === "Enter") $("btn-modal-pw-submit").click();
    });

    $("btn-swap-accept").addEventListener("click", () => {
      if (!ui.pendingSwapFromPeerId) return;
      window.quizNet.sendToHost({
        type: "SWAP_RESPONSE",
        fromPeerId: ui.pendingSwapFromPeerId,
        accept: true
      });
      ui.pendingSwapFromPeerId = null;
      closeModal("modal-seat-swap");
    });

    $("btn-swap-reject").addEventListener("click", () => {
      if (!ui.pendingSwapFromPeerId) return;
      window.quizNet.sendToHost({
        type: "SWAP_RESPONSE",
        fromPeerId: ui.pendingSwapFromPeerId,
        accept: false
      });
      ui.pendingSwapFromPeerId = null;
      closeModal("modal-seat-swap");
    });
  }

  function refreshGitHubRepoDisplay() {
    const info = window.githubStore.getRepoInfo();
    if (info.owner && info.repo) {
      $("detected-repo-display").textContent = `${info.owner} / ${info.repo} (${info.branch})`;
    } else {
      $("detected-repo-display").textContent = "未検出（ローカル実行時は下の詳細欄に入力してください）";
    }
    $("input-gh-owner").value = info.owner || "";
    $("input-gh-repo").value = info.repo || "";
    $("input-gh-branch").value = info.branch || "main";
  }

  function askPasswordModal(title, desc, onSubmit) {
    $("modal-pw-title").textContent = title;
    $("modal-pw-desc").textContent = desc;
    $("input-modal-pw").value = "";
    ui.pendingPasswordCallback = onSubmit;
    openModal("modal-password");
    setTimeout(() => $("input-modal-pw").focus(), 60);
  }

  // =========================================================
  // トップ・参加・部屋作成（出題）フロー
  // =========================================================
  function renderJoinAvatarSelector() {
    const wrap = $("join-avatar-selector");
    wrap.innerHTML = "";
    AVATARS.forEach((av) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "avatar-chip" + (av === ui.selectedJoinAvatar ? " selected" : "");
      btn.textContent = av;
      btn.addEventListener("click", () => {
        ui.selectedJoinAvatar = av;
        renderJoinAvatarSelector();
      });
      wrap.appendChild(btn);
    });
  }

  function bindTopAndAuthFlow() {
    $("btn-top-create-quiz").addEventListener("click", async () => {
      window.soundEngine.play("click");
      window.githubStore.resetMasterMode();
      switchView("view-maker-authors");
      renderAuthorDirectory();
      try {
        await window.githubStore.fetchMembers();
        renderAuthorDirectory();
      } catch (_) {}
    });

    $("btn-top-join").addEventListener("click", () => {
      window.soundEngine.play("click");
      switchView("view-join");
    });

    $("btn-top-host").addEventListener("click", () => {
      window.soundEngine.play("click");
      switchView("view-host-setup");
    });

    $("btn-join-back").addEventListener("click", () => switchView("view-top"));
    $("btn-host-setup-back").addEventListener("click", () => switchView("view-top"));

    $("btn-random-room-pass").addEventListener("click", () => {
      const num = Math.floor(1000 + Math.random() * 9000);
      $("input-create-room-password").value = "haijin" + num;
    });

    $("btn-exec-create-room").addEventListener("click", async () => {
      const roomPass = $("input-create-room-password").value.trim();
      const hostName = $("input-host-name").value.trim() || "出題者";
      if (!roomPass) return toast("部屋のパスワードを入力してください。", "error");
      window.soundEngine.init();
      const btn = $("btn-exec-create-room");
      btn.disabled = true;
      btn.textContent = "部屋を作成中...";
      try {
        await window.quizNet.createRoom(roomPass);
        setupHostNetworkHandlers();
        roomState = createInitialRoomState(roomPass, hostName);
        enterRoomUI();
        toast("部屋を作成しました！パスワードを参加者に教えてください。", "success");
      } catch (err) {
        toast(err.message, "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "このパスワードで部屋を作成";
      }
    });

    $("btn-exec-join").addEventListener("click", async () => {
      const roomPass = $("input-join-password").value.trim();
      const name = $("input-join-name").value.trim() || "ゲスト";
      const roleEl = document.querySelector('input[name="join-role"]:checked');
      const role = roleEl ? roleEl.value : "player";
      if (!roomPass) return toast("部屋のパスワードを入力してください。", "error");
      window.soundEngine.init();
      const btn = $("btn-exec-join");
      btn.disabled = true;
      btn.textContent = "接続中...";
      try {
        setupGuestNetworkHandlers();
        await window.quizNet.joinRoom(roomPass, {
          name,
          avatar: ui.selectedJoinAvatar,
          role
        });
        enterRoomUI();
        toast("部屋に入室しました！", "success");
      } catch (err) {
        toast(err.message, "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "入室する";
      }
    });
  }

  function enterRoomUI() {
    show($("header-room-badge"));
    show($("btn-leave-room"));
    $("header-room-pass").textContent = window.quizNet.roomPassword;
    $("lobby-room-pass").textContent = window.quizNet.roomPassword;
    switchView("view-lobby");
    renderRoomState();
  }

  function leaveRoomToTop() {
    stopHostTimer();
    clearTimeout(ui.assetRequestTimer);
    window.quizNet.destroy();
    hide($("header-room-badge"));
    hide($("btn-leave-room"));
    closeModal("modal-seat-swap");
    ui.hostSourceQuestion = null;
    ui.assetMap.clear();
    ui.lastLeagueRoundKey = "";
    clearLeagueCanvasNow();
    roomState = createInitialRoomState("", "出題者");
    switchView("view-top");
  }

  // =========================================================
  // 作問フロー
  // =========================================================
  function bindMakerFlow() {
    $("btn-authors-back-top").addEventListener("click", () => {
      window.githubStore.resetMasterMode();
      switchView("view-top");
    });

    $("btn-reload-github").addEventListener("click", async () => {
      window.githubStore.resetMasterMode();
      try {
        await window.githubStore.fetchMembers();
        renderAuthorDirectory();
        toast("最新のメンバー一覧を読み込みました。", "success");
      } catch (err) {
        renderAuthorDirectory();
        toast("読み込みに失敗しました：" + err.message, "error");
      }
    });

    $("btn-master-login").addEventListener("click", () => {
      askPasswordModal("👑 全体管理者ログイン", "マスターパスワードを入力してください。", (pw) => {
        if (window.githubStore.isMasterPassword(pw)) {
          window.githubStore.isMasterUnlocked = true;
          closeModal("modal-password");
          renderAuthorDirectory();
          toast("全体管理者モードを有効にしました！", "success");
        } else {
          toast("マスターパスワードが違います。", "error");
        }
      });
    });

    $("btn-master-logout").addEventListener("click", () => {
      window.githubStore.resetMasterMode();
      renderAuthorDirectory();
      toast("全体管理者モードを終了しました。");
    });

    $("btn-open-new-author").addEventListener("click", () => {
      $("input-new-author-name").value = "";
      $("input-new-author-pw").value = "";
      openModal("modal-new-author");
    });

    $("btn-submit-new-author").addEventListener("click", async () => {
      const name = $("input-new-author-name").value.trim();
      const pw = $("input-new-author-pw").value;
      const btn = $("btn-submit-new-author");
      btn.disabled = true;
      btn.textContent = "登録中...";
      try {
        await window.githubStore.registerAuthor(name, pw);
        closeModal("modal-new-author");
        renderAuthorDirectory();
        toast(`${name} さんを登録し、GitHubを更新しました！`, "success");
      } catch (err) {
        if (err.message === "NO_TOKEN") {
          toast("GitHubへの自動更新には右上「🔑 GitHubトークン」の入力が必要です。", "error");
          openModal("modal-github");
        } else {
          toast(err.message, "error");
        }
      } finally {
        btn.disabled = false;
        btn.textContent = "登録して保存";
      }
    });

    $("btn-submit-change-pw").addEventListener("click", async () => {
      const newPw = $("input-change-new-pw").value;
      const authorId = ui.changePwTargetAuthorId;
      try {
        await window.githubStore.changeAuthorPassword(authorId, newPw);
        closeModal("modal-change-pw");
        toast("パスワードを変更し、GitHubを更新しました！", "success");
      } catch (err) {
        if (err.message === "NO_TOKEN") openModal("modal-github");
        toast(err.message, "error");
      }
    });

    $("btn-genres-back-authors").addEventListener("click", () => {
      switchView("view-maker-authors");
      renderAuthorDirectory();
    });

    document.querySelectorAll(".genre-big-card").forEach((btn) => {
      btn.addEventListener("click", async () => {
        ui.makerGenre = btn.getAttribute("data-genre");
        await openGenreFilesScreen();
      });
    });

    $("btn-files-back-genres").addEventListener("click", () => switchView("view-maker-genres"));
    $("btn-new-question-file").addEventListener("click", () => openQuestionEditor(null));
    $("btn-edit-cancel").addEventListener("click", () => openGenreFilesScreen());

    $("btn-add-bomber-step").addEventListener("click", () => {
      ui.editingSteps.push(createEmptyStep("bomber"));
      renderBomberStepsEditor();
    });
    $("btn-add-league-step").addEventListener("click", () => {
      ui.editingSteps.push(createEmptyStep("league"));
      renderLeagueStepsEditor();
    });
    $("btn-add-trocco-step").addEventListener("click", () => {
      ui.editingSteps.push(createEmptyStep("trocco"));
      renderTroccoStepsEditor();
    });

    $("btn-save-question-github").addEventListener("click", saveCurrentEditingQuestion);
  }

  function createEmptyStep(type) {
    const defTime = window.githubStore.getDefaultTimeLimit(type);
    if (type === "bomber") {
      return {
        format: "text",
        question: "",
        targetCount: 5,
        answers: [],
        items: [{ beforeImg: "", afterImg: "", answer: "" }],
        timeLimit: defTime
      };
    }
    if (type === "league") {
      return { question: "", answer: "", timeLimit: defTime };
    }
    return {
      question: "",
      leftText: "",
      leftImg: "",
      rightText: "",
      rightImg: "",
      correct: "left",
      timeLimit: defTime
    };
  }

  function renderAuthorDirectory() {
    const list = $("author-directory-list");
    const members = window.githubStore.members;
    const isMaster = !!window.githubStore.isMasterUnlocked;

    if (isMaster) show($("master-mode-banner"));
    else hide($("master-mode-banner"));

    if (!members.length) {
      list.innerHTML = `<div class="hint-text" style="padding:20px; text-align:center;">まだ作問者が登録されていません。「＋ 新規作問者を登録」から作成してください。</div>`;
      return;
    }

    list.innerHTML = "";
    members.forEach((m) => {
      const row = document.createElement("div");
      row.className = "author-list-item";

      const nameSpan = document.createElement("span");
      nameSpan.className = "author-item-name";
      nameSpan.textContent = m.name;

      const actions = document.createElement("div");
      actions.className = "author-item-actions";

      if (isMaster) {
        const pwBtn = document.createElement("button");
        pwBtn.className = "btn btn-sm btn-secondary";
        pwBtn.textContent = "PW変更";
        pwBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          ui.changePwTargetAuthorId = m.id;
          $("change-pw-target-name").textContent = m.name;
          $("input-change-new-pw").value = "";
          openModal("modal-change-pw");
        });

        const delBtn = document.createElement("button");
        delBtn.className = "btn btn-sm btn-danger";
        delBtn.textContent = "削除";
        delBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          if (!confirm(`「${m.name}」さんとその問題データを削除しますか？`)) return;
          try {
            await window.githubStore.deleteAuthor(m.id);
            renderAuthorDirectory();
            toast(`${m.name} さんを削除しました。`, "success");
          } catch (err) {
            if (err.message === "NO_TOKEN") openModal("modal-github");
            toast(err.message, "error");
          }
        });
        actions.appendChild(pwBtn);
        actions.appendChild(delBtn);
      } else {
        const lockHint = document.createElement("span");
        lockHint.className = "hint-text";
        lockHint.textContent = "🔒 開く";
        actions.appendChild(lockHint);
      }

      row.appendChild(nameSpan);
      row.appendChild(actions);

      row.addEventListener("click", () => {
        if (window.githubStore.isMasterUnlocked) {
          openAuthorGenreScreen(m);
        } else {
          askPasswordModal(`🔒 ${m.name} のフォルダ`, "この作問者のパスワードを入力してください。", (pw) => {
            const auth = window.githubStore.verifyAuthorPassword(m.id, pw);
            if (!auth) return toast("パスワードが違います。", "error");
            closeModal("modal-password");
            openAuthorGenreScreen(m);
          });
        }
      });

      list.appendChild(row);
    });
  }

  async function openAuthorGenreScreen(member) {
    ui.makerAuthorId = member.id;
    ui.makerAuthorName = member.name;
    $("genre-author-name").textContent = member.name;
    switchView("view-maker-genres");
    try { await window.githubStore.fetchAuthorQuestions(member.id); } catch (_) {}
  }

  async function openGenreFilesScreen() {
    const labels = { bomber: "5ボンバー（可変）", league: "5リーグ（可変）", trocco: "トロッコ" };
    $("files-genre-label").textContent = labels[ui.makerGenre] || ui.makerGenre;
    $("files-author-name").textContent = ui.makerAuthorName;
    switchView("view-maker-files");

    const doc = await window.githubStore.fetchAuthorQuestions(ui.makerAuthorId);
    const items = (doc.questions || []).filter((q) => q.type === ui.makerGenre);
    const list = $("maker-files-list");
    list.innerHTML = "";

    if (!items.length) {
      list.innerHTML = `<div class="hint-text" style="padding:20px; text-align:center;">まだ問題がありません。「＋ 新規作成」から作成してください。</div>`;
      return;
    }

    items.forEach((q) => {
      const card = document.createElement("div");
      card.className = "file-row-card";
      const tl = q.timeLimit || window.githubStore.getDefaultTimeLimit(q.type);
      const count = (q.steps || []).length;

      const info = document.createElement("div");
      info.className = "file-row-info";
      info.innerHTML = `
        <div class="file-row-title">${escapeHtml(q.title)}</div>
        <div class="file-row-meta">収録数：${count}問 ／ 標準時間：${tl}秒 ／ クリックで編集</div>
      `;
      info.addEventListener("click", () => openQuestionEditor(q));

      const delBtn = document.createElement("button");
      delBtn.className = "btn btn-sm btn-danger";
      delBtn.textContent = "削除";
      delBtn.addEventListener("click", async () => {
        if (!confirm(`「${q.title}」を削除しますか？`)) return;
        try {
          await window.githubStore.deleteAuthorQuestion(ui.makerAuthorId, q.id);
          await openGenreFilesScreen();
          toast("削除してGitHubを更新しました。", "success");
        } catch (err) {
          if (err.message === "NO_TOKEN") openModal("modal-github");
          toast(err.message, "error");
        }
      });

      card.appendChild(info);
      card.appendChild(delBtn);
      list.appendChild(card);
    });
  }

  function openQuestionEditor(question) {
    const type = ui.makerGenre;
    ui.editingQuestionId = question ? question.id : null;
    const defTime = window.githubStore.getDefaultTimeLimit(type);
    $("edit-timelimit-default-note").textContent = `(未変更時はデフォルト ${defTime}秒)`;
    $("edit-screen-title").textContent = question ? `編集中：${question.title}` : "新規問題作成";

    $("edit-q-title").value = question ? question.title : "";
    $("edit-q-timelimit").value = question && question.timeLimit ? question.timeLimit : defTime;

    ui.editingSteps = question && Array.isArray(question.steps) && question.steps.length
      ? JSON.parse(JSON.stringify(question.steps))
      : [createEmptyStep(type)];

    hide($("editor-area-bomber"));
    hide($("editor-area-league"));
    hide($("editor-area-trocco"));

    if (type === "bomber") {
      show($("editor-area-bomber"));
      renderBomberStepsEditor();
    } else if (type === "league") {
      show($("editor-area-league"));
      renderLeagueStepsEditor();
    } else if (type === "trocco") {
      show($("editor-area-trocco"));
      renderTroccoStepsEditor();
    }
    switchView("view-maker-edit");
  }

  function renderBomberStepsEditor() {
    const container = $("edit-bomber-steps");
    container.innerHTML = "";
    ui.editingSteps.forEach((step, sIdx) => {
      const card = document.createElement("div");
      card.className = "step-editor-card";
      const fmt = step.format || "text";
      const defTl = window.githubStore.getDefaultTimeLimit("bomber");

      card.innerHTML = `
        <div class="slot-card-header">
          <strong>💣 第 ${sIdx + 1} 問</strong>
          <div style="display:flex; gap:8px; align-items:center;">
            <label style="font-size:0.8rem;">制限時間(秒):</label>
            <input type="number" class="input-step-time" style="width:76px; padding:4px 8px;" min="5" max="600" value="${step.timeLimit || defTl}">
            <button type="button" class="btn btn-sm btn-danger btn-del-step">削除</button>
          </div>
        </div>
        <div class="form-group">
          <label>問題形式</label>
          <div class="bomber-format-switch">
            <label class="format-radio">
              <input type="radio" name="b-fmt-${sIdx}" value="text" ${fmt === "text" ? "checked" : ""}>
              <span>📝 テキスト形式</span>
            </label>
            <label class="format-radio">
              <input type="radio" name="b-fmt-${sIdx}" value="image" ${fmt === "image" ? "checked" : ""}>
              <span>🖼️ 画像形式（可変枚数）</span>
            </label>
          </div>
        </div>
        <div class="form-group">
          <label>問題文（お題）</label>
          <input type="text" class="input-step-q" value="${escapeHtml(step.question)}" placeholder="例：山手線の駅名を答えよ">
        </div>
        <div class="step-text-area ${fmt === "text" ? "" : "hidden"}">
          <div class="form-group">
            <label>必要な正解数（枠数・可変）</label>
            <input type="number" class="input-step-target" min="1" max="30" value="${step.targetCount || 5}">
          </div>
          <div class="form-group" style="margin-bottom:0;">
            <label>答え一覧（1行に1つずつ）</label>
            <textarea class="input-step-answers" rows="5" placeholder="東京&#10;神田&#10;秋葉原">${escapeHtml((step.answers || []).join("\n"))}</textarea>
          </div>
        </div>
        <div class="step-image-area ${fmt === "image" ? "" : "hidden"}">
          <div class="sub-toolbar">
            <span>画像パネル一覧</span>
            <button type="button" class="btn btn-xs btn-primary btn-add-img-slot">＋ パネル追加</button>
          </div>
          <div class="step-img-slots-wrap"></div>
        </div>
      `;

      card.querySelector(".btn-del-step").addEventListener("click", () => {
        if (ui.editingSteps.length <= 1) return toast("最低1問は必要です。", "error");
        ui.editingSteps.splice(sIdx, 1);
        renderBomberStepsEditor();
      });

      card.querySelector(".input-step-time").addEventListener("input", (e) => {
        step.timeLimit = parseInt(e.target.value, 10) || defTl;
      });
      card.querySelector(".input-step-q").addEventListener("input", (e) => {
        step.question = e.target.value;
      });

      card.querySelectorAll(`input[name="b-fmt-${sIdx}"]`).forEach((r) => {
        r.addEventListener("change", (e) => {
          step.format = e.target.value;
          if (!Array.isArray(step.items) || !step.items.length) {
            step.items = [{ beforeImg: "", afterImg: "", answer: "" }];
          }
          renderBomberStepsEditor();
        });
      });

      card.querySelector(".input-step-target").addEventListener("input", (e) => {
        step.targetCount = Math.max(1, parseInt(e.target.value, 10) || 5);
      });
      card.querySelector(".input-step-answers").addEventListener("input", (e) => {
        step.answers = e.target.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      });

      const slotsWrap = card.querySelector(".step-img-slots-wrap");
      (step.items || []).forEach((slot, iIdx) => {
        const sCard = document.createElement("div");
        sCard.className = "bomber-img-slot-card";
        sCard.innerHTML = `
          <div class="slot-card-header">
            <strong>パネル ${iIdx + 1}</strong>
            <button type="button" class="btn btn-xs btn-danger btn-del-img">削除</button>
          </div>
          <div class="img-upload-pair">
            <div class="img-picker-box">
              <div>解答前の画像</div>
              <input type="file" accept="image/*" class="in-before">
              ${slot.beforeImg ? `<img src="${slot.beforeImg}">` : ""}
            </div>
            <div class="img-picker-box">
              <div>解答後の画像（任意）</div>
              <input type="file" accept="image/*" class="in-after">
              ${slot.afterImg ? `<img src="${slot.afterImg}">` : `<div class="hint-text">未設定時は上画像＋赤文字</div>`}
            </div>
          </div>
          <input type="text" class="in-ans" value="${escapeHtml(slot.answer)}" placeholder="答え（赤文字表示）">
        `;

        sCard.querySelector(".btn-del-img").addEventListener("click", () => {
          if (step.items.length <= 1) return toast("最低1枚は必要です。", "error");
          step.items.splice(iIdx, 1);
          renderBomberStepsEditor();
        });
        sCard.querySelector(".in-before").addEventListener("change", async (e) => {
          const f = e.target.files[0];
          if (!f) return;
          slot.beforeImg = await window.githubStore.compressImageFile(f);
          renderBomberStepsEditor();
        });
        sCard.querySelector(".in-after").addEventListener("change", async (e) => {
          const f = e.target.files[0];
          if (!f) return;
          slot.afterImg = await window.githubStore.compressImageFile(f);
          renderBomberStepsEditor();
        });
        sCard.querySelector(".in-ans").addEventListener("input", (e) => {
          slot.answer = e.target.value;
        });

        slotsWrap.appendChild(sCard);
      });

      card.querySelector(".btn-add-img-slot").addEventListener("click", () => {
        if (!Array.isArray(step.items)) step.items = [];
        step.items.push({ beforeImg: "", afterImg: "", answer: "" });
        renderBomberStepsEditor();
      });

      container.appendChild(card);
    });
  }

  function renderLeagueStepsEditor() {
    const container = $("edit-league-steps");
    container.innerHTML = "";
    const defTl = window.githubStore.getDefaultTimeLimit("league");

    ui.editingSteps.forEach((step, sIdx) => {
      const card = document.createElement("div");
      card.className = "step-editor-card";
      const charCount = Array.from((step.answer || "").trim()).length;

      card.innerHTML = `
        <div class="slot-card-header">
          <strong>✍️ 第 ${sIdx + 1} 問</strong>
          <div style="display:flex; gap:8px; align-items:center;">
            <label style="font-size:0.8rem;">制限時間(秒):</label>
            <input type="number" class="input-step-time" style="width:76px; padding:4px 8px;" min="5" max="600" value="${step.timeLimit || defTl}">
            <button type="button" class="btn btn-sm btn-danger btn-del-step">削除</button>
          </div>
        </div>
        <div class="form-group">
          <label>問題文</label>
          <textarea class="input-step-q" rows="2" placeholder="例：日本の首都をひらがな5文字で">${escapeHtml(step.question)}</textarea>
        </div>
        <div class="form-group" style="margin-bottom:0;">
          <label>答え（文字数で枠数が自動可変）</label>
          <input type="text" class="input-step-ans" value="${escapeHtml(step.answer)}" placeholder="例：とうきょう" maxlength="20">
          <p class="hint-text">枠数：<strong class="char-preview">${charCount}</strong> 枠</p>
        </div>
      `;

      card.querySelector(".btn-del-step").addEventListener("click", () => {
        if (ui.editingSteps.length <= 1) return toast("最低1問は必要です。", "error");
        ui.editingSteps.splice(sIdx, 1);
        renderLeagueStepsEditor();
      });
      card.querySelector(".input-step-time").addEventListener("input", (e) => {
        step.timeLimit = parseInt(e.target.value, 10) || defTl;
      });
      card.querySelector(".input-step-q").addEventListener("input", (e) => {
        step.question = e.target.value;
      });
      card.querySelector(".input-step-ans").addEventListener("input", (e) => {
        step.answer = e.target.value;
        card.querySelector(".char-preview").textContent = Array.from(e.target.value.trim()).length;
      });

      container.appendChild(card);
    });
  }

  function renderTroccoStepsEditor() {
    const container = $("edit-trocco-steps");
    container.innerHTML = "";
    const defTl = window.githubStore.getDefaultTimeLimit("trocco");

    ui.editingSteps.forEach((step, idx) => {
      const card = document.createElement("div");
      card.className = "trocco-step-card";
      card.innerHTML = `
        <div class="slot-card-header">
          <strong>🛒 第 ${idx + 1} 問</strong>
          <div style="display:flex; gap:8px; align-items:center;">
            <label style="font-size:0.8rem;">制限時間(秒):</label>
            <input type="number" class="input-step-time" style="width:76px; padding:4px 8px;" min="5" max="600" value="${step.timeLimit || defTl}">
            <button type="button" class="btn btn-sm btn-danger btn-del-step">削除</button>
          </div>
        </div>
        <div class="form-group">
          <label>問題文</label>
          <input type="text" class="input-step-q" value="${escapeHtml(step.question)}" placeholder="例：日本の首都はどっち？">
        </div>
        <div class="trocco-choices-editor-grid">
          <div class="trocco-choice-edit-box">
            <strong>⬅️ 左（①）の選択肢</strong>
            <input type="text" class="input-left-text" value="${escapeHtml(step.leftText)}" placeholder="文字（任意）" style="margin:6px 0;">
            <div class="img-picker-box">
              <div>①画像（任意）</div>
              <input type="file" accept="image/*" class="input-left-img">
              ${step.leftImg ? `<img src="${step.leftImg}">` : ""}
            </div>
          </div>
          <div class="trocco-choice-edit-box">
            <strong>右（②） ➡️ の選択肢</strong>
            <input type="text" class="input-right-text" value="${escapeHtml(step.rightText)}" placeholder="文字（任意）" style="margin:6px 0;">
            <div class="img-picker-box">
              <div>②画像（任意）</div>
              <input type="file" accept="image/*" class="input-right-img">
              ${step.rightImg ? `<img src="${step.rightImg}">` : ""}
            </div>
          </div>
        </div>
        <div class="form-group" style="margin-top:10px; margin-bottom:0;">
          <label>正解はどっち？</label>
          <select class="select-step-correct">
            <option value="left" ${step.correct === "left" ? "selected" : ""}>⬅️ 左（①）が正解</option>
            <option value="right" ${step.correct === "right" ? "selected" : ""}>右（②） ➡️ が正解</option>
          </select>
        </div>
      `;

      card.querySelector(".btn-del-step").addEventListener("click", () => {
        if (ui.editingSteps.length <= 1) return toast("最低1問は必要です。", "error");
        ui.editingSteps.splice(idx, 1);
        renderTroccoStepsEditor();
      });
      card.querySelector(".input-step-time").addEventListener("input", (e) => {
        step.timeLimit = parseInt(e.target.value, 10) || defTl;
      });
      card.querySelector(".input-step-q").addEventListener("input", (e) => { step.question = e.target.value; });
      card.querySelector(".input-left-text").addEventListener("input", (e) => { step.leftText = e.target.value; });
      card.querySelector(".input-right-text").addEventListener("input", (e) => { step.rightText = e.target.value; });
      card.querySelector(".select-step-correct").addEventListener("change", (e) => { step.correct = e.target.value; });

      card.querySelector(".input-left-img").addEventListener("change", async (e) => {
        const f = e.target.files[0];
        if (!f) return;
        step.leftImg = await window.githubStore.compressImageFile(f);
        renderTroccoStepsEditor();
      });
      card.querySelector(".input-right-img").addEventListener("change", async (e) => {
        const f = e.target.files[0];
        if (!f) return;
        step.rightImg = await window.githubStore.compressImageFile(f);
        renderTroccoStepsEditor();
      });

      container.appendChild(card);
    });
  }

  async function saveCurrentEditingQuestion() {
    const type = ui.makerGenre;
    const title = $("edit-q-title").value.trim();
    if (!title) return toast("保存ファイル名を入力してください。", "error");

    const rawTime = parseInt($("edit-q-timelimit").value, 10);
    const timeLimit = (!isNaN(rawTime) && rawTime >= 5)
      ? rawTime
      : window.githubStore.getDefaultTimeLimit(type);

    for (let i = 0; i < ui.editingSteps.length; i++) {
      const s = ui.editingSteps[i];
      if (!s.question || !s.question.trim()) {
        return toast(`第${i + 1}問の問題文を入力してください。`, "error");
      }
      if (type === "bomber") {
        if (s.format === "text" && (!s.answers || !s.answers.length)) {
          return toast(`第${i + 1}問の答え一覧を最低1つ入力してください。`, "error");
        }
        if (s.format === "image" && (s.items || []).some((it) => !it.answer.trim())) {
          return toast(`第${i + 1}問のすべての画像パネルに答えを入力してください。`, "error");
        }
      } else if (type === "league") {
        if (!s.answer || !s.answer.trim()) {
          return toast(`第${i + 1}問の答えを入力してください。`, "error");
        }
      }
    }

    const qObj = {
      id: ui.editingQuestionId || ("q_" + Date.now().toString(36)),
      type,
      title,
      timeLimit,
      steps: ui.editingSteps,
      updatedAt: Date.now()
    };

    const btn = $("btn-save-question-github");
    btn.disabled = true;
    btn.textContent = "保存＆GitHub自動更新中...";
    try {
      await window.githubStore.saveAuthorQuestion(ui.makerAuthorId, qObj);
      toast("保存してGitHubを自動更新しました！", "success");
      await openGenreFilesScreen();
    } catch (err) {
      if (err.message === "NO_TOKEN") {
        toast("GitHub自動更新には「🔑 GitHubトークン」の入力が必要です。", "error");
        openModal("modal-github");
      } else {
        toast(err.message, "error");
      }
    } finally {
      btn.disabled = false;
      btn.textContent = "💾 保存してGitHubに自動更新";
    }
  }

  // =========================================================
  // ネットワーク同期（ホスト管理 & クライアント受信）
  // =========================================================
  function broadcastRoomState() {
    if (!window.quizNet.isHost) return;
    window.quizNet.broadcast({ type: "STATE_SYNC", state: roomState });
    renderRoomState();
  }

  function broadcastTimerSync() {
    if (!window.quizNet.isHost || !roomState.game) return;
    window.quizNet.broadcast({
      type: "TIMER_SYNC",
      timeLeft: roomState.game.timeLeft,
      timerRunning: roomState.game.timerRunning
    });
    updateTimerDisplayOnly();
  }

  function broadcastSound(name, opt = false) {
    window.soundEngine.play(name, opt);
    if (window.quizNet.isHost) {
      window.quizNet.broadcast({ type: "SOUND", name, opt });
    }
  }

  function swapPlayersInRoom(peerIdA, peerIdB) {
    const idxA = roomState.participants.findIndex((p) => p.peerId === peerIdA);
    const idxB = roomState.participants.findIndex((p) => p.peerId === peerIdB);
    if (idxA < 0 || idxB < 0 || idxA === idxB) return false;

    const tmp = roomState.participants[idxA];
    roomState.participants[idxA] = roomState.participants[idxB];
    roomState.participants[idxB] = tmp;

    const g = roomState.game;
    if (g && !g.started && g.type === "league") {
      const players = getActivePlayers();
      if (players.length > 0) {
        g.slots.forEach((slot, idx) => {
          const assigned = players[idx % players.length];
          if (assigned) {
            slot.assignedPeerId = assigned.peerId;
            slot.assignedName = assigned.name;
            slot.assignedAvatar = assigned.avatar;
          }
        });
      }
    }
    return true;
  }

  function setupHostNetworkHandlers() {
    window.quizNet.onHostReceive = (senderPeerId, msg) => {
      if (!msg || !msg.type) return;

      if (msg.type === "HELLO") {
        const pl = msg.payload || {};
        const existing = roomState.participants.find((p) => p.peerId === senderPeerId);
        const defaultTeamId = roomState.teams[0] ? roomState.teams[0].id : "team_1";
        if (!existing) {
          roomState.participants.push({
            peerId: senderPeerId,
            name: (pl.name || "ゲスト").slice(0, 16),
            nameLockedByHost: false,
            avatar: pl.avatar || AVATARS[0],
            role: pl.role === "spectator" ? "spectator" : "player",
            teamId: defaultTeamId
          });
        } else {
          if (!existing.nameLockedByHost && pl.name) {
            existing.name = pl.name.slice(0, 16);
          }
          if (pl.avatar) existing.avatar = pl.avatar;
        }
        window.quizNet.sendTo(senderPeerId, { type: "WELCOME", state: roomState });
        broadcastRoomState();
      } else if (msg.type === "REQUEST_ASSETS") {
        const g = roomState.game;
        if (!g || g.roundToken !== msg.roundToken || !Array.isArray(msg.keys)) return;
        streamAssetsSequentially(msg.roundToken, msg.keys, senderPeerId);
      } else if (msg.type === "SELF_TOGGLE_ROLE") {
        if (roomState.phase !== "lobby") return;
        const p = roomState.participants.find((x) => x.peerId === senderPeerId);
        if (p) {
          p.role = p.role === "player" ? "spectator" : "player";
          broadcastRoomState();
        }
      } else if (msg.type === "SWAP_REQUEST") {
        if (roomState.phase !== "playing" || !roomState.game || roomState.game.started) return;
        const fromP = roomState.participants.find((p) => p.peerId === senderPeerId);
        const toP = roomState.participants.find((p) => p.peerId === msg.targetPeerId);
        if (!fromP || !toP || fromP.role !== "player" || toP.role !== "player") return;
        window.quizNet.sendTo(toP.peerId, {
          type: "SWAP_PROMPT",
          fromPeerId: fromP.peerId,
          fromName: fromP.name
        });
      } else if (msg.type === "SWAP_RESPONSE") {
        if (roomState.phase !== "playing" || !roomState.game || roomState.game.started) return;
        const responder = roomState.participants.find((p) => p.peerId === senderPeerId);
        const requester = roomState.participants.find((p) => p.peerId === msg.fromPeerId);
        if (!responder || !requester) return;

        if (msg.accept) {
          if (swapPlayersInRoom(requester.peerId, responder.peerId)) {
            broadcastSound("lock");
            window.quizNet.sendTo(requester.peerId, { type: "TOAST", msg: `${responder.name} さんと席を交換しました！`, kind: "success" });
            window.quizNet.sendTo(responder.peerId, { type: "TOAST", msg: `${requester.name} さんと席を交換しました！`, kind: "success" });
            broadcastRoomState();
          }
        } else {
          window.quizNet.sendTo(requester.peerId, { type: "TOAST", msg: `${responder.name} さんに席交換を断られました。`, kind: "error" });
        }
      } else if (msg.type === "SUBMIT_LEAGUE_DRAW") {
        const g = roomState.game;
        if (!g || g.type !== "league" || !g.started) return;
        const slot = g.slots[msg.slotIdx];
        if (!slot || slot.locked || slot.opened) return;
        slot.drawing = msg.dataUrl;
        slot.locked = !!msg.locked;
        broadcastRoomState();
      } else if (msg.type === "TROCCO_VOTE") {
        const g = roomState.game;
        if (!g || g.type !== "trocco" || !g.started || g.resolved) return;
        const p = roomState.participants.find((x) => x.peerId === senderPeerId);
        if (!p || p.role !== "player") return;
        if (msg.side === "left" || msg.side === "right") {
          g.votes[senderPeerId] = msg.side;
          broadcastRoomState();
        }
      } else if (msg.type === "SEND_REACTION") {
        spawnFloatingReaction(msg.emoji, msg.senderName);
        window.quizNet.broadcast({ type: "REACTION", emoji: msg.emoji, senderName: msg.senderName });
      }
    };
  }

  function setupGuestNetworkHandlers() {
    window.quizNet.onConnectionLost = (reason) => {
      toast(reason, "error");
      leaveRoomToTop();
    };

    window.quizNet.onClientReceive = (msg) => {
      if (!msg || !msg.type) return;
      if (msg.type === "WELCOME" || msg.type === "STATE_SYNC") {
        const prevPhase = roomState.phase;
        const prevToken = roomState.game ? roomState.game.roundToken : "";
        roomState = msg.state;
        const newToken = roomState.game ? roomState.game.roundToken : "";

        // 別の問題に切り替わったら古い画像キャッシュを整理
        if (prevToken && prevToken !== newToken) {
          ui.assetMap.clear();
        }

        if (roomState.game && roomState.game.started) {
          ui.pendingSwapFromPeerId = null;
          closeModal("modal-seat-swap");
        }
        if (prevPhase !== roomState.phase) {
          if (roomState.phase === "playing") switchView("view-game");
          else switchView("view-lobby");
        }
        renderRoomState();
      } else if (msg.type === "ASSET_DATA") {
        if (!roomState.game || roomState.game.roundToken !== msg.roundToken) return;
        ui.assetMap.set(msg.key, msg.dataUrl);
        applyAssetToDom(msg.key, msg.dataUrl);
      } else if (msg.type === "TIMER_SYNC") {
        if (roomState.game) {
          roomState.game.timeLeft = msg.timeLeft;
          roomState.game.timerRunning = msg.timerRunning;
          updateTimerDisplayOnly();
        }
      } else if (msg.type === "SWAP_PROMPT") {
        if (roomState.game && roomState.game.started) return;
        ui.pendingSwapFromPeerId = msg.fromPeerId;
        $("seat-swap-message").textContent = `${msg.fromName} さんから席の交換を求められています。交換しますか？`;
        openModal("modal-seat-swap");
      } else if (msg.type === "TOAST") {
        toast(msg.msg, msg.kind || "info");
      } else if (msg.type === "SOUND") {
        window.soundEngine.play(msg.name, msg.opt);
      } else if (msg.type === "REACTION") {
        spawnFloatingReaction(msg.emoji, msg.senderName);
      } else if (msg.type === "RESULT_OVERLAY") {
        showResultOverlay(msg.emoji, msg.title, msg.detail, msg.shakeBomber);
      } else if (msg.type === "CLOSE_RESULT_OVERLAY") {
        hide($("game-result-overlay"));
      }
    };
  }

  // =========================================================
  // ロビー画面
  // =========================================================
  function bindLobbyFlow() {
    $("btn-copy-room-pass").addEventListener("click", () => {
      navigator.clipboard?.writeText(roomState.roomPassword).then(() => {
        toast("部屋のパスワードをコピーしました！", "success");
      }).catch(() => toast(`部屋パスワード：${roomState.roomPassword}`));
    });

    $("select-team-mode").addEventListener("change", (e) => {
      if (!window.quizNet.isHost) return;
      roomState.teamMode = e.target.value;
      if (roomState.teamMode === "versus" && roomState.teams.length < 2) {
        roomState.teams.push({ id: "team_" + Date.now(), name: "チームB", color: TEAM_COLORS[1], score: 0 });
      }
      broadcastRoomState();
    });

    $("btn-add-team").addEventListener("click", () => {
      if (!window.quizNet.isHost) return;
      const idx = roomState.teams.length;
      const color = TEAM_COLORS[idx % TEAM_COLORS.length];
      roomState.teams.push({ id: "team_" + Date.now(), name: `チーム${idx + 1}`, color, score: 0 });
      roomState.teamMode = "versus";
      broadcastRoomState();
    });

    $("btn-guest-toggle-role-lobby").addEventListener("click", () => {
      window.quizNet.sendToHost({ type: "SELF_TOGGLE_ROLE" });
    });

    document.querySelectorAll("#host-stage-launcher .tab-btn").forEach((tab) => {
      tab.addEventListener("click", () => {
        document.querySelectorAll("#host-stage-launcher .tab-btn").forEach((t) => t.classList.remove("active"));
        tab.classList.add("active");
        const src = tab.getAttribute("data-source");
        if (src === "authors") {
          show($("launcher-authors-panel"));
          hide($("launcher-presets-panel"));
        } else {
          hide($("launcher-authors-panel"));
          show($("launcher-presets-panel"));
        }
      });
    });

    $("btn-back-launcher-authors").addEventListener("click", () => {
      show($("launcher-author-list"));
      hide($("launcher-author-questions"));
    });
  }

  function renderRoomState() {
    const isHost = window.quizNet.isHost;

    document.querySelectorAll(".host-only-control").forEach((el) => isHost ? show(el) : hide(el));
    document.querySelectorAll(".guest-only-control").forEach((el) => !isHost ? show(el) : hide(el));
    document.querySelectorAll(".guest-only-panel").forEach((el) => !isHost ? show(el) : hide(el));
    document.querySelectorAll(".guest-only-badge").forEach((el) => !isHost ? show(el) : hide(el));

    if (roomState.phase === "lobby") {
      if (ui.currentView !== "view-lobby") switchView("view-lobby");
      renderLobbyDetails();
    } else if (roomState.phase === "playing") {
      if (ui.currentView !== "view-game") switchView("view-game");
      renderGameStage();
    }
  }

  function renderLobbyDetails() {
    const isHost = window.quizNet.isHost;
    $("select-team-mode").value = roomState.teamMode;
    $("display-team-mode").textContent = roomState.teamMode === "coop" ? "1チーム協力モード" : "複数チーム対戦モード";

    const teamsWrap = $("lobby-teams-list");
    teamsWrap.innerHTML = "";
    roomState.teams.forEach((team, tIdx) => {
      const row = document.createElement("div");
      row.className = "team-chip-row";

      const dot = document.createElement("span");
      dot.className = "team-color-dot";
      dot.style.background = team.color;
      row.appendChild(dot);

      if (isHost) {
        const nameInput = document.createElement("input");
        nameInput.type = "text";
        nameInput.value = team.name;
        nameInput.style.padding = "4px 8px";
        nameInput.style.fontSize = "0.86rem";
        nameInput.addEventListener("change", (e) => {
          team.name = e.target.value.trim() || "チーム";
          broadcastRoomState();
        });
        row.appendChild(nameInput);

        const scoreSpan = document.createElement("span");
        scoreSpan.textContent = `${team.score}pt`;
        scoreSpan.style.fontWeight = "800";
        row.appendChild(scoreSpan);

        if (roomState.teams.length > 1) {
          const delBtn = document.createElement("button");
          delBtn.className = "btn btn-sm btn-danger";
          delBtn.textContent = "削除";
          delBtn.addEventListener("click", () => {
            roomState.teams.splice(tIdx, 1);
            const fallbackId = roomState.teams[0].id;
            roomState.participants.forEach((p) => {
              if (p.teamId === team.id) p.teamId = fallbackId;
            });
            broadcastRoomState();
          });
          row.appendChild(delBtn);
        }
      } else {
        row.innerHTML += `<strong style="flex:1;">${escapeHtml(team.name)}</strong><span>${team.score}pt</span>`;
      }
      teamsWrap.appendChild(row);
    });

    const pWrap = $("lobby-participants");
    pWrap.innerHTML = "";
    if (!roomState.participants.length) {
      pWrap.innerHTML = `<div class="hint-text">まだ参加者がいません。部屋パスワードを共有してください。</div>`;
    }

    roomState.participants.forEach((p, pIdx) => {
      const row = document.createElement("div");
      row.className = "participant-row";
      const isMe = p.peerId === window.quizNet.myPeerId;

      const identity = document.createElement("div");
      identity.className = "p-identity";
      identity.innerHTML = `
        <span class="p-avatar">${p.avatar}</span>
        <span class="p-name">${escapeHtml(p.name)}${isMe ? " (あなた)" : ""}</span>
        <span class="p-role-badge ${p.role === "player" ? "badge-player" : "badge-spectator"}">${p.role === "player" ? "回答者" : "観戦者"}</span>
        ${p.nameLockedByHost ? `<span class="badge-locked" title="出題者が名前を確定済み">🔒確定</span>` : ""}
      `;
      row.appendChild(identity);

      if (isHost) {
        const ctrls = document.createElement("div");
        ctrls.className = "p-host-controls";

        const renameBtn = document.createElement("button");
        renameBtn.className = "btn btn-sm btn-outline";
        renameBtn.textContent = "✏️名前";
        renameBtn.addEventListener("click", () => {
          const nextName = prompt(`${p.name} の新しい表示名を入力（確定すると本人からは変更できなくなります）`, p.name);
          if (nextName !== null && nextName.trim()) {
            p.name = nextName.trim().slice(0, 16);
            p.nameLockedByHost = true;
            broadcastRoomState();
          }
        });
        ctrls.appendChild(renameBtn);

        const roleBtn = document.createElement("button");
        roleBtn.className = "btn btn-sm btn-secondary";
        roleBtn.textContent = p.role === "player" ? "観戦へ" : "回答へ";
        roleBtn.addEventListener("click", () => {
          p.role = p.role === "player" ? "spectator" : "player";
          broadcastRoomState();
        });
        ctrls.appendChild(roleBtn);

        if (roomState.teamMode === "versus") {
          const tSel = document.createElement("select");
          roomState.teams.forEach((t) => {
            const opt = document.createElement("option");
            opt.value = t.id;
            opt.textContent = t.name;
            if (p.teamId === t.id) opt.selected = true;
            tSel.appendChild(opt);
          });
          tSel.addEventListener("change", (e) => {
            p.teamId = e.target.value;
            broadcastRoomState();
          });
          ctrls.appendChild(tSel);
        }

        const kickBtn = document.createElement("button");
        kickBtn.className = "btn btn-sm btn-danger";
        kickBtn.textContent = "✕";
        kickBtn.title = "この参加者をリストから削除";
        kickBtn.addEventListener("click", () => {
          if (!confirm(`「${p.name}」さんをロビーから削除しますか？`)) return;
          roomState.participants.splice(pIdx, 1);
          broadcastRoomState();
        });
        ctrls.appendChild(kickBtn);

        row.appendChild(ctrls);
      }
      pWrap.appendChild(row);
    });

    if (isHost) renderLauncherAuthorsAndPresets();
  }

  function renderLauncherAuthorsAndPresets() {
    const aWrap = $("launcher-author-list");
    aWrap.innerHTML = "";
    const members = window.githubStore.members;
    if (!members.length) {
      aWrap.innerHTML = `<div class="hint-text">登録済みの作問者がいません。「サンプル問題」タブからすぐ遊べます！</div>`;
    } else {
      members.forEach((m) => {
        const item = document.createElement("div");
        item.className = "author-list-item";
        item.innerHTML = `<span class="author-item-name">${escapeHtml(m.name)}</span><span class="hint-text">問題を見る →</span>`;
        item.addEventListener("click", () => {
          askPasswordModal(`🔒 ${m.name} の問題を開く`, "パスワードを入力してください。", async (pw) => {
            const ok = window.githubStore.verifyAuthorPassword(m.id, pw);
            if (!ok) return toast("パスワードが違います。", "error");
            closeModal("modal-password");
            await openLauncherAuthorQuestions(m);
          });
        });
        aWrap.appendChild(item);
      });
    }

    const pWrap = $("launcher-presets-container");
    pWrap.innerHTML = "";
    window.githubStore.getPresets().forEach((q) => {
      pWrap.appendChild(createLaunchQuestionCard(q));
    });
  }

  async function openLauncherAuthorQuestions(member) {
    ui.launcherAuthorId = member.id;
    $("launcher-selected-author-name").textContent = `${member.name} の問題`;
    hide($("launcher-author-list"));
    show($("launcher-author-questions"));

    const container = $("launcher-questions-container");
    container.innerHTML = `<div class="hint-text">読み込み中...</div>`;
    const doc = await window.githubStore.fetchAuthorQuestions(member.id);
    container.innerHTML = "";
    if (!doc.questions || !doc.questions.length) {
      container.innerHTML = `<div class="hint-text">まだ問題が保存されていません。</div>`;
      return;
    }
    doc.questions.forEach((q) => container.appendChild(createLaunchQuestionCard(q)));
  }

  function createLaunchQuestionCard(q) {
    const typeBadges = { bomber: "💣 ボンバー", league: "✍️ リーグ", trocco: "🛒 トロッコ" };
    const count = (q.steps || []).length;
    const card = document.createElement("div");
    card.className = "launch-q-card";
    card.innerHTML = `
      <div>
        <div style="font-size:0.78rem; color:#93c5fd; font-weight:800;">${typeBadges[q.type]} ／ 全${count}問</div>
        <strong>${escapeHtml(q.title)}</strong>
      </div>
      <button class="btn btn-sm btn-primary">準備へ進む ▶</button>
    `;
    card.querySelector("button").addEventListener("click", () => startGameWithQuestion(q));
    return card;
  }

  // =========================================================
  // ゲーム準備段階（軽量ステップ＋画像分離＆分割送信）
  // =========================================================
  async function startGameWithQuestion(question) {
    if (!window.quizNet.isHost) return;
    stopHostTimer();

    const players = getActivePlayers();
    if (!players.length) {
      toast("回答者が1人もいません！ロビーで誰かを「回答者」にしてください。", "error");
      return;
    }

    const steps = question.steps || [];
    if (!steps.length) {
      toast("この問題ファイルには問題が登録されていません。", "error");
      return;
    }

    ui.hostSourceQuestion = question;
    ui.assetMap.clear();
    const { gameObj, assetKeys } = await buildStepGameObject(question, 0, players);
    if (!gameObj) return;

    roomState.phase = "playing";
    roomState.game = gameObj;
    ui.lastBomberTurnIdx = -1;
    ui.renderedBomberQuestionKey = "";
    ui.renderedLeagueOpenedSet = new Set();
    ui.lastLeagueRoundKey = "";
    clearLeagueCanvasNow();
    switchView("view-game");
    hide($("game-result-overlay"));
    broadcastSound("click");
    broadcastRoomState();

    // 準備画面が表示された直後から、画像を1枚ずつ分割配信
    if (assetKeys.length) {
      streamAssetsSequentially(gameObj.roundToken, assetKeys);
    }
  }

  async function buildStepGameObject(question, stepIdx, players) {
    if (!players || !players.length) {
      toast("回答者が0人のため問題を開始できません。ロビーで回答者を確認してください。", "error");
      return { gameObj: null, assetKeys: [] };
    }

    const steps = question.steps || [];
    const step = steps[stepIdx];
    if (!step) return { gameObj: null, assetKeys: [] };

    const type = question.type;
    const defTime = step.timeLimit || question.timeLimit || window.githubStore.getDefaultTimeLimit(type);
    const roundToken = `rt_${Date.now().toString(36)}_${stepIdx}`;
    const assetKeys = [];

    const base = {
      roundToken,
      type,
      title: question.title,
      stepIdx,
      totalSteps: steps.length,
      started: false,
      timeLimit: defTime,
      timeLeft: defTime,
      timerRunning: false
    };

    if (type === "bomber") {
      const isImg = step.format === "image";
      const totalSlots = isImg ? (step.items || []).length : (step.targetCount || 5);
      let itemsLite = [];

      if (isImg) {
        const rawItems = step.items || [];
        const beforeKeys = [];
        const afterKeys = [];
        for (let idx = 0; idx < rawItems.length; idx++) {
          const it = rawItems[idx];
          let bKey = "";
          let aKey = "";
          if (it.beforeImg) {
            bKey = `${roundToken}_b_${idx}`;
            const compB = await recompressDataUrlIfHeavy(it.beforeImg);
            ui.assetMap.set(bKey, compB);
            beforeKeys.push(bKey);
          }
          if (it.afterImg) {
            aKey = `${roundToken}_a_${idx}`;
            const compA = await recompressDataUrlIfHeavy(it.afterImg);
            ui.assetMap.set(aKey, compA);
            afterKeys.push(aKey);
          }
          itemsLite.push({
            beforeKey: bKey,
            afterKey: aKey,
            answer: it.answer,
            revealed: false
          });
        }
        // 問題用(before)を優先して先頭から送信し、その後解答後(after)を送信
        assetKeys.push(...beforeKeys, ...afterKeys);
      }

      return {
        gameObj: {
          ...base,
          format: isImg ? "image" : "text",
          question: step.question,
          totalSlots,
          snakeOrder: buildSnakeOrder(players.length, totalSlots),
          turnIndex: 0,
          finished: false,
          exploded: false,
          answersPool: isImg ? [] : (step.answers || []),
          usedAnswers: [],
          slotTexts: Array(totalSlots).fill(null),
          items: itemsLite
        },
        assetKeys
      };
    }

    if (type === "league") {
      const chars = Array.from(step.answer || "");
      const slots = chars.map((_, idx) => {
        const assignedPlayer = players[idx % players.length];
        return {
          idx,
          assignedPeerId: assignedPlayer.peerId,
          assignedName: assignedPlayer.name,
          assignedAvatar: assignedPlayer.avatar,
          drawing: null,
          locked: false,
          opened: false,
          judge: null
        };
      });
      ui.myLeagueSlotIdx = 0;
      return {
        gameObj: {
          ...base,
          question: step.question,
          answer: step.answer,
          slots
        },
        assetKeys
      };
    }

    // trocco
    let leftKey = "";
    let rightKey = "";
    if (step.leftImg) {
      leftKey = `${roundToken}_tl`;
      ui.assetMap.set(leftKey, await recompressDataUrlIfHeavy(step.leftImg));
      assetKeys.push(leftKey);
    }
    if (step.rightImg) {
      rightKey = `${roundToken}_tr`;
      ui.assetMap.set(rightKey, await recompressDataUrlIfHeavy(step.rightImg));
      assetKeys.push(rightKey);
    }

    return {
      gameObj: {
        ...base,
        currentStep: {
          question: step.question,
          leftText: step.leftText || "",
          rightText: step.rightText || "",
          leftKey,
          rightKey,
          correct: step.correct
        },
        votes: {},
        resolved: false,
        chosenSide: null,
        cartPos: "center",
        falling: false
      },
      assetKeys
    };
  }

  async function moveToNextStep() {
    const g = roomState.game;
    const src = ui.hostSourceQuestion;
    if (!window.quizNet.isHost || !g || !src) return;
    if (g.stepIdx >= g.totalSteps - 1) return;
    stopHostTimer();

    const players = getActivePlayers();
    ui.assetMap.clear();
    const { gameObj, assetKeys } = await buildStepGameObject(src, g.stepIdx + 1, players);
    if (!gameObj) return;

    roomState.game = gameObj;
    ui.lastBomberTurnIdx = -1;
    ui.renderedBomberQuestionKey = "";
    ui.renderedLeagueOpenedSet = new Set();
    ui.lastLeagueRoundKey = "";
    clearLeagueCanvasNow();
    hide($("game-result-overlay"));
    window.quizNet.broadcast({ type: "CLOSE_RESULT_OVERLAY" });
    broadcastSound("click");
    broadcastRoomState();

    if (assetKeys.length) {
      streamAssetsSequentially(gameObj.roundToken, assetKeys);
    }
  }

  function startHostTimer() {
    if (!window.quizNet.isHost || !roomState.game) return;
    stopHostTimer();
    roomState.game.timerRunning = true;
    broadcastTimerSync();

    ui.timerInterval = setInterval(() => {
      const g = roomState.game;
      if (!g || !g.timerRunning) {
        stopHostTimer();
        return;
      }
      if (g.timeLeft > 0) {
        g.timeLeft -= 1;
        if (g.timeLeft > 0) broadcastSound("tick", g.timeLeft <= 10);
        broadcastTimerSync();
      }
      if (g.timeLeft <= 0) {
        stopHostTimer();
        g.timerRunning = false;
        handleTimeUp(g);
      }
    }, 1000);
  }

  function stopHostTimer() {
    if (ui.timerInterval) {
      clearInterval(ui.timerInterval);
      ui.timerInterval = null;
    }
    if (roomState.game) roomState.game.timerRunning = false;
  }

  function handleTimeUp(g) {
    if (g.type === "bomber" && !g.finished) {
      triggerBomberExplode();
    } else if (g.type === "trocco" && !g.resolved) {
      resolveTroccoStep();
    } else if (g.type === "league") {
      broadcastSound("wrong");
      broadcastRoomState();
      toast("制限時間終了！出題者は回答を開いてください。");
    }
  }

  function updateTimerDisplayOnly() {
    const g = roomState.game;
    if (!g) return;
    $("game-timer-value").textContent = g.timeLeft;
    const timerPlate = document.querySelector(".nepu-timer-plate");
    if (g.started && g.timeLeft <= 10 && g.timerRunning) timerPlate.classList.add("urgent");
    else timerPlate.classList.remove("urgent");

    if (g.type === "bomber") {
      $("bomber-bomb-timer-badge").textContent = g.timeLeft;
      const bombEl = $("bomber-moving-bomb");
      bombEl.classList.remove("bomb-danger-mid", "bomb-danger-high");
      if (g.started && !g.finished) {
        const ratio = g.timeLimit > 0 ? g.timeLeft / g.timeLimit : 1;
        if (g.timeLeft <= 10) bombEl.classList.add("bomb-danger-high");
        else if (ratio <= 0.5) bombEl.classList.add("bomb-danger-mid");
      }
    }
  }

  // =========================================================
  // ゲーム操作コントロール
  // =========================================================
  function bindGameControls() {
    $("btn-host-round-start").addEventListener("click", () => {
      const g = roomState.game;
      if (!window.quizNet.isHost || !g || g.started) return;
      const inputVal = parseInt($("input-standby-timelimit").value, 10);
      const tl = (!isNaN(inputVal) && inputVal >= 5) ? inputVal : g.timeLimit;

      g.timeLimit = tl;
      g.timeLeft = tl;
      g.started = true;
      broadcastSound("click");
      broadcastRoomState();
      startHostTimer();
    });

    $("btn-host-pause-timer").addEventListener("click", () => {
      stopHostTimer();
      broadcastRoomState();
    });
    $("btn-host-resume-timer").addEventListener("click", () => {
      if (!roomState.game || !roomState.game.started || roomState.game.timeLeft <= 0) return;
      startHostTimer();
    });
    $("btn-host-reset-timer").addEventListener("click", () => {
      if (!roomState.game) return;
      stopHostTimer();
      roomState.game.timeLeft = roomState.game.timeLimit;
      broadcastRoomState();
    });

    $("btn-host-next-step").addEventListener("click", () => moveToNextStep());
    $("btn-result-next-step").addEventListener("click", () => moveToNextStep());

    $("btn-score-plus").addEventListener("click", () => adjustTeamScore(10));
    $("btn-score-minus").addEventListener("click", () => adjustTeamScore(-10));

    $("btn-host-back-lobby").addEventListener("click", () => {
      stopHostTimer();
      clearTimeout(ui.assetRequestTimer);
      roomState.phase = "lobby";
      roomState.game = null;
      ui.hostSourceQuestion = null;
      ui.assetMap.clear();
      ui.lastLeagueRoundKey = "";
      clearLeagueCanvasNow();
      hide($("game-result-overlay"));
      switchView("view-lobby");
      broadcastRoomState();
    });

    $("btn-close-result-overlay").addEventListener("click", () => hide($("game-result-overlay")));

    document.querySelectorAll(".reaction-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const emoji = btn.getAttribute("data-emoji");
        const sender = window.quizNet.isHost
          ? roomState.hostName
          : (roomState.participants.find((p) => p.peerId === window.quizNet.myPeerId)?.name || "観戦者");
        if (window.quizNet.isHost) {
          spawnFloatingReaction(emoji, sender);
          window.quizNet.broadcast({ type: "REACTION", emoji, senderName: sender });
        } else {
          window.quizNet.sendToHost({ type: "SEND_REACTION", emoji, senderName: sender });
        }
      });
    });

    $("btn-bomber-correct").addEventListener("click", () => {
      const custom = $("input-bomber-free-answer").value.trim();
      $("input-bomber-free-answer").value = "";
      advanceBomberCorrect(custom || "⭕ 正解！");
    });
    $("btn-bomber-wrong").addEventListener("click", () => broadcastSound("wrong"));
    $("btn-bomber-force-clear").addEventListener("click", () => triggerBomberClear());
    $("btn-bomber-force-explode").addEventListener("click", () => triggerBomberExplode());

    $("btn-league-mode-correct").addEventListener("click", () => {
      ui.leagueJudgeMode = "correct";
      $("btn-league-mode-correct").classList.add("active-correct");
      $("btn-league-mode-wrong").classList.remove("active-wrong");
    });
    $("btn-league-mode-wrong").addEventListener("click", () => {
      ui.leagueJudgeMode = "wrong";
      $("btn-league-mode-wrong").classList.add("active-wrong");
      $("btn-league-mode-correct").classList.remove("active-correct");
    });

    $("btn-league-reveal-all").addEventListener("click", () => {
      const g = roomState.game;
      if (!g || g.type !== "league") return;
      let count = 0;
      g.slots.forEach((s) => {
        if (!s.opened) {
          s.opened = true;
          s.judge = ui.leagueJudgeMode;
          count++;
        }
      });
      if (count > 0) {
        broadcastSound(ui.leagueJudgeMode === "correct" ? "openCorrect" : "openWrong");
        broadcastRoomState();
      }
    });

    $("btn-league-judge-team-win").addEventListener("click", () => {
      stopHostTimer();
      awardCurrentActiveTeam(30);
      broadcastSound("clearFanfare");
      broadcastRoomState();
      emitResultOverlay("🏆", "CLEAR!", "見事全員の力で正解しました！（+30pt）");
    });

    $("btn-league-judge-team-lose").addEventListener("click", () => {
      stopHostTimer();
      broadcastSound("wrong");
      emitResultOverlay("💦", "残念…", "あと一歩！次の問題へ進みましょう！");
    });

    $("btn-trocco-left").addEventListener("click", () => submitTroccoVote("left"));
    $("btn-trocco-right").addEventListener("click", () => submitTroccoVote("right"));
    $("btn-trocco-resolve").addEventListener("click", () => resolveTroccoStep());
    $("btn-trocco-next").addEventListener("click", () => moveToNextStep());
  }

  function adjustTeamScore(delta) {
    if (!window.quizNet.isHost) return;
    const tid = $("select-score-adjust-team").value;
    const t = roomState.teams.find((x) => x.id === tid);
    if (t) {
      t.score = Math.max(0, t.score + delta);
      broadcastSound("click");
      broadcastRoomState();
    }
  }

  function awardCurrentActiveTeam(pts) {
    if (!roomState.teams.length) return;
    if (roomState.teamMode === "coop") {
      roomState.teams[0].score += pts;
    } else {
      const selId = $("select-score-adjust-team").value;
      const t = roomState.teams.find((x) => x.id === selId) || roomState.teams[0];
      t.score += pts;
    }
  }

  function emitResultOverlay(emoji, title, detail, shakeBomber = false) {
    showResultOverlay(emoji, title, detail, shakeBomber);
    if (window.quizNet.isHost) {
      window.quizNet.broadcast({ type: "RESULT_OVERLAY", emoji, title, detail, shakeBomber });
    }
  }

  function showResultOverlay(emoji, title, detail, shakeBomber = false) {
    $("result-emoji").textContent = emoji;
    $("result-title").textContent = title;
    $("result-detail").textContent = detail;

    const g = roomState.game;
    const hasNext = window.quizNet.isHost && g && g.stepIdx < g.totalSteps - 1;
    if (hasNext) show($("btn-result-next-step"));
    else hide($("btn-result-next-step"));

    show($("game-result-overlay"));
    if (shakeBomber) {
      const st = $("stage-bomber");
      st.classList.remove("exploded");
      void st.offsetWidth;
      st.classList.add("exploded");
    }
  }

  function spawnFloatingReaction(emoji, name) {
    const box = $("floating-reactions");
    const el = document.createElement("div");
    el.className = "float-emoji";
    el.style.right = Math.floor(Math.random() * 80) + "px";
    el.textContent = `${emoji} ${name || ""}`;
    box.appendChild(el);
    setTimeout(() => el.remove(), 1850);
  }

  function attachSeatPreparationBehavior(el, player, isHost, myRole, gameStarted) {
    if (gameStarted) return;

    if (isHost) {
      el.classList.add("seat-draggable");
      el.setAttribute("draggable", "true");

      const hint = document.createElement("div");
      hint.className = "seat-drag-hint";
      hint.textContent = "✋ ドラッグで入替";
      el.appendChild(hint);

      el.addEventListener("dragstart", (e) => {
        ui.dragSrcPlayerIdx = player.peerId;
        el.classList.add("seat-dragging");
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
      });
      el.addEventListener("dragend", () => {
        el.classList.remove("seat-dragging");
        document.querySelectorAll(".seat-drag-over").forEach((x) => x.classList.remove("seat-drag-over"));
      });
      el.addEventListener("dragover", (e) => {
        e.preventDefault();
        el.classList.add("seat-drag-over");
      });
      el.addEventListener("dragleave", () => {
        el.classList.remove("seat-drag-over");
      });
      el.addEventListener("drop", (e) => {
        e.preventDefault();
        el.classList.remove("seat-drag-over");
        if (ui.dragSrcPlayerIdx && ui.dragSrcPlayerIdx !== player.peerId) {
          if (swapPlayersInRoom(ui.dragSrcPlayerIdx, player.peerId)) {
            broadcastSound("click");
            broadcastRoomState();
          }
        }
        ui.dragSrcPlayerIdx = null;
      });
    } else if (myRole === "player" && player.peerId !== window.quizNet.myPeerId) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-seat-swap";
      btn.textContent = "🔄 席交換";
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        window.quizNet.sendToHost({ type: "SWAP_REQUEST", targetPeerId: player.peerId });
        toast(`${player.name} さんに席交換を申し込みました！`);
      });
      el.appendChild(btn);
    }
  }

  // =========================================================
  // 各ゲームステージのレンダリング
  // =========================================================
  function renderGameStage() {
    const g = roomState.game;
    if (!g) return;
    const isHost = window.quizNet.isHost;

    const sb = $("game-scoreboard");
    sb.innerHTML = "";
    const selScore = $("select-score-adjust-team");
    const prevSel = selScore.value;
    selScore.innerHTML = "";
    roomState.teams.forEach((t) => {
      const pill = document.createElement("div");
      pill.className = "score-pill";
      pill.style.borderColor = t.color;
      pill.innerHTML = `<span>${escapeHtml(t.name)}</span><span class="s-pts">${t.score}pt</span>`;
      sb.appendChild(pill);

      const opt = document.createElement("option");
      opt.value = t.id;
      opt.textContent = t.name;
      if (t.id === prevSel) opt.selected = true;
      selScore.appendChild(opt);
    });

    const modeNames = { bomber: "5ボンバー", league: "5リーグ", trocco: "トロッコ" };
    $("game-mode-badge").textContent = modeNames[g.type] || "QUIZ";
    $("game-question-title").textContent = g.title;
    $("game-step-badge").textContent = `第${g.stepIdx + 1}問 / ${g.totalSteps}`;
    updateTimerDisplayOnly();

    if (isHost) {
      show($("host-game-toolbar"));
      if (g.started) {
        if (g.timerRunning) { show($("btn-host-pause-timer")); hide($("btn-host-resume-timer")); }
        else { hide($("btn-host-pause-timer")); show($("btn-host-resume-timer")); }
        show($("btn-host-reset-timer"));
      } else {
        hide($("btn-host-pause-timer"));
        hide($("btn-host-resume-timer"));
        hide($("btn-host-reset-timer"));
      }
      if (g.stepIdx < g.totalSteps - 1) show($("btn-host-next-step"));
      else hide($("btn-host-next-step"));
    } else {
      hide($("host-game-toolbar"));
    }

    const standbyBar = $("round-standby-bar");
    if (!g.started) {
      show(standbyBar);
      if (isHost) {
        show($("host-standby-controls"));
        hide($("guest-standby-controls"));
        $("standby-step-label").textContent = `第${g.stepIdx + 1}問 準備中`;
        if (document.activeElement !== $("input-standby-timelimit")) {
          $("input-standby-timelimit").value = g.timeLimit;
        }
      } else {
        hide($("host-standby-controls"));
        show($("guest-standby-controls"));
      }
    } else {
      hide(standbyBar);
    }

    hide($("stage-bomber"));
    hide($("stage-league"));
    hide($("stage-trocco"));

    if (g.type === "bomber") {
      show($("stage-bomber"));
      renderBomberStage(g, isHost);
    } else if (g.type === "league") {
      show($("stage-league"));
      renderLeagueStage(g, isHost);
    } else if (g.type === "trocco") {
      show($("stage-trocco"));
      renderTroccoStage(g, isHost);
    }
  }

  // ---------------- A. 本家風ファイブボンバー ----------------
  function advanceBomberCorrect(answerText, usedPoolKey = null) {
    const g = roomState.game;
    if (!g || g.type !== "bomber" || !g.started || g.finished) return;

    if (usedPoolKey && !g.usedAnswers.includes(usedPoolKey)) {
      g.usedAnswers.push(usedPoolKey);
    }

    if (g.format === "text") {
      if (g.turnIndex < g.totalSlots) {
        g.slotTexts[g.turnIndex] = answerText;
        g.turnIndex += 1;
        awardCurrentActiveTeam(10);
        broadcastSound("correct");
      }
      if (g.turnIndex >= g.totalSlots) {
        triggerBomberClear();
        return;
      }
    } else {
      const targetIdx = typeof usedPoolKey === "number" ? usedPoolKey : g.items.findIndex((x) => !x.revealed);
      if (targetIdx >= 0 && g.items[targetIdx] && !g.items[targetIdx].revealed) {
        g.items[targetIdx].revealed = true;
        g.turnIndex += 1;
        awardCurrentActiveTeam(10);
        broadcastSound("correct");
      }
      if (g.items.every((x) => x.revealed)) {
        triggerBomberClear();
        return;
      }
    }
    broadcastRoomState();
  }

  function triggerBomberClear() {
    const g = roomState.game;
    if (!g || g.type !== "bomber") return;
    stopHostTimer();
    g.finished = true;
    broadcastSound("clearFanfare");
    broadcastRoomState();
    emitResultOverlay("🎉", "BONBER CLEAR!", "見事制限時間内にすべて答えきりました！");
  }

  function triggerBomberExplode() {
    const g = roomState.game;
    if (!g || g.type !== "bomber") return;
    stopHostTimer();
    g.finished = true;
    g.exploded = true;
    broadcastSound("explode");
    broadcastRoomState();
    emitResultOverlay("💥", "BOMB EXPLODED!", "タイムアップ！爆弾が爆発しました…", true);
  }

  function renderBomberStage(g, isHost) {
    const players = getActivePlayers();
    const myRole = getMyRoleInRoom();
    const P = Math.max(1, players.length);

    $("bomber-question-text").textContent = g.started ? g.question : "？？？（スタートを押すと問題が表示されます）";

    const clearedCount = g.format === "text"
      ? g.slotTexts.filter(Boolean).length
      : g.items.filter((x) => x.revealed).length;
    $("bomber-progress-badge").textContent = `${clearedCount} / ${g.totalSlots}`;

    const currentPlayerIdx = g.snakeOrder[Math.min(g.turnIndex, g.snakeOrder.length - 1)] || 0;
    const currentPlayer = players[currentPlayerIdx];
    const targetPct = ((currentPlayerIdx + 0.5) / P) * 100;

    const markersWrap = $("bomber-turn-markers");
    if (markersWrap.children.length !== P) {
      markersWrap.innerHTML = "";
      for (let i = 0; i < P; i++) {
        const dot = document.createElement("div");
        dot.className = "rail-marker-dot";
        dot.style.left = `${((i + 0.5) / P) * 100}%`;
        markersWrap.appendChild(dot);
      }
    }

    const bombEl = $("bomber-moving-bomb");
    bombEl.style.left = `${targetPct}%`;
    updateTimerDisplayOnly();

    if (g.started && !g.finished && ui.lastBomberTurnIdx !== g.turnIndex) {
      const prevPlayerIdx = ui.lastBomberTurnIdx >= 0
        ? (g.snakeOrder[Math.min(ui.lastBomberTurnIdx, g.snakeOrder.length - 1)] || 0)
        : -1;
      if (prevPlayerIdx === currentPlayerIdx && g.turnIndex > 0) {
        bombEl.classList.remove("bounce-repeat");
        void bombEl.offsetWidth;
        bombEl.classList.add("bounce-repeat");
      }
      ui.lastBomberTurnIdx = g.turnIndex;
    }

    const fxEl = $("bomber-explosion-fx");
    if (g.exploded) {
      fxEl.style.left = `${targetPct}%`;
      show(fxEl);
    } else {
      hide(fxEl);
    }

    $("bomber-turn-announce").textContent = !g.started
      ? "⏳ 準備段階（席の確認・入替ができます）"
      : (g.finished
        ? (g.exploded ? "💥 爆発！" : "🎉 クリア！")
        : (currentPlayer ? `💣 現在の回答者：${currentPlayer.avatar} ${currentPlayer.name} さん` : "待機中"));

    const pipesWrap = $("bomber-pipes-container");
    const imgsWrap = $("bomber-images-container");
    const seatsBar = $("bomber-img-seats-bar");

    if (g.format === "text") {
      show(pipesWrap);
      hide(imgsWrap);
      hide(seatsBar);
      pipesWrap.style.gridTemplateColumns = `repeat(${P}, minmax(100px, 1fr))`;
      pipesWrap.innerHTML = "";

      if (!players.length) {
        pipesWrap.innerHTML = `<div class="hint-text" style="text-align:center; padding:20px;">回答者がいません</div>`;
      } else {
        players.forEach((p, pIdx) => {
          const col = document.createElement("div");
          const isMyTurn = g.started && !g.finished && pIdx === currentPlayerIdx;
          col.className = "bomber-pipe-col" + (isMyTurn ? " active-turn" : "");

          const tube = document.createElement("div");
          tube.className = "pipe-tube";

          const myTurns = [];
          g.snakeOrder.forEach((assignedPIdx, turnNum) => {
            if (assignedPIdx === pIdx) myTurns.push(turnNum);
          });

          myTurns.forEach((turnNum, depthIdx) => {
            const slotDiv = document.createElement("div");
            const val = g.slotTexts[turnNum];
            const isCurrentTarget = g.started && !g.finished && turnNum === g.turnIndex;
            slotDiv.className = "pipe-slot" + (val ? " filled" : "") + (isCurrentTarget ? " current-target" : "");
            if (val && turnNum < g.turnIndex - 1) {
              slotDiv.style.animation = "none";
            }
            slotDiv.textContent = val || `枠${depthIdx + 1} (${turnNum + 1}手目)`;
            tube.appendChild(slotDiv);
          });

          col.appendChild(tube);

          const plate = document.createElement("div");
          plate.className = "pipe-player-plate";
          plate.textContent = `${pIdx + 1}. ${p.avatar} ${p.name}`;
          col.appendChild(plate);

          attachSeatPreparationBehavior(col, p, isHost, myRole, g.started);
          pipesWrap.appendChild(col);
        });
      }
    } else {
      hide(pipesWrap);
      show(seatsBar);
      show(imgsWrap);

      seatsBar.style.gridTemplateColumns = `repeat(${P}, minmax(100px, 1fr))`;
      seatsBar.innerHTML = "";
      players.forEach((p, pIdx) => {
        const sc = document.createElement("div");
        sc.className = "seat-strip-card";
        if (g.started && !g.finished && pIdx === currentPlayerIdx) {
          sc.style.borderColor = "#fde047";
          sc.style.boxShadow = "0 0 14px rgba(253,224,71,0.55)";
        }
        sc.innerHTML = `<div>${pIdx + 1}番：${p.avatar} ${escapeHtml(p.name)}</div>`;
        attachSeatPreparationBehavior(sc, p, isHost, myRole, g.started);
        seatsBar.appendChild(sc);
      });

      // 画像欠損がないかチェックし、足りなければ自動再要求
      const neededKeys = [];
      g.items.forEach((it) => {
        if (it.beforeKey) neededKeys.push(it.beforeKey);
        if (it.afterKey) neededKeys.push(it.afterKey);
      });
      scheduleMissingAssetCheck(g.roundToken, neededKeys);

      const questionKey = `${g.roundToken}_${g.started}_${g.items.length}`;
      if (!g.started) {
        ui.renderedBomberQuestionKey = "";
        imgsWrap.innerHTML = `<div class="hint-text" style="grid-column:1/-1; text-align:center; padding:30px;">スタートを押すと画像パネル（全${g.items.length}枚）が表示されます</div>`;
      } else if (ui.renderedBomberQuestionKey !== questionKey || imgsWrap.children.length !== g.items.length) {
        ui.renderedBomberQuestionKey = questionKey;
        imgsWrap.innerHTML = "";
        g.items.forEach((item, idx) => {
          const panel = createBomberImagePanelElement(item, idx, isHost, g.finished);
          imgsWrap.appendChild(panel);
        });
      } else {
        g.items.forEach((item, idx) => {
          const existing = imgsWrap.children[idx];
          if (!existing) return;
          const wasRevealed = existing.dataset.revealed === "1";
          if (item.revealed !== wasRevealed) {
            const fresh = createBomberImagePanelElement(item, idx, isHost, g.finished);
            imgsWrap.replaceChild(fresh, existing);
          }
        });
      }
    }

    const consoleEl = $("host-bomber-console");
    if (isHost && g.started) {
      show(consoleEl);
      $("bomber-console-current-player").textContent = currentPlayer ? `${currentPlayer.avatar} ${currentPlayer.name}` : "-";

      const chipsWrap = $("bomber-answer-buttons");
      chipsWrap.innerHTML = "";
      if (g.format === "text") {
        g.answersPool.forEach((ans) => {
          const btn = document.createElement("button");
          const used = g.usedAnswers.includes(ans);
          btn.className = "answer-chip-btn" + (used ? " used" : "");
          btn.textContent = ans;
          btn.disabled = used || g.finished;
          btn.addEventListener("click", () => advanceBomberCorrect(ans, ans));
          chipsWrap.appendChild(btn);
        });
      } else {
        g.items.forEach((it, idx) => {
          const btn = document.createElement("button");
          btn.className = "answer-chip-btn" + (it.revealed ? " used" : "");
          btn.textContent = `${idx + 1}. ${it.answer}`;
          btn.disabled = it.revealed || g.finished;
          btn.addEventListener("click", () => advanceBomberCorrect(it.answer, idx));
          chipsWrap.appendChild(btn);
        });
      }
    } else {
      hide(consoleEl);
    }
  }

  function createBomberImagePanelElement(item, idx, isHost, isFinished) {
    const panel = document.createElement("div");
    panel.className = "bomber-img-panel" + (item.revealed ? " revealed" : "");
    panel.dataset.revealed = item.revealed ? "1" : "0";
    const activeKey = item.revealed ? (item.afterKey || item.beforeKey) : item.beforeKey;

    panel.innerHTML = `
      <div class="panel-num">パネル ${idx + 1}</div>
      ${activeKey
        ? renderAssetSlotHtml(activeKey, `パネル${idx + 1}`)
        : `<div style="height:145px;display:flex;align-items:center;justify-content:center;color:#64748b;">画像なし</div>`}
      ${item.revealed
        ? `<div class="panel-answer-red">${escapeHtml(item.answer)}</div>`
        : `<div class="panel-answer-hidden">？？？</div>`}
    `;

    if (isHost && !item.revealed && !isFinished) {
      panel.style.cursor = "pointer";
      panel.addEventListener("click", () => advanceBomberCorrect(item.answer, idx));
    }
    return panel;
  }

  // ---------------- B. 可変リーグ ----------------
  let canvasState = { isDrawing: false, mode: "pen", lastX: 0, lastY: 0 };

  function clearLeagueCanvasNow() {
    const canvas = $("league-canvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  function exportLightweightCanvasDataUrl(sourceCanvas) {
    const small = document.createElement("canvas");
    small.width = 160;
    small.height = 160;
    const sCtx = small.getContext("2d");
    sCtx.drawImage(sourceCanvas, 0, 0, 160, 160);
    return small.toDataURL("image/png");
  }

  function initLeagueCanvas() {
    const canvas = $("league-canvas");
    const ctx = canvas.getContext("2d");
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    const getPos = (e) => {
      const rect = canvas.getBoundingClientRect();
      return {
        x: (e.clientX - rect.left) * (canvas.width / rect.width),
        y: (e.clientY - rect.top) * (canvas.height / rect.height)
      };
    };

    canvas.addEventListener("pointerdown", (e) => {
      const g = roomState.game;
      if (!g || g.type !== "league" || !g.started) return;
      const slot = g.slots[ui.myLeagueSlotIdx];
      if (!slot || slot.locked || slot.opened) return;

      canvas.setPointerCapture(e.pointerId);
      canvasState.isDrawing = true;
      const pos = getPos(e);
      canvasState.lastX = pos.x;
      canvasState.lastY = pos.y;
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!canvasState.isDrawing) return;
      const pos = getPos(e);
      ctx.save();
      if (canvasState.mode === "eraser") {
        ctx.globalCompositeOperation = "destination-out";
        ctx.lineWidth = 24;
      } else {
        ctx.globalCompositeOperation = "source-over";
        ctx.strokeStyle = "#000000";
        ctx.lineWidth = 14;
      }
      ctx.beginPath();
      ctx.moveTo(canvasState.lastX, canvasState.lastY);
      ctx.lineTo(pos.x, pos.y);
      ctx.stroke();
      ctx.restore();

      canvasState.lastX = pos.x;
      canvasState.lastY = pos.y;
    });

    const endDraw = () => { canvasState.isDrawing = false; };
    canvas.addEventListener("pointerup", endDraw);
    canvas.addEventListener("pointercancel", endDraw);

    $("btn-canvas-pen").addEventListener("click", () => { canvasState.mode = "pen"; });
    $("btn-canvas-eraser").addEventListener("click", () => { canvasState.mode = "eraser"; });
    $("btn-canvas-clear").addEventListener("click", () => {
      const g = roomState.game;
      const slot = g && g.slots && g.slots[ui.myLeagueSlotIdx];
      if (!g || !g.started || !slot || slot.locked || slot.opened) return;
      clearLeagueCanvasNow();
    });

    $("btn-league-lock").addEventListener("click", () => {
      const g = roomState.game;
      if (!g || g.type !== "league" || !g.started) return;
      const slot = g.slots[ui.myLeagueSlotIdx];
      if (!slot || slot.locked || slot.opened) return;

      const dataUrl = exportLightweightCanvasDataUrl(canvas);
      slot.locked = true;
      slot.drawing = dataUrl;

      window.soundEngine.play("lock");
      window.quizNet.sendToHost({
        type: "SUBMIT_LEAGUE_DRAW",
        slotIdx: ui.myLeagueSlotIdx,
        dataUrl,
        locked: true
      });
      renderLeagueStage(g, false);
    });
  }

  function loadSlotImageToCanvas(dataUrl) {
    clearLeagueCanvasNow();
    if (!dataUrl) return;
    const canvas = $("league-canvas");
    const ctx = canvas.getContext("2d");
    const img = new Image();
    img.onload = () => ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    img.src = dataUrl;
  }

  function renderLeagueStage(g, isHost) {
    const players = getActivePlayers();
    const myRole = getMyRoleInRoom();
    $("league-question-text").textContent = g.started ? g.question : "？？？（スタートを押すと問題が表示されます）";
    $("league-char-count").textContent = `${g.slots.length}文字`;

    const roundKey = `${g.roundToken}_${g.started}`;
    const isNewRound = ui.lastLeagueRoundKey !== roundKey;
    if (isNewRound) {
      ui.lastLeagueRoundKey = roundKey;
      ui.renderedLeagueOpenedSet = new Set();
    }

    const boxesWrap = $("league-boxes-container");
    boxesWrap.innerHTML = "";

    g.slots.forEach((slot) => {
      const card = document.createElement("div");
      card.className = "league-char-card" + (isHost && g.started ? " clickable-host" : "");

      const box = document.createElement("div");
      box.className = "league-slot-box";

      if (slot.opened) {
        box.classList.add(slot.judge === "correct" ? "opened-correct" : "opened-wrong");
        const stateKey = `${slot.idx}_${slot.judge}`;
        if (ui.renderedLeagueOpenedSet.has(stateKey)) {
          box.style.animation = "none";
        } else {
          ui.renderedLeagueOpenedSet.add(stateKey);
        }
        box.innerHTML = `
          <span class="judge-stamp">${slot.judge === "correct" ? "⭕" : "❌"}</span>
          ${slot.drawing
            ? `<img class="opened-drawing" src="${slot.drawing}" alt="解答">`
            : `<span class="secret-cover" style="color:#fff;">未記入</span>`}
        `;
      } else {
        box.classList.add(slot.locked ? "closed-locked" : "closed-empty");
        if (isHost && g.started) {
          box.innerHTML = `
            ${slot.drawing ? `<img class="host-mini-preview" src="${slot.drawing}" alt="プレビュー">` : `<span class="secret-cover">?</span>`}
            <span class="host-click-badge">${slot.locked ? "🔒確定(クリックで開く)" : "記入中…(開く)"}</span>
          `;
        } else {
          box.innerHTML = `<span class="secret-cover">${slot.locked ? "🔒" : (g.started ? "?" : `${slot.idx + 1}枠`)}</span>`;
        }
      }

      if (isHost && g.started) {
        card.addEventListener("click", () => {
          if (!slot.opened) {
            slot.opened = true;
            slot.judge = ui.leagueJudgeMode;
          } else {
            slot.judge = slot.judge === "correct" ? "wrong" : "correct";
          }
          broadcastSound(slot.judge === "correct" ? "openCorrect" : "openWrong");
          broadcastRoomState();
        });
      }

      const label = document.createElement("div");
      label.className = "league-player-label";
      label.textContent = `${slot.idx + 1}. ${slot.assignedAvatar} ${slot.assignedName}`;

      card.appendChild(box);
      card.appendChild(label);

      const assignedObj = players.find((p) => p.peerId === slot.assignedPeerId);
      if (assignedObj) {
        attachSeatPreparationBehavior(card, assignedObj, isHost, myRole, g.started);
      }

      boxesWrap.appendChild(card);
    });

    const drawArea = $("player-league-draw-area");
    if (!isHost && g.started && myRole === "player") {
      const mySlots = g.slots.filter((s) => s.assignedPeerId === window.quizNet.myPeerId);
      if (mySlots.length) {
        show(drawArea);
        if (isNewRound || !mySlots.some((s) => s.idx === ui.myLeagueSlotIdx)) {
          ui.myLeagueSlotIdx = mySlots[0].idx;
          loadSlotImageToCanvas(mySlots[0].drawing);
        }
        const curSlot = g.slots[ui.myLeagueSlotIdx];
        $("league-my-slot-label").textContent = `あなたの担当：${curSlot.idx + 1}文字目`;

        const switcher = $("league-slot-switcher");
        switcher.innerHTML = "";
        if (mySlots.length > 1) {
          show(switcher);
          mySlots.forEach((ms) => {
            const b = document.createElement("button");
            b.className = "btn btn-sm " + (ms.idx === ui.myLeagueSlotIdx ? "btn-primary" : "btn-outline");
            b.textContent = `${ms.idx + 1}枠目${ms.locked ? "🔒" : ""}`;
            b.addEventListener("click", () => {
              const cur = g.slots[ui.myLeagueSlotIdx];
              if (cur && !cur.locked && !cur.opened) {
                cur.drawing = exportLightweightCanvasDataUrl($("league-canvas"));
              }
              ui.myLeagueSlotIdx = ms.idx;
              loadSlotImageToCanvas(ms.drawing);
              renderLeagueStage(g, false);
            });
            switcher.appendChild(b);
          });
        } else {
          hide(switcher);
        }

        const isLocked = curSlot.locked || curSlot.opened;
        if (isLocked) {
          show($("league-lock-overlay"));
          $("btn-league-lock").textContent = "🔒 確定済み";
          $("btn-league-lock").disabled = true;
          $("btn-canvas-pen").disabled = true;
          $("btn-canvas-eraser").disabled = true;
          $("btn-canvas-clear").disabled = true;
        } else {
          hide($("league-lock-overlay"));
          $("btn-league-lock").textContent = "🔒 ロック（確定）";
          $("btn-league-lock").disabled = false;
          $("btn-canvas-pen").disabled = false;
          $("btn-canvas-eraser").disabled = false;
          $("btn-canvas-clear").disabled = false;
        }
      } else {
        hide(drawArea);
      }
    } else {
      if (isNewRound) clearLeagueCanvasNow();
      hide(drawArea);
    }

    const hostConsole = $("host-league-console");
    if (isHost && g.started) {
      show(hostConsole);
      $("league-host-answer-memo").textContent = g.answer;
    } else {
      hide(hostConsole);
    }
  }

  // ---------------- C. 本家風トロッコアドベンチャー ----------------
  function startTrocco3DLoop() {
    const canvas = $("trocco-3d-canvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");

    const drawFrame = () => {
      const g = roomState.game;
      if (g && g.type === "trocco") {
        const w = canvas.width;
        const h = canvas.height;
        const speed = !g.started ? 0.008 : (g.resolved ? 0.048 : 0.025);
        ui.troccoAnimOffset = (ui.troccoAnimOffset + speed) % 1;

        if (g.falling) ui.troccoFallProgress = Math.min(1, ui.troccoFallProgress + 0.04);
        else ui.troccoFallProgress = 0;

        const skyGrad = ctx.createLinearGradient(0, 0, 0, h);
        skyGrad.addColorStop(0, "#05070e");
        skyGrad.addColorStop(0.45, "#1a1528");
        skyGrad.addColorStop(1, "#2a1810");
        ctx.fillStyle = skyGrad;
        ctx.fillRect(0, 0, w, h);

        ctx.save();
        if (g.falling) ctx.translate(0, -ui.troccoFallProgress * 90);

        let vanishX = w * 0.5;
        if (g.cartPos === "left") vanishX = w * 0.34;
        else if (g.cartPos === "right") vanishX = w * 0.66;
        const vanishY = h * 0.34;

        for (let i = 0; i < 6; i++) {
          const t = ((i / 6) + ui.troccoAnimOffset) % 1;
          const depth = Math.pow(t, 2.2);
          const rx = 70 + depth * (w * 0.58);
          const ry = 40 + depth * (h * 0.72);
          ctx.strokeStyle = `rgba(180, 110, 50, ${0.15 + depth * 0.5})`;
          ctx.lineWidth = 2 + depth * 8;
          ctx.beginPath();
          ctx.ellipse(vanishX, vanishY + depth * 40, rx, ry, 0, Math.PI, 0);
          ctx.stroke();
        }

        const drawRailTrack = (xBottomLeft, xBottomRight, xTopLeft, xTopRight, broken = false) => {
          const limit = broken ? 0.55 : 1;
          for (let i = 0; i < 10; i++) {
            const t = ((i / 10) + ui.troccoAnimOffset) % 1;
            if (t > limit && broken) continue;
            const d = Math.pow(t, 2.0);
            const y = vanishY + d * (h - vanishY);
            const xl = xTopLeft + (xBottomLeft - xTopLeft) * d;
            const xr = xTopRight + (xBottomRight - xTopRight) * d;
            ctx.strokeStyle = `rgba(146, 64, 14, ${0.3 + d * 0.7})`;
            ctx.lineWidth = 2 + d * 7;
            ctx.beginPath();
            ctx.moveTo(xl - 12 * d, y);
            ctx.lineTo(xr + 12 * d, y);
            ctx.stroke();
          }

          ctx.strokeStyle = "#cbd5e1";
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.moveTo(xTopLeft, vanishY);
          ctx.lineTo(xTopLeft + (xBottomLeft - xTopLeft) * limit, vanishY + (h - vanishY) * limit);
          ctx.moveTo(xTopRight, vanishY);
          ctx.lineTo(xTopRight + (xBottomRight - xTopRight) * limit, vanishY + (h - vanishY) * limit);
          ctx.stroke();
        };

        if (g.cartPos === "center") {
          drawRailTrack(w * 0.16, w * 0.34, vanishX - 28, vanishX - 4, false);
          drawRailTrack(w * 0.66, w * 0.84, vanishX + 4, vanishX + 28, false);
        } else if (g.cartPos === "left") {
          drawRailTrack(w * 0.25, w * 0.52, vanishX - 18, vanishX + 18, g.falling);
        } else {
          drawRailTrack(w * 0.48, w * 0.75, vanishX - 18, vanishX + 18, g.falling);
        }

        if (g.resolved && !g.falling) {
          const glow = ctx.createRadialGradient(vanishX, vanishY, 4, vanishX, vanishY, 110);
          glow.addColorStop(0, "rgba(253, 224, 71, 0.95)");
          glow.addColorStop(1, "rgba(253, 224, 71, 0)");
          ctx.fillStyle = glow;
          ctx.beginPath();
          ctx.arc(vanishX, vanishY, 110, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
      ui.troccoAnimRaf = requestAnimationFrame(drawFrame);
    };

    ui.troccoAnimRaf = requestAnimationFrame(drawFrame);
  }

  function submitTroccoVote(side) {
    if (window.quizNet.isHost) return;
    if (getMyRoleInRoom() !== "player") {
      toast("観戦者は投票できません。");
      return;
    }
    const g = roomState.game;
    if (!g || g.type !== "trocco" || !g.started || g.resolved) return;
    window.soundEngine.play("click");
    window.quizNet.sendToHost({ type: "TROCCO_VOTE", side });
  }

  function resolveTroccoStep() {
    const g = roomState.game;
    if (!g || g.type !== "trocco" || g.resolved) return;
    stopHostTimer();

    const players = getActivePlayers();
    let leftCount = 0;
    let rightCount = 0;
    players.forEach((p) => {
      const v = g.votes[p.peerId];
      if (v === "left") leftCount++;
      else if (v === "right") rightCount++;
    });

    let chosenSide;
    if (leftCount > rightCount) chosenSide = "left";
    else if (rightCount > leftCount) chosenSide = "right";
    else chosenSide = Math.random() < 0.5 ? "left" : "right";

    g.resolved = true;
    g.chosenSide = chosenSide;
    g.cartPos = chosenSide;
    broadcastSound("troccoGo");
    broadcastRoomState();

    const step = g.currentStep;
    const isCorrect = step && chosenSide === step.correct;

    clearTimeout(ui.troccoResolveTimeout);
    ui.troccoResolveTimeout = setTimeout(() => {
      if (!roomState.game || roomState.game.type !== "trocco") return;
      if (isCorrect) {
        awardCurrentActiveTeam(10);
        if (g.stepIdx >= g.totalSteps - 1) {
          broadcastSound("clearFanfare");
          broadcastRoomState();
          emitResultOverlay("🏆", "TROCCO CLEAR!", `全${g.totalSteps}問連続突破！おめでとうございます！`);
        } else {
          broadcastSound("correct");
          broadcastRoomState();
        }
      } else {
        g.falling = true;
        broadcastSound("troccoFall");
        broadcastRoomState();
        emitResultOverlay("💥", "トロッコ落下！", `選択：${chosenSide === "left" ? "⬅️ 左" : "右 ➡️"} ／ 正解は ${step.correct === "left" ? "⬅️ 左" : "右 ➡️"} でした…`);
      }
    }, 750);
  }

  function renderTroccoStage(g, isHost) {
    const step = g.currentStep;
    if (!step) return;
    const players = getActivePlayers();
    const myRole = getMyRoleInRoom();

    const stepsBar = $("trocco-progress-steps");
    stepsBar.innerHTML = "";
    for (let i = 0; i < g.totalSteps; i++) {
      const dot = document.createElement("span");
      dot.className = "trocco-step-dot"
        + (i < g.stepIdx || (i === g.stepIdx && g.resolved && !g.falling) ? " done" : "")
        + (i === g.stepIdx ? " current" : "");
      dot.textContent = `第${i + 1}問`;
      stepsBar.appendChild(dot);
    }

    const cartBody = $("trocco-cart-body");
    cartBody.className = `trocco-cart-body pos-${g.cartPos}` + (g.falling ? " falling" : "");
    const ridersRow = $("trocco-riders-row");
    ridersRow.innerHTML = "";
    players.forEach((p, idx) => {
      const chip = document.createElement("div");
      chip.className = "trocco-rider-chip";
      chip.innerHTML = `<span class="r-av">${p.avatar}</span><span>${idx + 1}.${escapeHtml(p.name)}</span>`;
      attachSeatPreparationBehavior(chip, p, isHost, myRole, g.started);
      ridersRow.appendChild(chip);
    });

    $("trocco-q-num").textContent = `第${g.stepIdx + 1}問`;
    $("trocco-question-text").textContent = g.started ? step.question : "？？？（スタートを押すと問題が表示されます）";

    const neededKeys = [];
    if (step.leftKey) neededKeys.push(step.leftKey);
    if (step.rightKey) neededKeys.push(step.rightKey);
    scheduleMissingAssetCheck(g.roundToken, neededKeys);

    if (!g.started) {
      $("trocco-left-media").innerHTML = "";
      $("trocco-left-label").textContent = "準備中...";
      $("trocco-right-media").innerHTML = "";
      $("trocco-right-label").textContent = "準備中...";
    } else {
      $("trocco-left-media").innerHTML = renderAssetSlotHtml(step.leftKey, "左選択肢");
      $("trocco-left-label").textContent = step.leftText || (step.leftKey ? "" : "左（①）");
      $("trocco-right-media").innerHTML = renderAssetSlotHtml(step.rightKey, "右選択肢");
      $("trocco-right-label").textContent = step.rightText || (step.rightKey ? "" : "右（②）");
    }

    const leftVoters = [];
    const rightVoters = [];
    players.forEach((p) => {
      const v = g.votes[p.peerId];
      if (v === "left") leftVoters.push(p);
      else if (v === "right") rightVoters.push(p);
    });

    $("trocco-left-count").textContent = leftVoters.length;
    $("trocco-right-count").textContent = rightVoters.length;
    $("trocco-left-voters").innerHTML = leftVoters.map((p) => `<span class="voter-badge">${p.avatar} ${escapeHtml(p.name)}</span>`).join("");
    $("trocco-right-voters").innerHTML = rightVoters.map((p) => `<span class="voter-badge">${p.avatar} ${escapeHtml(p.name)}</span>`).join("");

    const myVote = g.votes[window.quizNet.myPeerId];
    const leftCard = $("btn-trocco-left");
    const rightCard = $("btn-trocco-right");
    leftCard.disabled = !g.started || g.resolved;
    rightCard.disabled = !g.started || g.resolved;

    leftCard.className = "trocco-choice-card choice-left"
      + (myVote === "left" ? " my-voted" : "")
      + (g.resolved && g.chosenSide === "left" ? (step.correct === "left" ? " chosen-winner" : " chosen-loser") : "");
    rightCard.className = "trocco-choice-card choice-right"
      + (myVote === "right" ? " my-voted" : "")
      + (g.resolved && g.chosenSide === "right" ? (step.correct === "right" ? " chosen-winner" : " chosen-loser") : "");

    const hostConsole = $("host-trocco-console");
    if (isHost && g.started) {
      show(hostConsole);
      if (g.resolved) {
        hide($("btn-trocco-resolve"));
        if (!g.falling && g.stepIdx < g.totalSteps - 1) show($("btn-trocco-next"));
        else hide($("btn-trocco-next"));
      } else {
        show($("btn-trocco-resolve"));
        hide($("btn-trocco-next"));
      }
    } else {
      hide(hostConsole);
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
