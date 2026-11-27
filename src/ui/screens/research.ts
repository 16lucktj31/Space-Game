/** RESEARCH screen — the visual tech tree. */
import { BUILDINGS, PROJECTS } from '../../core/data/buildings';
import { COMPONENTS } from '../../core/data/components';
import { HULLS } from '../../core/data/hulls';
import { BRANCHES, ERAS, FINAL_TECH, TECHS, TECH_LIST, branchRows, eraColumns, techLayout } from '../../core/data/techs';
import { playerIncome } from '../../core/economy';
import {
  canResearch, clearResearch, describeUnlocks, isResearched, queueResearch, researchChain, setResearch, techProgress,
  unqueueResearch,
} from '../../core/research';
import { HUMAN, type Branch, type Era, type Player, type TechDef, type TechId } from '../../core/types';
import type { Screen, UI } from '../app';
import { COLOR, ICON, fmt, h, setChildren } from '../dom';
import './research.css';
import {
  WEAPON_LABEL, componentColor, componentIcon, cooldownText, effectLines, hideTip, icon, screenHeader, showTipBeside,
  turnsText, type IconName,
} from './shared';

const SVG_NS = 'http://www.w3.org/2000/svg';
const GUTTER = 104;
const ERA_H = 36;
const COL_W = 226;
const CARD_W = 186;
const PAD_R = 30;

const ERA_COLOR: Record<Era, string> = { chemical: '#ff9f5a', fusion: '#6ee7ff', antimatter: '#b48cff', exotic: '#ff6fd8' };
const ERA_BLURB: Record<Era, string> = { chemical: 'Era I', fusion: 'Era II', antimatter: 'Era III', exotic: 'Era IV' };
const BRANCH_COLOR: Record<Branch, string> = {
  weapons: '#ff5e7a', defence: '#5ec8ff', propulsion: '#ffc857', economy: '#5fe08a', special: '#b48cff',
};

type CardState = 'researched' | 'current' | 'queued' | 'available' | 'locked';

interface CardRefs {
  el: HTMLButtonElement;
  badge: HTMLElement;
  bar: HTMLElement;
  turns: HTMLElement;
  state: CardState;
}
interface LinkRef { from: TechId; to: TechId; path: SVGPathElement }

/** All prerequisites of a tech, recursively (not including the tech itself). */
function ancestors(id: TechId, out = new Set<TechId>()): Set<TechId> {
  for (const p of TECHS[id]?.prereqs ?? []) if (!out.has(p)) { out.add(p); ancestors(p, out); }
  return out;
}

function unlockIcons(t: TechDef): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const hid of t.unlocks.hulls ?? []) out.push(wrapIcon(icon('hull', '#dcecff', 13), `${HULLS[hid]?.name ?? hid} hull`));
  for (const cid of t.unlocks.components ?? []) {
    const c = COMPONENTS[cid];
    if (c) out.push(wrapIcon(componentIcon(c, 13), c.name));
  }
  for (const bid of t.unlocks.buildings ?? []) out.push(wrapIcon(icon('building', '#ffd9a0', 13), BUILDINGS[bid]?.name ?? bid));
  for (const _p of t.unlocks.projects ?? []) out.push(wrapIcon(icon('project', '#ffd166', 13), 'Dyson Sphere'));
  const b = t.bonus;
  if (b) {
    const add = (name: IconName, color: string, label: string): void => { out.push(wrapIcon(icon(name, color, 11), label)); };
    if (b.creditsPct) add('bonus', COLOR.credits, 'Credits bonus');
    if (b.productionPct) add('bonus', COLOR.production, 'Production bonus');
    if (b.researchPct) add('bonus', COLOR.research, 'Research bonus');
    if (b.sensorRange) add('sensor', '#6ee7ff', 'Sensor range');
    if (b.buildingSlots) add('building', '#5fe08a', 'Building slots');
    if (b.repairRate) add('bonus', '#8fe38f', 'Repair rate');
  }
  return out;
}
function wrapIcon(ic: HTMLElement, label: string): HTMLElement {
  return h('span', { class: 'rt-unlock', attrs: { 'aria-label': label } }, ic);
}

