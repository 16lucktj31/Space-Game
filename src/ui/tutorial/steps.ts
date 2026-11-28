/**
 * The tutorial script: what each step says, what it points at, and how we know the player has done it.
 * Steps never perform the action for the player — they only watch.
 */
import { HULLS } from '../../core/data/hulls';
import { distance, hexesInRange, key } from '../../core/hex';
import { canClaim, findPath } from '../../core/movement';
import { availableTechs } from '../../core/research';
import { getDesign, playerFleets } from '../../core/state';
import { HUMAN, type Fleet, type GameState, type Hex, type Player, type StarSystem } from '../../core/types';
import type { ScreenName, UI } from '../app';
import { h, ICON } from '../dom';
import type { Dock, Side } from './coach';

export interface Ctx {
  ui: UI;
  g: GameState;
  me: Player;
  /** the human capital, if they still own it */
  capital: StarSystem | null;
  /** scratch memory for the current step (not saved) */
  mem: Record<string, unknown>;
  /** is this hex on screen and not hidden under a panel? */
  hexInView(hex: Hex): boolean;
  /** turn on which the tutorial started in this game */
  startTurn: number;
}

export type TargetSpec = { el: Element; clip?: Element | null } | { hex: Hex };
export interface TargetResult {
  t: TargetSpec | null;
  /** the real target is not there: show the step's `missing` help (a string picks which help text) */
  missing?: boolean | string;
}

export interface Step {
  id: string;
  /** number shown in the "n / 10" counter (several cards can share one) */
  n: number;
  title: string;
  body(c: Ctx): Node[];
  missing?(c: Ctx, why: string): Node[];
  waiting?: string;
  /** label of the Next button: makes this an information-only step */
  next?: string;
  target?(c: Ctx): TargetResult;
  extras?(c: Ctx): Element[];
  /** map hexes the card should not cover */
  keep?(c: Ctx): Hex[];
  prefer?: Side[];
  dock?: Dock;
  veil?: boolean;
  /** a full screen this step takes place in (the card hides on every other screen) */
  screen?: ScreenName;
  hints?: string[];
  /** the player has done it */
  done?(c: Ctx): boolean;
  /** if the step is already done on arrival, still show it as an information card with a Next button (c.mem.info is set) */
  doneAsInfo?: boolean;
  /** cannot or need not be done: move on silently */
  skip?(c: Ctx): boolean;
  /** go back to another step (by id) when its precondition was undone */
  back?(c: Ctx): string | null;
  enter?(c: Ctx): void;
  /** success text; steps without one advance without the tick */
  praise?: string;
}

export const TOTAL = 10;

// ───────────────────────────── text helpers ─────────────────────────────
type Bit = Node | string;
const p = (...bits: Bit[]): HTMLElement => h('p', {}, ...bits);
const b = (text: string): HTMLElement => h('b', { text });
const k = (text: string): HTMLElement => h('span', { class: 'kbd', text });
const res = (kind: 'credits' | 'production' | 'research', label: string): HTMLElement =>
  h('b', { class: `c-${kind}`, text: `${ICON[kind]} ${label}` });

// ───────────────────────────── lookups ─────────────────────────────
export function shown(sel: string, root: ParentNode = document): HTMLElement | null {
  const el = root.querySelector<HTMLElement>(sel);
  if (!el || el.getClientRects().length === 0) return null;
  const r = el.getBoundingClientRect();
  return r.width > 1 && r.height > 1 ? el : null;
}

const myFleets = (c: Ctx): Fleet[] =>
  playerFleets(c.g, HUMAN).filter((f) => f.shipIds.length > 0).sort((a, z) => a.id.localeCompare(z.id, undefined, { numeric: true }));
const selectedOwnFleet = (c: Ctx): Fleet | null => {
  const f = c.ui.selection.fleetId ? c.g.fleets[c.ui.selection.fleetId] : null;
  return f && f.owner === HUMAN && f.shipIds.length > 0 ? f : null;
};
/** A fleet worth pointing at: one that can still move and has no orders, if possible. */
function scoutFleet(c: Ctx): Fleet | null {
  const all = myFleets(c);
  return all.find((f) => f.movesLeft > 0 && !(f.path && f.path.length)) ?? all[0] ?? null;
}
const fleetSnapshot = (c: Ctx): string => myFleets(c).map((f) => `${f.id}@${key(f.hex)}>${f.path?.length ?? 0}`).join(' ');

