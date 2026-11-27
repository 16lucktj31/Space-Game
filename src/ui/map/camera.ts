/** Smooth pan / zoom camera for the galaxy map. World units → CSS pixels. */
import { clamp, HEX, SQRT3 } from './util';

export class Camera {
  x = 0; y = 0; zoom = 1;
  /** targets the camera eases toward */
  tx = 0; ty = 0; tz = 1;
  W = 1; H = 1;
  minZoom = 0.4; maxZoom = 2.4;
  /** half extents of the galaxy in world units */
  boundX = 1000; boundY = 1000;
  /** keeps a world point under a screen point while the zoom eases (wheel zoom toward the cursor) */
  private anchor: { sx: number; sy: number; wx: number; wy: number } | null = null;
  /** centre of the part of the window not covered by HUD chrome */
  cx = 0; cy = 0;

  setViewport(w: number, h: number, topInset: number): void {
    this.W = w; this.H = h;
    this.cx = w / 2;
    this.cy = topInset + (h - topInset) / 2;
    this.refit();
  }

  setGalaxy(radius: number): void {
    this.boundX = SQRT3 * HEX * (radius + 0.5);
    this.boundY = 1.5 * HEX * (radius + 0.7);
    this.refit();
  }

  private refit(): void {
    const fit = Math.min((this.W - 40) / (this.boundX * 2), (this.H - (this.cy * 2 - this.H) - 40) / (this.boundY * 2));
    this.minZoom = clamp(fit * 0.92, 0.12, 1);
    this.maxZoom = 2.4;
    this.tz = clamp(this.tz, this.minZoom, this.maxZoom);
    this.zoom = clamp(this.zoom, this.minZoom, this.maxZoom);
  }

  toScreenX(wx: number): number { return (wx - this.x) * this.zoom + this.cx; }
  toScreenY(wy: number): number { return (wy - this.y) * this.zoom + this.cy; }
  toWorldX(sx: number): number { return (sx - this.cx) / this.zoom + this.x; }
  toWorldY(sy: number): number { return (sy - this.cy) / this.zoom + this.y; }

  /**
   * Limits for the camera centre: the view may run at most a few hexes past the galaxy's edge.
   * When the whole galaxy fits in the HUD-free area it simply stays centred.
   */
  private clampTarget(): void {
    const slack = HEX * 3.5;
    const halfW = (Math.min(this.cx, this.W - this.cx)) / this.tz;
    const halfH = (Math.min(this.cy, this.H - this.cy)) / this.tz;
    const limX = Math.max(0, this.boundX + slack - halfW);
    const limY = Math.max(0, this.boundY + slack - halfH);
    this.tx = clamp(this.tx, -limX, limX);
    this.ty = clamp(this.ty, -limY, limY);
  }

  /** Drag: moves both the camera and its target at once so the map sticks to the cursor. */
  dragBy(dxScreen: number, dyScreen: number): void {
    this.anchor = null;
    this.tx = this.x - dxScreen / this.zoom;
    this.ty = this.y - dyScreen / this.zoom;
    this.clampTarget();
    this.x = this.tx; this.y = this.ty;
  }

  /** Keyboard pan: nudges the target, the camera eases after it. */
  nudge(dxScreen: number, dyScreen: number): void {
    this.anchor = null;
    this.tx += dxScreen / this.zoom;
    this.ty += dyScreen / this.zoom;
    this.clampTarget();
  }

  zoomAt(factor: number, sx: number, sy: number): void {
    const nz = clamp(this.tz * factor, this.minZoom, this.maxZoom);
    if (nz === this.tz) return;
    const wx = this.toWorldX(sx);
    const wy = this.toWorldY(sy);
    this.tz = nz;
    this.tx = wx - (sx - this.cx) / nz;
    this.ty = wy - (sy - this.cy) / nz;
    const ux = this.tx;
    const uy = this.ty;
    this.clampTarget();
    // at the map edge the clamped target wins; plain easing then avoids a jump at the end
    this.anchor = Math.abs(ux - this.tx) > 0.5 || Math.abs(uy - this.ty) > 0.5 ? null : { sx, sy, wx, wy };
  }

  focus(wx: number, wy: number, zoom?: number): void {
    this.anchor = null;
    if (zoom !== undefined) this.tz = clamp(zoom, this.minZoom, this.maxZoom);
    this.tx = wx; this.ty = wy;
    this.clampTarget();
  }

  snap(): void {
    this.anchor = null;
    this.x = this.tx; this.y = this.ty; this.zoom = this.tz;
  }

  get moving(): boolean {
    return Math.abs(this.tx - this.x) > 0.01 || Math.abs(this.ty - this.y) > 0.01 || Math.abs(this.tz - this.zoom) > 0.0005;
  }

  /** Advance the easing. Returns true while the camera is still moving. */
  update(dtMs: number): boolean {
    if (!this.moving) {
      if (this.x !== this.tx || this.y !== this.ty || this.zoom !== this.tz) { this.snap(); return true; }
      this.anchor = null;
      return false;
    }
    const k = 1 - Math.exp(-dtMs / 85);
    // ease zoom in log space so it feels even at every level
    this.zoom = Math.exp(Math.log(this.zoom) + (Math.log(this.tz) - Math.log(this.zoom)) * k);
    if (Math.abs(this.tz - this.zoom) < 0.0005) this.zoom = this.tz;
    if (this.anchor) {
      const a = this.anchor;
      this.x = a.wx - (a.sx - this.cx) / this.zoom;
      this.y = a.wy - (a.sy - this.cy) / this.zoom;
      if (this.zoom === this.tz) this.anchor = null;
    } else {
      this.x += (this.tx - this.x) * k;
      this.y += (this.ty - this.y) * k;
    }
    return true;
  }
}
