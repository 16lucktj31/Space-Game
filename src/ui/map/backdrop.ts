/** Parallax starfield + faint nebula clouds behind the galaxy map. Deterministic from a seed. */
import { makeCanvas, mulberry, TAU } from './util';

interface Layer { pattern: CanvasPattern; tile: number; parallax: number; drift: number }
interface Twinkler { x: number; y: number; size: number; speed: number; phase: number; color: string }

export interface Backdrop {
  seed: number;
  dpr: number;
  draw(ctx: CanvasRenderingContext2D, W: number, H: number, camX: number, camY: number, zoom: number, timeMs: number): void;
}

const STAR_TINTS = ['#ffffff', '#ffffff', '#cfe4ff', '#a9cdff', '#ffe9c4', '#ffd0a8', '#d9c8ff'];
const CLOUD_TINTS: [number, number, number][] = [
  [70, 60, 190], [40, 110, 200], [130, 50, 170], [20, 130, 150], [170, 50, 110], [50, 70, 160],
];

export function createBackdrop(ctx: CanvasRenderingContext2D, seed: number, dpr: number): Backdrop {
  const rnd = mulberry(seed ^ 0x5bd1e995);
  const scaleDown = new DOMMatrix().scale(1 / dpr, 1 / dpr);

  function starLayer(tile: number, count: number, minR: number, maxR: number, maxAlpha: number, parallax: number, drift: number): Layer {
    const c = makeCanvas(tile * dpr, tile * dpr);
    const g = c.getContext('2d')!;
    g.scale(dpr, dpr);
    for (let i = 0; i < count; i++) {
      const x = rnd() * tile;
      const y = rnd() * tile;
      const r = minR + Math.pow(rnd(), 2.2) * (maxR - minR);
      const a = maxAlpha * (0.35 + 0.65 * rnd());
      g.globalAlpha = a;
      g.fillStyle = STAR_TINTS[Math.floor(rnd() * STAR_TINTS.length)];
      // draw wrapped so the tile repeats seamlessly
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          const px = x + ox * tile;
          const py = y + oy * tile;
          if (px < -4 || py < -4 || px > tile + 4 || py > tile + 4) continue;
          g.beginPath();
          g.arc(px, py, r, 0, TAU);
          g.fill();
          if (r > 1.25) {
            g.globalAlpha = a * 0.16;
            g.beginPath();
            g.arc(px, py, r * 3.2, 0, TAU);
            g.fill();
            g.globalAlpha = a;
          }
        }
      }
    }
    const pattern = ctx.createPattern(c, 'repeat')!;
    pattern.setTransform(scaleDown);
    return { pattern, tile, parallax, drift };
  }

  function cloudLayer(): Layer {
    const tile = 1280;
    const res = 0.25; // soft clouds: quarter resolution is plenty
    const c = makeCanvas(tile * res, tile * res);
    const g = c.getContext('2d')!;
    g.scale(res, res);
    g.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 26; i++) {
      const x = rnd() * tile;
      const y = rnd() * tile;
      const r = 150 + rnd() * 330;
      const [cr, cg, cb] = CLOUD_TINTS[Math.floor(rnd() * CLOUD_TINTS.length)];
      const a = 0.08 + rnd() * 0.12;
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          const px = x + ox * tile;
          const py = y + oy * tile;
          if (px < -r || py < -r || px > tile + r || py > tile + r) continue;
          const grad = g.createRadialGradient(px, py, 0, px, py, r);
          grad.addColorStop(0, `rgba(${cr},${cg},${cb},${a})`);
          grad.addColorStop(0.5, `rgba(${cr},${cg},${cb},${a * 0.45})`);
          grad.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
          g.fillStyle = grad;
          g.fillRect(px - r, py - r, r * 2, r * 2);
        }
      }
    }
    const pattern = ctx.createPattern(c, 'repeat')!;
    pattern.setTransform(new DOMMatrix().scale(1 / res, 1 / res));
    return { pattern, tile, parallax: 0.06, drift: 0.9 };
  }

  const clouds = cloudLayer();
  const layers: Layer[] = [
    starLayer(640, 520, 0.35, 0.95, 0.6, 0.035, 0.5),
    starLayer(800, 210, 0.5, 1.35, 0.85, 0.08, 1.1),
    starLayer(1024, 64, 0.8, 1.9, 1, 0.15, 2),
  ];
  const TW = 1500;
  const twinklers: Twinkler[] = [];
  for (let i = 0; i < 46; i++) {
    twinklers.push({
      x: rnd() * TW, y: rnd() * TW, size: 1 + rnd() * 1.6, speed: 0.6 + rnd() * 1.8, phase: rnd() * TAU,
      color: STAR_TINTS[Math.floor(rnd() * STAR_TINTS.length)],
    });
  }

  /**
   * Pattern fills are slow on software canvases, so the static layers are composed into two
   * oversized offscreen canvases and simply blitted with an offset; they are only re-rendered
   * when the view has scrolled past their margin (rare: the layers move at a few % of camera speed).
   */
  const MARGIN = 220;
  interface Cache { canvas: HTMLCanvasElement; g: CanvasRenderingContext2D; baseX: number; baseY: number; W: number; H: number; valid: boolean }
  const newCache = (alpha: boolean): Cache => {
    const canvas = makeCanvas(1, 1);
    return { canvas, g: canvas.getContext('2d', { alpha })!, baseX: 0, baseY: 0, W: 0, H: 0, valid: false };
  };
  const farCache = newCache(false);
  const nearCache = newCache(true);
  const FAR_PARALLAX = 0.06;
  const NEAR_PARALLAX = 0.15;

  function fillLayer(g: CanvasRenderingContext2D, layer: Layer, w: number, h: number, ox: number, oy: number): void {
    const tx = -(((ox % layer.tile) + layer.tile) % layer.tile);
    const ty = -(((oy % layer.tile) + layer.tile) % layer.tile);
    g.save();
    g.translate(tx, ty);
    g.fillStyle = layer.pattern;
    g.fillRect(-tx, -ty, w, h);
    g.restore();
  }

  function blit(c: CanvasRenderingContext2D, cache: Cache, W: number, H: number, ox: number, oy: number, render: (g: CanvasRenderingContext2D, w: number, h: number, x: number, y: number) => void): void {
    if (!cache.valid || cache.W !== W || cache.H !== H || Math.abs(ox - cache.baseX) > MARGIN - 2 || Math.abs(oy - cache.baseY) > MARGIN - 2) {
      const w = W + MARGIN * 2;
      const h = H + MARGIN * 2;
      if (cache.canvas.width !== Math.ceil(w * dpr) || cache.canvas.height !== Math.ceil(h * dpr)) {
        cache.canvas.width = Math.ceil(w * dpr);
        cache.canvas.height = Math.ceil(h * dpr);
      }
      cache.g.setTransform(dpr, 0, 0, dpr, 0, 0);
      cache.g.clearRect(0, 0, w, h);
      cache.baseX = Math.round(ox);
      cache.baseY = Math.round(oy);
      render(cache.g, w, h, cache.baseX - MARGIN, cache.baseY - MARGIN);
      cache.W = W; cache.H = H; cache.valid = true;
    }
    const sx = Math.round((MARGIN + ox - cache.baseX) * dpr);
    const sy = Math.round((MARGIN + oy - cache.baseY) * dpr);
    c.drawImage(cache.canvas, sx, sy, Math.round(W * dpr), Math.round(H * dpr), 0, 0, W, H);
  }

  return {
    seed, dpr,
    draw(c, W, H, camX, camY, zoom, timeMs) {
      const t = timeMs / 1000;
      // nearer layers react a little more to zoom: cheap depth cue
      const zf = 0.55 + 0.45 * zoom;
      blit(c, farCache, W, H, camX * FAR_PARALLAX * zf + t * 0.8, camY * FAR_PARALLAX * zf + t * 0.2, (g, w, h, x, y) => {
        g.fillStyle = '#03060d';
        g.fillRect(0, 0, w, h);
        fillLayer(g, clouds, w, h, x, y);
        fillLayer(g, layers[0], w, h, x * 0.8, y * 0.8);
        fillLayer(g, layers[1], w, h, x, y);
      });
      blit(c, nearCache, W, H, camX * NEAR_PARALLAX * zf + t * 2, camY * NEAR_PARALLAX * zf + t * 0.6, (g, w, h, x, y) => {
        fillLayer(g, layers[2], w, h, x, y);
      });

      // a handful of twinkling stars
      const px = camX * 0.22 * zf + t * 3;
      const py = camY * 0.22 * zf + t * 0.9;
      for (const s of twinklers) {
        const x = (((s.x - px) % TW) + TW) % TW;
        const y = (((s.y - py) % TW) + TW) % TW;
        if (x > W + 8 || y > H + 8) continue;
        const a = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * s.speed + s.phase));
        c.globalAlpha = a;
        c.fillStyle = s.color;
        c.beginPath();
        c.arc(x, y, s.size * 0.8, 0, TAU);
        c.fill();
        c.globalAlpha = a * 0.5;
        const arm = s.size * 3.4 * a;
        c.fillRect(x - arm, y - 0.4, arm * 2, 0.8);
        c.fillRect(x - 0.4, y - arm, 0.8, arm * 2);
      }
      c.globalAlpha = 1;
    },
  };
}
