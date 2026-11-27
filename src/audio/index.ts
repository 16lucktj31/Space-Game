/**
 * Audio entry point: `createAudio()` returns the AudioApi the UI shell holds as `ui.audio`.
 *
 * Everything is synthesised with the Web Audio API (see sfx.ts and music.ts) — no audio files.
 *
 *   sfx gain ──────────────┐
 *                          ├─► master gain ─► compressor ─► speakers
 *   music gain ─► duck ────┘
 *
 * Browsers only allow sound after a user gesture, so the AudioContext is created lazily on the
 * first pointer/key event. Until then play() is dropped and setMusic() is just remembered.
 * Without Web Audio (Node tests, very old browsers) the API still works but stays silent.
 */
import { createMusic, type MusicEngine } from './music';
import { createSfxPlayer, type SfxPlayer } from './sfx';
import type { AudioApi, MusicMode, Sfx } from './types';

export type { AudioApi, MusicMode, Sfx } from './types';

const STORAGE_KEY = 'spacegame.audio';
const DEFAULT_SFX_VOLUME = 0.7;
const DEFAULT_MUSIC_VOLUME = 0.35;
/** Events that count as a user gesture for unlocking audio. */
const UNLOCK_EVENTS = ['pointerdown', 'pointerup', 'keydown', 'touchend'] as const;

interface Settings {
  muted: boolean;
  sfx: number;
  music: number;
}

const clamp01 = (x: number, fallback: number): number =>
  typeof x === 'number' && Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : fallback;

function loadSettings(): Settings {
  const settings: Settings = { muted: false, sfx: DEFAULT_SFX_VOLUME, music: DEFAULT_MUSIC_VOLUME };
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<Settings> | null;
      if (saved && typeof saved === 'object') {
        settings.muted = saved.muted === true;
        settings.sfx = clamp01(saved.sfx as number, settings.sfx);
        settings.music = clamp01(saved.music as number, settings.music);
      }
    }
  } catch { /* no storage, or corrupt data: use defaults */ }
  return settings;
}

function saveSettings(settings: Settings): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch { /* storage unavailable or full: not worth failing over */ }
}

type AudioContextCtor = new () => AudioContext;

function findAudioContext(): AudioContextCtor | null {
  const g = globalThis as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

/** The live node graph; exists only after the first user gesture. */
interface Graph {
  ac: AudioContext;
  master: GainNode;
  sfxGain: GainNode;
  musicGain: GainNode;
  /** Fades the music out while the tab is hidden. */
  duck: GainNode;
  sfx: SfxPlayer;
  music: MusicEngine;
}

function buildGraph(ac: AudioContext, settings: Settings): Graph {
  const compressor = ac.createDynamicsCompressor();
  compressor.threshold.value = -14;
  compressor.knee.value = 12;
  compressor.ratio.value = 3;
  compressor.attack.value = 0.005;
  compressor.release.value = 0.25;
  compressor.connect(ac.destination);

  const master = ac.createGain();
  master.gain.value = settings.muted ? 0 : 1;
  master.connect(compressor);

  const sfxGain = ac.createGain();
  sfxGain.gain.value = settings.sfx;
  sfxGain.connect(master);

  const duck = ac.createGain();
  duck.connect(master);
  const musicGain = ac.createGain();
  musicGain.gain.value = settings.music;
  musicGain.connect(duck);

  return {
    ac, master, sfxGain, musicGain, duck,
    sfx: createSfxPlayer(ac, sfxGain),
    music: createMusic(ac, musicGain),
  };
}

export function createAudio(): AudioApi {
  const settings = loadSettings();
  const Ctor = findAudioContext();
  const canListen = typeof window !== 'undefined' && typeof window.addEventListener === 'function';

  let graph: Graph | null = null;
  let failed = false;
  /** The mode the game last asked for; started as soon as audio is unlocked. */
  let wantedMusic: MusicMode | null = null;
  let suspendTimer: ReturnType<typeof setTimeout> | null = null;

  /** Glide a gain to a value without clicks. */
  const glide = (param: AudioParam, value: number, timeConstant: number): void => {
    if (!graph) return;
    const now = graph.ac.currentTime;
    param.cancelScheduledValues(now);
    param.setTargetAtTime(value, now, timeConstant);
  };

  const removeUnlockListeners = (): void => {
    for (const ev of UNLOCK_EVENTS) window.removeEventListener(ev, unlock, true);
  };

  /** First-gesture handler: create the context and graph, resume, start the pending music. */
  function unlock(): void {
    if (failed || !Ctor) return;
    try {
      if (!graph) {
        graph = buildGraph(new Ctor(), settings);
        graph.music.setMode(wantedMusic);
      }
      const { ac } = graph;
      if (ac.state === 'running') removeUnlockListeners();
      // If resume is refused (not a real activation) the listeners stay for the next gesture.
      else void ac.resume().then(removeUnlockListeners, () => undefined);
    } catch {
      // Web Audio is broken here: stay silent for good.
      failed = true;
      graph = null;
      removeUnlockListeners();
    }
  }

  /** Hidden tab: fade the music out, then suspend the context to save CPU. */
  function onVisibilityChange(): void {
    if (!graph) return;
    const { ac, duck } = graph;
    if (suspendTimer !== null) {
      clearTimeout(suspendTimer);
      suspendTimer = null;
    }
    if (document.hidden) {
      glide(duck.gain, 0, 0.1);
      suspendTimer = setTimeout(() => {
        suspendTimer = null;
        if (document.hidden) void ac.suspend().catch(() => undefined);
      }, 600);
    } else {
      void ac.resume().catch(() => undefined);
      glide(duck.gain, 1, 0.3);
    }
  }

  if (Ctor && canListen) {
    for (const ev of UNLOCK_EVENTS) window.addEventListener(ev, unlock, { capture: true, passive: true });
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange);
  }

  return {
    play(sfx: Sfx, opts) {
      if (!graph || settings.muted) return;
      try {
        graph.sfx.play(sfx, clamp01(opts?.volume ?? 1, 1));
      } catch { /* sound must never break the game */ }
    },

    setMusic(mode) {
      wantedMusic = mode;
      try {
        graph?.music.setMode(mode);
      } catch { /* see above */ }
    },

    setMuted(muted) {
      settings.muted = !!muted;
      if (graph) glide(graph.master.gain, settings.muted ? 0 : 1, 0.015);
      saveSettings(settings);
    },

    isMuted: () => settings.muted,

    setVolumes(sfx, music) {
      settings.sfx = clamp01(sfx, settings.sfx);
      settings.music = clamp01(music, settings.music);
      if (graph) {
        glide(graph.sfxGain.gain, settings.sfx, 0.02);
        glide(graph.musicGain.gain, settings.music, 0.05);
      }
      saveSettings(settings);
    },

    getVolumes: () => ({ sfx: settings.sfx, music: settings.music }),
  };
}
