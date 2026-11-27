/**
 * Procedural ambient soundtrack.
 *
 * Signal flow:   notes ─► layer low-pass (slow LFO) ─► layer gain (crossfade) ─► bus ─► dest
 *                bells ───────────────────────────────►┘                        └► feedback delays ─► dest
 *
 * Each MusicMode is one "layer" described by a ModeConfig: a set of pad chords, and optionally
 * a continuous drone, sparse bell notes and a bass pulse. A lookahead scheduler (setInterval,
 * scheduling against ac.currentTime) keeps picking chords/notes forever. Changing mode fades
 * the old layer out and the new one in over CROSSFADE seconds.
 */
import type { MusicMode } from './types';

const CROSSFADE = 2;
/** How often the scheduler wakes (ms) and how far ahead it schedules (s). */
const TICK_MS = 250;
const LOOKAHEAD = 1.5;

interface ModeConfig {
  /** Overall layer level. */
  level: number;
  /** Pad chords as MIDI notes. */
  chords: number[][];
  /** 'cycle' plays the chords in order; 'wander' picks a random different one each time. */
  order: 'cycle' | 'wander';
  /** Chord length range in seconds. */
  chordDur: [number, number];
  wave: OscillatorType;
  /** Detune (cents) between the two oscillators of each pad note. */
  detune: number;
  padGain: number;
  /** Layer low-pass: base cutoff, LFO depth (Hz), LFO rate (Hz). */
  filter: { base: number; depth: number; rate: number };
  /** Continuous low notes whose levels drift slowly against each other. */
  drone?: { notes: number[]; gain: number };
  /** Sparse soft bell notes: scale (MIDI), gap range between notes (s). */
  bells?: { scale: number[]; gap: [number, number]; gain: number; decay: number };
  /** Slow pulsing bass. `accents` are per-step gain multipliers. */
  pulse?: { interval: number; note: number; gain: number; accents: number[] };
}

const MODES: Record<MusicMode, ModeConfig> = {
  // Slow, spacious pad chords in D major.
  menu: {
    level: 0.9,
    chords: [
      [38, 57, 64, 66, 73], // Dadd9
      [35, 54, 62, 66, 69], // Bm7
      [31, 55, 62, 66, 71], // Gmaj7
      [33, 57, 59, 64, 69], // Asus2
    ],
    order: 'cycle',
    chordDur: [10, 12],
    wave: 'sawtooth',
    detune: 9,
    padGain: 0.05,
    filter: { base: 750, depth: 350, rate: 0.045 },
    bells: { scale: [74, 76, 78, 81, 83, 86], gap: [6, 13], gain: 0.035, decay: 4 },
  },
  // Calm evolving drone + pads in C lydian with sparse bells.
  map: {
    level: 0.62,
    chords: [
      [48, 55, 59, 64, 66], // Cmaj7#11
      [50, 57, 60, 66],     // D7/C colour
      [52, 55, 59, 62, 67], // Em7
      [45, 52, 55, 59, 64], // Am9
      [43, 50, 59, 62, 66], // Gmaj7
    ],
    order: 'wander',
    chordDur: [11, 16],
    wave: 'triangle',
    detune: 7,
    padGain: 0.075,
    filter: { base: 1100, depth: 600, rate: 0.06 },
    drone: { notes: [36, 43, 48], gain: 0.055 },
    bells: { scale: [72, 74, 76, 78, 79, 81, 83, 84, 86, 88], gap: [1.6, 6], gain: 0.07, decay: 3 },
  },
  // Darker: D-minor tension pad over a slow pulsing bass.
  battle: {
    level: 1,
    chords: [
      [50, 53, 57, 64],     // Dm add9
      [50, 53, 58, 62],     // Bb/D
      [50, 52, 55, 58],     // E dim / D
      [50, 51, 57, 62],     // D phrygian cluster
    ],
    order: 'cycle',
    chordDur: [7.2, 7.2],
    wave: 'sawtooth',
    detune: 14,
    padGain: 0.04,
    filter: { base: 520, depth: 280, rate: 0.11 },
    bells: { scale: [74, 75, 77, 81, 82], gap: [4, 9], gain: 0.025, decay: 3.5 },
    pulse: { interval: 0.6, note: 38, gain: 0.22, accents: [1, 0.45, 0.7, 0.45] },
  },
};

