/**
 * Synthesised sound effects. Every effect is a small "recipe" built from two primitives:
 *   tone()  — an oscillator with an optional pitch sweep, low-pass filter and tremolo
 *   noise() — looped white noise through a (sweepable) biquad filter
 * both shaped by a simple attack / hold / exponential-decay envelope.
 *
 * Works against any BaseAudioContext, so effects can also be rendered offline in tests.
 */
import type { Sfx } from './types';

/** Most voices allowed to sound at once; the oldest is faded out ("stolen") beyond this. */
const MAX_VOICES = 8;
/** Minimum milliseconds between two plays of the same effect. */
const DEFAULT_MIN_GAP_MS = 40;
const MIN_GAP_MS: Partial<Record<Sfx, number>> = {
  hover: 60, click: 30, move: 90, explosion: 70, victory: 1000, defeat: 1000, battle_start: 500,
  new_turn: 200, end_turn: 200, enemy_spotted: 400, research_done: 300, build_done: 150,
};

// ---------------------------------------------------------------------------------------------
// Voice: one playing effect. Owns an output gain and cleans its nodes up when all sources end.
// ---------------------------------------------------------------------------------------------

class Voice {
  readonly out: GainNode;
  private readonly sources: AudioScheduledSourceNode[] = [];
  private pending = 0;
  onDone: (() => void) | null = null;

  constructor(
    readonly ac: BaseAudioContext,
    dest: AudioNode,
    volume: number,
    /** Context time at which the effect starts. */
    readonly t: number,
    /** Random pitch multiplier (~±3%) so repeats don't sound robotic. */
    readonly pitch: number,
  ) {
    this.out = ac.createGain();
    this.out.gain.value = volume;
    this.out.connect(dest);
  }

  /** Register a started source; `chain` is disconnected when it ends. */
  track(src: AudioScheduledSourceNode, chain: AudioNode[]): void {
    this.pending++;
    this.sources.push(src);
    src.onended = () => {
      src.onended = null;
      for (const n of chain) n.disconnect();
      if (--this.pending === 0) this.finish();
    };
  }

  /** Fade out fast and stop everything (used when the voice limit is hit). */
  steal(): void {
    const now = this.ac.currentTime;
    this.out.gain.setTargetAtTime(0, now, 0.012);
    for (const s of this.sources) {
      try { s.stop(now + 0.07); } catch { /* already stopped */ }
    }
  }

  private finish(): void {
    this.out.disconnect();
    this.onDone?.();
    this.onDone = null;
  }
}

// ---------------------------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------------------------

interface EnvOpts {
  /** Start offset in seconds from the beginning of the effect. */
  at?: number;
  /** Total length in seconds (attack + hold + decay). */
  dur: number;
  /** Peak gain. */
  gain: number;
  attack?: number;
  /** Seconds held at peak before the exponential decay starts. */
  hold?: number;
}

interface ToneOpts extends EnvOpts {
  wave?: OscillatorType;
  /** Start frequency (Hz) and optional end frequency for a sweep. */
  f: number;
  f2?: number;
  /** Optional low-pass cutoff (Hz), optionally swept to lp2. */
  lp?: number;
  lp2?: number;
  /** Tremolo [rate Hz, depth 0..1] — used for shimmer. */
  trem?: [number, number];
  /** If true the voice's random pitch variation is not applied. */
  fixed?: boolean;
}

interface NoiseOpts extends EnvOpts {
  filter?: BiquadFilterType;
  f: number;
  f2?: number;
  q?: number;
}

function applyEnvelope(g: AudioParam, t0: number, o: EnvOpts): void {
  const attack = Math.min(o.attack ?? 0.004, o.dur * 0.9);
  const hold = Math.min(o.hold ?? 0, Math.max(0, o.dur - attack - 0.01));
  g.setValueAtTime(0, t0);
  g.linearRampToValueAtTime(o.gain, t0 + attack);
  g.setValueAtTime(o.gain, t0 + attack + hold);
  g.exponentialRampToValueAtTime(0.0001, t0 + o.dur);
}

function sweep(p: AudioParam, from: number, to: number | undefined, t0: number, dur: number): void {
  p.setValueAtTime(from, t0);
  if (to !== undefined && to !== from) p.exponentialRampToValueAtTime(Math.max(1, to), t0 + dur);
}

