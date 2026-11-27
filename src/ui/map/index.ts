/**
 * GALAXY MAP — the main view: canvas renderer, camera, mouse/keyboard orders, tooltip and minimap.
 * Owned by the MAP agent. Everything is drawn from the HUMAN's knowledge (fog of war respected).
 */
import './map.css';
import { key, pixelToHex } from '../../core/hex';
import { HUMAN, type Hex, type Id } from '../../core/types';
import type { UI } from '../app';
import { h, setChildren } from '../dom';
import { buildArt } from './art';
import { createBackdrop } from './backdrop';
import { Camera } from './camera';
import { buildDerived, buildPreview } from './derived';
import { createMinimap } from './minimap';
import { drawFrame, type View } from './render';
import { buildTooltip } from './tooltip';
import { clamp, hashText, HEX, hexCentre } from './util';

const TOPBAR_H = 52;
const DRAG_THRESHOLD = 5;
const TOOLTIP_DELAY = 250;
const MS_PER_HEX = 120;

let active: View | null = null;

/** Screen position (CSS pixels) of a hex centre right now, for coach marks etc. null before the map exists. */
export function mapHexToScreen(hex: Hex): { x: number; y: number } | null {
  if (!active) return null;
  const c = hexCentre(hex.q, hex.r);
  return { x: active.cam.toScreenX(c.x), y: active.cam.toScreenY(c.y) };
}

