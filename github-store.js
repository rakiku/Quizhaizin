/* =========================================================
   github-store.js : GitHub連携・URL自動判別・404ゼロ対策版
   ========================================================= */
(function () {
  const MASTER_PASS_CHECK = "Lilia0101";
  const LS_TOKEN_KEY = "haijin_quiz_gh_token";
  const LS_OVERRIDE_KEY = "haijin_quiz_gh_override";
  const LS_LOCAL_CACHE_KEY = "haijin_quiz_local_cache_v1";

  const DEFAULT_TIMELIMITS = {
    bomber: 60,
    league: 30,
    trocco: 15
  };

  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function base64ToUtf8(b64) {
    const clean = b64.replace(/\s+/g, "");
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  }

  function obfuscateText(plain) {
    const reversed = Array.from(plain).reverse().join("");
    return "HSQ1:" + utf8ToBase64(reversed);
  }

  function deobfuscateText(encoded) {
    if (!encoded || !encoded.startsWith("HSQ1:")) return encoded || "";
    const raw = base64ToUtf8(encoded.slice(5));
    return Array.from(raw).reverse().join("");
  }

  function normalizeQuestion(q) {
    if (!q) return q;
    const copy = JSON.parse(JSON.stringify(q));
    if (!Array.isArray(copy.steps) || copy.steps.length === 0) {
      if (copy.type === "bomber") {
        copy.steps = [{
          format: copy.format || "text",
          question: copy.question || "",
          targetCount: copy.targetCount || 5,
          answers: Array.isArray(copy.answers) ? copy.answers : [],
          items: Array.isArray(copy.items) ? copy.items : [],
          timeLimit: copy.timeLimit || DEFAULT_TIMELIMITS.bomber
        }];
      } else if (copy.type === "league") {
        copy.steps = [{
          question: copy.question || "",
          answer: copy.answer || "",
          timeLimit: copy.timeLimit || DEFAULT_TIMELIMITS.league
        }];
      } else if (copy.type === "trocco") {
        copy.steps = [];
      }
    }
    return copy;
  }

  function detectRepoFromUrl() {
    let owner = "";
    let repo = "";
    let branch = "main";
    let isAuto = false;

    const host = window.location.hostname || "";
    const pathParts = (window.location.pathname || "/").split("/").filter(Boolean);

    if (host.endsWith(".github.io")) {
      owner = host.replace(".github.io", "");
      repo = pathParts.length > 0 ? pathParts[0] : host;
      isAuto = true;
    }

    try {
      const ov = JSON.parse(localStorage.getItem(LS_OVERRIDE_KEY) || "null");
      if (ov) {
        if (ov.owner) owner = ov.owner.trim();
        if (ov.repo) repo = ov.repo.trim();
        if (ov.branch) branch = ov.branch.trim();
      }
    } catch (_) {}

    return { owner, repo, branch, isAuto };
  }

  function makeSampleSvg(bg, emoji, label) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200">
      <rect width="320" height="200" rx="16" fill="${bg}"/>
      <text x="160" y="102" font-size="68" text-anchor="middle" dominant-baseline="middle">${emoji}</text>
      <text x="160" y="170" font-size="20" font-weight="bold" fill="#ffffff" font-family="sans-serif" text-anchor="middle">${label}</text>
    </svg>`;
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }

  const PRESET_QUESTIONS = [
    {
      id: "preset_bomber_multi_1",
      type: "bomber",
      title: "【サンプル】ボンバー2連戦（テキスト＋画像）",
      timeLimit: 60,
      steps: [
        {
          format: "text",
          question: "第1問：九州・沖縄地方にある8つの県のうち、5つ答えよ！",
          targetCount: 5,
          answers: ["福岡県", "佐賀県", "長崎県", "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県"],
          timeLimit: 60
        },
        {
          format: "image",
          question: "第2問：表示された5つの動物・生き物の名前をすべて答えよ！",
          items: [
            { beforeImg: makeSampleSvg("#1e3a8a", "🐘", "パネル1"), afterImg: makeSampleSvg("#b91c1c", "🐘", "正解！"), answer: "ゾウ" },
            { beforeImg: makeSampleSvg("#1e3a8a", "🦒", "パネル2"), afterImg: makeSampleSvg("#b91c1c", "🦒", "正解！"), answer: "キリン" },
            { beforeImg: makeSampleSvg("#1e3a8a", "🐧", "パネル3"), afterImg: makeSampleSvg("#b91c1c", "🐧", "正解！"), answer: "ペンギン" },
            { beforeImg: makeSampleSvg("#1e3a8a", "🦊", "パネル4"), afterImg: makeSampleSvg("#b91c1c", "🦊", "正解！"), answer: "キツネ" },
            { beforeImg: makeSampleSvg("#1e3a8a", "🐳", "パネル5"), afterImg: makeSampleSvg("#b91c1c", "🐳", "正解！"), answer: "クジラ" }
          ],
          timeLimit: 60
        }
      ]
    },
    {
      id: "preset_league_multi_1",
      type: "league",
      title: "【サンプル】5リーグ2連戦",
      timeLimit: 30,
      steps: [
        {
          question: "第1問：夏の風物詩！目隠しして棒で叩いて割る遊びは？（ひらがな5文字）",
          answer: "すいかわり",
          timeLimit: 30
        },
        {
          question: "第2問：日本の首都をひらがな5文字で！",
          answer: "とうきょう",
          timeLimit: 30
        }
      ]
    },
    {
      id: "preset_trocco_1",
      type: "trocco",
      title: "【サンプル】雑学3連トロッコ",
      timeLimit: 15,
      steps: [
        {
          question: "日本の紙幣「一万円札」の新しい顔（2024年〜）はどっち？",
          leftText: "渋沢栄一",
          leftImg: makeSampleSvg("#1e40af", "💴", "① 渋沢栄一"),
          rightText: "津田梅子",
          rightImg: makeSampleSvg("#991b1b", "💴", "② 津田梅子"),
          correct: "left",
          timeLimit: 15
        },
        {
          question: "地球から距離が近いのはどっち？",
          leftText: "太陽",
          leftImg: makeSampleSvg("#b45309", "☀️", "① 太陽"),
          rightText: "月",
          rightImg: makeSampleSvg("#334155", "🌕", "② 月"),
          correct: "right",
          timeLimit: 15
        },
        {
          question: "「パン」の語源になった言葉はどっちの国の言葉？",
          leftText: "ポルトガル語",
          leftImg: makeSampleSvg("#065f46", "🥖", "① ポルトガル"),
          rightText: "ドイツ語",
          rightImg: makeSampleSvg("#7c2d12", "🥨", "② ドイツ"),
          correct: "left",
          timeLimit: 15
        }
      ]
    }
  ];

  class GitHubStore {
    constructor() {
      this.members = [];
      this.authorDataMap = {};
      this.detectedBranch = null;
      this.isMasterUnlocked = false;
      this._repoTreeCache = null;
      this._repoTreeAt = 0;
      this._loadLocalCache();
    }

    resetMasterMode() {
      this.isMasterUnlocked = false;
    }

    getDefaultTimeLimit(type) {
      return DEFAULT_TIMELIMITS[type] || 30;
    }

    isMasterPassword(pw) {
      return pw === MASTER_PASS_CHECK;
    }

    getToken() {
      return (localStorage.getItem(LS_TOKEN_KEY) || "").trim();
    }

    setToken(token) {
      const clean = (token || "").trim();
      if (clean) localStorage.setItem(LS_TOKEN_KEY, clean);
      else localStorage.removeItem(LS_TOKEN_KEY);
      this._repoTreeCache = null;
    }

    setRepoOverride(owner, repo, branch) {
      localStorage.setItem(LS_OVERRIDE_KEY, JSON.stringify({
        owner: (owner || "").trim(),
        repo: (repo || "").trim(),
        branch: (branch || "").trim()
      }));
      this.detectedBranch = null;
      this._repoTreeCache = null;
    }

    getRepoInfo() {
      const info = detectRepoFromUrl();
      if (this.detectedBranch && !this._hasManualBranch()) {
        info.branch = this.detectedBranch;
      }
      return info;
    }

    _hasManualBranch() {
      try {
        const ov = JSON.parse(localStorage.getItem(LS_OVERRIDE_KEY) || "null");
        return !!(ov && ov.branch && ov.branch.trim());
      } catch (_) {
        return false;
      }
    }

    _loadLocalCache() {
      try {
        const raw = JSON.parse(localStorage.getItem(LS_LOCAL_CACHE_KEY) || "null");
        if (raw) {
          this.members = Array.isArray(raw.members) ? raw.members : [];
          this.authorDataMap = raw.authorDataMap || {};
        }
      } catch (_) {}
    }

    _saveLocalCache() {
      try {
        localStorage.setItem(LS_LOCAL_CACHE_KEY, JSON.stringify({
          members: this.members,
          authorDataMap: this.authorDataMap
        }));
      } catch (_) {}
    }

    async resolveDefaultBranch() {
      const info = this.getRepoInfo();
      if (!info.owner || !info.repo) return info.branch;
      if (this._hasManualBranch()) return info.branch;
      if (this.detectedBranch) return this.detectedBranch;

      const headers = { Accept: "application/vnd.github+json" };
      const token = this.getToken();
      if (token) headers.Authorization = `Bearer ${token}`;

      try {
        const res = await fetch(`https://api.github.com/repos/${encodeURIComponent(info.owner)}/${encodeURIComponent(info.repo)}`, { headers });
        if (res.ok) {
          const json = await res.json();
          if (json.default_branch) {
            this.detectedBranch = json.default_branch;
            return this.detectedBranch;
          }
        }
      } catch (_) {}
      return info.branch || "main";
    }

    // リポジトリ内の実在ファイル一覧を取得（404を一切出さずにファイル有無を調べる）
    async listRepoFiles(forceRefresh = false) {
      const now = Date.now();
      if (!forceRefresh && this._repoTreeCache && (now - this._repoTreeAt < 10000)) {
        return this._repoTreeCache;
      }
      const info = this.getRepoInfo();
      if (!info.owner || !info.repo) return null;

      const branch = await this.resolveDefaultBranch();
      const token = this.getToken();
      const headers = { Accept: "application/vnd.github+json" };
      if (token) headers.Authorization = `Bearer ${token}`;

      try {
        const url = `https://api.github.com/repos/${encodeURIComponent(info.owner)}/${encodeURIComponent(info.repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1&t=${now}`;
        const res = await fetch(url, { headers, cache: "no-store" });
        if (res.ok) {
          const json = await res.json();
          const paths = (json.tree || []).filter((t) => t.type === "blob").map((t) => t.path);
          this._repoTreeCache = paths;
          this._repoTreeAt = now;
          return paths;
        }
      } catch (_) {}
      return null;
    }

    async _githubGetFile(path, forceTreeRefresh = false) {
      const info = this.getRepoInfo();
      const token = this.getToken();
      const branch = await this.resolveDefaultBranch();

      // まずファイル一覧で存在確認し、無ければリクエストせず即返す（404防止）
      const files = await this.listRepoFiles(forceTreeRefresh);
      if (Array.isArray(files) && !files.includes(path)) {
        return { exists: false, sha: null, data: null };
      }

      if (info.owner && info.repo) {
        const url = `https://api.github.com/repos/${encodeURIComponent(info.owner)}/${encodeURIComponent(info.repo)}/contents/${path}?ref=${encodeURIComponent(branch)}&t=${Date.now()}`;
        const headers = { Accept: "application/vnd.github+json" };
        if (token) headers.Authorization = `Bearer ${token}`;
        try {
          const res = await fetch(url, { headers, cache: "no-store" });
          if (res.status === 404) return { exists: false, sha: null, data: null };
          if (res.ok) {
            const meta = await res.json();
            const text = base64ToUtf8(meta.content || "");
            return { exists: true, sha: meta.sha, data: JSON.parse(text) };
          }
        } catch (_) {}
      }

      // APIレート制限等で一覧もAPIも使えなかったときのみ相対パスを試行
      if (!Array.isArray(files)) {
        try {
          const res = await fetch(`./${path}?t=${Date.now()}`, { cache: "no-store" });
          if (res.ok) {
            const data = await res.json();
            return { exists: true, sha: null, data };
          }
        } catch (_) {}
      }

      return { exists: false, sha: null, data: null };
    }

    async _githubPutFile(path, jsonData, message) {
      const token = this.getToken();
      if (!token) throw new Error("NO_TOKEN");
      const info = this.getRepoInfo();
      if (!info.owner || !info.repo) throw new Error("NO_REPO");
      const branch = await this.resolveDefaultBranch();
      const apiUrl = `https://api.github.com/repos/${encodeURIComponent(info.owner)}/${encodeURIComponent(info.repo)}/contents/${path}`;

      const attemptPut = async () => {
        let sha = null;
        const files = await this.listRepoFiles(true);
        const alreadyExists = !Array.isArray(files) || files.includes(path);
        if (alreadyExists) {
          const headRes = await fetch(`${apiUrl}?ref=${encodeURIComponent(branch)}&t=${Date.now()}`, {
            headers: {
              Accept: "application/vnd.github+json",
              Authorization: `Bearer ${token}`
            },
            cache: "no-store"
          });
          if (headRes.ok) {
            const existing = await headRes.json();
            sha = existing.sha;
          }
        }

        const body = {
          message,
          content: utf8ToBase64(JSON.stringify(jsonData, null, 2)),
          branch
        };
        if (sha) body.sha = sha;

        return fetch(apiUrl, {
          method: "PUT",
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify(body)
        });
      };

      let res = await attemptPut();
      if (res.status === 409) res = await attemptPut();
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`GitHub更新失敗 (${res.status}): ${errText}`);
      }
      this._repoTreeCache = null;
      return res.json();
    }

    async _githubDeleteFile(path, message) {
      const token = this.getToken();
      if (!token) throw new Error("NO_TOKEN");
      const info = this.getRepoInfo();
      if (!info.owner || !info.repo) throw new Error("NO_REPO");
      const branch = await this.resolveDefaultBranch();
      const apiUrl = `https://api.github.com/repos/${encodeURIComponent(info.owner)}/${encodeURIComponent(info.repo)}/contents/${path}`;

      const files = await this.listRepoFiles(true);
      if (Array.isArray(files) && !files.includes(path)) return;

      const headRes = await fetch(`${apiUrl}?ref=${encodeURIComponent(branch)}&t=${Date.now()}`, {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`
        },
        cache: "no-store"
      });
      if (headRes.status === 404) return;
      if (!headRes.ok) throw new Error(`削除前の情報取得に失敗 (${headRes.status})`);
      const existing = await headRes.json();

      const res = await fetch(apiUrl, {
        method: "DELETE",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          message,
          sha: existing.sha,
          branch
        })
      });
      if (!res.ok && res.status !== 404) {
        throw new Error(`GitHub削除失敗 (${res.status})`);
      }
      this._repoTreeCache = null;
    }

    async testConnection() {
      const token = this.getToken();
      const info = this.getRepoInfo();
      if (!token) throw new Error("トークンが入力されていません。");
      if (!info.owner || !info.repo) throw new Error("ユーザー名とリポジトリ名が判別できません。詳細欄から入力してください。");

      const res = await fetch(`https://api.github.com/repos/${encodeURIComponent(info.owner)}/${encodeURIComponent(info.repo)}`, {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`
        }
      });
      if (!res.ok) {
        throw new Error(`接続失敗 (${res.status})：トークンの権限またはリポジトリ名を確認してください。`);
      }
      const repoJson = await res.json();
      if (repoJson.default_branch && !this._hasManualBranch()) {
        this.detectedBranch = repoJson.default_branch;
      }
      this._repoTreeCache = null;
      return repoJson;
    }

    async fetchMembers() {
      const res = await this._githubGetFile("data/members.json", true);
      if (res.exists && res.data && Array.isArray(res.data.members)) {
        this.members = res.data.members;
        this._saveLocalCache();
      }
      return this.members;
    }

    async fetchAuthorQuestions(authorId) {
      const res = await this._githubGetFile(`data/authors/${authorId}.json`, true);
      if (res.exists && res.data) {
        let parsed = res.data;
        if (parsed.payload && typeof parsed.payload === "string") {
          parsed = JSON.parse(deobfuscateText(parsed.payload));
        }
        parsed.questions = (parsed.questions || []).map(normalizeQuestion);
        this.authorDataMap[authorId] = parsed;
        this._saveLocalCache();
        return parsed;
      }
      if (!this.authorDataMap[authorId]) {
        const m = this.members.find((x) => x.id === authorId);
        this.authorDataMap[authorId] = {
          authorId,
          authorName: m ? m.name : authorId,
          updatedAt: Date.now(),
          questions: []
        };
      }
      return this.authorDataMap[authorId];
    }

    verifyAuthorPassword(authorId, inputPassword) {
      if (this.isMasterPassword(inputPassword)) return "master";
      const member = this.members.find((m) => m.id === authorId);
      if (!member) return null;
      const realPw = deobfuscateText(member.passObf);
      return inputPassword === realPw ? "owner" : null;
    }

    async registerAuthor(name, password) {
      const cleanName = name.trim();
      if (!cleanName) throw new Error("作問者名を入力してください。");
      if (!password) throw new Error("パスワードを入力してください。");
      if (this.members.some((m) => m.name === cleanName)) {
        throw new Error("同じ名前の作問者がすでに登録されています。");
      }

      const id = "u_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6);
      const newMember = {
        id,
        name: cleanName,
        passObf: obfuscateText(password),
        createdAt: Date.now()
      };
      const newAuthorDoc = {
        authorId: id,
        authorName: cleanName,
        updatedAt: Date.now(),
        questions: []
      };

      this.members.push(newMember);
      this.authorDataMap[id] = newAuthorDoc;
      this._saveLocalCache();

      await this._githubPutFile("data/members.json", { members: this.members }, `Add author: ${cleanName}`);
      await this._githubPutFile(
        `data/authors/${id}.json`,
        { authorId: id, payload: obfuscateText(JSON.stringify(newAuthorDoc)) },
        `Init author folder: ${cleanName}`
      );
      return newMember;
    }

    async saveAuthorQuestion(authorId, questionObj) {
      const doc = await this.fetchAuthorQuestions(authorId);
      const normalized = normalizeQuestion(questionObj);
      const idx = doc.questions.findIndex((q) => q.id === normalized.id);
      if (idx >= 0) doc.questions[idx] = normalized;
      else doc.questions.push(normalized);
      doc.updatedAt = Date.now();
      this.authorDataMap[authorId] = doc;
      this._saveLocalCache();

      await this._githubPutFile(
        `data/authors/${authorId}.json`,
        { authorId, payload: obfuscateText(JSON.stringify(doc)) },
        `Update question (${normalized.title}) by ${doc.authorName}`
      );
      return doc;
    }

    async deleteAuthorQuestion(authorId, questionId) {
      const doc = await this.fetchAuthorQuestions(authorId);
      doc.questions = doc.questions.filter((q) => q.id !== questionId);
      doc.updatedAt = Date.now();
      this.authorDataMap[authorId] = doc;
      this._saveLocalCache();

      await this._githubPutFile(
        `data/authors/${authorId}.json`,
        { authorId, payload: obfuscateText(JSON.stringify(doc)) },
        `Delete question by ${doc.authorName}`
      );
      return doc;
    }

    async changeAuthorPassword(authorId, newPassword) {
      if (!newPassword) throw new Error("新しいパスワードを入力してください。");
      const member = this.members.find((m) => m.id === authorId);
      if (!member) throw new Error("対象の作問者が見つかりません。");
      member.passObf = obfuscateText(newPassword);
      this._saveLocalCache();

      await this._githubPutFile("data/members.json", { members: this.members }, `Change password for ${member.name}`);
    }

    async deleteAuthor(authorId) {
      const target = this.members.find((m) => m.id === authorId);
      this.members = this.members.filter((m) => m.id !== authorId);
      delete this.authorDataMap[authorId];
      this._saveLocalCache();

      await this._githubPutFile("data/members.json", { members: this.members }, `Remove author: ${target ? target.name : authorId}`);
      await this._githubDeleteFile(`data/authors/${authorId}.json`, `Remove author file: ${authorId}`);
    }

    compressImageFile(file, maxWidth = 720, quality = 0.72) {
      return new Promise((resolve, reject) => {
        if (!file) return reject(new Error("ファイルが選択されていません"));
        const reader = new FileReader();
        reader.onerror = () => reject(new Error("画像の読み込みに失敗しました"));
        reader.onload = (e) => {
          const img = new Image();
          img.onerror = () => reject(new Error("画像フォーマットに対応していません"));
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
          img.src = e.target.result;
        };
        reader.readAsDataURL(file);
      });
    }

    getPresets() {
      return PRESET_QUESTIONS.map(normalizeQuestion);
    }
  }

  window.githubStore = new GitHubStore();
})();