function tone(v: Voice, o: ToneOpts): void {
  const { ac } = v;
  const t0 = v.t + (o.at ?? 0);
  const end = t0 + o.dur + 0.02;
  const k = o.fixed ? 1 : v.pitch;

  const osc = ac.createOscillator();
  osc.type = o.wave ?? 'sine';
  sweep(osc.frequency, o.f * k, o.f2 === undefined ? undefined : o.f2 * k, t0, o.dur);

  const chain: AudioNode[] = [osc];
  let tail: AudioNode = osc;

  if (o.lp !== undefined) {
    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 0.8;
    sweep(lp.frequency, o.lp, o.lp2, t0, o.dur);
    tail.connect(lp);
    tail = lp;
    chain.push(lp);
  }

  const env = ac.createGain();
  applyEnvelope(env.gain, t0, o);
  tail.connect(env);
  tail = env;
  chain.push(env);

  if (o.trem) {
    // Amplitude LFO: gain oscillates between (1 - depth) and 1.
    const [rate, depth] = o.trem;
    const trem = ac.createGain();
    trem.gain.value = 1 - depth / 2;
    const lfo = ac.createOscillator();
    lfo.frequency.value = rate;
    const lfoAmt = ac.createGain();
    lfoAmt.gain.value = depth / 2;
    lfo.connect(lfoAmt).connect(trem.gain);
    lfo.start(t0);
    lfo.stop(end);
    tail.connect(trem);
    tail = trem;
    chain.push(trem, lfo, lfoAmt);
  }

  tail.connect(v.out);
  osc.start(t0);
  osc.stop(end);
  v.track(osc, chain);
}

