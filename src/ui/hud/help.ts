/** The 'help' screen: How to Play, written for someone who has never played a strategy game. */
import { COUNTER_TABLE } from '../../core/designs';
import type { WeaponType } from '../../core/types';
import type { UI } from '../app';
import { COLOR, h, ICON } from '../dom';
import { MOUSE_HELP, SHORTCUT_HELP } from './shortcuts';
import { btn, icon, kbd, type SvgName } from './util';

type Kid = Node | string | null;
const p = (...kids: Kid[]): HTMLElement => h('p', {}, kids);
const b = (text: string): HTMLElement => h('b', { text });
const ul = (...items: (Kid | Kid[])[]): HTMLElement => h('ul', {}, items.map((i) => h('li', {}, i)));
const res = (kind: 'credits' | 'production' | 'research', label: string): HTMLElement => h('b', { class: `c-${kind}`, text: `${ICON[kind]} ${label}` });
const weapon = (t: WeaponType, label: string): HTMLElement => h('b', { style: `color:${COLOR[t]}`, text: label });
const mult = (n: number): HTMLElement => h('td', { class: `mono ${n > 1 ? 'good' : n < 1 ? 'bad' : 'dim'}`, text: n > 1 ? `×${n} strong` : n < 1 ? `×${n} weak` : '×1 normal' });
const table = (head: string[], rows: (Kid | Kid[])[][]): HTMLElement =>
  h('table', { class: 'help-table' }, h('thead', {}, h('tr', {}, head.map((t) => h('th', { text: t })))), h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c) => (c instanceof HTMLTableCellElement ? c : h('td', {}, c)))))));

interface Section { id: string; title: string; icon: SvgName; body(): Kid[] }