const midiToHz = (m: number): number => 440 * Math.pow(2, (m - 69) / 12);
const rand = (lo: number, hi: number): number => lo + Math.random() * (hi - lo);

// ---------------------------------------------------------------------------------------------
// Layer: everything that sounds for one mode
// ---------------------------------------------------------------------------------------------

class Layer {
  private readonly out: GainNode;
  private readonly filter: BiquadFilterNode;
  /** All started-and-not-yet-ended sources, so a fade-out can stop them. */
  private readonly live = new Set<AudioScheduledSourceNode>();
  /** Extra nodes (LFO gains, drone gains) to disconnect on teardown. */
  private readonly fixtures: AudioNode[] = [];
  private nextChord: number;
  private nextBell: number;
  private nextPulse: number;
  private chordIdx = -1;
  private bellIdx: number;
  private pulseStep = 0;
  private firstChord = true;
  dead = false;

  constructor(
    private readonly ac: BaseAudioContext,
    private readonly cfg: ModeConfig,
    bus: AudioNode,
  ) {
    const now = ac.currentTime;

    this.out = ac.createGain();
    this.out.gain.setValueAtTime(0, now);
    this.out.gain.linearRampToValueAtTime(cfg.level, now + CROSSFADE);
    this.out.connect(bus);

    this.filter = ac.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.Q.value = 0.9;
    this.filter.frequency.value = cfg.filter.base;
    this.filter.connect(this.out);
    this.lfo(cfg.filter.rate, cfg.filter.depth, this.filter.frequency, now);

    if (cfg.drone) this.startDrone(cfg.drone, now);

    this.nextChord = now + 0.05;
    this.nextBell = now + rand(2, 5);
    this.nextPulse = now + 0.3;
    this.bellIdx = Math.floor((cfg.bells?.scale.length ?? 0) / 2);
  }

  /** Schedule everything that starts before `until`. */
  schedule(until: number): void {
    if (this.dead) return;
    const now = this.ac.currentTime;
    const { cfg } = this;

    // If the scheduler stalled (throttled tab), don't try to play the past.
    while (this.nextChord < until) {
      const t = Math.max(this.nextChord, now);
      const dur = rand(cfg.chordDur[0], cfg.chordDur[1]);
      this.scheduleChord(t, dur);
      this.nextChord = t + dur;
    }
    if (cfg.bells) {
      while (this.nextBell < until) {
        const t = Math.max(this.nextBell, now);
        this.scheduleBellFigure(t, cfg.bells);
        this.nextBell = t + rand(cfg.bells.gap[0], cfg.bells.gap[1]);
      }
    }
    if (cfg.pulse) {
      while (this.nextPulse < until) {
        const t = Math.max(this.nextPulse, now);
        this.schedulePulse(t, cfg.pulse);
        this.nextPulse = t + cfg.pulse.interval;
      }
    }
  }

  /** Fade to silence over CROSSFADE seconds, then stop and disconnect everything. */
  fadeOut(): void {
    if (this.dead) return;
    this.dead = true;
    const now = this.ac.currentTime;
    const g = this.out.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(0, now + CROSSFADE);
    for (const src of this.live) {
      try { src.stop(now + CROSSFADE + 0.1); } catch { /* already stopped */ }
    }
    setTimeout(() => this.teardown(), (CROSSFADE + 0.5) * 1000);
  }

  private teardown(): void {
    for (const src of this.live) {
      src.onended = null;
      try { src.stop(); } catch { /* already stopped */ }
      src.disconnect();
    }
    this.live.clear();
    for (const n of this.fixtures) n.disconnect();
    this.filter.disconnect();
    this.out.disconnect();
  }

