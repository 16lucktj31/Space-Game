/** Colony panel (right side): the selected star system — planets, yields, buildings and the build queue. */
import { BUILDINGS } from '../../core/data/buildings';
import { HULLS } from '../../core/data/hulls';
import { PERSONALITIES } from '../../core/data/rules';
import { computeStats } from '../../core/designs';
import { getStatus } from '../../core/diplomacy';
import {
  buildOptions, CAPITAL_YIELDS, colonyYields, dequeue, enqueue, hasShipyard, maxBuildingSlots, moveQueueItem, platformCount,
  queueItemName, queueItemTurns, rushCost, rushItem, MAX_QUEUE_LENGTH, type BuildOption,
} from '../../core/economy';
import { canClaim, claimSystem } from '../../core/movement';
import { playerBonuses } from '../../core/research';
import { fleetsAt, getDesign } from '../../core/state';
import { HUMAN, type GameState, type Id, type PlanetType, type QueueItem, type QueueKind, type StarSystem, type Yields } from '../../core/types';
import { isExplored, isVisible } from '../../core/visibility';
import type { UI } from '../app';
import { fmt, h, ICON } from '../dom';
import { designCard, weaponPips } from './shipInfo';
import { btn, cap, icon, plural, progressBar, refuse, smartRender, tip, tipBox, tipRow, turnsText, type SvgName } from './util';

const PLANET: Record<PlanetType, { name: string; color: string; blurb: string }> = {
  terran: { name: 'Terran', color: '#5fd38a', blurb: 'A lush, Earth-like world. Good at everything.' },
  ocean: { name: 'Ocean', color: '#4db8ff', blurb: 'A water world. Rich in trade and science.' },
  desert: { name: 'Desert', color: '#e8c27a', blurb: 'A dry, mineral-rich world.' },
  ice: { name: 'Ice', color: '#bfe9ff', blurb: 'A frozen world. Good for research outposts.' },
  volcanic: { name: 'Volcanic', color: '#ff7a4d', blurb: 'A molten world. Excellent for heavy industry.' },
  barren: { name: 'Barren', color: '#9aa3b2', blurb: 'An airless rock. Little to offer but minerals.' },
  gas: { name: 'Gas giant', color: '#d3a6ff', blurb: 'A gas giant. Fuel harvesting brings in credits.' },
};
const SIZE = ['', 'Small', 'Medium', 'Large'];
const KIND_ICON: Record<QueueKind, SvgName> = { ship: 'ship', building: 'building', project: 'project' };
type Tab = 'ship' | 'building' | 'project';

const yieldSpans = (y: Yields, zero = false): HTMLElement =>
  h('span', { class: 'yields' },
    (zero || y.credits !== 0) && h('span', { class: 'c-credits', text: `${ICON.credits} ${fmt(y.credits)}` }),
    (zero || y.production !== 0) && h('span', { class: 'c-production', text: `${ICON.production} ${fmt(y.production)}` }),
    (zero || y.research !== 0) && h('span', { class: 'c-research', text: `${ICON.research} ${fmt(y.research)}` }));

function planetYields(sys: StarSystem): Yields {
  const y: Yields = { credits: 0, production: 0, research: 0 };
  for (const p of sys.planets) { y.credits += p.yields.credits; y.production += p.yields.production; y.research += p.yields.research; }
  return y;
}

