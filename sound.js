/* =========================================================
   sound.js : Web Audio API クイズ効果音エンジン
   ========================================================= */
class SoundEngine {
  constructor() {
    this.ctx = null;
    this.enabled = true;
  }

  init() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
  }

  setEnabled(val) {
    this.enabled = !!val;
  }

  isReady() {
    if (!this.enabled) return false;
    this.init();
    return !!this.ctx;
  }

  _tone(freq, duration, type = "sine", volume = 0.2, delay = 0, slideTo = null) {
    if (!this.isReady()) return;
    const now = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (slideTo) {
      osc.frequency.exponentialRampToValueAtTime(slideTo, now + duration);
    }
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  play(name, option = false) {
    switch (name) {
      case "click":
        this._tone(680, 0.07, "triangle", 0.12);
        break;

      case "lock":
        this._tone(520, 0.08, "square", 0.1);
        this._tone(780, 0.11, "triangle", 0.14, 0.05);
        break;

      case "correct":
        // 爽快な正解チャイム（ピンポン♪）
        this._tone(880, 0.14, "triangle", 0.22, 0);
        this._tone(1174.66, 0.28, "triangle", 0.25, 0.1);
        break;

      case "wrong":
        // ブッブー！低音ブザー
        this._tone(155, 0.18, "sawtooth", 0.18, 0);
        this._tone(140, 0.34, "sawtooth", 0.22, 0.18);
        break;

      case "openCorrect":
        // 5リーグ 赤オープン
        this._tone(587.33, 0.1, "triangle", 0.2, 0);
        this._tone(880, 0.24, "triangle", 0.24, 0.07);
        break;

      case "openWrong":
        // 5リーグ 青オープン
        this._tone(220, 0.16, "sawtooth", 0.16, 0);
        this._tone(165, 0.28, "sawtooth", 0.18, 0.1);
        break;

      case "tick":
        if (option) {
          // 残り時間ピンチ
          this._tone(1100, 0.06, "square", 0.12, 0);
        } else {
          this._tone(620, 0.04, "sine", 0.07, 0);
        }
        break;

      case "clearFanfare": {
        // クリアファンファーレ
        const notes = [523.25, 659.25, 783.99, 1046.5];
        notes.forEach((n, i) => {
          this._tone(n, i === 3 ? 0.65 : 0.14, "triangle", 0.22, i * 0.11);
        });
        this._tone(1046.5, 0.7, "sine", 0.16, 0.33);
        break;
      }

      case "explode":
        this._playExplosion();
        break;

      case "troccoGo":
        this._tone(240, 0.35, "sawtooth", 0.12, 0, 520);
        this._tone(360, 0.3, "triangle", 0.16, 0.12, 680);
        break;

      case "troccoFall":
        this._tone(600, 0.7, "sine", 0.22, 0, 95);
        setTimeout(() => this._playExplosion(0.45), 550);
        break;
    }
  }

  _playExplosion(duration = 0.85) {
    if (!this.isReady()) return;
    const bufferSize = Math.floor(this.ctx.sampleRate * duration);
    const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / bufferSize, 1.8);
    }

    const noise = this.ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(650, this.ctx.currentTime);
    filter.frequency.exponentialRampToValueAtTime(80, this.ctx.currentTime + duration);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.45, this.ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, this.ctx.currentTime + duration);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    noise.start();
  }
}

window.soundEngine = new SoundEngine();
