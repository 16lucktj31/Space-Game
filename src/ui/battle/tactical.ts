/** The tactical view: layout, input, turn flow. Drives the combat engine and the Scene. */
import type { Sfx } from '../../audio';
import {
  attack, autoResolve, canRetreat, endSideTurn, legalMoves, movePath, moveUnit, moveUnitPath, previewAttack, retreat, runBattleAi,
  terrainAt, unitAt, unitById,
  type AttackOutcome, type BattleAction, type BattleState, type BattleUnit, type SideIndex,
} from '../../core/combat';
import { key } from '../../core/hex';
import type { Hex, Id } from '../../core/types';
import type { UI } from '../app';
import { COLOR, clear, h, setChildren } from '../dom';
import { shipIcon } from './art';
import { Clock, Fx } from './fx';
import { attackPreview, dot, groupPreviews, helpContent, statBar, terrainText, unitTooltip } from './panels';
import { Scene } from './scene';
import { enemyOf, hullName, loadPrefs, openModal, plural, savePrefs, weaponGroups, type Modal } from './util';

export interface BattleCtx {
  ui: UI;
  battle: BattleState;
  humanSide: SideIndex;
  colors: [string, string];
  names: [string, string];
  starColor: string | null;
  place: string;
}
export interface TacticalApi { unmount(): void }