export function createResearchScreen(ui: UI): Screen {
  let root: HTMLElement | null = null;
  let scroll!: HTMLElement;
  let canvas!: HTMLElement;
  let svg!: SVGSVGElement;
  let side!: HTMLElement;
  let eraRow!: HTMLElement;
  let branchCol!: HTMLElement;
  const cards = new Map<TechId, CardRefs>();
  let links: LinkRef[] = [];
  let bands: { el: HTMLElement; kind: 'era' | 'branch'; id: string }[] = [];
  let rowH = 48;
  let hoverId: TechId | null = null;
  let flashTimer = 0;
  let suppressClick = false;
  let resizeObs: ResizeObserver | null = null;
  let cleanup: (() => void)[] = [];

  const layout = techLayout();
  const eras = eraColumns();
  const rows = branchRows();
  const totalCols = Math.max(...Object.values(layout).map((c) => c.col)) + 1;
  const totalRows = Math.max(...Object.values(layout).map((c) => c.row)) + 1;

  const me = (): Player => ui.game.players[HUMAN];
  const rpt = (): number => Math.max(0, playerIncome(ui.game, HUMAN).research);
  const plan = (): TechId[] => {
    const r = me().research;
    return [r.current, ...r.queue].filter((x): x is TechId => !!x);
  };
  const remaining = (id: TechId): number => Math.max(0, TECHS[id].cost - techProgress(ui.game, HUMAN, id));
  const turnsFor = (points: number): number => {
    if (points <= 0) return 1;
    const r = rpt();
    return r > 0 ? Math.max(1, Math.ceil(points / r)) : Infinity;
  };
  const stateOf = (id: TechId): CardState => {
    const p = me();
    if (isResearched(p, id)) return 'researched';
    if (p.research.current === id) return 'current';
    if (p.research.queue.includes(id)) return 'queued';
    return canResearch(p, id) ? 'available' : 'locked';
  };

  // ───────────────────────────── geometry ─────────────────────────────
  const cardH = (): number => rowH - 10;
  const cardX = (col: number): number => GUTTER + col * COL_W + (COL_W - CARD_W) / 2;
  const cardY = (row: number): number => ERA_H + row * rowH + 5;

  function applyLayout(): void {
    const avail = scroll.clientHeight - ERA_H - 4;
    rowH = Math.max(40, Math.min(64, Math.floor(avail / totalRows)));
    const width = GUTTER + totalCols * COL_W + PAD_R;
    const height = ERA_H + totalRows * rowH + 4;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    canvas.classList.toggle('compact', rowH < 50);
    eraRow.style.width = `${width}px`;
    branchCol.style.height = `${height - ERA_H}px`;
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);

    for (const b of bands) {
      if (b.kind === 'era') {
        const e = eras[b.id as Era];
        b.el.style.left = `${GUTTER + e.start * COL_W}px`;
        b.el.style.width = `${e.count * COL_W}px`;
        if (b.el.classList.contains('rt-era-bg')) { b.el.style.top = '0'; b.el.style.height = `${height}px`; }
      } else {
        const r = rows[b.id as Branch];
        const top = r.start * rowH;
        if (b.el.classList.contains('rt-branch-bg')) {
          b.el.style.top = `${ERA_H + top + 2}px`;
          b.el.style.height = `${r.count * rowH - 4}px`;
          b.el.style.width = `${width - GUTTER}px`;
        } else {
          b.el.style.top = `${top + 2}px`;
          b.el.style.height = `${r.count * rowH - 4}px`;
        }
      }
    }
    for (const [id, c] of cards) {
      const cell = layout[id];
      c.el.style.left = `${cardX(cell.col)}px`;
      c.el.style.top = `${cardY(cell.row)}px`;
      c.el.style.height = `${cardH()}px`;
    }
    for (const l of links) {
      const a = layout[l.from]; const b = layout[l.to];
      const x1 = cardX(a.col) + CARD_W; const y1 = cardY(a.row) + cardH() / 2;
      const x2 = cardX(b.col); const y2 = cardY(b.row) + cardH() / 2;
      const bend = Math.min(60, (x2 - x1) / 2);
      l.path.setAttribute('d', `M${x1} ${y1} C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`);
    }
  }

  // ───────────────────────────── build ─────────────────────────────
  function build(): void {
    cards.clear(); links = []; bands = [];
    eraRow = h('div', { class: 'rt-eras' });
    branchCol = h('div', { class: 'rt-branches' });
    svg = document.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
    svg.setAttribute('class', 'rt-links');
    canvas = h('div', { class: 'rt-canvas' });

    for (const e of ERAS) {
      const bg = h('div', { class: 'rt-era-bg', style: `--era:${ERA_COLOR[e.id]}` });
      canvas.appendChild(bg);
      bands.push({ el: bg, kind: 'era', id: e.id });
      const head = h('div', { class: 'rt-era-head', style: `--era:${ERA_COLOR[e.id]}` },
        h('span', { class: 'rt-era-in' }, h('span', { class: 'rt-era-num', text: ERA_BLURB[e.id] }), h('span', { class: 'rt-era-name', text: e.name })));
      eraRow.appendChild(head);
      bands.push({ el: head, kind: 'era', id: e.id });
    }
    eraRow.appendChild(h('div', { class: 'rt-corner' }));
    for (const b of BRANCHES) {
      const bg = h('div', { class: 'rt-branch-bg', style: `--branch:${BRANCH_COLOR[b.id]}` });
      canvas.appendChild(bg);
      bands.push({ el: bg, kind: 'branch', id: b.id });
      const label = h('div', { class: 'rt-branch-label', style: `--branch:${BRANCH_COLOR[b.id]}` }, h('span', { text: b.name }));
      branchCol.appendChild(label);
      bands.push({ el: label, kind: 'branch', id: b.id });
    }
    canvas.appendChild(svg);

    for (const t of TECH_LIST) {
      for (const p of t.prereqs) {
        if (!TECHS[p]) continue;
        const path = document.createElementNS(SVG_NS, 'path');
        svg.appendChild(path);
        links.push({ from: p, to: t.id, path });
      }
    }

    for (const t of TECH_LIST) {
      const badge = h('span', { class: 'rt-badge' });
      const bar = h('span');
      const turns = h('span', { class: 'rt-turns' });
      const final = t.id === FINAL_TECH;
      const el = h('button', {
        class: `rt-card${final ? ' final' : ''}`, style: `--branch:${BRANCH_COLOR[t.branch]}`,
        dataset: { tech: t.id },
        onclick: (ev: MouseEvent) => onCardClick(t.id, ev.shiftKey),
        onmouseenter: () => setHover(t.id),
        onmouseleave: () => setHover(null),
        onfocus: () => setHover(t.id),
        onblur: () => setHover(null),
      },
        h('span', { class: 'rt-name' }, final ? icon('star', '#ffd166', 12) : null, h('span', { text: t.name })),
        h('span', { class: 'rt-meta' },
          h('span', { class: 'rt-cost' }, h('span', { class: 'c-research', text: ICON.research }), ` ${fmt(t.cost)}`),
          turns,
          h('span', { class: 'rt-unlocks' }, unlockIcons(t)),
        ),
        final ? h('span', { class: 'rt-ribbon', text: 'Science victory' }) : null,
        badge,
        h('span', { class: 'rt-x', attrs: { 'aria-hidden': 'true' } }, icon('close', undefined, 10)),
        h('span', { class: 'rt-bar' }, bar),
      );
      canvas.appendChild(el);
      cards.set(t.id, { el, badge, bar, turns, state: 'locked' });
    }
    canvas.prepend(eraRow, branchCol);
  }

  // ───────────────────────────── state → DOM ─────────────────────────────
  function update(): void {
    if (!root || !ui.state) return;
    const p = me();
    const pl = plan();
    for (const [id, c] of cards) {
      const st = stateOf(id);
      c.state = st;
      c.el.classList.remove('st-researched', 'st-current', 'st-queued', 'st-available', 'st-locked');
      c.el.classList.add(`st-${st}`);
      c.el.dataset.state = st;
      const t = TECHS[id];
      const prog = techProgress(ui.game, HUMAN, id);
      const frac = st === 'researched' ? 1 : Math.min(1, prog / t.cost);
      c.bar.style.width = `${Math.round(frac * 100)}%`;
      c.el.classList.toggle('has-progress', st !== 'researched' && prog > 0);
      if (st === 'researched') { setChildren(c.badge, icon('check', undefined, 11)); c.turns.textContent = ''; }
      else if (st === 'current') { setChildren(c.badge, icon('engine', undefined, 10)); c.turns.textContent = turnsText(turnsFor(remaining(id))); }
      else if (st === 'queued') { setChildren(c.badge, String(pl.indexOf(id) + 1)); c.turns.textContent = ''; }
      else if (st === 'locked') { setChildren(c.badge, icon('lock', undefined, 10)); c.turns.textContent = ''; }
      else { setChildren(c.badge); c.turns.textContent = turnsText(turnsFor(remaining(id))); }
      const label = { researched: 'researched', current: 'researching now', queued: `queued, number ${pl.indexOf(id) + 1}`, available: 'available', locked: 'locked' }[st];
      c.el.setAttribute('aria-label', `${t.name}, ${label}, costs ${t.cost} research`);
    }
    for (const l of links) {
      const a = isResearched(p, l.from); const b = isResearched(p, l.to);
      const cls = ['rt-link'];
      if (a && b) cls.push('done');
      else if (pl.includes(l.to)) cls.push('plan');
      else if (a) cls.push('ready');
      l.path.setAttribute('class', cls.join(' '));
    }
    applyHighlight();
    renderSide();
  }

  function applyHighlight(flash?: Set<TechId>): void {
    const set = flash ?? (hoverId ? new Set<TechId>([hoverId, ...ancestors(hoverId)]) : null);
    canvas.classList.toggle('has-hl', !!set);
    canvas.classList.toggle('flash', !!flash);
    for (const [id, c] of cards) c.el.classList.toggle('hl', !!set && set.has(id));
    for (const l of links) {
      const on = !!set && set.has(l.from) && set.has(l.to);
      l.path.classList.toggle('hl', on);
      if (on) svg.appendChild(l.path); // draw highlighted lines on top
    }
  }

  function flashChain(ids: TechId[]): void {
    window.clearTimeout(flashTimer);
    applyHighlight(new Set(ids));
    flashTimer = window.setTimeout(() => applyHighlight(), 1500);
  }

  // ───────────────────────────── tooltip ─────────────────────────────
  function setHover(id: TechId | null): void {
    if (hoverId === id) return;
    hoverId = id;
    if (!canvas.classList.contains('flash')) applyHighlight();
    if (!id || !root) { hideTip(); return; }
    const c = cards.get(id);
    if (c) showTipBeside(c.el.getBoundingClientRect(), techTip(id), 'rt-tip');
  }

  function techTip(id: TechId): HTMLElement {
    const t = TECHS[id];
    const p = me();
    const st = stateOf(id);
    const pl = plan();
    const r = rpt();
    const stateText: Record<CardState, string> = {
      researched: 'Researched', current: 'Researching now', queued: `Queued — number ${pl.indexOf(id) + 1} in your plan`,
      available: 'Available to research', locked: 'Locked — needs earlier research',
    };
    const out = h('div', { class: 'rt-tipbody' },
      h('div', { class: 'rt-tip-head' },
        h('div', { class: 'rt-tip-name', text: t.name }),
        h('div', { class: 'rt-tip-tags' },
          h('span', { class: 'rt-tag', style: `color:${ERA_COLOR[t.era]}`, text: ERAS.find((e) => e.id === t.era)!.name }),
          h('span', { class: 'rt-tag', style: `color:${BRANCH_COLOR[t.branch]}`, text: BRANCHES.find((b) => b.id === t.branch)!.name }),
        ),
      ),
      h('div', { class: `rt-tip-state st-${st}`, text: stateText[st] }),
      h('p', { class: 'rt-tip-desc', text: t.description }),
    );
    if (id === FINAL_TECH) {
      out.appendChild(h('div', { class: 'rt-tip-final' }, icon('star', '#ffd166', 13),
        ' The final technology. It unlocks the Dyson Sphere — build it in a colony to win a Science victory.'));
    }

    // cost
    if (st !== 'researched') {
      const prog = techProgress(ui.game, HUMAN, id);
      const costBox = h('div', { class: 'rt-tip-sec' }, h('h4', { text: 'Cost' }));
      costBox.appendChild(h('div', { class: 'rt-tip-row' },
        h('span', {}, h('span', { class: 'c-research', text: `${ICON.research} ${fmt(t.cost)}` }), ' research points'),
        h('span', { class: 'mono', text: r > 0 ? `about ${turnsText(turnsFor(remaining(id)))}` : 'no research income' }),
      ));
      if (prog > 0) costBox.appendChild(h('div', { class: 'rt-tip-note', text: `${fmt(prog)} of ${fmt(t.cost)} points already invested.` }));
      const chain = researchChain(p, id);
      if (chain.length > 1) {
        const total = chain.reduce((a, c) => a + remaining(c), 0);
        costBox.appendChild(h('div', { class: 'rt-tip-chain warn' },
          h('div', { text: `Including ${chain.length - 1} missing prerequisite${chain.length > 2 ? 's' : ''}:` }),
          h('div', { class: 'rt-tip-row' },
            h('span', { text: `${ICON.research} ${fmt(total)} research points` }),
            h('span', { class: 'mono', text: r > 0 ? `about ${turnsText(turnsFor(total))}` : '' })),
        ));
      }
      if (r > 0) costBox.appendChild(h('div', { class: 'rt-tip-note', text: `Your empire makes ${ICON.research} ${fmt(r)} research per turn.` }));
      out.appendChild(costBox);
    }

    // prerequisites
    if (t.prereqs.length) {
      const sec = h('div', { class: 'rt-tip-sec' }, h('h4', { text: 'Requires' }));
      for (const pid of t.prereqs) {
        const done = isResearched(p, pid);
        sec.appendChild(h('div', { class: `rt-tip-req ${done ? 'done' : 'missing'}` },
          icon(done ? 'check' : 'close', undefined, 11), h('span', { text: TECHS[pid]?.name ?? pid }),
          done ? null : h('span', { class: 'rt-tip-missing', text: pl.includes(pid) ? 'in your plan' : 'missing' })));
      }
      out.appendChild(sec);
    }

    // unlocks
    const sec = h('div', { class: 'rt-tip-sec' }, h('h4', { text: 'Unlocks' }));
    let n = 0;
    for (const hid of t.unlocks.hulls ?? []) {
      const hu = HULLS[hid]; if (!hu) continue; n++;
      sec.appendChild(h('div', { class: 'rt-tip-unlock' },
        h('div', { class: 'rt-tip-uname' }, icon('hull', '#dcecff', 13), ` ${hu.name} hull`, h('span', { class: 'rt-kind', text: 'Ship hull' })),
        h('div', { class: 'rt-tip-stats', text: `${hu.weaponSlots} weapon + ${hu.utilitySlots} utility slots · Hull ${hu.hull} · Armour ${hu.armour} · Shields ${hu.shields} · Speed ${hu.speed} · Cost ${ICON.cost} ${hu.cost}` }),
        h('div', { class: 'rt-tip-note', text: hu.description }),
      ));
    }
    for (const cid of t.unlocks.components ?? []) {
      const c = COMPONENTS[cid]; if (!c) continue; n++;
      const w = c.weapon;
      sec.appendChild(h('div', { class: 'rt-tip-unlock' },
        h('div', { class: 'rt-tip-uname' }, componentIcon(c, 13), ` ${c.name}`,
          h('span', { class: 'rt-kind', style: `color:${componentColor(c)}`, text: w ? `${WEAPON_LABEL[w.type]} weapon` : 'Utility part' })),
        w
          ? h('div', { class: 'rt-tip-stats', text: `Damage ${w.damage} · Range ${w.range} · Accuracy ${w.accuracy}% · ${cooldownText(w.cooldown)} · Cost ${ICON.cost} ${c.cost}` })
          : h('div', { class: 'rt-tip-stats', text: `${effectLines(c).join(' · ')} · Cost ${ICON.cost} ${c.cost}${c.maxPerShip ? ` · max ${c.maxPerShip} per ship` : ''}` }),
        c.counterHint ? h('div', { class: 'rt-tip-hint', style: `color:${componentColor(c)}`, text: c.counterHint }) : null,
        w?.type === 'fighter' ? h('div', { class: 'rt-tip-note', text: 'Can only be fitted to Carrier hulls.' }) : null,
      ));
    }
    for (const bid of t.unlocks.buildings ?? []) {
      const b = BUILDINGS[bid]; if (!b) continue; n++;
      sec.appendChild(h('div', { class: 'rt-tip-unlock' },
        h('div', { class: 'rt-tip-uname' }, icon('building', '#ffd9a0', 13), ` ${b.name}`, h('span', { class: 'rt-kind', text: 'Colony building' })),
        h('div', { class: 'rt-tip-stats', text: `${b.description} Cost ${ICON.cost} ${b.cost}${b.upkeep ? ` · upkeep ${ICON.credits} ${b.upkeep}/turn` : ''}` }),
      ));
    }
    for (const prj of t.unlocks.projects ?? []) {
      const pr = PROJECTS[prj]; if (!pr) continue; n++;
      sec.appendChild(h('div', { class: 'rt-tip-unlock' },
        h('div', { class: 'rt-tip-uname' }, icon('project', '#ffd166', 13), ` ${pr.name}`, h('span', { class: 'rt-kind', text: 'Megaproject' })),
        h('div', { class: 'rt-tip-stats', text: `${pr.description} Cost ${ICON.cost} ${fmt(pr.cost)} production.` }),
      ));
    }
    const all = describeUnlocks(t);
    for (const line of all.slice(n)) {
      sec.appendChild(h('div', { class: 'rt-tip-bonus' }, icon('bonus', '#5fe08a', 11), h('span', { text: `${line} — for your whole empire` })));
      n++;
    }
    if (n) out.appendChild(sec);

    const leads = TECH_LIST.filter((x) => x.prereqs.includes(id));
    if (leads.length) {
      out.appendChild(h('div', { class: 'rt-tip-sec' }, h('h4', { text: 'Leads to' }),
        h('div', { class: 'rt-tip-note', text: leads.map((x) => x.name).join(' · ') })));
    }

    const foot: Record<CardState, string> = {
      researched: 'You already know this technology.',
      current: 'Click to stop researching it (progress is kept).',
      queued: 'Click to remove it from your plan.',
      available: 'Click to research now · Shift+click to add to the queue',
      locked: 'Click to research it — the missing prerequisites are queued first.',
    };
    out.appendChild(h('div', { class: 'rt-tip-foot', text: foot[st] }));
    return out;
  }

  // ───────────────────────────── actions ─────────────────────────────
  function onCardClick(id: TechId, shift: boolean): void {
    if (suppressClick || !ui.state) return;
    const t = TECHS[id];
    const p = me();
    const st = stateOf(id);
    if (st === 'researched') {
      ui.audio.play('error');
      ui.toast(`${t.name} is already researched.`, 'info');
      return;
    }
    if (st === 'current' || st === 'queued') { removeFromPlan(id); return; }
    const chain = researchChain(p, id);
    const before = plan();
    const added = chain.filter((c) => !before.includes(c));
    const points = chain.reduce((a, c) => a + remaining(c), 0);
    const ok = shift ? queueResearch(ui.game, HUMAN, id) : setResearch(ui.game, HUMAN, id);
    if (!ok) { ui.audio.play('error'); ui.toast(`${t.name} cannot be researched.`, 'bad'); return; }
    ui.audio.play('click');
    const turns = turnsFor(points);
    const when = isFinite(turns) ? `about ${turnsText(turns)}` : 'no research income yet';
    const many = chain.length > 1 ? `${chain.length} techs, ` : '';
    if (shift && before.length > 0) {
      const extra = added.length > 1 ? ` (+${added.length - 1} prerequisite${added.length > 2 ? 's' : ''})` : '';
      ui.toast(`Added ${t.name} to the research queue${extra}`, 'good');
    } else {
      ui.toast(`Researching ${t.name} (${many}${when})`, 'good');
    }
    ui.emit('hint', 'research-set');
    flashChain(chain);
    hideTip(); hoverId = null;
    ui.refresh();
    update();
  }

  function removeFromPlan(id: TechId): void {
    const before = plan().length;
    if (!unqueueResearch(ui.game, HUMAN, id)) { ui.audio.play('error'); return; }
    const removed = before - plan().length;
    ui.audio.play('click');
    ui.toast(removed > 1
      ? `Removed ${TECHS[id].name} and ${removed - 1} tech${removed > 2 ? 's' : ''} that needed it`
      : `Removed ${TECHS[id].name} from your research plan`, 'info');
    hideTip(); hoverId = null;
    ui.refresh();
    update();
  }

  function scrollToTech(id: TechId): void {
    const cell = layout[id]; if (!cell) return;
    scroll.scrollTo({ left: Math.max(0, cardX(cell.col) - scroll.clientWidth / 2 + CARD_W / 2), behavior: 'smooth' });
    const c = cards.get(id);
    if (c) { c.el.classList.remove('ping'); void c.el.offsetWidth; c.el.classList.add('ping'); }
  }

  // ───────────────────────────── side strip ─────────────────────────────
  function renderSide(): void {
    const p = me();
    const r = rpt();
    const pl = plan();
    const cur = p.research.current;
    const done = p.research.researched.filter((id) => TECHS[id]).length;

    const income = h('div', { class: 'rs-income' },
      h('div', { class: 'rs-income-num' }, h('span', { class: 'c-research', text: ICON.research }), ` +${fmt(r)}`),
      h('div', { class: 'rs-income-label' }, 'research per turn', h('br'),
        h('span', { class: 'faint', text: 'from your colonies and Research Labs' })),
    );

    let now: HTMLElement;
    if (cur && TECHS[cur]) {
      const t = TECHS[cur];
      const prog = p.research.progress;
      const turns = turnsFor(remaining(cur));
      now = h('div', { class: 'rs-now', dataset: { tech: cur }, onclick: () => scrollToTech(cur) },
        h('div', { class: 'spread' },
          h('div', { class: 'rs-now-name', text: t.name }),
          h('button', { class: 'btn btn-ghost btn-small icon-btn rs-x', attrs: { 'aria-label': `Stop researching ${t.name}`, 'data-action': 'stop' },
            onclick: (ev: MouseEvent) => { ev.stopPropagation(); removeFromPlan(cur); } }, icon('close', undefined, 10)),
        ),
        h('div', { class: 'progress rs-progress' }, h('span', { style: `width:${Math.min(100, (prog / t.cost) * 100)}%` })),
        h('div', { class: 'spread rs-now-meta' },
          h('span', { class: 'mono', text: `${fmt(Math.floor(prog))} / ${fmt(t.cost)}` }),
          h('span', { class: isFinite(turns) ? 'rs-turns' : 'rs-turns bad', text: isFinite(turns) ? `${ICON.turn} ${turnsText(turns)}` : 'No research income' }),
        ),
        h('div', { class: 'rs-now-unlocks', text: describeUnlocks(t).join(' · ') }),
      );
    } else {
      const any = TECH_LIST.some((t) => canResearch(p, t.id));
      now = h('div', { class: `rs-idle${any ? '' : ' all-done'}` },
        any
          ? [h('div', { class: 'rs-idle-title', text: `${ICON.warning} Nothing selected` }),
            h('div', { text: 'Your scientists are idle and research points are being wasted. Click any bright card in the tree to begin.' })]
          : [h('div', { class: 'rs-idle-title', text: 'All technologies researched' }), h('div', { text: 'There is nothing left to discover.' })],
      );
    }

    const queue = h('div', { class: 'rs-queue' });
    let acc = cur ? remaining(cur) : 0;
    p.research.queue.forEach((id, i) => {
      const t = TECHS[id]; if (!t) return;
      acc += remaining(id);
      const turns = turnsFor(acc);
      queue.appendChild(h('div', { class: 'rs-qitem', dataset: { tech: id }, onclick: () => scrollToTech(id) },
        h('span', { class: 'rs-qnum', text: String(i + 2) }),
        h('span', { class: 'rs-qname grow', text: t.name }),
        h('span', { class: 'rs-qmeta', text: isFinite(turns) ? `in ${turnsText(turns)}` : '—' }),
        h('button', { class: 'btn btn-ghost btn-small icon-btn rs-x', attrs: { 'aria-label': `Remove ${t.name} from the queue`, 'data-action': 'unqueue' },
          onclick: (ev: MouseEvent) => { ev.stopPropagation(); removeFromPlan(id); } }, icon('close', undefined, 10)),
      ));
    });
    if (!p.research.queue.length) {
      queue.appendChild(h('div', { class: 'rs-empty' }, 'The queue is empty. ', h('span', { class: 'kbd', text: 'Shift' }), ' + click a tech to line it up next.'));
    }

    const total = pl.reduce((a, id) => a + remaining(id), 0);
    const totalTurns = turnsFor(total);
    const foot = pl.length
      ? h('div', { class: 'spread rs-total' },
        h('span', { class: 'rs-total-text', text: `${pl.length} tech${pl.length === 1 ? '' : 's'} · ${isFinite(totalTurns) ? `about ${turnsText(totalTurns)}` : 'no research income'}` }),
        h('button', { class: 'btn btn-ghost btn-small', attrs: { 'data-action': 'clear' },
          onclick: () => { clearResearch(ui.game, HUMAN); ui.audio.play('click'); ui.toast('Research plan cleared', 'info'); ui.refresh(); update(); } }, 'Clear all'),
      )
      : null;

    setChildren(side,
      h('div', { class: 'panel rs-panel' },
        h('div', { class: 'panel-title' }, h('span', { text: 'Your research' }), h('span', { class: 'rs-known', text: `${done} / ${TECH_LIST.length} known` })),
        h('div', { class: 'panel-body rs-body' },
          income,
          h('div', { class: 'sc-section-title', text: 'Now researching' }),
          now,
          h('div', { class: 'sc-section-title', text: `Up next${p.research.queue.length ? ` (${p.research.queue.length})` : ''}` }),
          queue,
          foot,
        ),
      ),
      h('div', { class: 'panel rs-help' },
        h('div', { class: 'panel-body' },
          h('div', { class: 'rs-how' },
            h('div', {}, h('span', { class: 'kbd', text: 'Click' }), ' a tech to research it now'),
            h('div', {}, h('span', { class: 'kbd', text: 'Shift' }), ' + ', h('span', { class: 'kbd', text: 'Click' }), ' to add it to the queue'),
            h('div', {}, h('span', { class: 'kbd', text: 'Click' }), ' a planned tech again to remove it'),
            h('div', { class: 'faint', text: 'Missing prerequisites are added for you. Hover a card for details; drag or scroll to move around.' }),
          ),
        ),
      ),
    );
  }

  function legend(): HTMLElement {
    const item = (cls: string, label: string, inner?: HTMLElement | string): HTMLElement =>
      h('span', { class: 'rl-item' }, h('span', { class: `rl-swatch ${cls}` }, inner ?? null), label);
    return h('div', { class: 'rt-legend' },
      item('st-researched', 'Researched', icon('check', undefined, 9)),
      item('st-current', 'Researching now'),
      item('st-queued', 'Queued (in this order)', '2'),
      item('st-available', 'Available'),
      item('st-locked', 'Locked', icon('lock', undefined, 8)),
      h('span', { class: 'rl-sep' }),
      h('span', { class: 'rl-item' }, icon('star', '#ffd166', 12), 'Final tech (Science victory)'),
    );
  }

  // ───────────────────────────── screen ─────────────────────────────
  return {
    mount(el) {
      root = el;
      if (!ui.state) { el.appendChild(screenHeader(ui, 'Research', 'Start a game to see the technology tree.')); return; }
      build();
      scroll = h('div', { class: 'rt-scroll' }, canvas);
      side = h('div', { class: 'rs-side' });
      el.append(
        screenHeader(ui, 'Research', 'Choose what your scientists work on. New technology unlocks weapons, hulls, buildings and empire-wide bonuses.'),
        h('div', { class: 'rt-layout' },
          h('div', { class: 'rt-main' }, scroll, legend()),
          side,
        ),
      );

      // wheel → horizontal scroll when the tree does not overflow vertically
      const onWheel = (ev: WheelEvent): void => {
        if (ev.ctrlKey) return;
        const vertical = scroll.scrollHeight > scroll.clientHeight + 1;
        if (vertical && !ev.shiftKey) return;
        if (Math.abs(ev.deltaY) <= Math.abs(ev.deltaX)) return;
        ev.preventDefault();
        scroll.scrollLeft += ev.deltaY;
        if (hoverId) { hoverId = null; hideTip(); applyHighlight(); }
      };
      scroll.addEventListener('wheel', onWheel, { passive: false });

      // drag to pan
      let drag: { x: number; y: number; left: number; top: number; moved: boolean } | null = null;
      const onDown = (ev: PointerEvent): void => {
        if (ev.button !== 0) return;
        drag = { x: ev.clientX, y: ev.clientY, left: scroll.scrollLeft, top: scroll.scrollTop, moved: false };
      };
      const onMove = (ev: PointerEvent): void => {
        if (!drag) return;
        const dx = ev.clientX - drag.x; const dy = ev.clientY - drag.y;
        if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 6) return;
        if (!drag.moved) { drag.moved = true; scroll.classList.add('dragging'); hideTip(); }
        scroll.scrollLeft = drag.left - dx;
        scroll.scrollTop = drag.top - dy;
      };
      const onUp = (): void => {
        if (drag?.moved) { suppressClick = true; window.setTimeout(() => { suppressClick = false; }, 0); }
        drag = null;
        scroll.classList.remove('dragging');
      };
      scroll.addEventListener('pointerdown', onDown);
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      const onScroll = (): void => { if (hoverId && !scroll.classList.contains('dragging')) hideTip(); };
      scroll.addEventListener('scroll', onScroll);
      cleanup = [
        () => window.removeEventListener('pointermove', onMove),
        () => window.removeEventListener('pointerup', onUp),
        () => window.removeEventListener('pointercancel', onUp),
      ];

      applyLayout();
      update();
      resizeObs = new ResizeObserver(() => { if (root) applyLayout(); });
      resizeObs.observe(scroll);

      // bring the research frontier into view
      const p = me();
      const cur = p.research.current;
      const frontier = (cur && layout[cur] ? [cur] : TECH_LIST.filter((t) => canResearch(p, t.id)).map((t) => t.id))
        .filter((x): x is TechId => !!x && !!layout[x]);
      if (frontier.length) {
        const minCol = Math.min(...frontier.map((id) => layout[id].col));
        scroll.scrollLeft = Math.max(0, (minCol - 1) * COL_W - 20);
      }
    },
    unmount() {
      window.clearTimeout(flashTimer);
      resizeObs?.disconnect(); resizeObs = null;
      cleanup.forEach((fn) => fn()); cleanup = [];
      hideTip();
      hoverId = null;
      root = null;
    },
    onStateChange() { if (root && ui.state) update(); },
  };
}