const SECTIONS: Section[] = [
  { id: 'goal', title: 'Your goal', icon: 'victory', body: () => [
    p('You lead a young space empire. You start with one star system — your ', b('capital'), ' — and two scout ships. Rival empires controlled by the computer start elsewhere in the galaxy. The game is played in ', b('turns'), ': you give your orders, press ', b('End Turn'), ', the rivals do the same, and then everyone\'s colonies produce.'),
    p('There are three ways to win. You only need one:'),
    table(['Victory', 'How to get it'], [
      [b('Conquest'), 'Capture colonies until every rival has none left.'],
      [b('Science'), 'Research the final technology (Dyson Theory), then build the Dyson Sphere project in one of your colonies.'],
      [b('Dominance'), 'Own 60% of all the star systems in the galaxy.'],
    ]),
    p('The rivals are trying to win the same ways. Press ', kbd('V'), ' during the game to see how close you are.'),
    h('div', { class: 'help-tip' }, b('A good first ten turns: '), 'choose something to research, queue an Asteroid Mine and an Outpost Ship in your capital, send your two scouts in different directions, and claim the nearest free star system as soon as the Outpost Ship is ready.'),
  ] },
  { id: 'map', title: 'The galaxy map', icon: 'planet', body: () => [
    p('The galaxy is a grid of six-sided spaces called ', b('hexes'), '. Ships move from hex to hex. Each ship has a ', b('speed'), ': the number of hexes it can move in one turn.'),
    table(['Terrain', 'What it does'], [
      [b('Open space'), 'Costs 1 move. Nothing special.'],
      [b('Star system'), 'Has 1–3 planets and can be claimed as a colony. Costs 1 move.'],
      [b('Nebula'), 'A gas cloud that hides things. You cannot see into it from afar, and a fleet inside is only seen by someone right next to it. A fleet inside sees just 1 hex.'],
      [b('Asteroid field'), 'Costs 2 moves to enter. In a battle here, the defender is harder to hit.'],
      [b('Black hole'), 'Cannot be entered. At the end of each turn fleets within 2 hexes are pulled one hex closer, and ships next to it lose 15% of their hull. Stay away.'],
    ]),
    p(b('Fog of war. '), 'You only see what is within sensor range of your ships and colonies. Places you have visited before stay on the map but are shown dimmed, with what you last saw there. Everything else is hidden until you explore it.'),
  ] },
  { id: 'economy', title: 'Economy & colonies', icon: 'coin', body: () => [
    p('There are three resources, always shown at the top of the screen:'),
    ul(
      [res('credits', 'Credits'), ' — money, shared by your whole empire. Ships and buildings cost a few credits every turn (their ', b('upkeep'), '). Credits can also ', b('rush'), ' a construction so it finishes at once.'],
      [res('production', 'Production'), ' — how fast a colony builds things. Each colony uses its own production on its own build queue.'],
      [res('research', 'Research'), ' — science points from all colonies, spent on the technology you chose.']),
    p(b('Colonies. '), 'A star system you own is a colony. Click it to open its panel. Its planets provide the basic income; ', b('buildings'), ' add more. Every colony has a limited number of building slots (2 plus the sizes of its planets).'),
    p(b('The build queue. '), 'Pick ships, buildings or projects in the colony panel and they are built one after another. You can reorder the queue, remove items, or pay credits to rush one. A colony with an empty queue turns its production into a few credits instead.'),
    p(b('Growing. '), 'Build an ', b('Outpost Ship'), ', move it to a star system nobody owns and press ', b('Claim'), '. The ship is used up and the system becomes a new colony.'),
    h('div', { class: 'help-tip warn' }, b('Watch your credits. '), 'If the number next to your credits is red you are spending more than you earn. When the treasury is empty, every colony produces half as much, and after three turns your crews start scrapping ships.'),
  ] },
  { id: 'ships', title: 'Ships & counters', icon: 'ship', body: () => [
    p('Ships travel in ', b('fleets'), ' (a fleet can be a single ship). Click a fleet to select it and ', b('right-click'), ' a hex to send it there. Fleets on the same hex can be merged, and a fleet can be split.'),
    p('There are six hull classes, from small to huge: Scout, Frigate, Destroyer, Cruiser, Carrier and Dreadnought. Bigger hulls are tougher and carry more weapons, but are slower and cost more. You start with the two smallest; research unlocks the rest.'),
    p('In the ', b('ship designer'), ' (', kbd('B'), ') you combine a hull with weapons and utilities to make your own ship classes. Every ship has three layers of protection, and damage always goes through them in this order: ',
      h('b', { style: `color:${COLOR.shields}`, text: `${ICON.shields} Shields` }), ' → ', h('b', { style: `color:${COLOR.armour}`, text: `${ICON.armour} Armour` }), ' → ', h('b', { style: `color:${COLOR.hull}`, text: `${ICON.hull} Hull` }),
      '. A ship is destroyed when its hull reaches zero. Shields refill after every battle; armour and hull damage stay until the ship is repaired at one of your colonies.'),
    h('h3', { text: 'The counter system' }),
    p('Each of the four weapon types is good against some defences and bad against others. Look at what the enemy brings and build the answer.'),
    table(['Weapon', 'vs Shields', 'vs Armour', 'Range', 'What stops it'], [
      [weapon('laser', 'Laser'), mult(COUNTER_TABLE.laser.shields), mult(COUNTER_TABLE.laser.armour), 'Medium', 'Armour plating'],
      [weapon('railgun', 'Railgun'), mult(COUNTER_TABLE.railgun.shields), mult(COUNTER_TABLE.railgun.armour), 'Short', 'Shields, and keeping your distance'],
      [weapon('missile', 'Missile'), mult(COUNTER_TABLE.missile.shields), mult(COUNTER_TABLE.missile.armour), 'Long, big damage, fires every other turn', 'Point defence shoots missiles down'],
      [weapon('fighter', 'Fighters'), mult(COUNTER_TABLE.fighter.shields), mult(COUNTER_TABLE.fighter.armour), 'Medium. Carriers only. Extra damage to big ships, less to small ones', 'Flak removes most fighter damage'],
    ]),
    h('div', { class: 'help-tip' }, weapon('laser', 'Lasers'), ' strip shields · ', weapon('railgun', 'Railguns'), ' crack armour · ', weapon('missile', 'Missiles'), ' out-range everything unless shot down · ', weapon('fighter', 'Fighters'), ' kill big ships unless there is flak.'),
  ] },
  { id: 'combat', title: 'Battles', icon: 'swords', body: () => [
    p('A battle starts when a fleet moves onto a hex holding fleets (or defence platforms) of a faction you are ', b('at war'), ' with. It is fought on its own small hex map.'),
    ul(
      ['The two sides take turns. On your turn each of your ships may ', b('move'), ' and ', b('fire'), ' every weapon that is ready.'],
      ['Before you confirm a shot you see the ', b('chance to hit'), ' and the expected damage. Small, fast ships are harder to hit; so are ships hiding in asteroids; so are targets at the far end of a weapon\'s range.'],
      [b('Facing matters. '), 'Every ship points in a direction. Shots that hit it from the front meet its full shields. Shots into its ', b('side'), ' do 25% more damage and a quarter of it skips the shields. Shots into its ', b('rear'), ' do 50% more damage and half of it skips the shields. Get behind the enemy — and do not let them get behind you.'],
      ['You can ', b('retreat'), '. Attackers fall back to where they came from. Defenders can only retreat if they are not protecting a colony.'],
      ['Not in the mood? ', b('Auto-resolve'), ' lets the computer fight for both sides using exactly the same rules.'],
      ['A battle that is still undecided after 30 rounds ends in a draw.']),
    p('Afterwards, destroyed ships are gone and survivors keep their damage. If the attacker wins at an enemy colony, the colony is ', b('captured'), '.'),
    p(b('Repairs. '), 'Damaged ships recover 10% per turn while they sit at one of your colonies, or 25% if the colony has a Shipyard.'),
  ] },
  { id: 'diplomacy', title: 'Diplomacy', icon: 'diplomacy', body: () => [
    p('Everyone starts at ', b('peace'), '. With each rival you are always in one of three states:'),
    table(['State', 'Meaning'], [
      [h('b', { class: 'bad', text: `${ICON.war} War` }), 'You can attack each other\'s fleets and capture each other\'s colonies.'],
      [b(`${ICON.peace} Peace`), 'No fighting. Either side may declare war at any time.'],
      [h('b', { class: 'good', text: `${ICON.pact} Non-aggression pact` }), 'A promise not to attack. Breaking it makes every faction trust you less.'],
    ]),
    p('Each rival has an ', b('attitude'), ' towards you, from hostile to friendly, and the Diplomacy screen (', kbd('P'), ') lists the reasons for it — for example "your fleets are near our borders" or "long peace". A friendly rival will sign a pact; a hostile one may declare war. Rivals have personalities: Warlords attack early, Turtles defend, Colonisers spread out, and Scientists race for the Dyson Sphere.'),
    p('When a rival sends you an offer, a number appears on the Diplomacy button. Offers expire after a few turns.'),
  ] },
  { id: 'controls', title: 'Controls', icon: 'help', body: () => [
    h('h3', { text: 'Mouse' }),
    table(['Action', 'What it does'], MOUSE_HELP.map(([a, d]) => [b(a), d])),
    h('h3', { text: 'Keyboard' }),
    table(['Key', 'What it does'], SHORTCUT_HELP.map(([keys, d]) => [h('span', { class: 'help-keys' }, keys.map((k, i) => [i > 0 ? h('span', { class: 'faint', text: k.startsWith('+') ? ' + ' : ' or ' }) : null, kbd(k.replace(/^\+/, ''))])), d])),
    p(h('span', { class: 'dim', text: 'Hover over almost anything on screen — a number, an icon, a button — to see an explanation.' })),
  ] },
];