export function initColonyPanel(ui: UI, root: HTMLElement): void {
  let tab: Tab = 'building';
  let tabFor: Id | null = null;
  let shown = false;

  const systemOf = (): StarSystem | null => {
    const g = ui.state;
    const id = ui.selection.systemId;
    return g && id ? g.systems[id] ?? null : null;
  };

  function signature(): string {
    const g = ui.state;
    const sys = systemOf();
    if (!g || !sys) return '';
    const me = g.players[HUMAN];
    const visible = isVisible(g, HUMAN, sys.hex);
    if (sys.owner !== HUMAN) {
      const intel = me.systemIntel[sys.id];
      const claimer = fleetsAt(g, sys.hex).find((f) => f.owner === HUMAN && canClaim(g, f.id));
      return ['x', sys.id, visible, visible ? sys.owner : intel?.owner, intel?.turn, isExplored(g, HUMAN, sys.hex), claimer?.id,
        sys.owner !== null && visible ? getStatus(g, HUMAN, sys.owner) : '', visible && sys.colony ? sys.colony.buildings.length : 0, g.turn].join('|');
    }
    const c = sys.colony!;
    const y = colonyYields(g, sys.id);
    return ['own', sys.id, sys.name, tab, c.buildings.join(','), c.queue.map((q) => `${q.id}:${Math.floor(q.progress)}:${q.cost}`).join(','),
      Math.floor(me.credits), y.credits, y.production, y.research, maxBuildingSlots(g, sys),
      me.designs.map((d) => `${d.id}${d.retired ? 'r' : ''}`).join(','), me.unlockedBuildings.length, me.unlockedHulls.length, me.unlockedProjects.length,
      g.phase, ui.busy, g.turn].join('|');
  }

  const locked = (g: GameState): string | null => (ui.busy ? 'Wait until the turn has finished processing' : g.phase === 'gameover' ? 'The game is over' : null);

  // ── queue actions ──
  function add(sys: StarSystem, opt: BuildOption): void {
    const g = ui.game;
    const why = locked(g);
    if (why) { refuse(ui, why); return; }
    if (!opt.available) { refuse(ui, `Cannot build ${opt.name}: ${explain(opt.reason)}`); return; }
    if (!enqueue(g, sys.id, opt.kind, opt.ref)) { refuse(ui, `${opt.name} could not be added to the queue`); return; }
    ui.audio.play('click');
    ui.emit('hint', 'queue-added');
    ui.refresh();
  }
  function explain(reason?: string): string {
    switch (reason) {
      case 'Needs a Shipyard': return 'this colony needs a Shipyard first (see the Buildings tab)';
      case 'No free building slots': return 'every building slot of this colony is used or already reserved by the queue';
      case 'Maximum built': return 'this colony already has as many of these as it can hold';
      case 'Queue is full': return `the build queue is full (${MAX_QUEUE_LENGTH} items)`;
      case 'Already under construction': return 'it is already being built in one of your colonies';
      default: return (reason ?? 'not available').toLowerCase();
    }
  }
  function rush(sys: StarSystem, item: QueueItem): void {
    const g = ui.game;
    const why = locked(g);
    if (why) { refuse(ui, why); return; }
    const price = rushCost(g, sys.id, item.id);
    const name = queueItemName(g, item.kind, item.ref);
    if (!isFinite(price)) { refuse(ui, `${name} is a megaproject and cannot be rushed`); return; }
    if (g.players[HUMAN].credits < price) { refuse(ui, `Not enough credits to rush ${name}: it costs ${fmt(price)}, you have ${fmt(Math.floor(g.players[HUMAN].credits))}`); return; }
    if (!rushItem(g, sys.id, item.id)) { refuse(ui, `${name} can no longer be built here, so it cannot be rushed. Remove it from the queue.`); return; }
    ui.audio.play('build_done');
    ui.toast(`${name} completed at ${sys.name} for ${fmt(price)} credits`, 'good');
    ui.emit('hint', 'queue-rushed');
    ui.refresh();
  }

  // ── own colony ──
  function yieldChip(g: GameState, sys: StarSystem, res: keyof Yields, total: number, label: string): HTMLElement {
    const el = h('div', { class: `cp-yield c-${res}` }, h('span', { class: 'cp-yield-ico', text: ICON[res] }), h('b', { class: 'mono', text: `+${fmt(total)}` }), h('span', { class: 'cp-yield-label', text: label }));
    tip(el, () => {
      const c = sys.colony; if (!c) return null;
      const planets = sys.planets.reduce((a, p) => a + p.yields[res], 0);
      let flat = 0; let pctB = 0;
      for (const b of c.buildings) { flat += BUILDINGS[b]?.yields?.[res] ?? 0; pctB += BUILDINGS[b]?.yieldPct?.[res] ?? 0; }
      const bonus = playerBonuses(g, HUMAN);
      const pctT = res === 'credits' ? bonus.creditsPct : res === 'production' ? bonus.productionPct : bonus.researchPct;
      return tipBox(`${label} at ${sys.name}`,
        tipRow('Planets', `+${fmt(planets)}`),
        c.isCapital && tipRow('Capital bonus', `+${fmt(CAPITAL_YIELDS[res])}`),
        flat !== 0 && tipRow('Buildings', `+${fmt(flat)}`),
        pctB !== 0 && tipRow('Building bonus', `+${pctB}%`),
        pctT !== 0 && tipRow('Technology bonus', `+${pctT}%`),
        h('div', { class: 'divider' }),
        tipRow('Total per turn', `+${fmt(total)}`, `c-${res}`),
        res === 'production' && h('div', { class: 'faint tip-para', text: 'Production goes into this colony\'s build queue. With an empty queue it becomes credits at 4 → 1.' }),
        res === 'credits' && h('div', { class: 'faint tip-para', text: 'Before upkeep. Upkeep for ships and buildings is paid from the empire treasury.' }));
    });
    return el;
  }

  function queueRow(g: GameState, sys: StarSystem, item: QueueItem, idx: number, n: number): HTMLElement {
    const name = queueItemName(g, item.kind, item.ref);
    const turns = queueItemTurns(g, sys.id, item.id);
    const price = rushCost(g, sys.id, item.id);
    const canRush = isFinite(price) && g.players[HUMAN].credits >= price;
    const mini = (ico: SvgName, label: string, fn: () => void, disabled = false) => {
      const b = h('button', { class: 'q-btn', type: 'button', disabled, attrs: { 'aria-label': label }, onclick: () => { ui.audio.play('click'); fn(); ui.refresh(); } }, icon(ico));
      tip(b, label);
      return b;
    };
    const rushBtn = btn(ui, isFinite(price) ? `Rush ${fmt(price)}${ICON.credits}` : 'No rush', () => rush(sys, item), { class: `btn-small q-rush ${canRush ? '' : 'btn-dim'}`, sfx: null,
      tip: () => (isFinite(price)
        ? tipBox('Rush', `Pay ${fmt(price)} credits to finish ${name} right now (2 credits for each missing production point).`,
          !canRush && h('div', { class: 'bad tip-para', text: `You only have ${fmt(Math.floor(g.players[HUMAN].credits))} credits.` }))
        : tipBox('Cannot be rushed', 'Megaprojects have to be built the slow way.')) });
    if (!canRush) rushBtn.classList.add('is-disabled');
    return h('div', { class: `q-item ${idx === 0 ? 'q-current' : ''}`, dataset: { id: item.id } },
      h('div', { class: 'q-top' },
        h('span', { class: 'q-num mono', text: String(idx + 1) }),
        icon(KIND_ICON[item.kind], 'q-kind'),
        h('span', { class: 'q-name grow', text: name }),
        h('span', { class: 'q-turns mono', text: `${ICON.turn} ${isFinite(turns) ? turns : '∞'}` }),
        mini('up', 'Move earlier in the queue', () => moveQueueItem(g, sys.id, item.id, -1), idx === 0),
        mini('down', 'Move later in the queue', () => moveQueueItem(g, sys.id, item.id, 1), idx === n - 1),
        mini('close', item.progress > 0 ? 'Remove from the queue (the production already spent on it is lost)' : 'Remove from the queue', () => dequeue(g, sys.id, item.id))),
      h('div', { class: 'q-bottom' },
        tip(progressBar(item.progress / Math.max(1, item.cost), 'q-bar'), `${fmt(Math.floor(item.progress))} of ${fmt(item.cost)} production done`),
        h('span', { class: 'q-progress mono dim', text: `${fmt(Math.floor(item.progress))}/${fmt(item.cost)}` }),
        rushBtn));
  }

  function optionRow(g: GameState, sys: StarSystem, opt: BuildOption): HTMLElement {
    const right = h('div', { class: 'opt-cost mono' }, h('span', { class: 'c-production', text: `${ICON.production} ${fmt(opt.cost)}` }), h('span', { class: 'dim', text: `${ICON.turn} ${isFinite(opt.turns) ? opt.turns : '∞'}` }));
    let extra: Node | null = null;
    let tipFn: () => Node | null;
    if (opt.kind === 'ship') {
      const d = getDesign(g, opt.ref);
      const st = d ? computeStats(d) : null;
      extra = st ? h('div', { class: 'opt-ship' }, h('span', { class: 'badge', text: HULLS[st.hullId]?.name ?? cap(st.hullId) }), weaponPips(st, false),
        h('span', { class: 'opt-stats dim mono', text: `${ICON.hull}${st.hull} ${ICON.armour}${st.armour} ${ICON.shields}${st.shields} ${ICON.speed}${st.speed}` })) : null;
      tipFn = () => (d && st ? h('div', {}, designCard(d, st), costLine(opt, st.upkeep)) : null);
    } else if (opt.kind === 'building') {
      const def = BUILDINGS[opt.ref];
      const have = sys.colony?.buildings.filter((b) => b === opt.ref).length ?? 0;
      extra = def && def.maxPerColony > 1 ? h('div', { class: 'opt-ship' }, h('span', { class: 'dim', text: `Built here: ${have} of ${def.maxPerColony}` })) : null;
      tipFn = () => tipBox(opt.name, opt.description, costLine(opt, def?.upkeep ?? 0), def && h('div', { class: 'faint tip-para', text: `Uses one building slot. At most ${def.maxPerColony} per colony.` }));
    } else {
      tipFn = () => tipBox(opt.name, opt.description, costLine(opt, 0), h('div', { class: 'faint tip-para', text: 'A megaproject. It cannot be rushed with credits.' }));
    }
    const row = h('div', { class: `list-item opt ${opt.available ? '' : 'disabled'}`, dataset: { ref: opt.ref, kind: opt.kind }, attrs: { role: 'button', tabindex: 0 }, onclick: () => add(sys, opt) },
      h('div', { class: 'opt-main' },
        h('div', { class: 'opt-title' }, icon(KIND_ICON[opt.kind], 'q-kind'), h('b', { text: opt.name }), !opt.available && h('span', { class: 'badge badge-warn', text: opt.reason ?? 'Unavailable' })),
        extra,
        h('div', { class: 'opt-desc dim', text: opt.kind === 'ship' ? (HULLS[getDesign(g, opt.ref)?.hullId ?? 'scout']?.description ?? '') : opt.description })),
      right);
    tip(row, () => {
      const body = tipFn();
      if (!body) return null;
      if (!opt.available) body.appendChild(h('div', { class: 'bad tip-para', text: `Not available: ${explain(opt.reason)}.` }));
      else body.appendChild(h('div', { class: 'faint tip-para', text: 'Click to add it to the build queue.' }));
      return body;
    });
    return row;
  }
  const costLine = (opt: BuildOption, upkeep: number): HTMLElement =>
    h('div', { class: 'tip-para' }, tipRow('Cost', `${ICON.production} ${fmt(opt.cost)} production`), tipRow('Time here', turnsText(opt.turns)), tipRow('Upkeep', upkeep ? `${fmt(upkeep)} ${ICON.credits} per turn` : 'none'));

  function ownColony(g: GameState, sys: StarSystem): (Node | null)[] {
    const c = sys.colony!;
    if (tabFor !== sys.id) { tabFor = sys.id; tab = hasShipyard(sys) && c.buildings.length >= 2 ? 'ship' : 'building'; }
    const y = colonyYields(g, sys.id);
    const slots = maxBuildingSlots(g, sys);
    const options = buildOptions(g, sys.id);
    const counts: Record<string, number> = {};
    for (const b of c.buildings) counts[b] = (counts[b] ?? 0) + 1;
    const platforms = platformCount(sys);

    const buildingChips = Object.entries(counts).map(([id, n]) => {
      const def = BUILDINGS[id];
      const chip = h('span', { class: 'b-chip' }, h('span', { text: def?.name ?? id }), n > 1 ? h('b', { class: 'mono', text: `×${n}` }) : null);
      tip(chip, () => tipBox(def?.name ?? id, def?.description ?? '', def && tipRow('Upkeep', def.upkeep ? `${def.upkeep * n} ${ICON.credits} per turn` : 'none'), n > 1 && tipRow('Built here', String(n))));
      return chip;
    });

    const tabs: { id: Tab; label: string; ico: SvgName }[] = [
      { id: 'ship', label: 'Ships', ico: 'ship' }, { id: 'building', label: 'Buildings', ico: 'building' }, { id: 'project', label: 'Projects', ico: 'project' },
    ];
    const tabOpts = options.filter((o) => o.kind === tab).sort((a, b) => Number(b.available) - Number(a.available));
    const queuedSlots = c.queue.filter((q) => q.kind === 'building').length;

    return [
      h('div', { class: 'cp-scroll', dataset: { scroll: 'colony' } },
        section('Planets', null,
          h('div', { class: 'planets' }, sys.planets.map((p) => planetRow(p)))),
        section('Output per turn', null,
          h('div', { class: 'cp-yields' },
            yieldChip(g, sys, 'credits', y.credits, 'Credits'), yieldChip(g, sys, 'production', y.production, 'Production'), yieldChip(g, sys, 'research', y.research, 'Research'))),
        section('Buildings', tip(h('span', { class: `badge ${c.buildings.length + queuedSlots >= slots ? 'badge-warn' : ''}`, text: `${c.buildings.length} / ${slots} slots` }),
          `Each building uses one slot. This colony has ${slots} slots: 2 plus the sizes of its planets (and any technology bonuses).${queuedSlots ? ` ${plural(queuedSlots, 'more slot')} reserved by the build queue.` : ''}`),
          h('div', { class: 'b-chips' }, buildingChips.length ? buildingChips : h('span', { class: 'faint', text: 'No buildings yet.' })),
          platforms > 0 ? h('div', { class: 'dim cp-note', text: `${ICON.armour} ${plural(platforms, 'defence platform')} will fight if this colony is attacked.` }) : null),
        section('Build queue', h('span', { class: 'badge', text: `${c.queue.length} / ${MAX_QUEUE_LENGTH}` }),
          c.queue.length === 0
            ? h('div', { class: 'q-empty' }, icon('alert'), h('div', {}, h('b', { text: 'Nothing is being built.' }), h('div', { class: 'dim', text: `This colony's production is being converted to credits (4 → 1). Pick something below.` })))
            : h('div', { class: 'queue', id: 'build-queue' }, c.queue.map((q, i) => queueRow(g, sys, q, i, c.queue.length)))),
        section('Add to queue', null,
          h('div', { class: 'tabs', id: 'build-tabs' }, tabs.map((t) => {
            const n = options.filter((o) => o.kind === t.id).length;
            return h('button', { class: `tab ${tab === t.id ? 'active' : ''}`, type: 'button', dataset: { tab: t.id }, onclick: () => { ui.audio.play('click'); tab = t.id; render.update(); } }, icon(t.ico), ` ${t.label}`, h('span', { class: 'tab-n', text: String(n) }));
          })),
          tab === 'ship' && !hasShipyard(sys) ? h('div', { class: 'cp-warn' }, icon('alert'), h('span', { text: 'This colony needs a Shipyard before it can build ships. You will find it in the Buildings tab.' })) : null,
          h('div', { class: 'opts', id: 'build-options' },
            tabOpts.map((o) => optionRow(g, sys, o)),
            tabOpts.length === 0 ? h('div', { class: 'faint opt-none', text: tab === 'project'
              ? 'No megaprojects available yet. Research Dyson Theory (the last Special technology) to unlock the Dyson Sphere.'
              : 'Nothing available.' }) : null),
          tab === 'ship' ? h('button', { class: 'link-btn cp-design-link', type: 'button', onclick: () => { ui.audio.play('click'); ui.openScreen('designer'); } }, icon('designer'), ' Design new ship…') : null)),
    ];
  }

  function planetRow(p: StarSystem['planets'][number]): HTMLElement {
    const info = PLANET[p.type] ?? { name: cap(p.type), color: '#aaa', blurb: '' };
    const row = h('div', { class: 'planet' },
      h('span', { class: `planet-dot size-${p.size}`, style: `background: radial-gradient(circle at 32% 30%, #fff8, ${info.color} 45%, #0008 110%); box-shadow: 0 0 8px ${info.color}66` }),
      h('div', { class: 'grow planet-text' }, h('b', { text: p.name }), h('span', { class: 'dim', text: `${SIZE[p.size] ?? ''} ${info.name.toLowerCase()} world` })),
      yieldSpans(p.yields));
    tip(row, () => tipBox(p.name, info.blurb, tipRow('Size', `${SIZE[p.size]} (${plural(p.size, 'building slot')})`),
      tipRow('Gives each turn', yieldSpans(p.yields, true))));
    return row;
  }

  function section(title: string, aside: Node | null, ...body: (Node | null | false)[]): HTMLElement {
    return h('section', { class: 'cp-section' }, h('div', { class: 'cp-section-head' }, h('h4', { text: title }), aside), body);
  }

  // ── systems that are not ours ──
  function otherSystem(g: GameState, sys: StarSystem): (Node | null)[] {
    const me = g.players[HUMAN];
    const visible = isVisible(g, HUMAN, sys.hex);
    const explored = visible || isExplored(g, HUMAN, sys.hex);
    const intel = me.systemIntel[sys.id];
    if (!explored && !intel) {
      return [h('div', { class: 'cp-scroll' }, h('div', { class: 'cp-fog' }, icon('eye'), h('div', {}, h('b', { text: 'Unexplored system' }), h('div', { class: 'dim', text: 'Nobody from your empire has been here yet. Send a scout to find out what is in orbit.' }))))];
    }
    // never leak live data through the fog: use what we last saw
    let knownOwner = visible ? sys.owner : intel?.owner ?? null;
    if (knownOwner === HUMAN) knownOwner = sys.owner; // we lost it — we were told who took it
    const owner = knownOwner !== null && knownOwner !== HUMAN ? g.players[knownOwner] : null;
    const py = planetYields(sys);
    const slots = maxBuildingSlots(g, { ...sys, owner: null });
    const planets = section('Planets', null, h('div', { class: 'planets' }, sys.planets.map((p) => planetRow(p))));
    const fogNote = !visible
      ? h('div', { class: 'cp-fog' }, icon('eye'), h('div', {}, h('b', { text: 'Out of sensor range' }),
        h('div', { class: 'dim', text: intel ? `You are seeing what your ships last reported on turn ${intel.turn}. Things may have changed since.` : 'You have no recent report from this system.' })))
      : null;

    if (!owner) {
      const claimer = fleetsAt(g, sys.hex).find((f) => f.owner === HUMAN && canClaim(g, f.id));
      return [h('div', { class: 'cp-scroll', dataset: { scroll: 'colony' } },
        fogNote,
        h('div', { class: 'cp-status' }, h('span', { class: 'badge badge-good', text: visible ? 'Unclaimed' : 'Unclaimed when last seen' })),
        planets,
        section('If you colonise it', null,
          h('div', { class: 'cp-yields' },
            potential('credits', py.credits, 'Credits'), potential('production', py.production, 'Production'), potential('research', py.research, 'Research')),
          h('div', { class: 'dim cp-note', text: `Room for ${slots} buildings.` })),
        claimer
          ? h('div', { class: 'cp-claim' }, btn(ui, [icon('flag'), ` Claim ${sys.name}`], () => {
            if (ui.busy || g.phase !== 'player') { refuse(ui, 'You cannot give orders right now'); return; }
            if (!claimSystem(g, claimer.id)) { refuse(ui, 'This system cannot be claimed'); return; }
            ui.audio.play('claim'); ui.toast(`${sys.name} is now your colony`, 'good'); ui.emit('hint', 'system-claimed'); ui.refresh();
          }, { class: 'btn-primary btn-big', sfx: null, tip: 'Your Outpost Ship is in orbit. Claiming uses up the ship and founds a colony here.' }))
          : h('div', { class: 'cp-howto' }, icon('flag'), h('div', {}, h('b', { text: 'Send an Outpost Ship here to claim it' }),
            h('div', { class: 'dim', text: 'Build an Outpost Ship in a colony with a Shipyard, move it onto this system, then press "Claim" in the fleet panel.' }))))];
    }

    const rel = getStatus(g, HUMAN, owner.id);
    const relBadge = rel === 'war' ? h('span', { class: 'badge badge-bad', text: `${ICON.war} At war` }) : rel === 'pact' ? h('span', { class: 'badge badge-good', text: `${ICON.pact} Non-aggression pact` }) : h('span', { class: 'badge', text: `${ICON.peace} At peace` });
    const pers = owner.personality ? PERSONALITIES[owner.personality] : null;
    const isCapital = visible && !!sys.colony?.isCapital;
    const platforms = visible ? platformCount(sys) : 0;
    return [h('div', { class: 'cp-scroll', dataset: { scroll: 'colony' } },
      fogNote,
      h('div', { class: 'cp-owner' },
        h('span', { class: 'swatch', style: `color:${owner.color}` }),
        h('div', { class: 'grow' }, h('b', { text: owner.name }), h('div', { class: 'dim', text: `${visible ? 'Colony' : 'Colony when last seen'}${isCapital ? ' · their capital' : ''}${pers ? ` · ${pers.title}` : ''}` })),
        relBadge),
      pers ? h('div', { class: 'dim cp-note', text: pers.blurb }) : null,
      !owner.alive ? h('div', { class: 'warn cp-note', text: 'This faction has been eliminated.' }) : null,
      planets,
      visible ? section('Defences', null, h('div', { class: platforms ? 'warn' : 'dim', text: platforms ? `${ICON.armour} ${plural(platforms, 'defence platform')} in orbit. They fight alongside any fleets here.` : 'No defence platforms in orbit.' })) : null,
      h('div', { class: 'cp-howto' }, icon(rel === 'war' ? 'swords' : 'diplomacy'), h('div', {},
        h('b', { text: rel === 'war' ? 'You can capture this colony' : 'You are not at war' }),
        h('div', { class: 'dim', text: rel === 'war' ? 'Move an armed fleet onto this system. If you win the battle (or nobody defends it) the colony becomes yours.' : 'Colonies can only be captured in wartime. War is declared in the Diplomacy screen.' }),
        h('button', { class: 'link-btn', type: 'button', onclick: () => { ui.audio.play('click'); ui.openScreen('diplomacy'); } }, 'Open diplomacy'))))];
  }
  const potential = (res: keyof Yields, n: number, label: string): HTMLElement =>
    h('div', { class: `cp-yield c-${res}` }, h('span', { class: 'cp-yield-ico', text: ICON[res] }), h('b', { class: 'mono', text: `+${fmt(n)}` }), h('span', { class: 'cp-yield-label', text: label }));

  function build(): (Node | null)[] {
    const g = ui.state;
    const sys = systemOf();
    if (!g || !sys) return [];
    const own = sys.owner === HUMAN;
    const known = own || isVisible(g, HUMAN, sys.hex) || isExplored(g, HUMAN, sys.hex) || !!g.players[HUMAN].systemIntel[sys.id];
    const head = h('div', { class: 'cp-head' },
      h('span', { class: 'cp-star', style: `background: radial-gradient(circle, #fff, ${sys.starColor} 55%, transparent 72%); box-shadow: 0 0 14px ${sys.starColor}` }),
      h('div', { class: 'grow cp-title' },
        h('h2', {}, known ? sys.name : 'Unknown system', own && sys.colony?.isCapital ? tip(h('span', { class: 'cp-capital' }, icon('star')), 'Your capital. It gets bonus credits, production and research.') : null),
        h('div', { class: 'dim cp-sub', text: own ? (sys.colony?.isCapital ? 'Your capital colony' : `Your colony · founded turn ${sys.colony?.foundedTurn ?? '?'}`) : `Star system · hex ${sys.hex.q}, ${sys.hex.r}` })),
      tip(h('button', { class: 'x-btn', type: 'button', id: 'colony-close', attrs: { 'aria-label': 'Close the system panel' }, onclick: () => { ui.audio.play('close'); ui.select({ systemId: null }); } }, icon('close')), 'Close'));
    return [head, ...(own && sys.colony ? ownColony(g, sys) : otherSystem(g, sys))];
  }

  const render = smartRender(root, signature, build);
  function update(): void {
    const want = !!systemOf();
    if (want !== shown) {
      shown = want;
      root.classList.toggle('hidden', !want);
      root.parentElement?.classList.toggle('has-colony', want);
      if (want) { root.classList.remove('slide-in'); void root.offsetWidth; root.classList.add('slide-in'); }
    }
    if (want) render.update();
  }
  ui.on('selection', update);
  ui.on('state', update);
  ui.on('busy', update);
  ui.on('game', update);
  root.classList.add('hidden');
}