/** A dark, reachable hex a few steps away from the fleet — preferably one the player can see right now. */
function exploreTarget(c: Ctx, fleet: Fleet): Hex | null {
  const cached = c.mem.explore as { fleet: string; from: string; hex: Hex } | undefined;
  // searching is not free: after a miss, look again only a couple of times per second
  const now = performance.now();
  if (!cached && typeof c.mem.exploreMiss === 'number' && now - c.mem.exploreMiss < 400) return null;
  if (cached && cached.fleet === fleet.id && cached.from === key(fleet.hex) && !c.me.explored[key(cached.hex)] && c.hexInView(cached.hex)) return cached.hex;
  let best: Hex | null = null;
  let bestScore = -Infinity;
  for (const hex of hexesInRange(fleet.hex, 7)) {
    const d = distance(hex, fleet.hex);
    const tile = c.g.tiles[key(hex)];
    if (d < 3 || !tile || tile.terrain === 'blackhole' || c.me.explored[key(hex)]) continue;
    if (!c.hexInView(hex)) continue;
    // a little left of and above the fleet reads best next to the panels; otherwise anything goes
    const score = -Math.abs(d - 4) * 3 - Math.abs(hex.r - fleet.hex.r) * 0.6 - (hex.q > fleet.hex.q ? 0.5 : 0);
    if (score > bestScore) { bestScore = score; best = hex; }
  }
  if (best && !findPath(c.g, fleet.id, best)) best = null;
  c.mem.explore = best ? { fleet: fleet.id, from: key(fleet.hex), hex: best } : undefined;
  c.mem.exploreMiss = best ? undefined : now;
  return best;
}

const hasOutpostShip = (g: GameState): Fleet | null => {
  for (const f of playerFleets(g, HUMAN)) {
    for (const id of f.shipIds) {
      const d = g.ships[id] ? getDesign(g, g.ships[id].designId) : undefined;
      if (d && HULLS[d.hullId]?.canColonise) return f;
    }
  }
  return null;
};