export function initHelp(ui: UI): void {
  ui.registerScreen('help', {
    mount(root, params) {
      const body = h('div', { class: 'help-content' }, SECTIONS.map((s) => h('section', { class: 'help-section', id: `help-${s.id}` }, h('h2', {}, icon(s.icon), ' ', s.title), s.body())));
      const links = SECTIONS.map((s) => h('button', { class: 'help-link', type: 'button', dataset: { id: s.id }, onclick: () => { ui.audio.play('click'); go(s.id); } }, icon(s.icon), ' ', s.title));
      const go = (id: string, smooth = true) => body.querySelector(`#help-${id}`)?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
      const mark = () => {
        let cur = SECTIONS[0].id;
        for (const s of SECTIONS) { const el = body.querySelector<HTMLElement>(`#help-${s.id}`); if (el && el.offsetTop - body.scrollTop <= 80) cur = s.id; }
        if (body.scrollTop + body.clientHeight >= body.scrollHeight - 4) cur = SECTIONS[SECTIONS.length - 1].id;
        links.forEach((l) => l.classList.toggle('active', l.dataset.id === cur));
      };
      body.addEventListener('scroll', mark);
      root.append(
        h('div', { class: 'screen-header' }, icon('help', 'head-ico'), h('h2', { text: 'How to Play' }), h('span', { class: 'grow dim', text: 'Everything you need to know, in plain English.' }),
          btn(ui, ['Close ', kbd('Esc')], () => ui.closeScreen(), { sfx: 'close', id: 'help-close' })),
        h('div', { class: 'help-layout' }, h('nav', { class: 'help-nav' }, links), body));
      mark();
      if (params?.section) setTimeout(() => go(String(params.section), false), 0);
    },
  });
}
