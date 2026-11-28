/** Animation clock (speed / skip aware) and the pooled particle & effects system of the battle map. */
import { clamp, makeCanvas, rgba, TAU } from './util';

// ───────────────────────────── clock ─────────────────────────────

/**
 * Virtual time for battle animations. `wait` and `tween` resolve in virtual milliseconds, so the
 * speed toggle, "click to hurry" and skip mode all work without the animation code knowing.
 */
export class Clock {
  now = 0;
  speed = 1;
  /** skip mode: every wait resolves at once, tweens jump to their end */
  skip = false;
  /** temporary hurry-up (click / Space during an animation) */
  boost = false;
  dead = false;
  private waits: { at: number; res: () => void }[] = [];
  private tweens: { t0: number; dur: number; fn: (t: number) => void; res: () => void }[] = [];

  /** Advance by real milliseconds; returns the virtual milliseconds that passed. */
  tick(realMs: number): number {
    const dt = Math.min(realMs, 100) * this.speed * (this.boost ? 4 : 1);
    this.now += dt;
    if (this.skip) this.flush();
    if (this.tweens.length) {
      const still: typeof this.tweens = [];
      for (const tw of this.tweens.slice()) {
        const t = clamp((this.now - tw.t0) / tw.dur, 0, 1);
        try { tw.fn(t); } catch (err) { console.error(err); }
        if (t >= 1) tw.res(); else still.push(tw);
      }
      // tweens started from inside a tween callback were pushed onto this.tweens meanwhile
      const fresh = this.tweens.filter((x) => !still.includes(x) && (this.now - x.t0) < x.dur && x.t0 === this.now);
      this.tweens = still.concat(fresh);
    }
    if (this.waits.length) {
      const due = this.waits.filter((w) => w.at <= this.now);
      if (due.length) {
        this.waits = this.waits.filter((w) => w.at > this.now);
        for (const w of due) w.res();
      }
    }
    return dt;
  }

  /** Finish everything that is pending right now. */
  flush(): void {
    const tw = this.tweens;
    const ws = this.waits;
    this.tweens = [];
    this.waits = [];
    for (const t of tw) { try { t.fn(1); } catch (err) { console.error(err); } t.res(); }
    for (const w of ws) w.res();
  }

  wait(ms: number): Promise<void> {
    if (this.dead) return new Promise(() => { /* never */ });
    if (this.skip || ms <= 0) return Promise.resolve();
    return new Promise((res) => this.waits.push({ at: this.now + ms, res }));
  }

  /** Call fn(0…1) every frame for `ms`, then resolve. */
  tween(ms: number, fn: (t: number) => void): Promise<void> {
    if (this.dead) return new Promise(() => { /* never */ });
    if (this.skip || ms <= 0) { fn(1); return Promise.resolve(); }
    fn(0);
    return new Promise((res) => this.tweens.push({ t0: this.now, dur: ms, fn, res }));
  }

  kill(): void {
    this.dead = true;
    this.waits = [];
    this.tweens = [];
  }
}

// ───────────────────────────── particles & effects ─────────────────────────────

export type ParticleKind = 'glow' | 'spark' | 'smoke' | 'debris';
interface Particle {
  live: boolean; kind: ParticleKind;
  x: number; y: number; vx: number; vy: number;
  age: number; life: number; size: number; grow: number; drag: number;
  color: string; rot: number; spin: number;
}
interface Beam { x1: number; y1: number; x2: number; y2: number; color: string; width: number; t0: number; dur: number }
interface Ring { x: number; y: number; r0: number; r1: number; color: string; width: number; t0: number; dur: number }
interface Flash { x: number; y: number; r: number; color: string; t0: number; dur: number }
interface FloatText { x: number; y: number; text: string; color: string; px: number; t0: number; dur: number; rise: number; bold: boolean }
export interface Drawable { done: boolean; draw(g: CanvasRenderingContext2D, now: number): void }

const MAX_PARTICLES = 900;
const glowSprites = new Map<string, HTMLCanvasElement>();
function glowSprite(color: string): HTMLCanvasElement {
  let c = glowSprites.get(color);
  if (c) return c;
  c = makeCanvas(32, 32);
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, rgba(color, 0.9));
  grad.addColorStop(1, rgba(color, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, 32, 32);
  glowSprites.set(color, c);
  return c;
}