// ───────────────────────────── the script ─────────────────────────────
export const STEPS: Step[] = [
  {
    id: 'welcome', n: 1, title: 'Welcome, Commander', next: 'Let’s go', dock: 'center', veil: true,
    body: () => [
      p('You lead a young star empire. Explore the galaxy, grow your colonies and outwit your rivals.'),
      p('There are ', b('three ways to win'), ': defeat every rival, build a giant science project, or own most of the stars. You can read the details later under Help ', k('H'), '.'),
      p('This guide takes about two minutes.'),
    ],
  },
  {
    id: 'look', n: 2, title: 'Look around', dock: 'bottom', waiting: 'Try it: drag the map or zoom.', praise: 'Nice!',
    hints: ['map-panned', 'map-zoomed'],
    body: () => [
      p('This is the galaxy map. ', b('Hold the left mouse button and drag'), ' to move around.'),
      p('Turn the ', b('scroll wheel'), ' to zoom in and out.'),
    ],
  },
  {
    id: 'home', n: 3, title: 'Your home system', waiting: 'Left-click your home star.', praise: 'That’s it!', prefer: ['left', 'right'],
    hints: ['system-selected'],
    enter: (c) => { if (c.capital) c.ui.focusHex(c.capital.hex); },
    body: (c) => [
      p('The star in the ring is ', b(c.capital?.name ?? 'your capital'), ', your home. Everything you own starts here.'),
      p(b('Left-click'), ' it to look inside.'),
    ],
    target: (c) => ({ t: c.capital ? { hex: c.capital.hex } : null }),
    skip: (c) => !c.capital,
    done: (c) => !!c.capital && c.ui.selection.systemId === c.capital.id,
  },
  {
    id: 'colony', n: 4, title: 'Your colony', waiting: 'Click something in the list to build it.', praise: 'Building!', prefer: ['left'],
    hints: ['queue-added'],
    body: () => [
      p('Every turn a colony makes ', res('credits', 'Credits'), ' (money), ', res('production', 'Production'), ' (builds things) and ', res('research', 'Research'), ' (new technology).'),
      p('Let\u2019s put it to work. ', b('Click an item'), ' in this list to add it to the build queue \u2014 an ', b('Asteroid Mine'), ' is a good start.'),
    ],
    missing: () => [p('The colony panel is closed. ', b('Left-click your home star'), ' to open it again.')],
    target: (c) => {
      const panel = shown('#colony-panel');
      const own = panel && c.capital && c.ui.selection.systemId === c.capital.id;
      if (!panel || !own) return { t: c.capital ? { hex: c.capital.hex } : null, missing: true };
      const clip = panel.querySelector('.cp-scroll');
      const opt = shown('#build-options .opt[data-ref="mine"]:not(.disabled)') ?? shown('#build-options .opt:not(.disabled)') ?? shown('#build-options');
      // bring the suggestion into view once per layout (window size / tab) — never fight the player's own scrolling
      const layout = `${window.innerWidth}x${window.innerHeight}|${panel.querySelector('#build-tabs .tab.active')?.getAttribute('data-tab') ?? ''}`;
      if (opt && c.mem.scrolled !== layout) { c.mem.scrolled = layout; try { opt.scrollIntoView({ block: 'nearest' }); } catch { /* not essential */ } }
      return { t: opt ? { el: opt, clip } : { el: panel } };
    },
    skip: (c) => !c.capital || !c.capital.colony,
    done: (c) => (c.capital?.colony?.queue.length ?? 0) > 0,
  },
  {
    id: 'research-open', n: 5, title: 'Research', waiting: 'Click the Research button.', prefer: ['bottom'],
    body: () => [
      p('New technology unlocks better ships and buildings — and your scientists are waiting for a job.'),
      p(b('Click Research'), ' up here (or press ', k('R'), ').'),
    ],
    target: () => { const el = shown('#btn-research'); return { t: el ? { el } : null }; },
    skip: (c) => c.ui.screen !== 'research' && (!!c.me.research.current || availableTechs(c.me).length === 0),
    done: (c) => c.ui.screen === 'research',
  },
  {
    id: 'research-pick', n: 5, title: 'Pick a technology', screen: 'research', waiting: 'Left-click a bright card.', praise: 'Research started!', prefer: ['right', 'bottom', 'left'],
    hints: ['research-set'],
    body: () => [
      p('Each card is a technology. The ', b('bright cards'), ' can be researched right now.'),
      p(b('Left-click'), ' any one you like — you can change your mind later.'),
    ],
    target: () => {
      const el = shown('.screen-research .rt-card[data-state="available"]');
      return { t: el ? { el } : null };
    },
    back: (c) => (c.ui.screen !== 'research' && !c.me.research.current ? 'research-open' : null),
    skip: (c) => c.ui.screen !== 'research' && !!c.me.research.current,
    done: (c) => !!c.me.research.current,
  },
  {
    id: 'research-close', n: 5, title: 'Back to the map', screen: 'research', waiting: 'Close this screen.', prefer: ['bottom', 'left'],
    body: () => [
      p('Your scientists now work on it every turn. You will get a message when they finish.'),
      p('Click ', b('Close'), ' (or press ', k('Esc'), ') to go back to the map.'),
    ],
    target: () => { const el = shown('.screen-research .sc-close'); return { t: el ? { el } : null }; },
    done: (c) => c.ui.screen !== 'research',
  },
  {
    id: 'scout', n: 6, title: 'Your scouts', waiting: 'Left-click a scout ship.', praise: 'Scout selected!', prefer: ['top', 'left', 'right'], doneAsInfo: true,
    hints: ['fleet-selected'],
    enter: (c) => { const f = scoutFleet(c); if (f && !c.hexInView(f.hex)) c.ui.focusHex(f.hex); },
    body: (c) => {
      const f = scoutFleet(c);
      const atHome = !!f && !!c.capital && key(f.hex) === key(c.capital.hex);
      if (c.mem.info) {
        return [
          p('You start with two fast scout ships, and ', b('one is already selected'), ' \u2014 this panel shows it. (Left-click a ship on the map to select it.)'),
          p('The dark areas of the map are unexplored. You only see what is near your ships and colonies.'),
        ];
      }
      return [
        p('You start with two fast scout ships', atHome ? ', parked at your home star' : '', '. ', b('Left-click'), atHome ? ' the star to select one.' : ' the ship in the ring to select it.'),
        p('The dark areas are unexplored. You only see what is near your ships and colonies.'),
      ];
    },
    target: (c) => {
      if (c.mem.info) { const el = shown('#fleet-panel'); if (el) return { t: { el } }; }
      const f = (c.mem.info ? selectedOwnFleet(c) : null) ?? scoutFleet(c);
      return { t: f ? { hex: f.hex } : null };
    },
    skip: (c) => myFleets(c).length === 0,
    done: (c) => !!selectedOwnFleet(c),
  },
  {
    id: 'move', n: 7, title: 'Send it exploring', waiting: 'Right-click a dark hex.', praise: 'On its way!', prefer: ['left', 'top', 'right'],
    hints: ['fleet-moved'],
    enter: (c) => { c.mem.fleets = fleetSnapshot(c); },
    body: () => [
      p('The lit-up hexes show how far this ship can fly ', b('this turn'), '.'),
      p(b('Right-click'), ' a dark hex far away — the ring marks a good one — to send it there. Long trips carry on by themselves every turn.'),
    ],
    keep: (c) => { const f = selectedOwnFleet(c); return f ? [f.hex] : []; },
    missing: (_c, why) => (why === 'zoom'
      ? [p('No dark hexes in view. ', b('Zoom out'), ' with the scroll wheel, then right-click a dark hex.')]
      : [p('No ship is selected. ', b('Left-click'), ' one of your scouts first.')]),
    target: (c) => {
      const f = selectedOwnFleet(c);
      if (!f) { const any = scoutFleet(c); return { t: any ? { hex: any.hex } : null, missing: true }; }
      const hex = exploreTarget(c, f);
      return hex ? { t: { hex } } : { t: null, missing: 'zoom' };
    },
    skip: (c) => myFleets(c).length === 0,
    done: (c) => typeof c.mem.fleets === 'string' && c.mem.fleets !== fleetSnapshot(c),
  },
  {
    id: 'end-turn', n: 8, title: 'End your turn', waiting: 'End the turn when you are ready.', praise: 'Turn complete!', prefer: ['top', 'left'],
    body: () => [
      p('When you have given your orders, click this button (or press ', k('Enter'), '). Everyone else then takes their turn.'),
      p('If something still needs you, the button says what — click it to jump there. ', k('Shift'), '+', k('Enter'), ' always ends the turn.'),
    ],
    target: () => { const el = shown('#btn-end-turn'); return { t: el ? { el } : null }; },
    enter: (c) => { c.mem.turn = c.g.turn; },
    skip: (c) => c.g.turn > c.startTurn && c.mem.turn === undefined,
    done: (c) => typeof c.mem.turn === 'number' && c.g.turn > c.mem.turn,
  },
  {
    id: 'news', n: 9, title: 'A new turn', next: 'Next', prefer: ['right', 'bottom'],
    body: () => [
      p('News from each turn appears ', b('here on the left'), '. Click a message to jump to it.'),
      p('The top bar shows your ', res('credits', 'Credits'), ', and how much ', res('production', 'Production'), ' and ', res('research', 'Research'), ' you make per turn.'),
    ],
    target: () => { const el = shown('#notifications .note-list .note') ? shown('#notifications') : shown('#notifications .note-head'); return { t: el ? { el } : null }; },
    extras: () => [shown('#res-credits'), shown('#res-production'), shown('#res-research')].filter((e): e is HTMLElement => !!e),
  },
  {
    id: 'grow', n: 10, title: 'Grow your empire', next: 'Finish', dock: 'center', veil: true,
    body: () => [
      h('ul', {},
        h('li', {}, b('Expand: '), 'build an ', b('Outpost Ship'), ' (Ships tab of your colony), fly it onto an unclaimed star and press ', b('Claim'), '.'),
        h('li', {}, b('Design ships: '), 'the Ships button ', k('B'), ' lets you put together your own warships.'),
        h('li', {}, b('Rivals: '), 'you will meet other empires sooner or later. Battles show your chance to hit and explain which weapon beats which defence.'),
        h('li', {}, b('Need help? '), 'Press ', k('H'), ' any time. The trophy button ', k('V'), ' shows how close you are to winning.')),
    ],
    extras: () => [shown('#btn-designer'), shown('#btn-victory')].filter((e): e is HTMLElement => !!e),
  },
];