export function initMapView(ui: UI): void {
  const canvas = h('canvas', { id: 'map-canvas', class: 'map-canvas' });
  ui.layers.map.appendChild(canvas);
  const ctx = canvas.getContext('2d', { alpha: false })!;
  const tip = h('div', { class: 'tooltip map-tip hidden' });
  ui.layers.hud.appendChild(tip);

  const cam = new Camera();
  const v: View = {
    ui, canvas, ctx, W: 1, H: 1, dpr: 1, cam, backdrop: null, art: null, derived: null, time: performance.now(),
    hover: null, mouse: { x: 0, y: 0, inside: false }, dragging: false, preview: null,
    anims: new Map(), headings: new Map(), flashes: [], veil: null,
  };
  active = v;
  (canvas as any).__map = v; // debugging / automated tests

  const minimap = createMinimap(ui, cam, () => invalidate());

  let needRebuild = true;
  /** false when only the selection changed since the last rebuild, so the fog mask can be kept */
  let fogStale = true;
  let dirty = true;
  /** where each drawn fleet was at the last rebuild, to glide tokens that moved without a move event (AI, end of turn) */
  const lastSeen = new Map<Id, { q: number; r: number; ox: number; oy: number }>();

  // ───────────────────────────── sizing ─────────────────────────────
  function resize(): void {
    const W = Math.max(1, window.innerWidth);
    const H = Math.max(1, window.innerHeight);
    const dpr = clamp(window.devicePixelRatio || 1, 1, 2);
    v.W = W; v.H = H;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr) || v.dpr !== dpr) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      if (v.dpr !== dpr) v.backdrop = null;
      v.dpr = dpr;
    }
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
    cam.setViewport(W, H, ui.state ? TOPBAR_H : 0);
    invalidate();
  }

  // ───────────────────────────── state-derived caches ─────────────────────────────
  function rebuild(): void {
    needRebuild = false;
    const state = ui.state;
    if (!state) { v.art = null; v.derived = null; v.preview = null; return; }
    if (!v.art) v.art = buildArt(state);
    const sel = ui.selection.fleetId;
    const d = buildDerived(state, sel && state.fleets[sel]?.owner === HUMAN ? sel : null, fogStale ? null : v.derived?.fog);
    fogStale = false;
    // glide tokens whose fleet changed hex since the last rebuild
    const seen = new Set<Id>();
    for (const t of d.tokens) {
      const id = t.fleet.id;
      seen.add(id);
      const last = lastSeen.get(id);
      if (last && (last.q !== t.fleet.hex.q || last.r !== t.fleet.hex.r) && !v.anims.has(id)) {
        const a = hexCentre(last.q, last.r);
        const dist = Math.hypot(a.x - t.x, a.y - t.y) / (HEX * 1.732);
        v.anims.set(id, { pts: [a, { x: t.x, y: t.y }], t0: v.time, dur: clamp(dist * 110, 220, 650), fromOx: last.ox, fromOy: last.oy });
      }
      lastSeen.set(id, { q: t.fleet.hex.q, r: t.fleet.hex.r, ox: t.ox, oy: t.oy });
    }
    for (const id of lastSeen.keys()) if (!seen.has(id)) { lastSeen.delete(id); v.anims.delete(id); v.headings.delete(id); }
    v.derived = d;
    minimap.rebuild(state, v.art, d);
    updatePreview();
    if (!tip.classList.contains('hidden')) showTooltip();
  }

  function resetGame(): void {
    v.art = null; v.derived = null; v.preview = null; v.backdrop = null;
    v.anims.clear(); v.headings.clear(); v.flashes.length = 0; lastSeen.clear();
    fogStale = true;
    hideTooltip();
    needRebuild = true;
  }

  // ───────────────────────────── frame loop ─────────────────────────────
  let rafId = 0;
  let timer = 0;
  let lastFrame = performance.now();
  const held = new Set<string>();

  function invalidate(): void {
    dirty = true;
    schedule(true);
  }
  function schedule(fast: boolean): void {
    if (rafId) return;
    if (fast) {
      if (timer) { clearTimeout(timer); timer = 0; }
      rafId = requestAnimationFrame(frame);
    } else if (!timer) {
      timer = window.setTimeout(() => { timer = 0; if (!rafId) rafId = requestAnimationFrame(frame); }, ambientDelay());
    }
  }
  /** ms between ambient frames, or 0 for none. Ambient = twinkling stars, orbiting planets, rings. */
  function ambientDelay(): number {
    if (document.hidden) return 0;
    if (!ui.state) return 50;
    if (ui.screen !== null) return 0; // a full-screen overlay hides the map
    return ui.selection.fleetId || ui.selection.systemId || v.preview ? 33 : 80;
  }

  function frame(now: number): void {
    rafId = 0;
    const dt = Math.min(100, Math.max(0, now - lastFrame));
    lastFrame = now;
    v.time = now;

    // keyboard pan
    if (held.size > 0) {
      if (!keysAllowed()) held.clear();
      else {
        let dx = 0;
        let dy = 0;
        if (held.has('left')) dx -= 1;
        if (held.has('right')) dx += 1;
        if (held.has('up')) dy -= 1;
        if (held.has('down')) dy += 1;
        if (dx || dy) {
          const speed = 1000 * (dx && dy ? 0.7071 : 1);
          cam.nudge(dx * speed * (dt / 1000), dy * speed * (dt / 1000));
        }
      }
    }
    const camMoving = cam.update(dt);
    if (needRebuild) rebuild();
    for (const [id, a] of v.anims) if (now >= a.t0 + a.dur) v.anims.delete(id);
    if (v.flashes.length) v.flashes = v.flashes.filter((f) => now - f.t0 < 420);
    const animating = camMoving || held.size > 0 || v.anims.size > 0 || v.flashes.length > 0;

    if (camMoving && v.mouse.inside && !v.dragging) updateHover(false);
    // the backdrop is tied to the game seed and the device-pixel-ratio
    const seed = ui.state ? hashText(ui.state.settings.seed) : 0x51ab1e;
    if (!v.backdrop || v.backdrop.seed !== seed || v.backdrop.dpr !== v.dpr) v.backdrop = createBackdrop(ctx, seed, v.dpr);
    drawFrame(v);
    if (ui.state && (dirty || camMoving)) minimap.draw();
    dirty = false;

    if (animating) schedule(true);
    else if (ambientDelay() > 0) schedule(false);
  }

  // ───────────────────────────── hover, preview, tooltip ─────────────────────────────
  function hexAt(sx: number, sy: number): Hex {
    return pixelToHex(cam.toWorldX(sx), cam.toWorldY(sy), HEX);
  }

  function updatePreview(): void {
    const state = ui.state;
    const sel = ui.selection.fleetId;
    v.preview = null;
    if (!state || !v.derived || !sel || !v.hover || !v.mouse.inside || ui.screen !== null || state.phase !== 'player') return;
    if (state.fleets[sel]?.owner !== HUMAN) return;
    v.preview = buildPreview(state, v.derived, sel, v.hover);
  }

  function updateCursor(): void {
    let cursor = 'default';
    const state = ui.state;
    if (v.dragging) cursor = 'grabbing';
    else if (state && v.hover && v.derived) {
      const k = key(v.hover);
      if (v.preview?.attack) cursor = 'crosshair';
      else if (state.players[HUMAN].explored[k] && (state.tiles[k]?.systemId || v.derived.fleetsAt[k]?.some((f) => f.owner === HUMAN))) cursor = 'pointer';
    }
    if (canvas.style.cursor !== cursor) canvas.style.cursor = cursor;
  }

  let tipTimer = 0;
  function hideTooltip(): void {
    if (tipTimer) { clearTimeout(tipTimer); tipTimer = 0; }
    tip.classList.add('hidden');
  }
  function placeTooltip(): void {
    const w = tip.offsetWidth;
    const hgt = tip.offsetHeight;
    let x = v.mouse.x + 18;
    let y = v.mouse.y + 20;
    if (x + w > v.W - 8) x = v.mouse.x - w - 14;
    if (y + hgt > v.H - 8) y = v.mouse.y - hgt - 14;
    tip.style.left = `${Math.max(8, x)}px`;
    tip.style.top = `${Math.max(TOPBAR_H + 4, y)}px`;
  }
  function showTooltip(): void {
    const state = ui.state;
    if (!state || !v.art || !v.derived || !v.hover || !v.mouse.inside || v.dragging || ui.screen !== null) { hideTooltip(); return; }
    const content = buildTooltip(state, v.art, v.derived, v.hover);
    if (!content) { hideTooltip(); return; }
    setChildren(tip, content);
    tip.classList.remove('hidden');
    placeTooltip();
  }

  /** Re-read which hex is under the cursor. `restartTip` restarts the tooltip delay when the hex changed. */
  function updateHover(restartTip: boolean): void {
    const state = ui.state;
    const hex = state && v.mouse.inside ? hexAt(v.mouse.x, v.mouse.y) : null;
    const changed = (hex ? key(hex) : '') !== (v.hover ? key(v.hover) : '');
    if (!changed) {
      if (!tip.classList.contains('hidden')) placeTooltip();
      return;
    }
    v.hover = hex && state?.tiles[key(hex)] ? hex : null;
    updatePreview();
    updateCursor();
    hideTooltip();
    if (v.hover && restartTip && !v.dragging) tipTimer = window.setTimeout(() => { tipTimer = 0; showTooltip(); }, TOOLTIP_DELAY);
    invalidate();
  }

  // ───────────────────────────── mouse ─────────────────────────────
  let press: { id: number; button: number; x: number; y: number; lastX: number; lastY: number; moved: boolean } | null = null;
  let lastHint: Record<string, number> = {};
  function hint(name: string, throttleMs = 0): void {
    const now = performance.now();
    if (throttleMs && now - (lastHint[name] ?? -1e9) < throttleMs) return;
    lastHint[name] = now;
    ui.emit('hint', name);
  }

  const local = (ev: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
  };

  canvas.addEventListener('pointerdown', (ev) => {
    if (!ui.state) return;
    if (ev.button === 1) ev.preventDefault(); // no browser auto-scroll
    if (ev.button !== 0 && ev.button !== 1) return;
    const p = local(ev);
    press = { id: ev.pointerId, button: ev.button, x: p.x, y: p.y, lastX: p.x, lastY: p.y, moved: false };
    try { canvas.setPointerCapture(ev.pointerId); } catch { /* synthetic events have no capturable pointer */ }
  });

  canvas.addEventListener('pointermove', (ev) => {
    const p = local(ev);
    v.mouse.x = p.x; v.mouse.y = p.y; v.mouse.inside = true;
    if (press && press.id === ev.pointerId) {
      if (!press.moved && Math.hypot(p.x - press.x, p.y - press.y) > DRAG_THRESHOLD) {
        press.moved = true;
        v.dragging = true;
        hideTooltip();
        updateCursor();
      }
      if (press.moved) {
        cam.dragBy(p.x - press.lastX, p.y - press.lastY);
        press.lastX = p.x; press.lastY = p.y;
        invalidate();
        return;
      }
    }
    updateHover(true);
  });

  function endPress(ev: PointerEvent, cancelled: boolean): void {
    if (!press || press.id !== ev.pointerId) return;
    const pr = press;
    press = null;
    try { if (canvas.hasPointerCapture(ev.pointerId)) canvas.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
    if (pr.moved) {
      v.dragging = false;
      hint('map-panned');
      v.hover = null; // force a fresh hover lookup under the new camera
      updateHover(true);
      updateCursor();
      invalidate();
      return;
    }
    if (!cancelled && pr.button === 0) click(pr.x, pr.y);
  }
  canvas.addEventListener('pointerup', (ev) => endPress(ev, false));
  canvas.addEventListener('pointercancel', (ev) => endPress(ev, true));
  canvas.addEventListener('pointerleave', () => {
    if (press) return;
    v.mouse.inside = false;
    v.hover = null;
    v.preview = null;
    hideTooltip();
    invalidate();
  });

  function click(sx: number, sy: number): void {
    const state = ui.state;
    const d = v.derived;
    if (!state || !d) return;
    const hex = hexAt(sx, sy);
    const k = key(hex);
    const tile = state.tiles[k];
    const before = ui.selection;
    if (!tile || !state.players[HUMAN].explored[k]) {
      if (before.fleetId || before.systemId) ui.select({ fleetId: null, systemId: null });
      return;
    }
    const own = (d.fleetsAt[k] ?? []).filter((f) => f.owner === HUMAN).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const systemId = tile.systemId ?? null;
    if (own.length > 0) {
      // repeated clicks walk through the fleets stacked on this hex
      const i = own.findIndex((f) => f.id === before.fleetId);
      const next = own[(i + 1) % own.length];
      const changed = next.id !== before.fleetId || systemId !== before.systemId;
      ui.select({ fleetId: next.id, systemId });
      if (changed) ui.audio.play('select');
      hint('fleet-selected');
      if (systemId) hint('system-selected');
    } else if (systemId) {
      const changed = before.systemId !== systemId || before.fleetId !== null;
      ui.select({ systemId, fleetId: null });
      if (changed) ui.audio.play('select');
      hint('system-selected');
    } else if (before.fleetId || before.systemId) {
      ui.select({ fleetId: null, systemId: null });
    }
  }

  canvas.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    const state = ui.state;
    if (!state || v.dragging) return;
    const fleetId = ui.selection.fleetId;
    if (!fleetId || state.fleets[fleetId]?.owner !== HUMAN) return;
    const p = local(ev);
    const hex = hexAt(p.x, p.y);
    if (!state.tiles[key(hex)]) return;
    const res = ui.actions.moveFleet(fleetId, hex);
    const c = hexCentre(hex.q, hex.r);
    v.flashes.push({ x: c.x, y: c.y, t0: performance.now(), color: res.outcome === 'blocked' ? '#ff5e7a' : res.outcome === 'battle' ? '#ff3b4e' : '#e9f7ff' });
    if (res.moved.length > 0) hint('fleet-moved');
    needRebuild = true;
    fogStale = true;
    invalidate();
  });

  canvas.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    if (!ui.state) return;
    const p = local(ev);
    const unit = ev.deltaMode === 1 ? 33 : ev.deltaMode === 2 ? 400 : 1;
    const delta = clamp(ev.deltaY * unit, -240, 240);
    cam.zoomAt(Math.exp(-delta * 0.0017), p.x, p.y);
    hideTooltip();
    hint('map-zoomed', 400);
    invalidate();
  }, { passive: false });

  // ───────────────────────────── keyboard ─────────────────────────────
  const PAN_KEYS: Record<string, string> = {
    arrowleft: 'left', a: 'left', arrowright: 'right', d: 'right', arrowup: 'up', w: 'up', arrowdown: 'down', s: 'down',
  };
  function typing(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el || !el.tagName) return false;
    return el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
  }
  function keysAllowed(): boolean {
    return !!ui.state && ui.screen === null && !typing(document.activeElement);
  }
  window.addEventListener('keydown', (ev) => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey || typing(ev.target) || !keysAllowed()) return;
    const k = ev.key.toLowerCase();
    const pan = PAN_KEYS[k];
    if (pan) {
      if (held.size === 0) hint('map-panned', 400);
      held.add(pan);
      ev.preventDefault();
      lastFrame = performance.now();
      schedule(true);
      return;
    }
    if (k === '+' || k === '=' || k === '-' || k === '_') {
      cam.zoomAt(k === '+' || k === '=' ? 1.3 : 1 / 1.3, cam.cx, cam.cy);
      hint('map-zoomed', 400);
      ev.preventDefault();
      invalidate();
    }
  });
  window.addEventListener('keyup', (ev) => {
    const pan = PAN_KEYS[ev.key.toLowerCase()];
    if (pan) held.delete(pan);
  });
  window.addEventListener('blur', () => held.clear());

  // ───────────────────────────── shell events ─────────────────────────────
  ui.on('game', (running) => {
    resetGame();
    minimap.setVisible(running);
    cam.setViewport(v.W, v.H, running ? TOPBAR_H : 0);
    const state = ui.state;
    if (running && state) {
      cam.setGalaxy(state.galaxy.radius);
      const capId = state.players[HUMAN].capitalSystemId;
      const hex = capId && state.systems[capId] ? state.systems[capId].hex : { q: 0, r: 0 };
      const c = hexCentre(hex.q, hex.r);
      cam.focus(c.x, c.y, 1);
      cam.snap();
    } else {
      minimap.rebuild(null, null, null);
    }
    invalidate();
  });

  ui.on('state', () => { needRebuild = true; fogStale = true; invalidate(); });
  ui.on('selection', () => { needRebuild = true; invalidate(); });
  ui.on('turn', () => { needRebuild = true; fogStale = true; invalidate(); });
  ui.on('busy', () => { invalidate(); });
  ui.on('screen', () => {
    held.clear();
    hideTooltip();
    v.preview = null;
    lastFrame = performance.now();
    invalidate();
  });

  ui.on('focus', (hex) => {
    if (!ui.state) return;
    const c = hexCentre(hex.q, hex.r);
    // keep the target clear of a side panel if one is open on the right
    let shift = 0;
    const side = document.getElementById('colony-panel');
    if (side && side.offsetParent !== null) {
      const r = side.getBoundingClientRect();
      if (r.width > 0 && r.left > v.W * 0.5 && r.height > v.H * 0.4) shift = (v.W - r.left) / 2;
    }
    const zoom = cam.tz < 0.7 ? 0.9 : undefined;
    cam.focus(c.x + shift / (zoom ?? cam.tz), c.y, zoom);
    invalidate();
  });

  ui.on('fleetMoved', ({ fleetId, from, moved }) => {
    if (moved.length === 0) return;
    const old = v.derived?.tokenOf[fleetId];
    const pts = [hexCentre(from.q, from.r), ...moved.map((m) => hexCentre(m.q, m.r))];
    v.time = performance.now();
    v.anims.set(fleetId, {
      pts, t0: v.time, dur: Math.min(1400, MS_PER_HEX * moved.length), fromOx: old?.ox ?? 0, fromOy: old?.oy ?? 0,
    });
    fogStale = true;
    const end = moved[moved.length - 1];
    lastSeen.set(fleetId, { q: end.q, r: end.r, ox: old?.ox ?? 0, oy: old?.oy ?? 0 });
    needRebuild = true;
    invalidate();
  });

  window.addEventListener('resize', resize);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { lastFrame = performance.now(); invalidate(); } });
  // canvas text needs the web fonts loaded before it can use them
  const fonts = (document as any).fonts as FontFaceSet | undefined;
  if (fonts?.load) {
    void Promise.all([fonts.load('600 12px "Exo 2"'), fonts.load('400 12px "Exo 2"')]).then(() => invalidate(), () => undefined);
  }

  resize();
}