export class Fx {
  private pool: Particle[] = [];
  private liveCount = 0;
  private beams: Beam[] = [];
  private rings: Ring[] = [];
  private flashes: Flash[] = [];
  private texts: FloatText[] = [];
  drawables: Drawable[] = [];
  /** current screen shake in pixels */
  shakeAmp = 0;
  now = 0;
  /** when true nothing new is spawned (skip mode) */
  muted = false;

  constructor() {
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.pool.push({ live: false, kind: 'glow', x: 0, y: 0, vx: 0, vy: 0, age: 0, life: 1, size: 1, grow: 0, drag: 0, color: '#fff', rot: 0, spin: 0 });
    }
  }

  get particleCount(): number { return this.liveCount; }
  get busy(): boolean { return this.liveCount > 0 || this.beams.length > 0 || this.rings.length > 0 || this.texts.length > 0 || this.drawables.length > 0; }

  spawn(kind: ParticleKind, x: number, y: number, vx: number, vy: number, life: number, size: number, color: string, grow = 0, drag = 1.5): void {
    if (this.muted) return;
    let p: Particle | null = null;
    for (let i = 0; i < MAX_PARTICLES; i++) { if (!this.pool[i].live) { p = this.pool[i]; break; } }
    if (!p) return; // capped
    p.live = true; p.kind = kind; p.x = x; p.y = y; p.vx = vx; p.vy = vy; p.age = 0; p.life = life; p.size = size;
    p.grow = grow; p.drag = drag; p.color = color; p.rot = Math.random() * TAU; p.spin = (Math.random() - 0.5) * 8;
    this.liveCount++;
  }

  /** A cone of sparks. `angle` = main direction, `spread` = half-angle. Speeds in world units per second. */
  sparks(x: number, y: number, angle: number, spread: number, count: number, color: string, speed = 160, life = 380): void {
    for (let i = 0; i < count; i++) {
      const a = angle + (Math.random() * 2 - 1) * spread;
      const s = speed * (0.35 + Math.random() * 0.9);
      this.spawn('spark', x, y, Math.cos(a) * s, Math.sin(a) * s, life * (0.5 + Math.random() * 0.8), 1.2 + Math.random() * 1.4, color, 0, 2.4);
    }
  }
  smoke(x: number, y: number, count: number, size = 6, spreadV = 14, life = 900, color = '#8a8f99'): void {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * TAU;
      const s = Math.random() * spreadV;
      this.spawn('smoke', x + (Math.random() - 0.5) * size, y + (Math.random() - 0.5) * size, Math.cos(a) * s, Math.sin(a) * s,
        life * (0.6 + Math.random() * 0.7), size * (0.6 + Math.random() * 0.7), color, size * 1.6, 1.2);
    }
  }
  fire(x: number, y: number, count: number, speed = 70, size = 7): void {
    const cols = ['#fff3c4', '#ffc857', '#ff8a3d', '#ff5a36'];
    for (let i = 0; i < count; i++) {
      const a = Math.random() * TAU;
      const s = speed * Math.random();
      this.spawn('glow', x, y, Math.cos(a) * s, Math.sin(a) * s, 260 + Math.random() * 420, size * (0.5 + Math.random()), cols[Math.floor(Math.random() * cols.length)], -size * 0.6, 2);
    }
  }
  debris(x: number, y: number, count: number, speed = 110, color = '#aab4c4'): void {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * TAU;
      const s = speed * (0.3 + Math.random());
      this.spawn('debris', x, y, Math.cos(a) * s, Math.sin(a) * s, 700 + Math.random() * 900, 1.5 + Math.random() * 3, color, 0, 0.9);
    }
  }
  /** A complete explosion: flash, ring, fire, sparks, smoke. `scale` 1 ≈ one hex across. */
  explosion(x: number, y: number, scale: number, color = '#ffb36b'): void {
    if (this.muted) return;
    this.flash(x, y, 46 * scale, '#fff1c9', 260);
    this.ring(x, y, 6 * scale, 58 * scale, color, 3 * scale, 420);
    this.fire(x, y, Math.round(14 * scale + 4), 90 * scale, 8 * scale);
    this.sparks(x, y, 0, Math.PI, Math.round(12 * scale + 4), '#ffd9a0', 190 * scale, 520);
    this.smoke(x, y, Math.round(5 * scale + 1), 8 * scale, 24 * scale, 1100);
  }

  beam(x1: number, y1: number, x2: number, y2: number, color: string, width: number, dur: number): void {
    if (this.muted) return;
    this.beams.push({ x1, y1, x2, y2, color, width, t0: this.now, dur });
  }
  ring(x: number, y: number, r0: number, r1: number, color: string, width: number, dur: number): void {
    if (this.muted) return;
    this.rings.push({ x, y, r0, r1, color, width, t0: this.now, dur });
  }
  flash(x: number, y: number, r: number, color: string, dur: number): void {
    if (this.muted) return;
    this.flashes.push({ x, y, r, color, t0: this.now, dur });
  }
  /** Floating text; `px` is the font size in SCREEN pixels. */
  text(x: number, y: number, text: string, color: string, px = 15, dur = 1100, bold = true, rise = 34): void {
    if (this.muted) return;
    // nudge apart from texts that were just spawned at the same spot
    let yy = y;
    for (const t of this.texts) if (this.now - t.t0 < 260 && Math.abs(t.x - x) < 40 && Math.abs(t.y - yy) < 13) yy -= 15;
    this.texts.push({ x, y: yy, text, color, px, t0: this.now, dur, rise, bold });
  }
  shake(px: number): void {
    if (this.muted) return;
    this.shakeAmp = Math.min(18, Math.max(this.shakeAmp, px));
  }
  add(d: Drawable): Drawable {
    this.drawables.push(d);
    return d;
  }

  update(dtMs: number, now: number): void {
    this.now = now;
    const dt = dtMs / 1000;
    this.shakeAmp *= Math.pow(0.0025, dt);
    if (this.shakeAmp < 0.2) this.shakeAmp = 0;
    if (this.liveCount > 0) {
      for (let i = 0; i < MAX_PARTICLES; i++) {
        const p = this.pool[i];
        if (!p.live) continue;
        p.age += dtMs;
        if (p.age >= p.life) { p.live = false; this.liveCount--; continue; }
        const k = Math.max(0, 1 - p.drag * dt);
        p.vx *= k; p.vy *= k;
        p.x += p.vx * dt; p.y += p.vy * dt;
        p.size = Math.max(0.2, p.size + p.grow * dt);
        p.rot += p.spin * dt;
      }
    }
    if (this.beams.length) this.beams = this.beams.filter((b) => now - b.t0 < b.dur);
    if (this.rings.length) this.rings = this.rings.filter((b) => now - b.t0 < b.dur);
    if (this.flashes.length) this.flashes = this.flashes.filter((b) => now - b.t0 < b.dur);
    if (this.texts.length) this.texts = this.texts.filter((b) => now - b.t0 < b.dur);
    if (this.drawables.length) this.drawables = this.drawables.filter((d) => !d.done);
  }

  /** World-space effects. */
  draw(g: CanvasRenderingContext2D): void {
    const now = this.now;
    // smoke and debris first (normal blending)
    if (this.liveCount > 0) {
      for (let i = 0; i < MAX_PARTICLES; i++) {
        const p = this.pool[i];
        if (!p.live) continue;
        const t = p.age / p.life;
        if (p.kind === 'smoke') {
          g.globalAlpha = 0.34 * (1 - t) * Math.min(1, t * 6);
          g.fillStyle = p.color;
          g.beginPath(); g.arc(p.x, p.y, p.size, 0, TAU); g.fill();
        } else if (p.kind === 'debris') {
          g.globalAlpha = Math.min(1, (1 - t) * 2.5);
          g.fillStyle = p.color;
          g.save();
          g.translate(p.x, p.y);
          g.rotate(p.rot);
          g.fillRect(-p.size, -p.size * 0.5, p.size * 2, p.size);
          g.restore();
        }
      }
      g.globalAlpha = 1;
    }
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (const f of this.flashes) {
      const t = (now - f.t0) / f.dur;
      const r = f.r * (0.6 + 0.4 * t);
      const grad = g.createRadialGradient(f.x, f.y, 0, f.x, f.y, r);
      grad.addColorStop(0, rgba(f.color, 0.95 * (1 - t)));
      grad.addColorStop(0.4, rgba(f.color, 0.45 * (1 - t)));
      grad.addColorStop(1, rgba(f.color, 0));
      g.fillStyle = grad;
      g.fillRect(f.x - r, f.y - r, r * 2, r * 2);
    }
    for (const b of this.beams) {
      const t = (now - b.t0) / b.dur;
      const flicker = 0.7 + 0.3 * Math.sin(now * 0.09 + b.x1);
      const a = (t < 0.15 ? t / 0.15 : 1 - (t - 0.15) / 0.85) * flicker;
      g.lineCap = 'round';
      g.strokeStyle = rgba(b.color, 0.28 * a);
      g.lineWidth = b.width * 3.4;
      g.beginPath(); g.moveTo(b.x1, b.y1); g.lineTo(b.x2, b.y2); g.stroke();
      g.strokeStyle = rgba(b.color, 0.85 * a);
      g.lineWidth = b.width * 1.3;
      g.beginPath(); g.moveTo(b.x1, b.y1); g.lineTo(b.x2, b.y2); g.stroke();
      g.strokeStyle = `rgba(255,255,255,${0.95 * a})`;
      g.lineWidth = b.width * 0.45;
      g.beginPath(); g.moveTo(b.x1, b.y1); g.lineTo(b.x2, b.y2); g.stroke();
    }
    for (const r of this.rings) {
      const t = (now - r.t0) / r.dur;
      const e = 1 - (1 - t) * (1 - t);
      g.strokeStyle = rgba(r.color, 0.9 * (1 - t));
      g.lineWidth = Math.max(0.5, r.width * (1 - t * 0.7));
      g.beginPath(); g.arc(r.x, r.y, r.r0 + (r.r1 - r.r0) * e, 0, TAU); g.stroke();
    }
    if (this.liveCount > 0) {
      for (let i = 0; i < MAX_PARTICLES; i++) {
        const p = this.pool[i];
        if (!p.live) continue;
        const t = p.age / p.life;
        if (p.kind === 'glow') {
          g.globalAlpha = 1 - t;
          const s = p.size * 2;
          g.drawImage(glowSprite(p.color), p.x - s, p.y - s, s * 2, s * 2);
        } else if (p.kind === 'spark') {
          g.globalAlpha = 1 - t * t;
          g.strokeStyle = p.color;
          g.lineWidth = p.size;
          g.beginPath();
          g.moveTo(p.x, p.y);
          g.lineTo(p.x - p.vx * 0.035, p.y - p.vy * 0.035);
          g.stroke();
        }
      }
      g.globalAlpha = 1;
    }
    g.restore();
    for (const d of this.drawables) if (!d.done) d.draw(g, now);
  }

  /** Floating texts; `scale` = screen pixels per world unit (font sizes stay constant on screen). */
  drawTexts(g: CanvasRenderingContext2D, scale: number): void {
    if (!this.texts.length) return;
    g.save();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    for (const t of this.texts) {
      const k = (this.now - t.t0) / t.dur;
      const pop = k < 0.12 ? 0.6 + (k / 0.12) * 0.55 : k < 0.2 ? 1.15 - ((k - 0.12) / 0.08) * 0.15 : 1;
      const px = (t.px * pop) / scale;
      const y = t.y - (t.rise / scale) * (1 - (1 - k) * (1 - k));
      g.globalAlpha = k > 0.65 ? 1 - (k - 0.65) / 0.35 : 1;
      g.font = `${t.bold ? '700' : '500'} ${px}px Orbitron, 'Segoe UI', sans-serif`;
      g.lineWidth = 3.5 / scale;
      g.strokeStyle = 'rgba(2,6,14,0.9)';
      g.strokeText(t.text, t.x, y);
      g.fillStyle = t.color;
      g.fillText(t.text, t.x, y);
    }
    g.restore();
  }
}
