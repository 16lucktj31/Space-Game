/** Fleet panel (bottom-centre): the selected fleet, its ships, and fleet orders (split, merge, claim, scrap). */
import { HULLS } from '../../core/data/hulls';
import { MOVE_COST } from '../../core/data/rules';
import { fleetPower, shipStats } from '../../core/designs';
import { getStatus } from '../../core/diplomacy';
import { key } from '../../core/hex';
import { canClaim, claimSystem, disbandShip, fleetSpeed, mergeFleets, pendingBattleOf, splitFleet } from '../../core/movement';
import { fleetsAt, fleetShips, getDesign, systemAt, tileAt } from '../../core/state';
import { HUMAN, type Fleet, type GameState, type Id, type Ship } from '../../core/types';
import { canSeeFleet, isExplored } from '../../core/visibility';
import type { UI } from '../app';
import { fmt, h, ICON } from '../dom';
import { designCard, weaponPips } from './shipInfo';
import { btn, cap, confirmDialog, hudExt, icon, kbd, plural, refuse, smartRender, tip, tipBox, turnsText } from './util';

const TERRAIN_NAME: Record<string, string> = { empty: 'Open space', system: 'Star system', nebula: 'Nebula', asteroids: 'Asteroid field', blackhole: 'Black hole' };

/** Turns until a fleet with a stored route arrives (estimate from known terrain). */
function etaTurns(g: GameState, fleet: Fleet): number {
  if (!fleet.path || fleet.path.length === 0) return 0;
  const speed = fleetSpeed(g, fleet);
  if (speed <= 0) return Infinity;
  let moves = fleet.movesLeft;
  let turns = 0;
  for (const hex of fleet.path) {
    const tile = g.tiles[key(hex)];
    const known = isExplored(g, fleet.owner, hex);
    const raw = tile && known ? MOVE_COST[tile.terrain] : 1;
    const cost = isFinite(raw) ? raw : 1;
    if (moves < cost) { turns += 1; moves = speed; }
    moves -= Math.min(cost, moves);
  }
  return Math.max(1, turns);
}