  // ---- building blocks ------------------------------------------------------------------

  /** Start a source, remember it, and disconnect `chain` when it ends. */
  private run(src: AudioScheduledSourceNode, chain: AudioNode[], start: number, stop?: number): void {
    this.live.add(src);
    src.onended = () => {
      src.onended = null;
      this.live.delete(src);
      for (const n of chain) n.disconnect();
    };
    src.start(start);
    if (stop !== undefined) src.stop(stop);
  }

  /** A sine LFO of `depth` units added to `target`. Runs until the layer is torn down. */
  private lfo(rate: number, depth: number, target: AudioParam, now: number): void {
    const osc = this.ac.createOscillator();
    osc.frequency.value = rate;
    const amt = this.ac.createGain();
    amt.gain.value = depth;
    osc.connect(amt).connect(target);
    this.run(osc, [osc, amt], now);
  }

  private startDrone(drone: NonNullable<ModeConfig['drone']>, now: number): void {
    drone.notes.forEach((note, i) => {
      const osc = this.ac.createOscillator();
      osc.type = i === 0 ? 'sine' : 'triangle';
      osc.frequency.value = midiToHz(note);
      osc.detune.value = rand(-4, 4);
      const g = this.ac.createGain();
      g.gain.value = drone.gain * (i === 0 ? 1 : 0.55);
      // Each drone voice breathes at its own slow rate so the blend keeps shifting.
      this.lfo(0.03 + i * 0.023, g.gain.value * 0.7, g.gain, now);
      osc.connect(g).connect(this.filter);
      this.fixtures.push(g);
      this.run(osc, [osc], now);
    });
  }

  private pickChord(): number[] {
    const { chords, order } = this.cfg;
    if (order === 'cycle' || this.chordIdx < 0) {
      this.chordIdx = (this.chordIdx + 1) % chords.length;
    } else {
      // Random step to any *other* chord.
      this.chordIdx = (this.chordIdx + 1 + Math.floor(Math.random() * (chords.length - 1))) % chords.length;
    }
    const chord = [...chords[this.chordIdx]];
    if (order === 'wander' && Math.random() < 0.4) {
      // Re-voice now and then: lift one upper note an octave.
      const i = 1 + Math.floor(Math.random() * (chord.length - 1));
      chord[i] += 12;
    }
    return chord;
  }

  /** One pad chord: two detuned oscillators per note under a slow swell envelope. */
  private scheduleChord(t: number, dur: number): void {
    const { ac, cfg } = this;
    const attack = this.firstChord ? 1.2 : dur * 0.4;
    const release = dur * 0.5; // overlaps the next chord's attack
    this.firstChord = false;
    const end = t + dur + release;

    const env = ac.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(cfg.padGain, t + attack);
    env.gain.setValueAtTime(cfg.padGain, t + dur);
    env.gain.linearRampToValueAtTime(0, end);
    env.connect(this.filter);

    const oscs: OscillatorNode[] = [];
    for (const note of this.pickChord()) {
      for (const side of [-1, 1]) {
        const osc = ac.createOscillator();
        osc.type = cfg.wave;
        osc.frequency.value = midiToHz(note);
        osc.detune.value = side * cfg.detune + rand(-2, 2);
        osc.connect(env);
        oscs.push(osc);
      }
    }
    // The last oscillator to end also releases the shared envelope node.
    oscs.forEach((osc, i) => this.run(osc, i === oscs.length - 1 ? [osc, env] : [osc], t, end + 0.05));
  }

  /** A bell note, sometimes answered by a second one a step away. */
  private scheduleBellFigure(t: number, bells: NonNullable<ModeConfig['bells']>): void {
    const step = (): number => {
      // Random walk over the scale keeps the melody singable.
      const move = Math.floor(rand(-2, 3));
      this.bellIdx = Math.min(bells.scale.length - 1, Math.max(0, this.bellIdx + (move === 0 ? 1 : move)));
      return bells.scale[this.bellIdx];
    };
    this.scheduleBell(t, step(), bells.gain, bells.decay);
    if (Math.random() < 0.35) this.scheduleBell(t + rand(0.35, 0.7), step(), bells.gain * 0.7, bells.decay);
  }