export function mountTactical(root: HTMLElement, ctx: BattleCtx, onFinished: () => void): TacticalApi {
  const { ui, battle, humanSide } = ctx;
  const foeSide = enemyOf(humanSide);
  const prefs = loadPrefs();
  const clock = new Clock();
  const fx = new Fx();
  clock.speed = prefs.speed === 2 ? 2 : 1;
  clock.skip = prefs.speed === 0;
  const play = (sfx: Sfx, volume?: number) => { if (!clock.skip) ui.audio.play(sfx, volume === undefined ? undefined : { volume }); };

  let dead = false;
  let busy = true;
  let finished = false;
  let warned = false;
  let modal: Modal | null = null;
  let helpEl: HTMLElement | null = null;
  let logShown = 0;
  let dirty = true;
  let previewKey = '';
  let lastPointer = { x: 0, y: 0 };

  // ───────────────────────────── layout ─────────────────────────────

  const canvas = h('canvas', { class: 'bt-canvas', id: 'bt-canvas' });
  const banner = h('div', { class: 'bt-banner hidden' });
  const confirmStrip = h('div', { class: 'bt-confirm hidden' });
  const hint = h('div', { class: 'bt-hint' });
  const tip = h('div', { class: 'tooltip bt-tooltip hidden' });
  const logEl = h('div', { class: 'bt-log-lines' });
  const previewEl = h('div', { class: 'bt-preview-body' });
  const rosterEls: [HTMLElement, HTMLElement] = [h('div', { class: 'bt-roster' }), h('div', { class: 'bt-roster' })];
  const topRound = h('div', { class: 'bt-round' });
  const topTurn = h('div', { class: 'bt-turn' });
  const strengthEls = [0, 1].map(() => ({ fill: h('span'), label: h('span', { class: 'bt-str-label mono' }) }));

  const btnEnd = h('button', { class: 'btn btn-primary', id: 'bt-end-turn', onclick: () => requestEndTurn() }, 'End turn ', h('span', { class: 'kbd' }, 'Enter'));
  const btnAuto = h('button', { class: 'btn', id: 'bt-autoplay', title: 'The computer plays the rest of this turn for you, then ends it. (If the fight is hopeless it may order a retreat.)', onclick: () => void autoPlayTurn() },
    'Auto-play my turn ', h('span', { class: 'kbd' }, 'A'));
  const btnResolve = h('button', { class: 'btn', id: 'bt-autoresolve', title: 'The computer fights the rest of the battle for both sides at once — same rules, no animation.', onclick: () => requestAutoResolve() }, 'Auto-resolve the rest');
  const btnRetreat = h('button', { class: 'btn btn-danger', id: 'bt-retreat', onclick: () => requestRetreat() }, 'Retreat');
  const retreatWhy = h('span', { class: 'faint bt-retreat-why' });
  const speedBtns = ([[1, '1×', 'Normal animation speed'], [2, '2×', 'Fast animations'], [0, 'Skip', 'No animations — results appear at once']] as const).map(([v, label, title]) =>
    h('button', { class: 'btn btn-small', title, dataset: { speed: v }, onclick: () => setSpeed(v) }, label));
  const btnHelp = h('button', { class: 'btn icon-btn', id: 'bt-help', title: 'How battles work: facing, weapons, terrain, keys', onclick: () => toggleHelp() }, '?');

  const sidePanel = (side: SideIndex) => h('div', { class: `bt-side ${side === humanSide ? 'mine' : 'foe'}` },
    h('div', { class: 'panel-title' }, h('span', null, h('span', { class: 'swatch', style: `color:${ctx.colors[side]}` }), ' ', side === humanSide ? 'Your fleet' : 'Enemy fleet'),
      h('span', { class: 'faint bt-side-role' }, side === 0 ? 'attacker' : 'defender')),
    rosterEls[side]);
  const strength = (side: SideIndex) => h('div', { class: `bt-strength ${side === 0 ? 'left' : 'right'}` },
    h('div', { class: 'bt-str-name' }, h('span', { class: 'swatch', style: `color:${ctx.colors[side]}` }), ' ', ctx.names[side], side === humanSide ? h('span', { class: 'faint' }, ' (you)') : null),
    h('div', { class: 'bt-str-bar', title: 'Remaining shields + armour + hull of the whole fleet, compared with the start of the battle' },
      strengthEls[side].fill),
    strengthEls[side].label);
  strengthEls.forEach((s, i) => { s.fill.style.background = `linear-gradient(90deg, ${ctx.colors[i]}, ${ctx.colors[i]}cc)`; });

  const legend = h('div', { class: 'bt-legend' },
    (['asteroid', 'nebula', 'debris'] as const).filter((t) => Object.values(battle.grid.cells).includes(t)).map((t) =>
      h('span', { class: `bt-legend-chip ${t}`, title: terrainText(t) }, terrainText(t).replace(/\.$/, ''))));

  const el = h('div', { class: 'bt-tactical' },
    h('div', { class: 'bt-top' },
      strength(0),
      h('div', { class: 'bt-top-mid' }, h('div', { class: 'bt-place faint' }, ctx.place), topRound, topTurn),
      strength(1)),
    h('div', { class: 'bt-main' },
      sidePanel(humanSide),
      h('div', { class: 'bt-center' },
        h('div', { class: 'bt-canvas-wrap' }, canvas, banner, legend, confirmStrip),
        hint,
        h('div', { class: 'bt-log panel' }, h('div', { class: 'bt-log-title' }, 'Battle log'), logEl)),
      h('div', { class: 'bt-right' },
        sidePanel(foeSide),
        h('div', { class: 'bt-preview panel' }, h('div', { class: 'panel-title' }, 'Attack preview'), previewEl))),
    h('div', { class: 'bt-controls' },
      btnEnd, btnAuto, btnResolve, btnRetreat, retreatWhy,
      h('span', { class: 'grow' }),
      h('span', { class: 'bt-keys faint' }, h('span', { class: 'kbd' }, 'Tab'), ' next ship ', h('span', { class: 'kbd' }, 'Q'), h('span', { class: 'kbd' }, 'E'), ' turn ',
        h('span', { class: 'kbd' }, 'F'), ' fire ', h('span', { class: 'kbd' }, 'Esc'), ' cancel'),
      h('span', { class: 'bt-speed row' }, h('span', { class: 'faint' }, 'Speed'), speedBtns),
      btnHelp),
    tip,
  );
  root.appendChild(el);

  const scene = new Scene({ canvas, battle, humanSide, colors: ctx.colors, names: ctx.names, clock, fx, play, starColor: ctx.starColor });
  const ov = scene.ov;
  scene.onViewsChanged = () => { dirty = true; };
  scene.onImpact = () => { logShown = Math.min(battle.log.length, logShown + 1); dirty = true; };
  (window as any).__battleDebug = { battle, scene, clock, fx };

  const initialHp: [number, number] = [0, 0];
  for (const u of battle.units) initialHp[u.side] += u.maxHull + u.maxArmour + u.maxShields;

  // ───────────────────────────── rosters ─────────────────────────────

  interface Row { el: HTMLElement; bars: HTMLElement; status: HTMLElement; unit: BattleUnit }
  const rows = new Map<Id, Row>();
  for (const side of [0, 1] as SideIndex[]) {
    const units = battle.units.filter((u) => u.side === side);
    for (const u of units) {
      const bars = h('div', { class: 'bt-row-bars' });
      const status = h('div', { class: 'bt-row-status' });
      const row = h('div', {
        class: 'bt-row', dataset: { unit: u.id },
        onclick: () => onRosterClick(u),
        onmouseenter: (ev: MouseEvent) => { ov.rosterHoverId = u.id; showTip(u, ev.clientX, ev.clientY, true); },
        onmouseleave: () => { if (ov.rosterHoverId === u.id) ov.rosterHoverId = null; hideTip(); },
      },
        shipIcon(u.hullId, ctx.colors[side], 30, side === 1),
        h('div', { class: 'grow' },
          h('div', { class: 'bt-row-name' }, h('b', null, u.name), h('span', { class: 'faint' }, ` ${hullName(u)}`)),
          bars, status));
      rosterEls[side].appendChild(row);
      rows.set(u.id, { el: row, bars, status, unit: u });
    }
    if (units.length === 0) rosterEls[side].appendChild(h('div', { class: 'dim', style: 'padding:8px' }, 'No ships.'));
  }

  function updateRosters(): void {
    for (const [id, row] of rows) {
      const u = row.unit;
      const v = scene.view(id)!;
      row.el.classList.toggle('dead', !v.alive);
      row.el.classList.toggle('selected', ov.selectedId === id);
      row.el.classList.toggle('target', ov.targetId === id);
      row.el.classList.toggle('done', u.side === humanSide && ov.interactive && ov.done.has(id));
      setChildren(row.bars, statBar('shields', v.shields, u.maxShields), statBar('armour', v.armour, u.maxArmour), statBar('hull', v.hull, u.maxHull));
      if (!v.alive) { setChildren(row.status, h('span', { class: 'bad' }, '✖ Destroyed')); continue; }
      const active = u.side === battle.activeSide;
      const pips: HTMLElement[] = [];
      if (u.tacticalSpeed > 0) pips.push(h('span', { class: `bt-pip-move${active && !u.moved ? ' on' : ''}`, title: active ? (u.moved ? 'Has moved this turn' : 'Can still move') : 'Movement' }));
      u.weapons.forEach((w, i) => {
        const on = w.ready === 0 && !(active && u.firedWeapons.includes(i));
        const el2 = dot(COLOR[w.type], !on);
        el2.title = `${w.name}: ${on ? 'ready' : w.ready > 0 ? `reloading, ${w.ready} turn${w.ready === 1 ? '' : 's'}` : 'fired'}`;
        pips.push(el2);
      });
      const extras: string[] = [];
      if (u.pointDefence > 0) extras.push(`PD ${u.pointDefence}`);
      if (u.flak > 0) extras.push(`Flak ${u.flak}`);
      setChildren(row.status, pips, extras.length ? h('span', { class: 'faint bt-row-extra' }, extras.join(' · ')) : null,
        u.side === humanSide && ov.interactive && ov.done.has(id) ? h('span', { class: 'faint bt-row-extra' }, 'done') : null);
    }
  }

  function updateTop(): void {
    topRound.textContent = `Round ${battle.round} of ${battle.maxRounds}`;
    topRound.title = `If nobody has won after round ${battle.maxRounds} the battle ends in a draw.`;
    const mine = battle.activeSide === humanSide;
    topTurn.textContent = battle.over ? 'Battle over' : mine ? 'Your turn' : 'Enemy turn';
    topTurn.className = `bt-turn ${battle.over ? '' : mine ? 'mine' : 'foe'}`;
    for (const side of [0, 1] as SideIndex[]) {
      let hp = 0; let alive = 0; let total = 0;
      for (const v of scene.views) {
        if (v.unit.side !== side) continue;
        total++;
        if (v.alive) { alive++; hp += v.shields + v.armour + v.hull; }
      }
      const f = initialHp[side] > 0 ? hp / initialHp[side] : 0;
      strengthEls[side].fill.style.width = `${Math.max(0, Math.min(100, f * 100))}%`;
      strengthEls[side].label.textContent = `${Math.round(f * 100)}% · ${alive}/${total} ships`;
    }
  }

  // ───────────────────────────── log ─────────────────────────────

  const nameSide: [string, SideIndex][] = battle.units.map((u) => [u.name, u.side] as [string, SideIndex]).sort((a, b) => b[0].length - a[0].length);
  let logRendered = 0;
  let logRound = 0;
  function updateLog(): void {
    if (logRendered >= logShown) return;
    logEl.querySelector('.newest')?.classList.remove('newest');
    for (; logRendered < logShown; logRendered++) {
      let text = battle.log[logRendered];
      const m = /^R(\d+) · /.exec(text);
      if (m) {
        const r = Number(m[1]);
        if (r !== logRound) { logRound = r; logEl.appendChild(h('div', { class: 'bt-log-round' }, `— Round ${r} —`)); }
        text = text.slice(m[0].length);
      }
      let side: SideIndex | null = null;
      if (/^The attacker/.test(text)) side = 0;
      else if (/^The defender/.test(text)) side = 1;
      else for (const [n, s] of nameSide) if (text.startsWith(n)) { side = s; break; }
      const cls = side === null ? 'neutral' : side === humanSide ? 'mine' : 'foe';
      const line = h('div', { class: `bt-log-line ${cls}${/destroyed!/.test(text) ? ' kill' : ''}` }, text);
      if (side !== null) line.style.borderLeftColor = ctx.colors[side];
      logEl.appendChild(line);
      if (logRendered === logShown - 1) line.classList.add('newest');
    }
    logEl.scrollTop = logEl.scrollHeight;
  }

  // ───────────────────────────── derived state ─────────────────────────────

  const human = (): BattleUnit[] => battle.units.filter((u) => u.alive && u.side === humanSide);
  const foes = (): BattleUnit[] => battle.units.filter((u) => u.alive && u.side === foeSide);
  const canFireAt = (a: BattleUnit, t: BattleUnit): boolean => a.weapons.some((_, i) => previewAttack(battle, a.id, i, t.id).canFire);
  const canFireAny = (a: BattleUnit): boolean => foes().some((t) => canFireAt(a, t));
  const canMove = (u: BattleUnit): boolean => u.tacticalSpeed > 0 && !u.moved;
  const canAct = (u: BattleUnit): boolean => canMove(u) || canFireAny(u);
  const notActed = (u: BattleUnit): boolean => canFireAny(u) || (canMove(u) && u.firedWeapons.length === 0);
  const selected = (): BattleUnit | null => {
    const u = ov.selectedId ? unitById(battle, ov.selectedId) : undefined;
    return u && u.alive && u.side === humanSide ? u : null;
  };
  const targetUnit = (): BattleUnit | null => {
    const u = ov.targetId ? unitById(battle, ov.targetId) : undefined;
    return u && u.alive && u.side === foeSide ? u : null;
  };

  /** Recompute everything that depends on the engine state or the selection. */
  function refresh(): void {
    const myTurn = battle.activeSide === humanSide && !battle.over;
    ov.interactive = myTurn && !busy && !finished;
    const sel = selected();
    if (!sel) ov.selectedId = null;
    if (!targetUnit()) ov.targetId = null;
    ov.moves = sel && ov.interactive ? legalMoves(battle, sel.id) : null;
    ov.targetable = new Set(sel && ov.interactive ? foes().filter((t) => canFireAt(sel, t)).map((t) => t.id) : []);
    ov.done = new Set(myTurn ? human().filter((u) => !canAct(u)).map((u) => u.id) : []);
    ov.path = null;
    previewKey = '';
    dirty = true;
    updateControls();
    updateHover(lastPointer.x, lastPointer.y, false);
  }

  function updateControls(): void {
    const on = ov.interactive;
    btnEnd.disabled = !on;
    btnAuto.disabled = !on;
    btnResolve.disabled = !on;
    const mayRetreat = canRetreat(battle, humanSide);
    btnRetreat.disabled = !on || !mayRetreat;
    retreatWhy.textContent = mayRetreat || battle.over ? '' : 'No retreat: you are defending a colony';
    btnRetreat.title = mayRetreat ? 'Withdraw from the battle. Your ships may take a parting hit.' : 'You are defending a colony (or its platforms) — there is nowhere to fall back to.';
    const allDone = on && human().every((u) => !notActed(u));
    btnEnd.classList.toggle('pulse', allDone);
    speedBtns.forEach((b) => b.classList.toggle('active', Number(b.dataset.speed) === prefs.speed));
    // contextual hint
    const sel = selected();
    let text: (Node | string)[];
    if (finished || battle.over) text = ['The battle is over.'];
    else if (!on) text = [battle.activeSide === humanSide ? 'Carrying out your orders…' : 'The enemy is acting… ', battle.activeSide === humanSide ? '' : h('span', { class: 'faint' }, 'click or press Space to hurry')];
    else if (ov.targetId) text = ['Choose a weapon below, or press ', h('span', { class: 'kbd' }, 'Enter'), ' to fire everything. ', h('span', { class: 'kbd' }, 'Esc'), ' cancels.'];
    else if (!sel) text = [h('b', null, 'Click one of your ships'), ' (or press ', h('span', { class: 'kbd' }, 'Tab'), ') to give it orders.'];
    else {
      const bits: (Node | string)[] = [];
      if (ov.moves && Object.keys(ov.moves).length) bits.push(h('span', null, h('b', null, 'Move:'), ' click a tinted hex (the number is its movement cost). '));
      else if (sel.isPlatform) bits.push('Platforms cannot move. ');
      else bits.push(h('span', { class: 'dim' }, 'Already moved. '));
      bits.push(h('span', null, h('b', null, 'Turn:'), ' click an arrow around the ship or press ', h('span', { class: 'kbd' }, 'Q'), h('span', { class: 'kbd' }, 'E'), ' — free. '));
      if (ov.targetable.size) bits.push(h('span', null, h('b', null, 'Attack:'), ' enemies with a red ring are in range — hover to preview, click to fire.'));
      else if (sel.weapons.length === 0) bits.push(h('span', { class: 'dim' }, 'This ship is unarmed.'));
      else if (sel.weapons.every((w, i) => w.ready > 0 || sel.firedWeapons.includes(i))) bits.push(h('span', { class: 'dim' }, 'All weapons fired or reloading.'));
      else bits.push(h('span', { class: 'dim' }, 'No enemy inside the coloured range outline yet.'));
      text = bits;
    }
    setChildren(hint, text);
    updateConfirm();
  }

  function updateConfirm(): void {
    const sel = selected();
    const t = targetUnit();
    if (!sel || !t || !ov.interactive) { confirmStrip.classList.add('hidden'); clear(confirmStrip); return; }
    const groups = groupPreviews(battle, sel, t);
    const any = groups.some((g) => g.ready.length > 0);
    setChildren(confirmStrip,
      h('div', { class: 'bt-confirm-title' }, 'Fire at ', h('b', null, t.name), ':'),
      groups.map((gp, i) => {
        const w = gp.group.weapon;
        const can = gp.ready.length > 0;
        return h('button', {
          class: 'btn bt-fire-btn', disabled: !can, dataset: { group: i },
          title: can ? `${Math.round(gp.preview.hitChance)}% to hit` : gp.preview.reason ?? '',
          onclick: () => void fire(gp.ready),
        },
          h('span', { class: 'kbd' }, String(i + 1)), ' ', dot(COLOR[w.type]), `${gp.group.indices.length > 1 ? `${gp.group.indices.length}× ` : ''}${w.name} `,
          can ? h('span', { class: 'bt-fire-pct' }, `${Math.round(gp.preview.hitChance)}%`) : h('span', { class: 'bt-fire-why' }, gp.preview.reason ?? 'unavailable'));
      }),
      h('button', { class: 'btn btn-primary', id: 'bt-fire-all', disabled: !any, onclick: () => void fire(null) }, 'Fire all ', h('span', { class: 'kbd' }, 'Enter')),
      h('button', { class: 'btn btn-ghost', id: 'bt-fire-cancel', onclick: () => { ov.targetId = null; refresh(); } }, 'Cancel ', h('span', { class: 'kbd' }, 'Esc')),
    );
    confirmStrip.classList.remove('hidden');
  }

  function updatePreview(): void {
    const sel = selected();
    const aimedId = ov.targetId ?? ov.hoverId;
    const aimed = aimedId ? unitById(battle, aimedId) : undefined;
    const k = `${ov.interactive}|${sel?.id}|${aimed?.id}|${!!ov.targetId}`;
    if (k === previewKey) return;
    previewKey = k;
    if (ov.interactive && sel && aimed && aimed.alive && aimed.side === foeSide) {
      const av = scene.view(sel.id)!;
      const tv = scene.view(aimed.id)!;
      setChildren(previewEl, attackPreview(battle, sel, aimed, Math.atan2(av.y - tv.y, av.x - tv.x), !!ov.targetId));
    } else {
      setChildren(previewEl, h('div', { class: 'bt-preview-empty dim' },
        !ov.interactive ? 'Wait for your turn.' : sel ? 'Hover an enemy ship to see your chance to hit, the damage you would do, and which side of it you are hitting.'
          : 'Select one of your ships, then hover an enemy to preview an attack.'));
    }
  }

  // ───────────────────────────── tooltip ─────────────────────────────

  let tipFor: Id | null = null;
  let tipTimer = 0;
  function showTip(u: BattleUnit, x: number, y: number, roster = false): void {
    if (tipFor !== u.id) {
      tipFor = u.id;
      setChildren(tip, unitTooltip(battle, u, scene.view(u.id), ctx.names[u.side], u.side === humanSide));
    }
    tip.classList.remove('hidden');
    const r = tip.getBoundingClientRect();
    const W = window.innerWidth; const H = window.innerHeight;
    let left = x + 18;
    if (roster ? u.side === foeSide : x > W * 0.5) left = x - r.width - 18;
    if (left + r.width > W - 6) left = x - r.width - 18;
    left = Math.max(6, left);
    const top = Math.max(6, Math.min(H - r.height - 6, y + 14));
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }
  function hideTip(): void { window.clearTimeout(tipTimer); tip.classList.add('hidden'); tipFor = null; }

  // ───────────────────────────── selection ─────────────────────────────

  function select(id: Id | null, sound = true): void {
    if (ov.selectedId !== id) ov.targetId = null;
    ov.selectedId = id;
    if (id && sound) play('select');
    refresh();
  }
  function selectNext(dir = 1, sound = true): void {
    const list = human();
    if (!list.length) return;
    const able = list.filter(canAct);
    const pool = able.length ? able : list;
    const cur = pool.findIndex((u) => u.id === ov.selectedId);
    const next = pool[(cur + dir + pool.length) % pool.length] ?? pool[0];
    select(next.id, sound);
  }
  function onRosterClick(u: BattleUnit): void {
    if (!ov.interactive || !u.alive) return;
    if (u.side === humanSide) select(u.id);
    else if (selected()) { ov.targetId = u.id; play('click'); refresh(); }
  }

  // ───────────────────────────── human orders ─────────────────────────────

  function setBusy(b: boolean): void {
    busy = b;
    if (!b) clock.boost = false;
    refresh();
  }

  async function doMove(hex: Hex): Promise<void> {
    const sel = selected();
    if (!sel || !ov.interactive) return;
    const path = moveUnitPath(battle, sel.id, hex);
    if (!path) { play('error'); return; }
    hideTip();
    setBusy(true);
    await scene.animMove(sel.id, path, sel.facing);
    if (dead) return;
    scene.syncViews();
    setBusy(false);
  }
  function doFace(facing: number): void {
    const sel = selected();
    if (!sel || !ov.interactive) return;
    const f = ((facing % 6) + 6) % 6;
    if (!moveUnit(battle, sel.id, sel.pos, f)) return;
    play('click');
    void scene.animTurn(sel.id, f);
    refresh();
  }
  /** Fire the given weapon indices (null = everything that can fire) at the current target. */
  async function fire(indices: number[] | null): Promise<void> {
    const sel = selected();
    const t = targetUnit();
    if (!sel || !t || !ov.interactive) return;
    const list = (indices ?? sel.weapons.map((_, i) => i)).filter((i) => previewAttack(battle, sel.id, i, t.id).canFire);
    if (!list.length) { play('error'); return; }
    hideTip();
    const outs: AttackOutcome[] = [];
    for (const i of list) {
      if (!t.alive || battle.over) break;
      const o = attack(battle, sel.id, i, t.id);
      if (o.result !== 'invalid') outs.push(o);
    }
    setBusy(true);
    ov.actingId = sel.id;
    await scene.animVolley(outs);
    if (dead) return;
    ov.actingId = null;
    afterActions();
    if (battle.over) { void finish(); return; }
    if (!t.alive || !canFireAt(sel, t)) ov.targetId = null;
    setBusy(false);
  }

  function afterActions(): void {
    scene.syncViews();
    logShown = battle.log.length;
    dirty = true;
  }

  function requestEndTurn(): void {
    if (!ov.interactive || modal) return;
    const n = human().filter(notActed).length;
    if (n > 0 && !prefs.noEndWarn && !warned) {
      warned = true;
      modal = openModal(el, {
        title: 'End your turn?',
        body: [h('p', null, h('b', null, plural(n, 'ship')), ` ${n === 1 ? "hasn't" : "haven't"} acted yet — end the turn anyway?`),
          h('p', { class: 'dim' }, 'Ships that can still move or fire are shown at full brightness; finished ships are dimmed. Press Tab to jump to the next one.')],
        confirm: 'End turn', cancel: 'Keep playing', tick: "Don't ask again",
        onConfirm: (ticked) => { modal = null; if (ticked) { prefs.noEndWarn = true; savePrefs(prefs); } void endHumanTurn(); },
        onCancel: () => { modal = null; },
      });
      return;
    }
    void endHumanTurn();
  }
  async function endHumanTurn(): Promise<void> {
    if (!ov.interactive) return;
    play('end_turn');
    ov.selectedId = null;
    ov.targetId = null;
    endSideTurn(battle);
    afterActions();
    await nextTurn();
  }

  async function playActions(actions: BattleAction[]): Promise<void> {
    let i = 0;
    while (i < actions.length && !dead) {
      const a = actions[i];
      if (a.type === 'move') {
        ov.actingId = a.unitId;
        await scene.animMove(a.unitId, a.path, a.facing);
        i++;
      } else if (a.type === 'attack') {
        const outs: AttackOutcome[] = [];
        while (i < actions.length) {
          const b = actions[i];
          if (b.type !== 'attack' || b.outcome.attackerId !== a.outcome.attackerId) break;
          outs.push(b.outcome);
          i++;
        }
        ov.actingId = a.outcome.attackerId;
        await scene.animVolley(outs);
      } else {
        showBanner(a.side === humanSide ? 'Retreat!' : 'The enemy is retreating', 'foe', a.side === humanSide ? 'Your ships are pulling out' : 'Their ships turn and run', true);
        logShown = battle.log.length;
        dirty = true;
        await scene.animRetreat(a.side);
        i++;
      }
      await clock.wait(80);
    }
    ov.actingId = null;
  }

  async function autoPlayTurn(): Promise<void> {
    if (!ov.interactive || modal) return;
    ov.selectedId = null;
    ov.targetId = null;
    setBusy(true);
    showBanner('Auto-playing your turn', 'mine', 'click or press Space to hurry', true);
    const actions = runBattleAi(battle);
    await playActions(actions);
    if (dead) return;
    hideBanner();
    afterActions();
    if (!battle.over) { endSideTurn(battle); afterActions(); }
    await nextTurn();
  }

  function requestAutoResolve(): void {
    if (!ov.interactive || modal) return;
    modal = openModal(el, {
      title: 'Auto-resolve the rest?',
      body: [h('p', null, 'The computer will fight the rest of this battle for both sides, using exactly the same rules. You will see the result straight away.')],
      confirm: 'Auto-resolve',
      onConfirm: () => {
        modal = null;
        busy = true;
        autoResolve(battle);
        afterActions();
        void finish(true);
      },
      onCancel: () => { modal = null; },
    });
  }
  function requestRetreat(): void {
    if (!ov.interactive || modal || !canRetreat(battle, humanSide)) return;
    modal = openModal(el, {
      title: 'Retreat from the battle?',
      body: [h('p', null, humanSide === 0 ? 'Your fleet returns to the hex it attacked from.' : 'Your fleet falls back to a neighbouring hex and gives up this one.'),
        h('p', { class: 'dim' }, 'Running has a price: each ship may take a parting hit on the way out (never fatal). The enemy is counted as the winner.')],
      confirm: 'Retreat', cancel: 'Stay and fight', danger: true,
      onConfirm: () => {
        modal = null;
        if (!retreat(battle, humanSide)) { refresh(); return; }
        ov.selectedId = null;
        setBusy(true);
        showBanner('Retreat!', 'foe', 'Your ships are pulling out', true);
        logShown = battle.log.length;
        void scene.animRetreat(humanSide).then(() => { if (!dead) { afterActions(); void finish(); } });
      },
      onCancel: () => { modal = null; },
    });
  }

  // ───────────────────────────── turn flow ─────────────────────────────

  let bannerTimer = 0;
  function showBanner(title: string, cls: 'mine' | 'foe', sub = '', sticky = false): void {
    window.clearTimeout(bannerTimer);
    banner.className = `bt-banner ${cls}`;
    setChildren(banner, h('div', { class: 'bt-banner-title' }, title), sub ? h('div', { class: 'bt-banner-sub' }, sub) : null);
    // restart the css animation
    void banner.offsetWidth;
    banner.classList.add(sticky ? 'sticky' : 'flash');
    if (!sticky) bannerTimer = window.setTimeout(hideBanner, 1500);
  }
  function hideBanner(): void { window.clearTimeout(bannerTimer); banner.classList.add('hidden'); }

  async function nextTurn(): Promise<void> {
    if (dead) return;
    if (battle.over) { await finish(); return; }
    if (battle.activeSide === humanSide) {
      warned = false;
      showBanner('Your turn', 'mine', `Round ${battle.round}`);
      busy = false;
      clock.boost = false;
      selectNext(1, false);
      return;
    }
    ov.selectedId = null;
    ov.targetId = null;
    setBusy(true);
    showBanner('Enemy turn', 'foe', 'click or press Space to hurry', true);
    await clock.wait(450);
    if (dead) return;
    const actions = runBattleAi(battle);
    await playActions(actions);
    if (dead) return;
    afterActions();
    if (!battle.over) { endSideTurn(battle); afterActions(); }
    hideBanner();
    await nextTurn();
  }

  async function finish(quick = false): Promise<void> {
    if (finished || dead) return;
    finished = true;
    busy = true;
    ov.selectedId = null;
    ov.targetId = null;
    refresh();
    hideTip();
    if (!quick) await clock.wait(900);
    if (dead) return;
    onFinished();
  }

  // ───────────────────────────── input ─────────────────────────────

  function local(ev: MouseEvent): { x: number; y: number } {
    const r = canvas.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }
  let pointerInside = false;
  let client = { x: 0, y: 0 };

  function updateHover(x: number, y: number, tooltip = true): void {
    if (!pointerInside) { ov.hoverHex = null; ov.hoverId = null; ov.hoverFacing = null; ov.path = null; return; }
    const hex = scene.hexAt(x, y);
    const arrow = ov.interactive ? scene.arrowAt(x, y) : -1;
    ov.hoverFacing = arrow >= 0 ? arrow : null;
    ov.hoverHex = arrow >= 0 ? null : hex;
    const u = hex && arrow < 0 ? unitAt(battle, hex) : undefined;
    const shown = u && scene.view(u.id)?.alive ? u : undefined;
    ov.hoverId = shown?.id ?? null;
    const sel = selected();
    ov.path = sel && ov.interactive && hex && arrow < 0 && ov.moves && ov.moves[key(hex)] !== undefined ? movePath(battle, sel.id, hex) : null;
    let cursor = 'default';
    if (ov.interactive) {
      if (arrow >= 0 || ov.path || (shown && shown.side === humanSide) || (shown && sel && shown.side === foeSide)) cursor = 'pointer';
    }
    canvas.style.cursor = cursor;
    if (tooltip) {
      window.clearTimeout(tipTimer);
      if (shown && ov.targetId) hideTip(); // the fire buttons are open: keep the map clear
      else if (shown && tipFor === shown.id) showTip(shown, client.x, client.y);
      else if (shown) { hideTip(); const u2 = shown; tipTimer = window.setTimeout(() => { if (!dead && ov.hoverId === u2.id && !ov.targetId) showTip(u2, client.x, client.y); }, 380); }
      else if (hex && arrow < 0 && (terrainAt(battle, hex) ?? 'open') !== 'open' && !busy) {
        const t = terrainAt(battle, hex)!;
        if (tipFor !== `t:${t}`) { tipFor = `t:${t}`; setChildren(tip, h('div', null, terrainText(t))); }
        tip.classList.remove('hidden');
        tip.style.left = `${client.x + 16}px`;
        tip.style.top = `${client.y + 16}px`;
      } else hideTip();
    }
  }

  let down: { x: number; y: number; moved: boolean } | null = null;
  const onPointerDown = (ev: PointerEvent) => {
    if (ev.button !== 0) return;
    const p = local(ev);
    down = { x: p.x, y: p.y, moved: false };
  };
  const onPointerMove = (ev: PointerEvent) => {
    const p = local(ev);
    pointerInside = true;
    client = { x: ev.clientX, y: ev.clientY };
    if (down && (down.moved || Math.hypot(p.x - down.x, p.y - down.y) > 6)) {
      if (scene.zoom > 1.01) {
        scene.panBy(p.x - lastPointer.x, p.y - lastPointer.y);
        down.moved = true;
        canvas.style.cursor = 'grabbing';
        hideTip();
      }
    }
    lastPointer = p;
    if (!down?.moved) updateHover(p.x, p.y);
  };
  const onPointerUp = (ev: PointerEvent) => {
    const d = down;
    down = null;
    if (ev.button !== 0 || !d || d.moved) return;
    const p = local(ev);
    onClick(p.x, p.y);
  };
  const onLeave = () => { pointerInside = false; down = null; updateHover(0, 0); hideTip(); };
  const onWheel = (ev: WheelEvent) => {
    ev.preventDefault();
    const p = local(ev);
    scene.zoomAt(p.x, p.y, ev.deltaY < 0 ? 1.15 : 1 / 1.15);
  };
  const onContext = (ev: MouseEvent) => { ev.preventDefault(); cancel(); };

  function cancel(): boolean {
    if (!ov.interactive) return false;
    if (ov.targetId) { ov.targetId = null; refresh(); return true; }
    if (ov.selectedId) { ov.selectedId = null; refresh(); return true; }
    return false;
  }

  function onClick(x: number, y: number): void {
    if (finished) return;
    if (busy) { clock.boost = true; return; }
    if (!ov.interactive) return;
    const arrow = scene.arrowAt(x, y);
    if (arrow >= 0) { doFace(arrow); return; }
    const hex = scene.hexAt(x, y);
    if (!hex) { cancel(); return; }
    const u = unitAt(battle, hex);
    const sel = selected();
    if (u && u.side === humanSide) {
      if (sel && sel.id === u.id) return;
      select(u.id);
      return;
    }
    if (u && u.side === foeSide) {
      if (!sel) { play('error'); ui.toast('Select one of your own ships first.'); return; }
      ov.targetId = u.id;
      play('click');
      refresh();
      return;
    }
    if (sel && ov.moves && ov.moves[key(hex)] !== undefined) { ov.targetId = null; void doMove(hex); return; }
    cancel();
  }

  function setSpeed(v: 0 | 1 | 2): void {
    prefs.speed = v;
    savePrefs(prefs);
    clock.speed = v === 2 ? 2 : 1;
    clock.skip = v === 0;
    updateControls();
  }
  function toggleHelp(): void {
    if (helpEl) { helpEl.remove(); helpEl = null; return; }
    helpEl = h('div', { class: 'bt-modal-wrap', onclick: (ev: MouseEvent) => { if (ev.target === helpEl) toggleHelp(); } },
      h('div', { class: 'bt-modal bt-help-modal panel' },
        h('div', { class: 'panel-title' }, 'How battles work', h('button', { class: 'btn btn-small', onclick: () => toggleHelp() }, 'Close ', h('span', { class: 'kbd' }, 'Esc'))),
        h('div', { class: 'panel-body' }, helpContent())));
    el.appendChild(helpEl);
  }

  const onKey = (ev: KeyboardEvent) => {
    if (dead || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const k = ev.key;
    const lower = k.toLowerCase();
    const eat = () => { ev.preventDefault(); ev.stopPropagation(); };
    if (modal) {
      if (k === 'Enter') { eat(); modal.confirm(); } else if (k === 'Escape') { eat(); modal.cancel(); } else if (k === 'Tab') eat();
      return;
    }
    if (helpEl) {
      if (k === 'Escape' || k === '?' || lower === 'h' || k === 'Enter') { eat(); toggleHelp(); } else if (k === 'Tab') eat();
      return;
    }
    if (k === 'Escape') { eat(); cancel(); return; } // never closes the battle
    if (k === '?' || k === 'F1') { eat(); toggleHelp(); return; }
    if (finished) return;
    if (busy) {
      if (k === ' ' || k === 'Enter' || k === 'Tab') { eat(); clock.boost = true; }
      return;
    }
    if (!ov.interactive) return;
    const sel = selected();
    if (k === 'Tab' || k === ' ') { eat(); selectNext(ev.shiftKey ? -1 : 1); return; }
    if (lower === 'q' && sel) { eat(); doFace(sel.facing - 1); return; }
    if (lower === 'e') { eat(); if (sel) doFace(sel.facing + 1); else requestEndTurn(); return; }
    if (lower === 'f' || k === 'Enter') {
      eat();
      if (ov.targetId) void fire(null);
      else if (lower === 'f') {
        const hu = ov.hoverId ? unitById(battle, ov.hoverId) : undefined;
        if (sel && hu && hu.side === foeSide) { ov.targetId = hu.id; refresh(); } else play('error');
      } else requestEndTurn();
      return;
    }
    if (/^[1-9]$/.test(k)) {
      const t = targetUnit() ?? (ov.hoverId ? unitById(battle, ov.hoverId) : undefined);
      if (sel && t && t.side === foeSide) {
        eat();
        ov.targetId = t.id;
        const g = weaponGroups(sel)[Number(k) - 1];
        if (g) void fire(g.indices); else refresh();
      }
      return;
    }
    if (lower === 'a') { eat(); void autoPlayTurn(); }
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', onContext);
  window.addEventListener('keydown', onKey, true);

  // ───────────────────────────── loop ─────────────────────────────

  let raf = 0;
  let last = performance.now();
  const loop = (now: number) => {
    if (dead) return;
    raf = requestAnimationFrame(loop);
    const real = Math.min(100, now - last);
    last = now;
    fx.muted = clock.skip;
    const dt = clock.tick(real);
    scene.resize();
    scene.frame(dt, real);
    if (dirty) {
      dirty = false;
      updateRosters();
      updateTop();
      updateLog();
    }
    updatePreview();
  };
  raf = requestAnimationFrame(loop);

  // go
  logShown = battle.log.length;
  refresh();
  void nextTurn();

  return {
    unmount() {
      dead = true;
      clock.kill();
      cancelAnimationFrame(raf);
      window.clearTimeout(bannerTimer);
      window.clearTimeout(tipTimer);
      window.removeEventListener('keydown', onKey, true);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onContext);
      if ((window as any).__battleDebug?.battle === battle) delete (window as any).__battleDebug;
      el.remove();
    },
  };
}