// ───────────────────────────── one-off tips after the tutorial ─────────────────────────────
export interface Tip {
  id: string;
  title: string;
  body(c: Ctx): Node[];
  /** show the tip while this is true */
  when(c: Ctx): boolean;
  target(c: Ctx): TargetResult;
  prefer?: Side[];
}

export const TIPS: Tip[] = [
  {
    id: 'claim', title: 'Ready to claim', prefer: ['top', 'left', 'right'],
    body: () => [p('Your Outpost Ship has arrived at an unclaimed star. Select the ship and press ', b('Claim'), ' to found a new colony here.')],
    when: (c) => playerFleets(c.g, HUMAN).some((f) => canClaim(c.g, f.id)),
    target: (c) => {
      const btn = shown('#btn-claim');
      if (btn) return { t: { el: btn } };
      const f = playerFleets(c.g, HUMAN).find((x) => canClaim(c.g, x.id));
      return { t: f ? { hex: f.hex } : null };
    },
  },
  {
    id: 'outpost', title: 'Outpost Ship ready', prefer: ['left', 'right', 'top'],
    body: () => [p('Your first Outpost Ship is built. ', b('Left-click'), ' it, then ', b('right-click'), ' an unclaimed star to send it there. When it arrives, press ', b('Claim'), '.')],
    when: (c) => { const f = hasOutpostShip(c.g); return !!f && !canClaim(c.g, f.id) && !(f.path && f.path.length); },
    target: (c) => { const f = hasOutpostShip(c.g); return { t: f ? { hex: f.hex } : null }; },
  },
  {
    id: 'contact', title: 'First contact', prefer: ['bottom'],
    body: () => [p('You have met another empire. Open ', b('Diplomacy'), ' ', k('P'), ' to see who they are and how they feel about you.')],
    when: (c) => c.me.contacts.length > 0,
    target: () => { const el = shown('#btn-diplomacy'); return { t: el ? { el } : null }; },
  },
];
