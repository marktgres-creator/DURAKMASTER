// Звуки и музыка, синтезированные в браузере (Web Audio API): без файлов, мгновенно и без авторских прав.
// Настройки хранятся на устройстве; звук включается после первого касания (так требуют браузеры).
const SND_KEY = 'dm_sound_v1';
const sound = (() => {
  let prefs = { sfx: true, music: true, vol: 0.8, musicVol: 0.35, vibro: true };
  try { prefs = { ...prefs, ...JSON.parse(localStorage.getItem(SND_KEY) || '{}') }; } catch { /* без сохранения */ }
  let ac = null;
  let master = null;
  let musicBus = null;
  let noiseBuf = null;
  let musicTimer = null;
  let nextBar = 0;
  let bar = 0;

  function ctx() {
    if (ac) return ac;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ac = new AC();
    master = ac.createGain();
    master.gain.value = prefs.vol;
    master.connect(ac.destination);
    musicBus = ac.createGain();
    musicBus.gain.value = prefs.musicVol * 0.5;
    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2600;
    musicBus.connect(lp).connect(ac.destination);
    noiseBuf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return ac;
  }

  // первое касание включает звук и музыку
  const unlock = () => {
    const a = ctx();
    if (!a) return;
    if (a.state === 'suspended') a.resume();
    if (prefs.music) startMusic();
  };
  ['pointerdown', 'touchstart', 'keydown'].forEach((e) => addEventListener(e, unlock, { once: true, passive: true }));
  document.addEventListener('visibilitychange', () => { if (!ac) return; if (document.hidden) ac.suspend(); else ac.resume(); });

  const save = () => { try { localStorage.setItem(SND_KEY, JSON.stringify(prefs)); } catch { /* нет хранилища */ } };

  function tone(freq, dur, { type = 'sine', gain = 0.3, at = 0, attack = 0.005, bus, slide } = {}) {
    const a = ctx();
    if (!a) return;
    const t = a.currentTime + at;
    const o = a.createOscillator();
    const g = a.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(slide, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(bus || master);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  function noise(dur, { at = 0, gain = 0.3, type = 'bandpass', freq = 3000, q = 0.8, sweep } = {}) {
    const a = ctx();
    if (!a) return;
    const t = a.currentTime + at;
    const src = a.createBufferSource();
    src.buffer = noiseBuf;
    const f = a.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (sweep) f.frequency.exponentialRampToValueAtTime(sweep, t + dur);
    f.Q.value = q;
    const g = a.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(master);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.02);
  }

  const FX = {
    card: () => { noise(0.07, { freq: 2600, gain: 0.5, q: 0.7 }); tone(140, 0.08, { type: 'sine', gain: 0.25 }); }, // карта шлёпнулась на стол
    deal: () => noise(0.14, { type: 'highpass', freq: 1200, sweep: 5000, gain: 0.22 }), // карта скользнула в руку
    shuffle: () => { for (let i = 0; i < 16; i++) noise(0.035, { at: i * 0.045 + Math.random() * 0.01, freq: 2000 + Math.random() * 2500, gain: 0.2 + Math.random() * 0.15 }); },
    take: () => { noise(0.25, { type: 'lowpass', freq: 1800, sweep: 400, gain: 0.35 }); tone(220, 0.2, { slide: 140, gain: 0.12, type: 'triangle' }); },
    bito: () => { noise(0.3, { type: 'bandpass', freq: 3000, sweep: 800, gain: 0.25 }); },
    ding: () => { tone(1318.5, 1.1, { gain: 0.32 }); tone(2637, 0.7, { gain: 0.12 }); tone(3951, 0.4, { gain: 0.05 }); }, // «дзиньк»
    tick: () => tone(1900, 0.04, { type: 'square', gain: 0.06 }),
    win: () => [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(f, 0.35 + i * 0.05, { type: 'triangle', gain: 0.22, at: i * 0.1 })),
    lose: () => [392, 349.23, 293.66].forEach((f, i) => tone(f, 0.45, { type: 'triangle', gain: 0.2, at: i * 0.18, slide: f * 0.97 })),
    chat: () => tone(880, 0.08, { slide: 1320, gain: 0.15 }),
    react: () => { tone(600, 0.09, { slide: 1100, gain: 0.18 }); tone(1500, 0.05, { at: 0.05, gain: 0.08 }); },
    tap: () => tone(1200, 0.03, { type: 'triangle', gain: 0.08 }),
    coin: () => { tone(1975.5, 0.18, { gain: 0.2, type: 'square' }); tone(2637, 0.35, { at: 0.08, gain: 0.18, type: 'square' }); },
    reward: () => [1046.5, 1318.5, 1568, 2093].forEach((f, i) => tone(f, 0.5, { gain: 0.16, at: i * 0.07 })),
    error: () => tone(180, 0.18, { type: 'sawtooth', gain: 0.08 }),
  };

  // ---- музыка: неспешный лаунж (Am7 — Dm7 — G7 — Cmaj7), пэды, бас и мягкий шейкер ----
  const CHORDS = [[57, 60, 64, 67], [50, 57, 60, 65], [55, 59, 62, 65], [48, 55, 59, 64]];
  const hz = (m) => 440 * 2 ** ((m - 69) / 12);
  function scheduleBar(t) {
    const a = ctx();
    const c = CHORDS[bar % CHORDS.length];
    const beat = 60 / 72;
    for (const n of c.slice(1)) {
      for (const det of [-4, 4]) {
        const o = a.createOscillator();
        const g = a.createGain();
        o.type = 'triangle';
        o.frequency.value = hz(n + 12);
        o.detune.value = det;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.05, t + 0.8);
        g.gain.linearRampToValueAtTime(0.0001, t + beat * 4 + 0.6);
        o.connect(g).connect(musicBus);
        o.start(t);
        o.stop(t + beat * 4 + 0.7);
      }
    }
    [0, 2, 2.5].forEach((b, i) => {
      const o = a.createOscillator();
      const g = a.createGain();
      o.type = 'sine';
      o.frequency.value = hz(c[0] - 12 + (i === 2 ? 7 : 0));
      g.gain.setValueAtTime(0.0001, t + b * beat);
      g.gain.exponentialRampToValueAtTime(0.16, t + b * beat + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + b * beat + beat * 0.9);
      o.connect(g).connect(musicBus);
      o.start(t + b * beat);
      o.stop(t + b * beat + beat);
    });
    for (let s = 0; s < 8; s++) {
      const src = a.createBufferSource();
      src.buffer = noiseBuf;
      const f = a.createBiquadFilter();
      f.type = 'highpass';
      f.frequency.value = 7000;
      const g = a.createGain();
      const at = t + s * beat * 0.5;
      g.gain.setValueAtTime(s % 2 ? 0.025 : 0.012, at);
      g.gain.exponentialRampToValueAtTime(0.0001, at + 0.06);
      src.connect(f).connect(g).connect(musicBus);
      src.start(at, Math.random() * 0.5);
      src.stop(at + 0.08);
    }
    const mel = c[(bar * 3) % 4] + 24;
    tone(hz(mel), beat * 1.5, { gain: 0.035, at: t - a.currentTime + beat * 1.5, bus: musicBus, attack: 0.05 });
    bar += 1;
    return t + beat * 4;
  }
  function startMusic() {
    const a = ctx();
    if (!a || musicTimer) return;
    nextBar = a.currentTime + 0.2;
    musicTimer = setInterval(() => { while (nextBar < a.currentTime + 1.5) nextBar = scheduleBar(nextBar); }, 400);
  }
  function stopMusic() {
    clearInterval(musicTimer);
    musicTimer = null;
  }

  return {
    play(name) {
      if (!prefs.sfx || document.hidden) return;
      try { if (ctx()?.state === 'running') FX[name]?.(); } catch { /* звук не обязателен */ }
    },
    buzz(kind = 'light') {
      if (!prefs.vibro) return;
      const h = window.Telegram?.WebApp?.HapticFeedback;
      if (kind === 'warn') h?.notificationOccurred('warning');
      else h?.impactOccurred(kind);
    },
    get prefs() { return { ...prefs }; },
    set(patch) {
      prefs = { ...prefs, ...patch };
      save();
      if (master) master.gain.value = prefs.vol;
      if (musicBus) musicBus.gain.value = prefs.musicVol * 0.5;
      if (prefs.music && ac) startMusic();
      if (!prefs.music) stopMusic();
    },
  };
})();