  private scheduleBell(t: number, note: number, gain: number, decay: number): void {
    const { ac } = this;
    const f = midiToHz(note);
    const env = ac.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(gain * rand(0.6, 1), t + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0001, t + decay);
    env.connect(this.out); // bells bypass the pad filter to stay clear

    const body = ac.createOscillator();
    body.frequency.value = f;
    body.connect(env);

    // A quiet inharmonic partial gives the "struck" bell colour.
    const partial = ac.createOscillator();
    partial.frequency.value = f * 2.76;
    const pg = ac.createGain();
    pg.gain.setValueAtTime(0.18, t);
    pg.gain.exponentialRampToValueAtTime(0.001, t + decay * 0.3);
    partial.connect(pg).connect(env);

    this.run(partial, [partial, pg], t, t + decay * 0.3 + 0.05);
    this.run(body, [body, env], t, t + decay + 0.05);
  }

  private schedulePulse(t: number, pulse: NonNullable<ModeConfig['pulse']>): void {
    const { ac } = this;
    const step = this.pulseStep++;
    const accent = pulse.accents[step % pulse.accents.length];
    // Drop a whole tone for the last quarter of every 16 steps for a little harmonic motion.
    const note = step % 16 >= 12 ? pulse.note - 2 : pulse.note;
    const f = midiToHz(note);
    const len = pulse.interval * 0.9;

    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(240 + 500 * accent, t);
    lp.frequency.exponentialRampToValueAtTime(110, t + len);

    const env = ac.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(pulse.gain * accent, t + 0.015);
    env.gain.exponentialRampToValueAtTime(0.0001, t + len);
    lp.connect(env).connect(this.out); // straight to the layer: keep the bass tight

    const saw = ac.createOscillator();
    saw.type = 'sawtooth';
    saw.frequency.value = f;
    saw.connect(lp);
    const sub = ac.createOscillator();
    sub.frequency.value = f;
    sub.connect(env);

    this.run(saw, [saw, lp], t, t + len + 0.03);
    this.run(sub, [sub, env], t, t + len + 0.03);
  }
}

// ---------------------------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------------------------

export interface MusicEngine {
  /** Crossfade to a mode; null fades to silence. */
  setMode(mode: MusicMode | null): void;
  getMode(): MusicMode | null;
  /** Run the scheduler once. Called automatically; exposed so offline renders can schedule ahead. */
  tick(lookahead?: number): void;
}

/** Simple "reverb": two parallel damped feedback delays. Returns the bus input node. */
function createBus(ac: BaseAudioContext, dest: AudioNode): AudioNode {
  const input = ac.createGain();
  input.connect(dest);
  const wet = ac.createGain();
  wet.gain.value = 0.4;
  wet.connect(dest);
  for (const [time, feedback] of [[0.37, 0.5], [0.53, 0.42]]) {
    const delay = ac.createDelay(1);
    delay.delayTime.value = time;
    const damp = ac.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.value = 2400;
    const fb = ac.createGain();
    fb.gain.value = feedback;
    input.connect(delay).connect(damp).connect(wet);
    damp.connect(fb).connect(delay);
  }
  return input;
}

export function createMusic(ac: BaseAudioContext, dest: AudioNode): MusicEngine {
  const bus = createBus(ac, dest);
  let mode: MusicMode | null = null;
  let layer: Layer | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const tick = (lookahead = LOOKAHEAD): void => {
    layer?.schedule(ac.currentTime + lookahead);
  };

  return {
    setMode(next) {
      if (next === mode) return;
      mode = next;
      layer?.fadeOut();
      layer = next ? new Layer(ac, MODES[next], bus) : null;
      if (layer) {
        tick();
        timer ??= setInterval(tick, TICK_MS);
      } else if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    },
    getMode: () => mode,
    tick,
  };
}
