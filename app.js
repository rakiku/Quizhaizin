/* =========================================================
   app.js : 廃人サバ クイズ メインコントローラー
   ========================================================= */
(function () {
  const AVATARS = ["😀", "😎", "🦊", "🐱", "🐼", "🐸", "🦁", "🐰", "🐲", "👻", "🤖", "🌟"];
  const TEAM_COLORS = ["#ef4444", "#3b82f6", "#10b981", "#f59e0b", "#a855f7", "#ec4899"];

  // ---------------- ローカルUI状態 ----------------
  const ui = {
    currentView: "view-top",
    selectedJoinAvatar: AVATARS[0],
    // 作問フロー状態
    makerAuthorId: null,
    makerAuthorName: "",
    makerGenre: "bomber",
    editingQuestionId: null,
    bomberImgSlots: [],
    troccoSteps: [],
    // 認証モーダルコールバック
    pendingPasswordCallback: null,
    changePwTargetAuthorId: null,
    // ロビー出題ランチャー選択中の作者
    launcherAuthorId: null,
    // ホストのリーグ判定モード ('correct' | 'wrong')
    leagueJudgeMode: "correct",
    // 回答者のリーグ現在編集枠インデックス
    myLeagueSlotIdx: 0,
    // ネットワーク・タイマー
    timerInterval: null,
    troccoResolveTimeout: null
  };

  // ---------------- ルーム共有状態（ホストが正本を管理し全員へ同期） ----------------
  function createInitialRoomState(roomPass, hostName) {
    return {
      roomPassword: roomPass,
      hostName: hostName || "出題者",
      phase: "lobby", // 'lobby' | 'playing'
      teamMode: "coop", // 'coop' | 'versus'
      teams: [
        { id: "team_1", name: "チャレンジチーム", color: TEAM_COLORS[0], score: 0 }
      ],
      participants: [], // { peerId, name, nameLockedByHost, avatar, role: 'player'|'spectator', teamId }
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

  // スネーク折り返し（例：5人10問 → 0,1,2,3,4,4,3,2,1,0）
  function buildSnakeOrder(playerCount, totalSlots) {
    if (playerCount <= 0) return Array(totalSlots).fill(0);
    const order = [];
    let dir = 1;
    let idx = 0;
    for (let s = 0; s < totalSlots; s++) {
      order.push(idx);
      if (playerCount > 1) {
        if (dir === 1 && idx === playerCount - 1) {
          dir = -1;
        } else if (dir === -1 && idx === 0) {
          dir = 1;
        } else {
          idx += dir;
        }
      }
    }
    return order;
  }

  // ---------------- 初期化 ----------------
  function init() {
    bindHeaderAndModals();
    bindTopAndAuthFlow();
    bindMakerFlow();
    bindLobbyFlow();
    bindGameControls();
    initLeagueCanvas();
    renderJoinAvatarSelector();
    refreshGitHubRepoDisplay();

    // バックグラウンドでGitHub最新メンバー取得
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
      if (confirm("部屋から退出しますか？")) {
        leaveRoomToTop();
      }
    });

    // 汎用パスワードモーダル送信
    $("btn-modal-pw-submit").addEventListener("click", () => {
      const val = $("input-modal-pw").value;
      if (ui.pendingPasswordCallback) ui.pendingPasswordCallback(val);
    });
    $("input-modal-pw").addEventListener("keydown", (e) => {
      if (e.key === "Enter") $("btn-modal-pw-submit").click();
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

    // 出題者：部屋を作成
    $("btn-exec-create-room").addEventListener("click", async () => {
      const roomPass = $("input-create-room-password").value.trim();
      const hostName = $("input-host-name").value.trim() || "出題者";
      if (!roomPass) {
        toast("部屋のパスワード（合言葉）を入力してください。", "error");
        return;
      }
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

    // 参加者：入室
    $("btn-exec-join").addEventListener("click", async () => {
      const roomPass = $("input-join-password").value.trim();
      const name = $("input-join-name").value.trim() || "ゲスト";
      const roleEl = document.querySelector('input[name="join-role"]:checked');
      const role = roleEl ? roleEl.value : "player";
      if (!roomPass) {
        toast("部屋のパスワードを入力してください。", "error");
        return;
      }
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
    window.quizNet.destroy();
    hide($("header-room-badge"));
    hide($("btn-leave-room"));
    roomState = createInitialRoomState("", "出題者");
    switchView("view-top");
  }

  // =========================================================
  // 作問フロー（作る人一覧 → ジャンル → ファイル一覧 → エディタ）
  // =========================================================
  function bindMakerFlow() {
    $("btn-authors-back-top").addEventListener("click", () => switchView("view-top"));

    $("btn-reload-github").addEventListener("click", async () => {
      try {
        await window.githubStore.fetchMembers();
        renderAuthorDirectory();
        toast("最新のメンバー一覧を読み込みました。", "success");
      } catch (err) {
        toast("読み込みに失敗しました：" + err.message, "error");
      }
    });

    // 管理者ログイン
    $("btn-master-login").addEventListener("click", () => {
      askPasswordModal("👑 全体管理者ログイン", "マスターパスワードを入力してください。", (pw) => {
        if (window.githubStore.isMasterPassword(pw)) {
          window.githubStore.isMasterUnlocked = true;
          closeModal("modal-password");
          show($("master-mode-banner"));
          renderAuthorDirectory();
          toast("全体管理者モードを有効にしました！", "success");
        } else {
          toast("マスターパスワードが違います。", "error");
        }
      });
    });

    $("btn-master-logout").addEventListener("click", () => {
      window.githubStore.isMasterUnlocked = false;
      hide($("master-mode-banner"));
      renderAuthorDirectory();
      toast("全体管理者モードを終了しました。");
    });

    // 新規作問者登録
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

    // 管理者：パスワード変更確定
    $("btn-submit-change-pw").addEventListener("click", async () => {
      const newPw = $("input-change-new-pw").value;
      const authorId = ui.changePwTargetAuthorId;
      try {
        await window.githubStore.changeAuthorPassword(authorId, newPw);
        closeModal("modal-change-pw");
        toast("パスワードを変更し、GitHubを更新しました！", "success");
      } catch (err) {
        if (err.message === "NO_TOKEN") {
          toast("GitHubトークンを設定してください。", "error");
          openModal("modal-github");
        } else {
          toast(err.message, "error");
        }
      }
    });

    // ジャンル選択
    $("btn-genres-back-authors").addEventListener("click", () => switchView("view-maker-authors"));
    document.querySelectorAll(".genre-big-card").forEach((btn) => {
      btn.addEventListener("click", async () => {
        ui.makerGenre = btn.getAttribute("data-genre");
        await openGenreFilesScreen();
      });
    });

    // ファイル一覧
    $("btn-files-back-genres").addEventListener("click", () => switchView("view-maker-genres"));
    $("btn-new-question-file").addEventListener("click", () => openQuestionEditor(null));

    // エディタ内イベント
    $("btn-edit-cancel").addEventListener("click", () => openGenreFilesScreen());

    document.querySelectorAll('input[name="bomber-format"]').forEach((r) => {
      r.addEventListener("change", () => {
        const fmt = document.querySelector('input[name="bomber-format"]:checked').value;
        if (fmt === "text") {
          show($("edit-bomber-text-fields"));
          hide($("edit-bomber-image-fields"));
        } else {
          hide($("edit-bomber-text-fields"));
          show($("edit-bomber-image-fields"));
        }
      });
    });

    $("btn-add-bomber-img-slot").addEventListener("click", () => {
      ui.bomberImgSlots.push({ beforeImg: "", afterImg: "", answer: "" });
      renderBomberImageSlotsEditor();
    });

    $("edit-league-answer").addEventListener("input", () => {
      const len = Array.from($("edit-league-answer").value.trim()).length;
      $("edit-league-char-preview").textContent = len;
    });

    $("btn-add-trocco-step").addEventListener("click", () => {
      ui.troccoSteps.push({
        question: "",
        leftText: "",
        leftImg: "",
        rightText: "",
        rightImg: "",
        correct: "left"
      });
      renderTroccoStepsEditor();
    });

    $("btn-save-question-github").addEventListener("click", saveCurrentEditingQuestion);
  }

  function renderAuthorDirectory() {
    const list = $("author-directory-list");
    const members = window.githubStore.members;
    const isMaster = window.githubStore.isMasterUnlocked;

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
          askPasswordModal(`🔒 ${m.name} のフォルダ`, "この作問者のパスワード（またはマスターPW）を入力してください。", (pw) => {
            const auth = window.githubStore.verifyAuthorPassword(m.id, pw);
            if (!auth) {
              toast("パスワードが違います。", "error");
              return;
            }
            if (auth === "master") {
              window.githubStore.isMasterUnlocked = true;
              toast("マスターパスワードで管理者モードに入りました！", "success");
            }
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
    try {
      await window.githubStore.fetchAuthorQuestions(member.id);
    } catch (_) {}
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

      const info = document.createElement("div");
      info.className = "file-row-info";
      const tl = q.timeLimit || window.githubStore.getDefaultTimeLimit(q.type);
      info.innerHTML = `
        <div class="file-row-title">${escapeHtml(q.title)}</div>
        <div class="file-row-meta">制限時間：${tl}秒 ／ クリックして編集</div>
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
          if (err.message === "NO_TOKEN") {
            toast("GitHubトークンを入力してください。", "error");
            openModal("modal-github");
          } else {
            toast(err.message, "error");
          }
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

    hide($("editor-area-bomber"));
    hide($("editor-area-league"));
    hide($("editor-area-trocco"));

    if (type === "bomber") {
      show($("editor-area-bomber"));
      const fmt = (question && question.format) || "text";
      document.querySelector(`input[name="bomber-format"][value="${fmt}"]`).checked = true;
      $("edit-bomber-question").value = question ? question.question : "";

      if (fmt === "text") {
        show($("edit-bomber-text-fields"));
        hide($("edit-bomber-image-fields"));
        $("edit-bomber-target-count").value = question ? (question.targetCount || 5) : 5;
        $("edit-bomber-answers-raw").value = question && Array.isArray(question.answers) ? question.answers.join("\n") : "";
        ui.bomberImgSlots = [
          { beforeImg: "", afterImg: "", answer: "" },
          { beforeImg: "", afterImg: "", answer: "" },
          { beforeImg: "", afterImg: "", answer: "" },
          { beforeImg: "", afterImg: "", answer: "" },
          { beforeImg: "", afterImg: "", answer: "" }
        ];
      } else {
        hide($("edit-bomber-text-fields"));
        show($("edit-bomber-image-fields"));
        ui.bomberImgSlots = question && Array.isArray(question.items)
          ? JSON.parse(JSON.stringify(question.items))
          : [{ beforeImg: "", afterImg: "", answer: "" }];
      }
      renderBomberImageSlotsEditor();
    } else if (type === "league") {
      show($("editor-area-league"));
      $("edit-league-question").value = question ? question.question : "";
      $("edit-league-answer").value = question ? question.answer : "";
      $("edit-league-char-preview").textContent = question ? Array.from(question.answer || "").length : 0;
    } else if (type === "trocco") {
      show($("editor-area-trocco"));
      ui.troccoSteps = question && Array.isArray(question.steps)
        ? JSON.parse(JSON.stringify(question.steps))
        : [{ question: "", leftText: "", leftImg: "", rightText: "", rightImg: "", correct: "left" }];
      renderTroccoStepsEditor();
    }

    switchView("view-maker-edit");
  }

  function renderBomberImageSlotsEditor() {
    const container = $("edit-bomber-image-slots");
    container.innerHTML = "";
    ui.bomberImgSlots.forEach((slot, idx) => {
      const card = document.createElement("div");
      card.className = "bomber-img-slot-card";

      card.innerHTML = `
        <div class="slot-card-header">
          <strong>パネル ${idx + 1}</strong>
          <button type="button" class="btn btn-sm btn-danger btn-del-slot">削除</button>
        </div>
        <div class="img-upload-pair">
          <div class="img-picker-box">
            <div>解答前の画像（問題用）</div>
            <input type="file" accept="image/*" class="input-before-img">
            ${slot.beforeImg ? `<img src="${slot.beforeImg}" alt="解答前">` : ""}
          </div>
          <div class="img-picker-box">
            <div>解答後の画像（任意・切替用）</div>
            <input type="file" accept="image/*" class="input-after-img">
            ${slot.afterImg ? `<img src="${slot.afterImg}" alt="解答後">` : `<div class="hint-text">未設定時は上の画像＋赤文字答え</div>`}
          </div>
        </div>
        <div class="form-group" style="margin-bottom:0;">
          <label>答え（解答後に画像の下へ赤文字で表示されます）</label>
          <input type="text" class="input-slot-answer" value="${escapeHtml(slot.answer)}" placeholder="例：東京タワー">
        </div>
      `;

      card.querySelector(".btn-del-slot").addEventListener("click", () => {
        if (ui.bomberImgSlots.length <= 1) {
          toast("最低1枠は必要です。", "error");
          return;
        }
        ui.bomberImgSlots.splice(idx, 1);
        renderBomberImageSlotsEditor();
      });

      card.querySelector(".input-before-img").addEventListener("change", async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        try {
          slot.beforeImg = await window.githubStore.compressImageFile(file);
          renderBomberImageSlotsEditor();
        } catch (err) {
          toast(err.message, "error");
        }
      });

      card.querySelector(".input-after-img").addEventListener("change", async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        try {
          slot.afterImg = await window.githubStore.compressImageFile(file);
          renderBomberImageSlotsEditor();
        } catch (err) {
          toast(err.message, "error");
        }
      });

      card.querySelector(".input-slot-answer").addEventListener("input", (e) => {
        slot.answer = e.target.value;
      });

      container.appendChild(card);
    });
  }

  function renderTroccoStepsEditor() {
    const container = $("edit-trocco-steps");
    container.innerHTML = "";
    ui.troccoSteps.forEach((step, idx) => {
      const card = document.createElement("div");
      card.className = "trocco-step-card";
      card.innerHTML = `
        <div class="slot-card-header">
          <strong>第 ${idx + 1} 問</strong>
          <button type="button" class="btn btn-sm btn-danger btn-del-step">削除</button>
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
              ${step.leftImg ? `<img src="${step.leftImg}" alt="左画像">` : ""}
            </div>
          </div>
          <div class="trocco-choice-edit-box">
            <strong>右（②） ➡️ の選択肢</strong>
            <input type="text" class="input-right-text" value="${escapeHtml(step.rightText)}" placeholder="文字（任意）" style="margin:6px 0;">
            <div class="img-picker-box">
              <div>②画像（任意）</div>
              <input type="file" accept="image/*" class="input-right-img">
              ${step.rightImg ? `<img src="${step.rightImg}" alt="右画像">` : ""}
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
        if (ui.troccoSteps.length <= 1) {
          toast("最低1問は必要です。", "error");
          return;
        }
        ui.troccoSteps.splice(idx, 1);
        renderTroccoStepsEditor();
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
    if (!title) {
      toast("保存ファイル名を入力してください。", "error");
      return;
    }

    const rawTime = parseInt($("edit-q-timelimit").value, 10);
    const timeLimit = (!isNaN(rawTime) && rawTime >= 5)
      ? rawTime
      : window.githubStore.getDefaultTimeLimit(type);

    const qObj = {
      id: ui.editingQuestionId || ("q_" + Date.now().toString(36)),
      type,
      title,
      timeLimit,
      updatedAt: Date.now()
    };

    if (type === "bomber") {
      const fmt = document.querySelector('input[name="bomber-format"]:checked').value;
      const questionText = $("edit-bomber-question").value.trim();
      if (!questionText) return toast("問題文を入力してください。", "error");
      qObj.format = fmt;
      qObj.question = questionText;

      if (fmt === "text") {
        const targetCount = Math.max(1, parseInt($("edit-bomber-target-count").value, 10) || 5);
        const answers = $("edit-bomber-answers-raw").value
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
        if (!answers.length) return toast("答え一覧を最低1つ入力してください。", "error");
        qObj.targetCount = targetCount;
        qObj.answers = answers;
      } else {
        if (!ui.bomberImgSlots.length) return toast("画像を最低1枚追加してください。", "error");
        const missingAns = ui.bomberImgSlots.some((s) => !s.answer.trim());
        if (missingAns) return toast("すべての画像パネルに「答え」を入力してください。", "error");
        qObj.items = ui.bomberImgSlots;
      }
    } else if (type === "league") {
      const questionText = $("edit-league-question").value.trim();
      const answerText = $("edit-league-answer").value.trim();
      if (!questionText || !answerText) return toast("問題文と答えを入力してください。", "error");
      qObj.question = questionText;
      qObj.answer = answerText;
    } else if (type === "trocco") {
      const invalid = ui.troccoSteps.some((s) => !s.question.trim());
      if (invalid) return toast("すべてのステップに問題文を入力してください。", "error");
      qObj.steps = ui.troccoSteps;
    }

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

  function broadcastSound(name, opt = false) {
    window.soundEngine.play(name, opt);
    if (window.quizNet.isHost) {
      window.quizNet.broadcast({ type: "SOUND", name, opt });
    }
  }

  function setupHostNetworkHandlers() {
    window.quizNet.onGuestDisconnected = (peerId) => {
      roomState.participants = roomState.participants.filter((p) => p.peerId !== peerId);
      broadcastRoomState();
    };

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
        }
        broadcastRoomState();
      } else if (msg.type === "SELF_TOGGLE_ROLE") {
        const p = roomState.participants.find((x) => x.peerId === senderPeerId);
        if (p) {
          p.role = p.role === "player" ? "spectator" : "player";
          broadcastRoomState();
        }
      } else if (msg.type === "SUBMIT_LEAGUE_DRAW") {
        const g = roomState.game;
        if (!g || g.type !== "league") return;
        const { slotIdx, dataUrl, locked } = msg;
        const slot = g.slots[slotIdx];
        if (slot && !slot.opened) {
          slot.drawing = dataUrl;
          slot.locked = !!locked;
          broadcastRoomState();
        }
      } else if (msg.type === "TROCCO_VOTE") {
        const g = roomState.game;
        if (!g || g.type !== "trocco" || g.resolved) return;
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
      if (msg.type === "STATE_SYNC") {
        const prevPhase = roomState.phase;
        roomState = msg.state;
        if (prevPhase !== roomState.phase) {
          if (roomState.phase === "playing") switchView("view-game");
          else switchView("view-lobby");
        }
        renderRoomState();
      } else if (msg.type === "SOUND") {
        window.soundEngine.play(msg.name, msg.opt);
      } else if (msg.type === "REACTION") {
        spawnFloatingReaction(msg.emoji, msg.senderName);
      } else if (msg.type === "RESULT_OVERLAY") {
        showResultOverlay(msg.emoji, msg.title, msg.detail, msg.shakeBomber);
      }
    };
  }

  // =========================================================
  // ロビー画面（待機中のみ席順移動・名前ロック・出題ランチャー）
  // =========================================================
  function bindLobbyFlow() {
    $("btn-copy-room-pass").addEventListener("click", () => {
      navigator.clipboard?.writeText(roomState.roomPassword).then(() => {
        toast("部屋のパスワードをコピーしました！", "success");
      }).catch(() => {
        toast(`部屋パスワード：${roomState.roomPassword}`);
      });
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

    // 出題ランチャータブ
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

    // チーム一覧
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

    // 参加者＆席順リスト
    const pWrap = $("lobby-participants");
    pWrap.innerHTML = "";
    if (!roomState.participants.length) {
      pWrap.innerHTML = `<div class="hint-text">まだ参加者がいません。部屋パスワードを共有してください。</div>`;
    }

    roomState.participants.forEach((p, idx) => {
      const row = document.createElement("div");
      row.className = "participant-row";

      const identity = document.createElement("div");
      identity.className = "p-identity";
      const isMe = p.peerId === window.quizNet.myPeerId;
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

        // 出題者による名前設定・確定ロック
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

        // 回答者⇔観戦者切替
        const roleBtn = document.createElement("button");
        roleBtn.className = "btn btn-sm btn-secondary";
        roleBtn.textContent = p.role === "player" ? "観戦へ" : "回答へ";
        roleBtn.addEventListener("click", () => {
          p.role = p.role === "player" ? "spectator" : "player";
          broadcastRoomState();
        });
        ctrls.appendChild(roleBtn);

        // チーム選択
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

        // 待機中のみ席順移動 ▲▼
        const upBtn = document.createElement("button");
        upBtn.className = "btn btn-sm btn-outline";
        upBtn.textContent = "▲";
        upBtn.disabled = idx === 0;
        upBtn.addEventListener("click", () => {
          const tmp = roomState.participants[idx - 1];
          roomState.participants[idx - 1] = roomState.participants[idx];
          roomState.participants[idx] = tmp;
          broadcastRoomState();
        });

        const downBtn = document.createElement("button");
        downBtn.className = "btn btn-sm btn-outline";
        downBtn.textContent = "▼";
        downBtn.disabled = idx === roomState.participants.length - 1;
        downBtn.addEventListener("click", () => {
          const tmp = roomState.participants[idx + 1];
          roomState.participants[idx + 1] = roomState.participants[idx];
          roomState.participants[idx] = tmp;
          broadcastRoomState();
        });

        ctrls.appendChild(upBtn);
        ctrls.appendChild(downBtn);
        row.appendChild(ctrls);
      }
      pWrap.appendChild(row);
    });

    if (isHost) {
      renderLauncherAuthorsAndPresets();
    }
  }

  function renderLauncherAuthorsAndPresets() {
    // 作問者一覧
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
          if (window.githubStore.isMasterUnlocked) {
            openLauncherAuthorQuestions(m);
          } else {
            askPasswordModal(`🔒 ${m.name} の問題を開く`, "本人パスワードまたはマスターPWを入力してください。", async (pw) => {
              const ok = window.githubStore.verifyAuthorPassword(m.id, pw);
              if (!ok) return toast("パスワードが違います。", "error");
              if (ok === "master") window.githubStore.isMasterUnlocked = true;
              closeModal("modal-password");
              await openLauncherAuthorQuestions(m);
            });
          }
        });
        aWrap.appendChild(item);
      });
    }

    // プリセット問題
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
    const tl = q.timeLimit || window.githubStore.getDefaultTimeLimit(q.type);
    const card = document.createElement("div");
    card.className = "launch-q-card";
    card.innerHTML = `
      <div>
        <div style="font-size:0.78rem; color:#93c5fd; font-weight:800;">${typeBadges[q.type]} ／ ⏱️${tl}秒</div>
        <strong>${escapeHtml(q.title)}</strong>
      </div>
      <button class="btn btn-sm btn-primary">出題開始 ▶</button>
    `;
    card.querySelector("button").addEventListener("click", () => startGameWithQuestion(q));
    return card;
  }

  // =========================================================
  // ゲーム開始初期化 & 共通タイマー制御
  // =========================================================
  function startGameWithQuestion(question) {
    if (!window.quizNet.isHost) return;
    stopHostTimer();

    const players = getActivePlayers();
    if (!players.length) {
      toast("回答者が1人もいません！参加者の誰かを「回答者」にしてください。", "error");
      return;
    }

    const tl = question.timeLimit || window.githubStore.getDefaultTimeLimit(question.type);
    let gameObj = null;

    if (question.type === "bomber") {
      const isImg = question.format === "image";
      const totalSlots = isImg ? (question.items || []).length : (question.targetCount || 5);
      const snakeOrder = buildSnakeOrder(players.length, totalSlots);

      gameObj = {
        type: "bomber",
        title: question.title,
        format: isImg ? "image" : "text",
        question: question.question,
        timeLimit: tl,
        timeLeft: tl,
        timerRunning: false,
        totalSlots,
        snakeOrder, // [0,1,2,3,4,4,3,2,1,0]
        turnIndex: 0,
        finished: false,
        exploded: false,
        // テキスト形式用
        answersPool: isImg ? [] : (question.answers || []),
        usedAnswers: [],
        slotTexts: Array(totalSlots).fill(null),
        // 画像形式用
        items: isImg ? (question.items || []).map((it) => ({ ...it, revealed: false })) : []
      };
    } else if (question.type === "league") {
      const chars = Array.from(question.answer || "");
      const slots = chars.map((ch, idx) => {
        const assignedPlayer = players[idx % players.length];
        return {
          idx,
          assignedPeerId: assignedPlayer.peerId,
          assignedName: assignedPlayer.name,
          assignedAvatar: assignedPlayer.avatar,
          drawing: null,
          locked: false,
          opened: false,
          judge: null // 'correct' | 'wrong'
        };
      });

      gameObj = {
        type: "league",
        title: question.title,
        question: question.question,
        answer: question.answer,
        timeLimit: tl,
        timeLeft: tl,
        timerRunning: false,
        slots
      };
      ui.myLeagueSlotIdx = 0;
    } else if (question.type === "trocco") {
      gameObj = {
        type: "trocco",
        title: question.title,
        timeLimit: tl,
        timeLeft: tl,
        timerRunning: false,
        steps: question.steps || [],
        stepIndex: 0,
        votes: {}, // peerId -> 'left' | 'right'
        resolved: false,
        chosenSide: null, // 'left' | 'right'
        cartPos: "center", // 'center' | 'left' | 'right'
        falling: false
      };
    }

    roomState.phase = "playing";
    roomState.game = gameObj;
    switchView("view-game");
    hide($("game-result-overlay"));
    broadcastSound("click");
    broadcastRoomState();
  }

  function startHostTimer() {
    if (!window.quizNet.isHost || !roomState.game) return;
    stopHostTimer();
    roomState.game.timerRunning = true;
    broadcastRoomState();

    ui.timerInterval = setInterval(() => {
      const g = roomState.game;
      if (!g || !g.timerRunning) {
        stopHostTimer();
        return;
      }
      if (g.timeLeft > 0) {
        g.timeLeft -= 1;
        if (g.timeLeft > 0) {
          broadcastSound("tick", g.timeLeft <= 10);
        }
        broadcastRoomState();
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
    if (roomState.game) {
      roomState.game.timerRunning = false;
    }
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

  // =========================================================
  // ゲーム共通ボタン & 操作卓バインド
  // =========================================================
  function bindGameControls() {
    // タイマー操作
    $("btn-host-start-timer").addEventListener("click", () => {
      if (!roomState.game || roomState.game.timeLeft <= 0) return;
      startHostTimer();
    });
    $("btn-host-pause-timer").addEventListener("click", () => {
      stopHostTimer();
      broadcastRoomState();
    });
    $("btn-host-reset-timer").addEventListener("click", () => {
      if (!roomState.game) return;
      stopHostTimer();
      roomState.game.timeLeft = roomState.game.timeLimit;
      broadcastRoomState();
    });
    $("btn-host-apply-time").addEventListener("click", () => {
      if (!roomState.game) return;
      const val = parseInt($("input-host-override-time").value, 10);
      if (isNaN(val) || val < 5) return toast("5秒以上の数値を入力してください。", "error");
      stopHostTimer();
      roomState.game.timeLimit = val;
      roomState.game.timeLeft = val;
      broadcastRoomState();
      toast(`制限時間を ${val}秒 に変更しました。`, "success");
    });

    // 点数調整
    $("btn-score-plus").addEventListener("click", () => adjustTeamScore(10));
    $("btn-score-minus").addEventListener("click", () => adjustTeamScore(-10));

    // ゲーム中 陣営切替
    $("btn-game-self-toggle-role").addEventListener("click", () => {
      window.quizNet.sendToHost({ type: "SELF_TOGGLE_ROLE" });
    });
    $("btn-host-manage-roles-ingame").addEventListener("click", () => {
      renderIngameRolesModal();
      openModal("modal-ingame-roles");
    });

    // ロビーへ戻る
    $("btn-host-back-lobby").addEventListener("click", () => {
      stopHostTimer();
      roomState.phase = "lobby";
      roomState.game = null;
      hide($("game-result-overlay"));
      switchView("view-lobby");
      broadcastRoomState();
    });

    $("btn-close-result-overlay").addEventListener("click", () => hide($("game-result-overlay")));

    // リアクション送信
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

    // ★ ボンバー操作卓 ★
    $("btn-bomber-correct").addEventListener("click", () => {
      const custom = $("input-bomber-free-answer").value.trim();
      $("input-bomber-free-answer").value = "";
      advanceBomberCorrect(custom || "⭕ 正解！");
    });
    $("btn-bomber-wrong").addEventListener("click", () => {
      broadcastSound("wrong");
    });
    $("btn-bomber-force-clear").addEventListener("click", () => triggerBomberClear());
    $("btn-bomber-force-explode").addEventListener("click", () => triggerBomberExplode());

    // ★ リーグ操作卓 ★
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
      let openedCount = 0;
      g.slots.forEach((s) => {
        if (!s.opened) {
          s.opened = true;
          s.judge = ui.leagueJudgeMode;
          openedCount++;
        }
      });
      if (openedCount > 0) {
        broadcastSound(ui.leagueJudgeMode === "correct" ? "openCorrect" : "openWrong");
        broadcastRoomState();
      }
    });

    $("btn-league-judge-team-win").addEventListener("click", () => {
      stopHostTimer();
      awardCurrentActiveTeam(30);
      broadcastSound("clearFanfare");
      emitResultOverlay("🏆", "CLEAR!", "見事全員の力で正解しました！（+30pt）");
      broadcastRoomState();
    });

    $("btn-league-judge-team-lose").addEventListener("click", () => {
      stopHostTimer();
      broadcastSound("wrong");
      emitResultOverlay("💦", "残念…", "あと一歩！次の問題で挽回しましょう！");
    });

    // ★ トロッコ操作 ★
    $("btn-trocco-left").addEventListener("click", () => submitTroccoVote("left"));
    $("btn-trocco-right").addEventListener("click", () => submitTroccoVote("right"));
    $("btn-trocco-resolve").addEventListener("click", () => resolveTroccoStep());
    $("btn-trocco-next").addEventListener("click", () => advanceTroccoNextStep());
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

  function renderIngameRolesModal() {
    const wrap = $("ingame-roles-list");
    wrap.innerHTML = "";
    roomState.participants.forEach((p) => {
      const row = document.createElement("div");
      row.className = "participant-row";
      row.innerHTML = `
        <div class="p-identity">
          <span class="p-avatar">${p.avatar}</span>
          <span class="p-name">${escapeHtml(p.name)}</span>
          <span class="p-role-badge ${p.role === "player" ? "badge-player" : "badge-spectator"}">${p.role === "player" ? "回答者" : "観戦者"}</span>
        </div>
        <button class="btn btn-sm btn-primary">${p.role === "player" ? "観戦者にする" : "回答者にする"}</button>
      `;
      row.querySelector("button").addEventListener("click", () => {
        p.role = p.role === "player" ? "spectator" : "player";
        broadcastRoomState();
        renderIngameRolesModal();
      });
      wrap.appendChild(row);
    });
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

  // =========================================================
  // 各ゲームステージのレンダリング
  // =========================================================
  function renderGameStage() {
    const g = roomState.game;
    if (!g) return;
    const isHost = window.quizNet.isHost;

    // 共通HUD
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
    $("game-timer-value").textContent = g.timeLeft;
    const timerPlate = document.querySelector(".nepu-timer-plate");
    if (g.timeLeft <= 10 && g.timerRunning) timerPlate.classList.add("urgent");
    else timerPlate.classList.remove("urgent");

    if (isHost) show($("host-game-toolbar"));
    else hide($("host-game-toolbar"));

    if (!isHost) {
      show($("btn-game-self-toggle-role"));
      const myRole = getMyRoleInRoom();
      $("btn-game-self-toggle-role").textContent = myRole === "player" ? "🔄 観戦へ切替" : "🔄 回答へ切替";
    } else {
      hide($("btn-game-self-toggle-role"));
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

  // ---------------- A. 可変ボンバー ----------------
  function advanceBomberCorrect(answerText, usedPoolKey = null) {
    const g = roomState.game;
    if (!g || g.type !== "bomber" || g.finished) return;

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
      // 画像形式（usedPoolKey にパネルindexを渡すか、未開示の先頭を開く）
      let targetIdx = typeof usedPoolKey === "number" ? usedPoolKey : g.items.findIndex((x) => !x.revealed);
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
    $("bomber-question-text").textContent = g.question;

    const clearedCount = g.format === "text"
      ? g.slotTexts.filter(Boolean).length
      : g.items.filter((x) => x.revealed).length;
    $("bomber-progress-badge").textContent = `${clearedCount} / ${g.totalSlots}`;

    // 導火線パーセント
    const pct = g.timeLimit > 0 ? Math.max(0, Math.min(100, (g.timeLeft / g.timeLimit) * 100)) : 0;
    $("bomber-fuse-fill").style.width = pct + "%";
    $("bomber-fuse-spark").style.left = pct + "%";

    // 現在ターンの回答者
    const currentPlayerIdx = g.snakeOrder[Math.min(g.turnIndex, g.snakeOrder.length - 1)] || 0;
    const currentPlayer = players[currentPlayerIdx];
    $("bomber-turn-announce").textContent = g.finished
      ? (g.exploded ? "💥 爆発！" : "🎉 クリア！")
      : (currentPlayer ? `💣 現在の回答者：${currentPlayer.avatar} ${currentPlayer.name} さん` : "回答者待機中");

    const pipesWrap = $("bomber-pipes-container");
    const imgsWrap = $("bomber-images-container");

    if (g.format === "text") {
      show(pipesWrap);
      hide(imgsWrap);
      pipesWrap.innerHTML = "";

      // 人数分の縦パイプを構築し、スネーク順で割り当てられたスロットを配置
      players.forEach((p, pIdx) => {
        const col = document.createElement("div");
        const isMyTurn = !g.finished && pIdx === currentPlayerIdx;
        col.className = "bomber-pipe-col" + (isMyTurn ? " active-turn" : "");

        const bombInd = document.createElement("div");
        bombInd.className = "pipe-bomb-indicator";
        bombInd.textContent = isMyTurn ? "💣🔥" : "";
        col.appendChild(bombInd);

        const tube = document.createElement("div");
        tube.className = "pipe-tube";

        // このプレイヤーが担当するターン番号をすべて抽出
        const myTurns = [];
        g.snakeOrder.forEach((assignedPIdx, turnNum) => {
          if (assignedPIdx === pIdx) myTurns.push(turnNum);
        });

        myTurns.forEach((turnNum, depthIdx) => {
          const slotDiv = document.createElement("div");
          const val = g.slotTexts[turnNum];
          const isCurrentTarget = !g.finished && turnNum === g.turnIndex;
          slotDiv.className = "pipe-slot" + (val ? " filled" : "") + (isCurrentTarget ? " current-target" : "");
          slotDiv.textContent = val || `枠${depthIdx + 1} (${turnNum + 1}手目)`;
          tube.appendChild(slotDiv);
        });

        col.appendChild(tube);

        const plate = document.createElement("div");
        plate.className = "pipe-player-plate";
        plate.textContent = `${p.avatar} ${p.name}`;
        col.appendChild(plate);

        pipesWrap.appendChild(col);
      });
    } else {
      // 画像形式（可変枚数パネル：解答後画像＋下に赤文字答え）
      hide(pipesWrap);
      show(imgsWrap);
      imgsWrap.innerHTML = "";

      g.items.forEach((item, idx) => {
        const panel = document.createElement("div");
        panel.className = "bomber-img-panel" + (item.revealed ? " revealed" : "");
        const imgSrc = item.revealed ? (item.afterImg || item.beforeImg) : item.beforeImg;

        panel.innerHTML = `
          <div class="panel-num">パネル ${idx + 1}</div>
          ${imgSrc ? `<img src="${imgSrc}" alt="パネル${idx + 1}">` : `<div style="height:150px;display:flex;align-items:center;justify-content:center;color:#64748b;">画像なし</div>`}
          ${item.revealed
            ? `<div class="panel-answer-red">${escapeHtml(item.answer)}</div>`
            : `<div class="panel-answer-hidden">？？？</div>`}
        `;

        if (isHost && !item.revealed && !g.finished) {
          panel.style.cursor = "pointer";
          panel.title = "クリックして正解オープン";
          panel.addEventListener("click", () => advanceBomberCorrect(item.answer, idx));
        }

        imgsWrap.appendChild(panel);
      });
    }

    // 出題者操作卓
    const consoleEl = $("host-bomber-console");
    if (isHost) {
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

  // ---------------- B. 可変リーグ（手書き強制・赤背景白字／青背景白字） ----------------
  let canvasState = {
    isDrawing: false,
    mode: "pen", // 'pen' | 'eraser'
    lastX: 0,
    lastY: 0
  };

  function initLeagueCanvas() {
    const canvas = $("league-canvas");
    const ctx = canvas.getContext("2d");
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    const getPos = (e) => {
      const rect = canvas.getBoundingClientRect();
      const scaleX = canvas.width / rect.width;
      const scaleY = canvas.height / rect.height;
      return {
        x: (e.clientX - rect.left) * scaleX,
        y: (e.clientY - rect.top) * scaleY
      };
    };

    canvas.addEventListener("pointerdown", (e) => {
      const g = roomState.game;
      if (!g || g.type !== "league") return;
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

    $("btn-canvas-pen").addEventListener("click", () => {
      canvasState.mode = "pen";
      toast("ペンモード");
    });
    $("btn-canvas-eraser").addEventListener("click", () => {
      canvasState.mode = "eraser";
      toast("消しゴムモード");
    });
    $("btn-canvas-clear").addEventListener("click", () => {
      const g = roomState.game;
      const slot = g && g.slots && g.slots[ui.myLeagueSlotIdx];
      if (slot && (slot.locked || slot.opened)) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    });

    $("btn-league-lock").addEventListener("click", () => {
      const g = roomState.game;
      if (!g || g.type !== "league") return;
      const slot = g.slots[ui.myLeagueSlotIdx];
      if (!slot || slot.opened) return;

      const nextLocked = !slot.locked;
      const dataUrl = canvas.toDataURL("image/png");
      slot.locked = nextLocked;
      slot.drawing = dataUrl;

      window.soundEngine.play("lock");
      window.quizNet.sendToHost({
        type: "SUBMIT_LEAGUE_DRAW",
        slotIdx: ui.myLeagueSlotIdx,
        dataUrl,
        locked: nextLocked
      });
      renderLeagueStage(g, false);
    });
  }

  function loadSlotImageToCanvas(dataUrl) {
    const canvas = $("league-canvas");
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!dataUrl) return;
    const img = new Image();
    img.onload = () => ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    img.src = dataUrl;
  }

  function renderLeagueStage(g, isHost) {
    $("league-question-text").textContent = g.question;
    $("league-char-count").textContent = `${g.slots.length}文字`;

    const boxesWrap = $("league-boxes-container");
    boxesWrap.innerHTML = "";

    g.slots.forEach((slot) => {
      const card = document.createElement("div");
      card.className = "league-char-card" + (isHost ? " clickable-host" : "");

      const box = document.createElement("div");
      box.className = "league-slot-box";

      if (slot.opened) {
        box.classList.add(slot.judge === "correct" ? "opened-correct" : "opened-wrong");
        box.innerHTML = `
          <span class="judge-stamp">${slot.judge === "correct" ? "⭕" : "❌"}</span>
          ${slot.drawing
            ? `<img class="opened-drawing" src="${slot.drawing}" alt="解答">`
            : `<span class="secret-cover" style="color:#fff;">未記入</span>`}
        `;
      } else {
        box.classList.add(slot.locked ? "closed-locked" : "closed-empty");
        if (isHost) {
          box.innerHTML = `
            ${slot.drawing ? `<img class="host-mini-preview" src="${slot.drawing}" alt="プレビュー">` : `<span class="secret-cover">?</span>`}
            <span class="host-click-badge">${slot.locked ? "🔒ロック済(クリックで開く)" : "記入中…(開く)"}</span>
          `;
        } else {
          box.innerHTML = `<span class="secret-cover">${slot.locked ? "🔒" : "?"}</span>`;
        }
      }

      if (isHost) {
        card.addEventListener("click", () => {
          if (!slot.opened) {
            slot.opened = true;
            slot.judge = ui.leagueJudgeMode;
          } else {
            // 開いた後でも赤⇔青を切り替え可能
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
      boxesWrap.appendChild(card);
    });

    // 回答者の手書きキャンバス表示制御
    const myRole = getMyRoleInRoom();
    const drawArea = $("player-league-draw-area");
    if (!isHost && myRole === "player") {
      const mySlots = g.slots.filter((s) => s.assignedPeerId === window.quizNet.myPeerId);
      if (mySlots.length) {
        show(drawArea);
        if (!mySlots.some((s) => s.idx === ui.myLeagueSlotIdx)) {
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
            b.textContent = `${ms.idx + 1}枠目`;
            b.addEventListener("click", () => {
              // 切り替え前に現在のキャンバス内容を保存
              const cur = g.slots[ui.myLeagueSlotIdx];
              if (cur && !cur.locked && !cur.opened) {
                cur.drawing = $("league-canvas").toDataURL("image/png");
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

        if (curSlot.locked || curSlot.opened) {
          show($("league-lock-overlay"));
          $("btn-league-lock").textContent = curSlot.opened ? "開示済み" : "🔓 ロック解除";
          $("btn-league-lock").disabled = curSlot.opened;
        } else {
          hide($("league-lock-overlay"));
          $("btn-league-lock").textContent = "🔒 ロック（確定）";
          $("btn-league-lock").disabled = false;
        }
      } else {
        hide(drawArea);
      }
    } else {
      hide(drawArea);
    }

    // 出題者操作卓
    const hostConsole = $("host-league-console");
    if (isHost) {
      show(hostConsole);
      $("league-host-answer-memo").textContent = g.answer;
    } else {
      hide(hostConsole);
    }
  }

  // ---------------- C. トロッコアドベンチャー ----------------
  function submitTroccoVote(side) {
    if (window.quizNet.isHost) return;
    if (getMyRoleInRoom() !== "player") {
      toast("観戦者は投票できません（回答者に切り替えると参加できます）。");
      return;
    }
    const g = roomState.game;
    if (!g || g.type !== "trocco" || g.resolved) return;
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
      // 無投票はカウントしない
    });

    let chosenSide;
    if (leftCount > rightCount) chosenSide = "left";
    else if (rightCount > leftCount) chosenSide = "right";
    else chosenSide = Math.random() < 0.5 ? "left" : "right"; // 同票はランダム

    g.resolved = true;
    g.chosenSide = chosenSide;
    g.cartPos = chosenSide;
    broadcastSound("troccoGo");
    broadcastRoomState();

    const step = g.steps[g.stepIndex];
    const isCorrect = step && chosenSide === step.correct;

    clearTimeout(ui.troccoResolveTimeout);
    ui.troccoResolveTimeout = setTimeout(() => {
      if (!roomState.game || roomState.game.type !== "trocco") return;
      if (isCorrect) {
        awardCurrentActiveTeam(10);
        if (g.stepIndex >= g.steps.length - 1) {
          broadcastSound("clearFanfare");
          broadcastRoomState();
          emitResultOverlay("🏆", "TROCCO CLEAR!", `全${g.steps.length}問連続突破！おめでとうございます！`);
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

  function advanceTroccoNextStep() {
    const g = roomState.game;
    if (!g || g.type !== "trocco") return;
    if (g.stepIndex < g.steps.length - 1) {
      g.stepIndex += 1;
      g.votes = {};
      g.resolved = false;
      g.chosenSide = null;
      g.cartPos = "center";
      g.falling = false;
      g.timeLeft = g.timeLimit;
      g.timerRunning = false;
      broadcastSound("click");
      broadcastRoomState();
    }
  }

  function renderTroccoStage(g, isHost) {
    const step = g.steps[g.stepIndex];
    if (!step) return;

    // ステップ進捗表示
    const stepsBar = $("trocco-progress-steps");
    stepsBar.innerHTML = "";
    g.steps.forEach((_, i) => {
      const dot = document.createElement("span");
      dot.className = "trocco-step-dot"
        + (i < g.stepIndex || (i === g.stepIndex && g.resolved && !g.falling) ? " done" : "")
        + (i === g.stepIndex ? " current" : "");
      dot.textContent = `第${i + 1}問`;
      stepsBar.appendChild(dot);
    });

    // トロッコアニメーション位置
    const cart = $("trocco-cart");
    cart.className = `trocco-cart pos-${g.cartPos}` + (g.falling ? " falling" : "");

    $("trocco-q-num").textContent = `第${g.stepIndex + 1}問`;
    $("trocco-question-text").textContent = step.question;

    // 左右メディア＆テキスト
    $("trocco-left-media").innerHTML = step.leftImg ? `<img src="${step.leftImg}" alt="左選択肢">` : "";
    $("trocco-left-label").textContent = step.leftText || (step.leftImg ? "" : "左（①）");
    $("trocco-right-media").innerHTML = step.rightImg ? `<img src="${step.rightImg}" alt="右選択肢">` : "";
    $("trocco-right-label").textContent = step.rightText || (step.rightImg ? "" : "右（②）");

    // 投票集計表示（無投票除外）
    const players = getActivePlayers();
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
    leftCard.className = "trocco-choice-card choice-left"
      + (myVote === "left" ? " my-voted" : "")
      + (g.resolved && g.chosenSide === "left" ? (step.correct === "left" ? " chosen-winner" : " chosen-loser") : "");
    rightCard.className = "trocco-choice-card choice-right"
      + (myVote === "right" ? " my-voted" : "")
      + (g.resolved && g.chosenSide === "right" ? (step.correct === "right" ? " chosen-winner" : " chosen-loser") : "");

    const hostConsole = $("host-trocco-console");
    if (isHost) {
      show(hostConsole);
      if (g.resolved) {
        hide($("btn-trocco-resolve"));
        if (!g.falling && g.stepIndex < g.steps.length - 1) show($("btn-trocco-next"));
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