export function initFleetPanel(ui: UI, root: HTMLElement): void {
  let picked = new Set<Id>();
  let pickedFleet: Id | null = null;
  let infoShip: Id | null = null;
  let renaming = false;
  let shown = false;

  const fleetOf = (): Fleet | null => {
    const g = ui.state;
    const id = ui.selection.fleetId;
    if (!g || !id) return null;
    const f = g.fleets[id];
    if (!f) return null;
    if (f.owner !== HUMAN && !canSeeFleet(g, HUMAN, f)) return null;
    return f;
  };

  function placeName(g: GameState, fleet: Fleet): string {
    const sys = systemAt(g, fleet.hex);
    if (sys) return sys.name;
    return TERRAIN_NAME[tileAt(g, fleet.hex)?.terrain ?? 'empty'] ?? 'Open space';
  }

  function signature(): string {
    const g = ui.state;
    const f = fleetOf();
    if (!g || !f) return '';
    if (renaming) return 'renaming';
    const ships = fleetShips(g, f).map((s) => `${s.id}:${s.hull}:${s.armour}:${s.kills}:${s.designId}`).join(',');
    const others = fleetsAt(g, f.hex).filter((o) => o.owner === f.owner && o.id !== f.id).map((o) => `${o.id}:${o.name}:${o.shipIds.length}`).join(',');
    return [f.id, f.name, f.movesLeft, f.path?.length ?? 0, key(f.hex), ships, others, [...picked].join(','), infoShip, canClaim(g, f.id),
      !!pendingBattleOf(g, f.id), hudExt(g).hold.includes(f.id), g.phase, ui.busy, f.owner === HUMAN ? '' : getStatus(g, HUMAN, f.owner)].join('|');
  }

  // ── actions ──
  const locked = (g: GameState): string | null => (ui.busy ? 'Wait until the turn has finished processing' : g.phase !== 'player' ? 'You cannot give orders right now' : null);

  function doSplit(f: Fleet): void {
    const g = ui.game;
    const why = locked(g);
    if (why) { refuse(ui, why); return; }
    const ids = [...picked].filter((id) => f.shipIds.includes(id));
    if (ids.length === 0) { refuse(ui, 'Tick the ships you want to move into a new fleet first'); return; }
    if (ids.length >= f.shipIds.length) { refuse(ui, 'At least one ship has to stay behind in this fleet'); return; }
    const fresh = splitFleet(g, f.id, ids);
    if (!fresh) { refuse(ui, 'This fleet cannot be split right now'); return; }
    picked = new Set();
    ui.audio.play('select');
    ui.toast(`${plural(ids.length, 'ship')} moved into a new fleet: ${g.fleets[fresh].name}`, 'good');
    ui.emit('hint', 'fleet-split');
    ui.refresh();
  }
  function doMerge(f: Fleet, others: Fleet[]): void {
    const g = ui.game;
    const why = locked(g);
    if (why) { refuse(ui, why); return; }
    let n = 0;
    for (const o of others) if (mergeFleets(g, f.id, o.id)) n++;
    if (n === 0) { refuse(ui, 'These fleets cannot be merged while one of them is committed to a battle'); return; }
    ui.audio.play('select');
    ui.toast(n === 1 ? `Fleets merged into ${f.name}` : `${n} fleets merged into ${f.name}`, 'good');
    ui.emit('hint', 'fleet-merged');
    ui.refresh();
  }
  function doClaim(f: Fleet): void {
    const g = ui.game;
    const why = locked(g);
    if (why) { refuse(ui, why); return; }
    const sys = systemAt(g, f.hex);
    if (!claimSystem(g, f.id)) { refuse(ui, 'This system cannot be claimed'); return; }
    ui.audio.play('claim');
    if (sys) { ui.toast(`${sys.name} is now your colony`, 'good'); ui.select({ systemId: sys.id, fleetId: g.fleets[f.id] ? f.id : null }); }
    ui.emit('hint', 'system-claimed');
    ui.refresh();
  }
  async function doScrap(ship: Ship): Promise<void> {
    const g = ui.game;
    const why = locked(g);
    if (why) { refuse(ui, why); return; }
    const d = getDesign(g, ship.designId);
    const ok = await confirmDialog(ui, {
      title: 'Scrap this ship?', danger: true, confirm: 'Scrap ship',
      text: `${d?.name ?? 'This ship'} will be dismantled and removed from the game for good. You get nothing back, but you stop paying its upkeep.`,
    });
    if (!ok || !ui.state || !ui.state.ships[ship.id]) return;
    disbandShip(ui.state, ship.id);
    picked.delete(ship.id);
    infoShip = null;
    ui.toast(`${d?.name ?? 'Ship'} scrapped`);
    ui.refresh();
  }
  function toggleHold(f: Fleet): void {
    const ext = hudExt(ui.game);
    const on = !ext.hold.includes(f.id);
    ext.hold = on ? [...ext.hold, f.id] : ext.hold.filter((id) => id !== f.id);
    ext.hold = ext.hold.filter((id) => ui.game.fleets[id]);
    ui.toast(on ? `${f.name} will hold position and no longer ask for orders` : `${f.name} is awaiting orders again`);
    ui.refresh();
  }

  // ── pieces ──
  function nameBlock(f: Fleet, own: boolean): HTMLElement {
    if (!own) return h('div', { class: 'fp-name' }, h('span', { text: f.name }));
    if (renaming) {
      const input = h('input', { class: 'fp-rename', type: 'text', value: f.name, maxLength: 28, attrs: { 'aria-label': 'Fleet name' } });
      const finish = (save: boolean) => {
        if (!renaming) return;
        renaming = false;
        const v = input.value.trim();
        if (save && v && ui.state?.fleets[f.id]) { ui.state.fleets[f.id].name = v; ui.refresh(); }
        render.update(true);
      };
      input.addEventListener('keydown', (ev) => {
        ev.stopPropagation();
        if (ev.key === 'Enter') finish(true); else if (ev.key === 'Escape') finish(false);
      });
      input.addEventListener('blur', () => finish(true));
      setTimeout(() => { input.focus(); input.select(); }, 0);
      return h('div', { class: 'fp-name' }, input);
    }
    const el = h('button', { class: 'fp-name fp-name-btn', type: 'button', onclick: () => { ui.audio.play('click'); renaming = true; render.update(true); } }, h('span', { text: f.name }), icon('pencil', 'fp-pencil'));
    tip(el, 'Click to rename this fleet');
    return el;
  }

  function shipRow(g: GameState, f: Fleet, ship: Ship, own: boolean): HTMLElement {
    const d = getDesign(g, ship.designId);
    const st = shipStats(g, ship);
    const hullName = HULLS[st.hullId]?.name ?? cap(st.hullId);
    const bar = (cls: string, cur: number, max: number, label: string) => {
      const b = h('div', { class: `statbar ${cls}` }, h('span', { style: `width:${max > 0 ? Math.max(0, Math.min(100, (100 * cur) / max)) : 0}%` }));
      tip(b, `${label}: ${fmt(Math.ceil(cur))} / ${fmt(max)}`);
      return b;
    };
    const check = own && f.shipIds.length > 1
      ? h('input', { type: 'checkbox', class: 'fp-check', checked: picked.has(ship.id), attrs: { 'aria-label': `Select ${d?.name ?? 'ship'}` },
        onclick: (ev: MouseEvent) => ev.stopPropagation(),
        onchange: (ev: Event) => { if ((ev.target as HTMLInputElement).checked) picked.add(ship.id); else picked.delete(ship.id); ui.audio.play('click'); render.update(); } })
      : null;
    if (check) tip(check, 'Tick ships, then press "Split" to move them into a fleet of their own');
    const row = h('div', { class: `ship-row ${infoShip === ship.id ? 'selected' : ''} ${picked.has(ship.id) ? 'picked' : ''}`, onclick: () => { ui.audio.play('click'); infoShip = infoShip === ship.id ? null : ship.id; render.update(); } },
      check,
      h('div', { class: 'ship-main' },
        h('div', { class: 'ship-title' }, h('b', { text: d?.name ?? 'Unknown design' }), h('span', { class: 'badge', text: hullName }), weaponPips(st, false),
          ship.kills > 0 ? tip(h('span', { class: 'ship-kills', text: `★ ${ship.kills}` }), `${plural(ship.kills, 'enemy ship')} destroyed by this ship`) : null),
        h('div', { class: 'ship-bars' },
          bar('hull', ship.hull, st.hull, 'Hull'),
          st.armour > 0 ? bar('armour', ship.armour, st.armour, 'Armour') : h('div', { class: 'statbar none' }))),
      h('span', { class: 'ship-hp mono dim', text: `${fmt(Math.ceil(ship.hull + ship.armour))}/${fmt(st.hull + st.armour)}` }));
    if (infoShip !== ship.id) tip(row, 'Click to see what this ship can do');
    return row;
  }

  function shipPopover(g: GameState, ship: Ship, own: boolean): HTMLElement | null {
    const d = getDesign(g, ship.designId);
    if (!d) return null;
    const st = shipStats(g, ship);
    const damaged = ship.hull < st.hull || ship.armour < st.armour;
    return h('div', { class: 'panel ship-pop hud-el' },
      h('div', { class: 'panel-title' }, h('span', { text: 'Ship details' }), h('button', { class: 'x-btn', type: 'button', attrs: { 'aria-label': 'Close' }, onclick: () => { infoShip = null; ui.audio.play('close'); render.update(); } }, icon('close'))),
      h('div', { class: 'panel-body', dataset: { scroll: 'shippop' } },
        designCard(d, st),
        h('div', { class: 'ds-head', text: 'Condition' }),
        h('div', { class: 'dim', text: `Hull ${fmt(Math.ceil(ship.hull))}/${st.hull} · Armour ${fmt(Math.ceil(ship.armour))}/${st.armour} · ${plural(ship.kills, 'kill')}` }),
        damaged ? h('div', { class: 'faint ds-note', text: 'Damaged ships repair 10% per turn at one of your colonies, or 25% at a colony with a Shipyard.' }) : null,
        own ? h('div', { class: 'ship-pop-actions' }, btn(ui, [icon('trash'), ' Scrap ship'], () => void doScrap(ship), { class: 'btn-small btn-danger', tip: 'Dismantle this ship for good to stop paying its upkeep. You will be asked to confirm.' })) : null));
  }

  function build(): (Node | null)[] {
    const g = ui.state;
    const f = fleetOf();
    if (!g || !f) return [];
    if (pickedFleet !== f.id) { picked = new Set(); pickedFleet = f.id; infoShip = null; }
    const own = f.owner === HUMAN;
    const owner = g.players[f.owner];
    const ships = fleetShips(g, f);
    for (const id of [...picked]) if (!f.shipIds.includes(id)) picked.delete(id);
    if (infoShip && !f.shipIds.includes(infoShip)) infoShip = null;
    const speed = fleetSpeed(g, f);
    const power = fleetPower(g, f);
    const battle = pendingBattleOf(g, f.id);
    const others = own ? fleetsAt(g, f.hex).filter((o) => o.owner === f.owner && o.id !== f.id && o.shipIds.length > 0) : [];
    const holding = hudExt(g).hold.includes(f.id);

    const statChip = (label: string, value: string | Node, tipText: string, cls = '') => tip(h('div', { class: `fp-stat ${cls}` }, h('span', { class: 'fp-stat-label', text: label }), h('span', { class: 'fp-stat-value mono' }, value)), tipText);
    const stats = h('div', { class: 'fp-stats' },
      own ? statChip('Moves', `${fmt(f.movesLeft)} / ${fmt(speed)}`, 'Hexes this fleet can still move this turn / its speed. A fleet is as fast as its slowest ship. Asteroid fields cost 2 moves.', f.movesLeft > 0 ? 'good' : 'spent')
        : statChip('Speed', fmt(speed), 'Hexes this fleet can move each turn.'),
      statChip('Strength', fmt(power), 'A rough rating of this fleet\'s fighting power (weapons × toughness, reduced by damage). Compare it with enemy fleets before attacking.'),
      statChip('Ships', String(ships.length), 'Number of ships in this fleet.'),
      statChip('Location', placeName(g, f), `Hex ${f.hex.q}, ${f.hex.r}`));

    // orders / status
    const status: (Node | null)[] = [];
    if (battle) {
      status.push(h('div', { class: 'fp-banner fp-banner-battle' }, icon('swords'), h('span', { text: 'This fleet is committed to a battle that has not been fought yet. It cannot move until the battle is resolved.' })));
    }
    if (own && f.path && f.path.length > 0) {
      const dest = f.path[f.path.length - 1];
      const dsys = systemAt(g, dest);
      const eta = etaTurns(g, f);
      status.push(h('div', { class: 'fp-banner fp-banner-route' }, h('span', { class: 'fp-route-ico', text: ICON.speed }),
        h('span', { class: 'grow' }, 'Heading to ', h('b', { text: dsys && isExplored(g, HUMAN, dest) ? dsys.name : `hex ${dest.q}, ${dest.r}` }), h('span', { class: 'dim', text: ` — arrives in about ${turnsText(eta)}` })),
        btn(ui, 'Cancel orders', () => { f.path = null; ui.toast('Orders cancelled'); ui.refresh(); }, { class: 'btn-small btn-ghost', tip: 'Forget the stored route. The fleet stays where it is.' })));
    }
    if (!own) {
      const rel = getStatus(g, HUMAN, f.owner);
      status.push(h('div', { class: `fp-banner ${rel === 'war' ? 'fp-banner-battle' : ''}` }, h('span', { class: 'swatch', style: `color:${owner?.color ?? '#888'}` }),
        h('span', {}, 'Belongs to ', h('b', { text: owner?.name ?? 'an unknown faction' }), ' — ', rel === 'war' ? 'you are at war. Move a fleet onto its hex to attack.' : rel === 'pact' ? 'you have a non-aggression pact.' : 'you are at peace.')));
    }

    // actions
    const actions: (Node | null)[] = [];
    if (own) {
      if (canClaim(g, f.id)) {
        const sys = systemAt(g, f.hex);
        actions.push(btn(ui, [icon('flag'), ` Claim ${sys?.name ?? 'system'}`], () => doClaim(f), { class: 'btn-primary fp-claim', sfx: null, id: 'btn-claim',
          tip: () => tipBox('Claim this system', 'Uses up one Outpost Ship to found a new colony here. The colony gets its own build queue.') }));
      }
      if (ships.length > 1) {
        actions.push(btn(ui, [icon('split'), picked.size ? ` Split (${picked.size})` : ' Split'], () => doSplit(f), { class: `btn-small ${picked.size ? '' : 'btn-dim'}`, sfx: null,
          tip: () => tipBox('Split fleet', 'Tick one or more ships in the list, then press Split to move them into a new fleet on the same hex.') }));
      }
      if (others.length === 1) {
        actions.push(btn(ui, [icon('merge'), ` Merge with ${others[0].name}`], () => doMerge(f, others), { class: 'btn-small', sfx: null,
          tip: () => tipBox('Merge fleets', `Bring the ${plural(others[0].shipIds.length, 'ship')} of ${others[0].name} into this fleet. The merged fleet keeps the lower number of moves.`) }));
      } else if (others.length > 1) {
        actions.push(btn(ui, [icon('merge'), ` Merge all (${others.length + 1} fleets)`], () => doMerge(f, others), { class: 'btn-small', sfx: null,
          tip: () => tipBox('Merge all fleets here', 'Combine every one of your fleets on this hex into this fleet.') }));
        for (const o of others.slice(0, 3)) {
          actions.push(btn(ui, `+ ${o.name}`, () => doMerge(f, [o]), { class: 'btn-small btn-ghost', sfx: null, tip: `Merge only ${o.name} (${plural(o.shipIds.length, 'ship')}) into this fleet` }));
        }
      }
      actions.push(btn(ui, [icon('anchor'), holding ? ' Holding position' : ' Hold position'], () => toggleHold(f), { class: `btn-small btn-ghost ${holding ? 'active' : ''}`,
        tip: () => tipBox('Hold position', holding ? 'This fleet is standing guard. Click to make it ask for orders again.' : 'Tell this fleet to stand guard here. It stops asking for orders before you end the turn (you can still move it any time).') }));
    }

    const hint = own
      ? (f.movesLeft > 0 && !battle
        ? h('div', { class: 'fp-hint' }, h('b', { text: 'Right-click the map to move.' }), ' Far-away targets are reached over several turns. ', kbd('Space'), ' next fleet')
        : h('div', { class: 'fp-hint' }, battle ? 'Waiting for the battle.' : 'No moves left this turn. You can still right-click the map to set a destination for next turn.'))
      : h('div', { class: 'fp-hint', text: 'A foreign fleet. Click a ship to inspect it.' });

    const infoShipObj = infoShip ? g.ships[infoShip] : null;
    return [
      infoShipObj ? shipPopover(g, infoShipObj, own) : null,
      h('div', { class: 'fp-head' },
        h('span', { class: 'swatch fp-swatch', style: `color:${owner?.color ?? '#888'}` }),
        nameBlock(f, own),
        !own ? h('span', { class: 'badge', text: owner?.name ?? '?' }) : null,
        h('span', { class: 'grow' }),
        h('button', { class: 'x-btn', type: 'button', attrs: { 'aria-label': 'Close the fleet panel' }, onclick: () => { ui.audio.play('close'); ui.select({ fleetId: null }); } }, icon('close'))),
      h('div', { class: 'fp-body' },
        h('div', { class: 'fp-left' }, stats, status, actions.length ? h('div', { class: 'fp-actions' }, actions) : null, hint),
        h('div', { class: 'fp-right' },
          h('div', { class: 'fp-ships-head' }, h('span', { text: `Ships (${ships.length})` }),
            own && ships.length > 1 ? h('button', { class: 'link-btn', type: 'button', onclick: () => { picked = picked.size === ships.length - 1 || picked.size === ships.length ? new Set() : new Set(ships.slice(1).map((s) => s.id)); render.update(); } }, picked.size ? 'Clear ticks' : 'Tick all but one') : null),
          h('div', { class: 'fp-ships', dataset: { scroll: 'ships' } }, ships.map((s) => shipRow(g, f, s, own))))),
    ];
  }

  const render = smartRender(root, signature, build);
  function update(): void {
    const f = fleetOf();
    const want = !!f;
    if (want !== shown) {
      shown = want;
      root.classList.toggle('hidden', !want);
      if (want) { root.classList.remove('slide-in'); void root.offsetWidth; root.classList.add('slide-in'); }
    }
    if (!want) { renaming = false; return; }
    render.update();
  }
  let lastFleet: Id | null = null;
  ui.on('selection', (sel) => {
    if (sel.fleetId !== lastFleet) { renaming = false; lastFleet = sel.fleetId; }
    update();
  });
  ui.on('state', update);
  ui.on('busy', update);
  ui.on('game', () => { renaming = false; picked = new Set(); infoShip = null; update(); });
  root.classList.add('hidden');
}