/** One shared 2-second white-noise buffer per context. */
const noiseBuffers = new WeakMap<BaseAudioContext, AudioBuffer>();
function noiseBuffer(ac: BaseAudioContext): AudioBuffer {
  let buf = noiseBuffers.get(ac);
  if (!buf) {
    buf = ac.createBuffer(1, Math.floor(ac.sampleRate * 2), ac.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    noiseBuffers.set(ac, buf);
  }
  return buf;
}

function noise(v: Voice, o: NoiseOpts): void {
  const { ac } = v;
  const t0 = v.t + (o.at ?? 0);

  const src = ac.createBufferSource();
  src.buffer = noiseBuffer(ac);
  src.loop = true;

  const filter = ac.createBiquadFilter();
  filter.type = o.filter ?? 'lowpass';
  filter.Q.value = o.q ?? 0.7;
  sweep(filter.frequency, o.f, o.f2, t0, o.dur);

  const env = ac.createGain();
  applyEnvelope(env.gain, t0, o);

  src.connect(filter).connect(env).connect(v.out);
  src.start(t0, Math.random() * 1.5);
  src.stop(t0 + o.dur + 0.02);
  v.track(src, [src, filter, env]);
}

/** Play a sequence of notes (Hz) spaced `step` seconds apart. */
function arp(v: Voice, freqs: number[], step: number, o: Omit<ToneOpts, 'f' | 'at'>, at = 0): void {
  freqs.forEach((f, i) => tone(v, { ...o, f, at: at + i * step }));
}

// ---------------------------------------------------------------------------------------------
// Recipes
// ---------------------------------------------------------------------------------------------

// Note frequencies used by the melodic effects.
const N = {
  D2: 73.42, Ab2: 103.83, D3: 146.83, A3: 220, C4: 261.63, D4: 293.66, E4: 329.63, F4: 349.23, G4: 392,
  A4: 440, C5: 523.25, D5: 587.33, E5: 659.25, G5: 783.99, A5: 880, B5: 987.77, C6: 1046.5, D6: 1174.66,
  E6: 1318.51, G6: 1567.98, A6: 1760, C7: 2093, E7: 2637.02,
} as const;

const RECIPES: Record<Sfx, (v: Voice) => void> = {
  // ---- UI -------------------------------------------------------------------------------
  click(v) {
    tone(v, { f: 920, f2: 640, dur: 0.055, gain: 0.22 });
    noise(v, { filter: 'highpass', f: 4000, dur: 0.02, gain: 0.06 });
  },
  hover(v) {
    tone(v, { f: 1500, f2: 1650, dur: 0.035, gain: 0.045, attack: 0.008 });
  },
  select(v) {
    tone(v, { wave: 'triangle', f: N.E5, dur: 0.09, gain: 0.2 });
    tone(v, { wave: 'triangle', f: N.B5, dur: 0.14, gain: 0.2, at: 0.055 });
  },
  open(v) {
    tone(v, { f: 380, f2: 820, dur: 0.16, gain: 0.16, attack: 0.02 });
    noise(v, { filter: 'bandpass', f: 900, f2: 3200, q: 1.5, dur: 0.16, gain: 0.07, attack: 0.05 });
  },
  close(v) {
    tone(v, { f: 780, f2: 340, dur: 0.15, gain: 0.16, attack: 0.01 });
    noise(v, { filter: 'bandpass', f: 3000, f2: 800, q: 1.5, dur: 0.14, gain: 0.06, attack: 0.02 });
  },
  error(v) {
    for (const at of [0, 0.13]) {
      tone(v, { wave: 'sawtooth', f: 155, dur: 0.11, gain: 0.2, hold: 0.05, lp: 900, at });
      tone(v, { wave: 'square', f: 163, dur: 0.11, gain: 0.07, hold: 0.05, lp: 700, at });
    }
  },
  notify(v) {
    tone(v, { f: N.A5, dur: 0.3, gain: 0.17 });
    tone(v, { f: N.E6, dur: 0.42, gain: 0.15, at: 0.1 });
    tone(v, { f: N.E6 * 2, dur: 0.2, gain: 0.03, at: 0.1 });
  },

  // ---- Map ------------------------------------------------------------------------------
  move(v) {
    // Soft thruster whoosh: band-passed noise sweeping up, with a low engine hum underneath.
    noise(v, { filter: 'bandpass', f: 260, f2: 1500, q: 1.1, dur: 0.5, gain: 0.4, attack: 0.14, hold: 0.05 });
    noise(v, { filter: 'lowpass', f: 300, dur: 0.4, gain: 0.18, attack: 0.1 });
    tone(v, { f: 85, f2: 150, dur: 0.42, gain: 0.1, attack: 0.1 });
  },
  claim(v) {
    arp(v, [N.C5, N.E5, N.G5, N.C6], 0.085, { wave: 'triangle', dur: 0.5, gain: 0.16 });
    arp(v, [N.C6, N.E6, N.G6, N.C7], 0.085, { dur: 0.35, gain: 0.05 });
  },
  end_turn(v) {
    tone(v, { wave: 'triangle', f: N.G4, dur: 0.28, gain: 0.18 });
    tone(v, { wave: 'triangle', f: N.C4, dur: 0.4, gain: 0.2, at: 0.11 });
    noise(v, { filter: 'bandpass', f: 1800, f2: 500, q: 0.9, dur: 0.3, gain: 0.05, attack: 0.05 });
  },
  new_turn(v) {
    tone(v, { wave: 'triangle', f: N.C5, dur: 0.3, gain: 0.16 });
    tone(v, { wave: 'triangle', f: N.G5, dur: 0.45, gain: 0.16, at: 0.11 });
    tone(v, { f: N.G6, dur: 0.3, gain: 0.04, at: 0.11 });
  },
  build_done(v) {
    // A workshop "thunk" followed by a bright two-note confirmation.
    noise(v, { filter: 'lowpass', f: 700, f2: 150, dur: 0.09, gain: 0.35 });
    tone(v, { f: 140, f2: 70, dur: 0.1, gain: 0.25 });
    tone(v, { wave: 'square', f: N.E5, dur: 0.16, gain: 0.09, lp: 2400, at: 0.07 });
    tone(v, { wave: 'square', f: N.A5, dur: 0.34, gain: 0.09, lp: 2400, at: 0.18 });
    tone(v, { f: N.A5, dur: 0.4, gain: 0.1, at: 0.18 });
  },
  research_done(v) {
    // Sparkly arpeggio with an octave shimmer on top.
    const notes = [N.C6, N.E6, N.G6, N.A6, N.C7, N.E7];
    arp(v, notes, 0.062, { dur: 0.38, gain: 0.11 });
    arp(v, notes.map((f) => f * 2), 0.062, { dur: 0.2, gain: 0.03, trem: [22, 0.6] }, 0.03);
    tone(v, { wave: 'triangle', f: N.C5, dur: 0.8, gain: 0.07, attack: 0.05 });
  },
  enemy_spotted(v) {
    for (const at of [0, 0.3]) {
      tone(v, { wave: 'square', f: 740, dur: 0.14, gain: 0.1, hold: 0.09, lp: 2200, at });
      tone(v, { wave: 'square', f: 554, dur: 0.15, gain: 0.1, hold: 0.09, lp: 2200, at: at + 0.14 });
    }
  },

  // ---- Combat ---------------------------------------------------------------------------
  laser(v) {
    tone(v, { wave: 'sawtooth', f: 1900, f2: 240, dur: 0.17, gain: 0.16, lp: 5000, lp2: 900 });
    tone(v, { f: 2600, f2: 380, dur: 0.13, gain: 0.12 });
  },
  railgun(v) {
    noise(v, { filter: 'highpass', f: 2800, dur: 0.045, gain: 0.5, attack: 0.001 });
    tone(v, { wave: 'square', f: 1100, f2: 180, dur: 0.05, gain: 0.14, lp: 4000 });
    tone(v, { f: 160, f2: 42, dur: 0.26, gain: 0.5, at: 0.01 });
    noise(v, { filter: 'lowpass', f: 500, f2: 100, dur: 0.2, gain: 0.25, at: 0.01 });
  },
  missile(v) {
    // Whoosh ...
    noise(v, { filter: 'bandpass', f: 380, f2: 2400, q: 1.3, dur: 0.4, gain: 0.22, attack: 0.28 });
    tone(v, { wave: 'sawtooth', f: 120, f2: 300, dur: 0.38, gain: 0.05, attack: 0.25, lp: 900 });
    // ... then boom.
    noise(v, { filter: 'lowpass', f: 1100, f2: 80, dur: 0.55, gain: 0.5, at: 0.4 });
    tone(v, { f: 115, f2: 34, dur: 0.45, gain: 0.45, at: 0.4 });
  },
  fighter(v) {
    // A buzzing strafing burst: six quick falling blips.
    for (let i = 0; i < 6; i++) {
      const at = i * 0.046;
      const f = 340 * (1 - i * 0.035);
      tone(v, { wave: 'sawtooth', f, f2: f * 0.7, dur: 0.04, gain: 0.14, lp: 2600, at });
      noise(v, { filter: 'bandpass', f: 3200, q: 2, dur: 0.022, gain: 0.1, at });
    }
  },
  explosion(v) {
    noise(v, { filter: 'highpass', f: 1500, dur: 0.06, gain: 0.3, attack: 0.001 });
    noise(v, { filter: 'lowpass', f: 2000, f2: 60, dur: 1.15, gain: 0.65, attack: 0.008, hold: 0.05 });
    noise(v, { filter: 'bandpass', f: 320, f2: 90, q: 1.2, dur: 0.9, gain: 0.3, at: 0.05 });
    tone(v, { f: 95, f2: 27, dur: 0.85, gain: 0.55, attack: 0.006 });
  },
  shield_hit(v) {
    // Shimmering resonant ping: inharmonic sine partials with fast tremolo.
    tone(v, { f: 1380, dur: 0.5, gain: 0.13, trem: [19, 0.7] });
    tone(v, { f: 2090, dur: 0.4, gain: 0.08, trem: [27, 0.7] });
    tone(v, { f: 2870, f2: 2700, dur: 0.3, gain: 0.05, trem: [33, 0.6] });
    noise(v, { filter: 'bandpass', f: 5200, q: 9, dur: 0.16, gain: 0.12 });
  },
  armour_hit(v) {
    // Metallic clank: short inharmonic partials plus a bright tick.
    const partials: [number, number, number][] = [[412, 0.2, 0.1], [633, 0.16, 0.09], [1017, 0.12, 0.08], [1489, 0.09, 0.06], [2210, 0.06, 0.04]];
    for (const [f, dur, gain] of partials) tone(v, { wave: 'square', f, dur, gain, lp: 6000 });
    noise(v, { filter: 'bandpass', f: 2600, q: 1.5, dur: 0.035, gain: 0.3, attack: 0.001 });
  },
  hull_hit(v) {
    // Dull crunch.
    noise(v, { filter: 'lowpass', f: 600, f2: 110, dur: 0.22, gain: 0.5, attack: 0.002 });
    noise(v, { filter: 'bandpass', f: 900, q: 3, dur: 0.07, gain: 0.18, at: 0.02 });
    tone(v, { f: 125, f2: 48, dur: 0.18, gain: 0.35 });
    tone(v, { wave: 'sawtooth', f: 78, f2: 55, dur: 0.09, gain: 0.12, lp: 500 });
  },
  miss(v) {
    noise(v, { filter: 'bandpass', f: 2800, f2: 650, q: 0.8, dur: 0.24, gain: 0.2, attack: 0.07 });
  },
  intercept(v) {
    tone(v, { f: 950, f2: 280, dur: 0.065, gain: 0.25 });
    noise(v, { filter: 'highpass', f: 2200, dur: 0.035, gain: 0.16, attack: 0.001 });
  },
  battle_start(v) {
    // Tense stinger: a low tritone swell that opens up, with an impact at the front.
    tone(v, { f: 105, f2: 38, dur: 0.5, gain: 0.45 });
    noise(v, { filter: 'lowpass', f: 900, f2: 100, dur: 0.4, gain: 0.25 });
    tone(v, { wave: 'sawtooth', f: N.D2, dur: 1.4, gain: 0.2, attack: 0.04, hold: 0.5, lp: 280, lp2: 1500 });
    tone(v, { wave: 'sawtooth', f: N.Ab2, dur: 1.4, gain: 0.15, attack: 0.04, hold: 0.5, lp: 280, lp2: 1500 });
    tone(v, { wave: 'sawtooth', f: N.D3 * 1.006, dur: 1.4, gain: 0.1, attack: 0.3, hold: 0.4, lp: 300, lp2: 1800 });
    tone(v, { wave: 'triangle', f: N.D5, dur: 0.9, gain: 0.05, attack: 0.5, at: 0.3, trem: [9, 0.5] });
  },

  // ---- Outcomes -------------------------------------------------------------------------
  victory(v) {
    // Fanfare: C–E–G pickup into a held C major chord.
    const brass = { wave: 'sawtooth' as const, lp: 2600, gain: 0.11 };
    const step = 0.15;
    [N.C5, N.E5, N.G5].forEach((f, i) => {
      tone(v, { ...brass, f, dur: 0.2, hold: 0.08, at: i * step });
      tone(v, { wave: 'triangle', f, dur: 0.2, gain: 0.1, at: i * step });
    });
    const at = 3 * step;
    for (const f of [N.C4, N.G4, N.C5, N.E5, N.G5, N.C6]) {
      tone(v, { ...brass, gain: 0.07, f, dur: 1.5, attack: 0.02, hold: 0.45, lp2: 1200, at });
    }
    tone(v, { wave: 'triangle', f: N.C6, dur: 1.5, gain: 0.12, hold: 0.4, at });
    arp(v, [N.G6, N.C7, N.E7], 0.09, { dur: 0.6, gain: 0.04 }, at + 0.15);
  },
  defeat(v) {
    // Sombre descending phrase in D minor over a low drone.
    const step = 0.42;
    [N.A4, N.F4, N.D4].forEach((f, i) => {
      tone(v, { wave: 'triangle', f, dur: 0.7, gain: 0.17, attack: 0.03, hold: 0.2, at: i * step });
      tone(v, { wave: 'sawtooth', f: f / 2, dur: 0.7, gain: 0.06, attack: 0.05, hold: 0.2, lp: 700, at: i * step });
    });
    tone(v, { wave: 'triangle', f: N.A3, dur: 2.0, gain: 0.18, attack: 0.04, hold: 0.5, at: 3 * step });
    tone(v, { wave: 'sawtooth', f: N.D3, dur: 2.0, gain: 0.08, attack: 0.1, hold: 0.5, lp: 600, lp2: 250, at: 3 * step });
    tone(v, { f: N.D2, dur: 3.2, gain: 0.2, attack: 0.3, hold: 1.5 });
  },
};

/** Every effect name (handy for tests and tools). */
export const SFX_NAMES = Object.keys(RECIPES) as Sfx[];

// ---------------------------------------------------------------------------------------------
// Player
// ---------------------------------------------------------------------------------------------

export interface SfxPlayer {
  /** Returns false if the sound was dropped by the rate limiter. */
  play(name: Sfx, volume?: number): boolean;
}

export function createSfxPlayer(ac: BaseAudioContext, dest: AudioNode): SfxPlayer {
  /** Currently sounding voices, oldest first. */
  const voices: Voice[] = [];
  /** Wall-clock time each effect last played (the context clock stalls while suspended). */
  const lastPlayed = new Map<Sfx, number>();

  return {
    play(name, volume = 1) {
      const recipe = RECIPES[name];
      if (!recipe) return false;

      const nowMs = Date.now();
      const last = lastPlayed.get(name);
      if (last !== undefined && nowMs - last < (MIN_GAP_MS[name] ?? DEFAULT_MIN_GAP_MS)) return false;
      lastPlayed.set(name, nowMs);

      while (voices.length >= MAX_VOICES) voices.shift()?.steal();

      const pitch = 1 + (Math.random() * 2 - 1) * 0.03;
      const voice = new Voice(ac, dest, volume, ac.currentTime + 0.005, pitch);
      voices.push(voice);
      voice.onDone = () => {
        const i = voices.indexOf(voice);
        if (i >= 0) voices.splice(i, 1);
      };
      recipe(voice);
      return true;
    },
  };
}
