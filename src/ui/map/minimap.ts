/** The minimap in the bottom-left corner: explored terrain, known owners, fleets, fog and the viewport. */
import { HUMAN, type GameState } from '../../core/types';
import type { UI } from '../app';
import { h } from '../dom';
import type { Art } from './art';
import type { Camera } from './camera';
import type { Derived } from './derived';
import { HEX, makeCanvas, rgba, TAU } from './util';

const MW = 220;
const MH = 190;

export interface Minimap {
  /** redraw the cached terrain layer (after a state change) */
  rebuild(state: GameState | null, art: Art | null, d: Derived | null): void;
  /** composite the cached layer + the viewport outline */
  draw(): void;
  setVisible(on: boolean): void;
}

export function createMinimap(ui: UI, cam: Camera, onMove: () => void): Minimap {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const canvas = h('canvas', { id: 'minimap', width: MW * dpr, height: MH * dpr, title: 'Click or drag to move the view' });
  canvas.style.width = `${MW}px`;
  canvas.style.height = `${MH}px`;
  const panel = h('div', { class: 'panel hud-el map-minimap hidden' }, canvas);
  ui.layers.hud.appendChild(panel);
  const ctx = canvas.getContext('2d')!;
  const cache = makeCanvas(MW * dpr, MH * dpr);
  const cctx = cache.getContext('2d')!;
  let scale = 0.05;
  let ready = false;

  const toX = (wx: number) => MW / 2 + wx * scale;
  const toY = (wy: number) => MH / 2 + wy * scale;

  function rebuild(state: GameState | null, art: Art | null, d: Derived | null): void {
    ready = false;
    cctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cctx.clearRect(0, 0, MW, MH);
    const bg = cctx.createRadialGradient(MW / 2, MH / 2, 10, MW / 2, MH / 2, MW * 0.7);
    bg.addColorStop(0, '#0a1528');
    bg.addColorStop(1, '#03070f');
    cctx.fillStyle = bg;
    cctx.fillRect(0, 0, MW, MH);
    if (!state || !art || !d) return;
    ready = true;
    scale = Math.min((MW - 10) / (cam.boundX * 2), (MH - 10) / (cam.boundY * 2));
    const me = state.players[HUMAN];
    const cell = HEX * scale;
    const w = cell * 1.78;
    const hgt = cell * 1.56;

    for (const t of art.tiles) {
      const x = toX(t.x);
      const y = toY(t.y);
      if (!me.explored[t.key]) {
        cctx.fillStyle = 'rgba(70,95,140,0.1)';
        cctx.fillRect(x - w / 2, y - hgt / 2, w, hgt);
        continue;
      }
      const vis = !!me.visible[t.key];
      const owner = d.territory[t.key];
      let color = vis ? 'rgba(70,115,190,0.55)' : 'rgba(46,70,118,0.5)';
      if (t.terrain === 'nebula') color = vis ? 'rgba(170,90,230,0.8)' : 'rgba(110,65,150,0.65)';
      else if (t.terrain === 'asteroids') color = vis ? 'rgba(165,145,120,0.8)' : 'rgba(105,95,82,0.65)';
      else if (t.terrain === 'blackhole') color = '#000';
      cctx.fillStyle = color;
      cctx.fillRect(x - w / 2, y - hgt / 2, w, hgt);
      if (owner !== undefined) {
        cctx.fillStyle = rgba(state.players[owner]?.color ?? '#fff', vis ? 0.42 : 0.28);
        cctx.fillRect(x - w / 2, y - hgt / 2, w, hgt);
      }
      if (t.terrain === 'blackhole') {
        cctx.strokeStyle = '#ffb060';
        cctx.lineWidth = 1.2;
        cctx.beginPath();
        cctx.arc(x, y, Math.max(2, cell * 0.8), 0, TAU);
        cctx.stroke();
      }
    }
    // systems
    for (const t of art.tiles) {
      if (!t.systemId || !me.explored[t.key]) continue;
      const owner = d.knownOwner[t.systemId];
      const x = toX(t.x);
      const y = toY(t.y);
      const owned = owner !== null && owner !== undefined;
      cctx.fillStyle = owned ? state.players[owner]?.color ?? '#fff' : 'rgba(225,235,255,0.75)';
      cctx.beginPath();
      cctx.arc(x, y, owned ? 2.6 : 1.5, 0, TAU);
      cctx.fill();
      if (owned && state.players[owner]?.capitalSystemId === t.systemId) {
        cctx.strokeStyle = '#fff';
        cctx.lineWidth = 1;
        cctx.beginPath();
        cctx.arc(x, y, 4.2, 0, TAU);
        cctx.stroke();
      }
    }
    // fleets (one mark per hex is enough at this size)
    for (const k in d.fleetsAt) {
      const f = d.fleetsAt[k][0];
      const t = art.byKey[k];
      if (!t) continue;
      const x = toX(t.x);
      const y = toY(t.y);
      const color = state.players[f.owner]?.color ?? '#fff';
      cctx.fillStyle = color;
      cctx.strokeStyle = f.owner === HUMAN ? '#ffffff' : 'rgba(0,0,0,0.85)';
      cctx.lineWidth = 1;
      cctx.beginPath();
      if (f.owner === HUMAN) {
        cctx.moveTo(x, y - 4); cctx.lineTo(x + 3.4, y + 3); cctx.lineTo(x - 3.4, y + 3);
      } else {
        cctx.moveTo(x, y - 3.4); cctx.lineTo(x + 3.4, y); cctx.lineTo(x, y + 3.4); cctx.lineTo(x - 3.4, y);
      }
      cctx.closePath();
      cctx.fill();
      cctx.stroke();
    }
  }

  function draw(): void {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(cache, 0, 0);
    if (!ready) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const x0 = toX(cam.toWorldX(0));
    const y0 = toY(cam.toWorldY(0));
    const x1 = toX(cam.toWorldX(cam.W));
    const y1 = toY(cam.toWorldY(cam.H));
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, MW, MH);
    ctx.clip();
    ctx.fillStyle = 'rgba(160,215,255,0.07)';
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    ctx.strokeStyle = 'rgba(235,246,255,0.95)';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.round(x1 - x0), Math.round(y1 - y0));
    ctx.restore();
  }

  // click / drag moves the camera
  let dragging = false;
  const moveTo = (ev: PointerEvent, snap: boolean) => {
    const rect = canvas.getBoundingClientRect();
    const wx = (ev.clientX - rect.left - MW / 2) / scale;
    const wy = (ev.clientY - rect.top - MH / 2) / scale;
    // aim so the clicked point lands in the middle of the window, not of the HUD-free area
    cam.focus(wx - (cam.W / 2 - cam.cx) / cam.tz, wy - (cam.H / 2 - cam.cy) / cam.tz);
    if (snap) cam.snap();
    onMove();
  };
  canvas.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 || !ready) return;
    dragging = true;
    canvas.setPointerCapture(ev.pointerId);
    moveTo(ev, false);
    ev.preventDefault();
  });
  canvas.addEventListener('pointermove', (ev) => { if (dragging) moveTo(ev, true); });
  const stop = (ev: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    if (canvas.hasPointerCapture(ev.pointerId)) canvas.releasePointerCapture(ev.pointerId);
    ui.emit('hint', 'map-panned');
  };
  canvas.addEventListener('pointerup', stop);
  canvas.addEventListener('pointercancel', stop);
  canvas.addEventListener('contextmenu', (ev) => ev.preventDefault());

  return {
    rebuild, draw,
    setVisible(on) { panel.classList.toggle('hidden', !on); },
  };
}
