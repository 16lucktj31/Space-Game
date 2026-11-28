/** Pre-battle briefing: who is fighting, where, and what to expect — before any shot is fired. */
import { ASTEROID_DEFENCE_BONUS } from '../../core/data/rules';
import { canRetreat, COVER, sideStrength, type BattleState, type BattleUnit, type SideIndex } from '../../core/combat';
import { COUNTER_TABLE } from '../../core/designs';
import type { Terrain, WeaponType } from '../../core/types';
import { COLOR, fmt, h } from '../dom';
import { shipIcon } from './art';
import { dot } from './panels';
import type { BattleCtx } from './tactical';
import { enemyOf, hullName, plural, WEAPON_PLURAL } from './util';

const TERRAIN_BLURB: Record<Terrain, (b: BattleState) => string> = {
  empty: () => `Open space. A few drifting rocks give cover: a ship sitting in asteroids is ${COVER.asteroid}% harder to hit.`,
  system: () => `Inside a star system. A few drifting rocks give cover: a ship sitting in asteroids is ${COVER.asteroid}% harder to hit.`,
  asteroids: (b) => `An asteroid field. Lots of rock to hide behind (ships in asteroids are ${COVER.asteroid}% harder to hit) and the defenders know the ground: +${b.defenderEvasionBonus || ASTEROID_DEFENCE_BONUS}% evasion for every defending ship.`,
  nebula: () => `Inside a nebula. Gas clouds switch off the shields of any ship inside them and make it ${COVER.nebula}% harder to hit — great for armoured ships, bad for shielded ones.`,
  blackhole: () => 'At the edge of a black hole. Open space with scattered debris.',
};
const TERRAIN_TITLE: Record<Terrain, string> = { empty: 'Open space', system: 'Star system', asteroids: 'Asteroid field', nebula: 'Nebula', blackhole: 'Black hole rim' };

interface Hint { text: string; kind: 'good' | 'warn' | 'info' }

/** Plain-English matchup advice from the two fleets' weapons and defences. */
export function matchupHints(battle: BattleState, me: SideIndex): Hint[] {
  const mine = battle.units.filter((u) => u.side === me && u.alive);
  const theirs = battle.units.filter((u) => u.side !== me && u.alive);
  const types = (us: BattleUnit[]) => new Set<WeaponType>(us.flatMap((u) => u.weapons.map((w) => w.type)));
  const sum = (us: BattleUnit[], f: (u: BattleUnit) => number) => us.reduce((a, u) => a + f(u), 0);
  const my = types(mine);
  const foe = types(theirs);
  const out: Hint[] = [];
  const x = (t: WeaponType, layer: 'shields' | 'armour') => `×${COUNTER_TABLE[t][layer]}`;
  const side = (who: 'them' | 'me') => {
    const def = who === 'them' ? theirs : mine;
    const att = who === 'them' ? my : foe;
    const sh = sum(def, (u) => u.maxShields);
    const ar = sum(def, (u) => u.armour);
    const shieldy = sh > 0 && sh >= ar * 1.2;
    const armoury = ar > 0 && ar >= sh * 1.2;
    if (who === 'them') {
      if (shieldy && att.has('laser')) out.push({ kind: 'good', text: `Their fleet leans on shields — your lasers strip shields (${x('laser', 'shields')}).` });
      else if (shieldy && att.has('railgun') && !att.has('laser')) out.push({ kind: 'warn', text: `Their shields blunt your railguns (${x('railgun', 'shields')}) — attack from the flank or rear to slip past them.` });
      if (armoury && att.has('railgun')) out.push({ kind: 'good', text: `Their fleet is heavily armoured — your railguns crack armour (${x('railgun', 'armour')}).` });
      else if (armoury && att.has('laser') && !att.has('railgun')) out.push({ kind: 'warn', text: `Their armour soaks up your lasers (${x('laser', 'armour')}) — expect a slow fight.` });
      if (att.has('missile')) {
        const pd = sum(def, (u) => u.pointDefence);
        out.push(pd === 0 ? { kind: 'good', text: 'They have no point defence — every missile you fire gets through.' }
          : { kind: 'warn', text: 'They carry point defence — some of your missiles will be shot down.' });
      }
      if (att.has('fighter')) {
        const flak = sum(def, (u) => u.flak);
        const big = def.some((u) => u.size >= 4);
        if (flak > 0) out.push({ kind: 'warn', text: 'They have flak guns — your fighters will do much less damage.' });
        else if (big) out.push({ kind: 'good', text: 'They have big ships and no flak — your fighters will tear into them.' });
      }
    } else {
      if (att.has('missile') && sum(def, (u) => u.pointDefence) === 0) out.push({ kind: 'warn', text: 'Their missiles out-range you and you have no point defence — close the distance quickly.' });
      if (att.has('fighter') && sum(def, (u) => u.flak) === 0 && def.some((u) => u.size >= 4)) out.push({ kind: 'warn', text: 'They launch fighters and you have no flak — your big ships are their favourite target.' });
      if (shieldy && att.has('laser')) out.push({ kind: 'warn', text: 'Their lasers are good at stripping your shields — keep your nose pointed at them.' });
      if (armoury && att.has('railgun')) out.push({ kind: 'warn', text: 'Their railguns crack armour like yours — do not let them get close.' });
    }
  };
  side('them');
  side('me');
  const plats = theirs.filter((u) => u.isPlatform);
  if (plats.length) {
    const reach = Math.max(0, ...plats.flatMap((u) => u.weapons.map((w) => w.range)));
    out.push({ kind: 'info', text: `${plural(plats.length, 'defence platform')} cannot move${reach ? ` (their weapons reach ${reach} hexes)` : ''} — you choose when and where to engage them.` });
  }
  if (out.length === 0) out.push({ kind: 'info', text: 'No obvious weakness on either side — positioning will decide this. Hit them from the side or from behind.' });
  return out.slice(0, 5);
}

function sideCard(ctx: BattleCtx, side: SideIndex, maxStrength: number): HTMLElement {
  const { battle } = ctx;
  const units = battle.units.filter((u) => u.side === side);
  const ships = units.filter((u) => !u.isPlatform);
  const plats = units.filter((u) => u.isPlatform);
  const groups = new Map<string, BattleUnit[]>();
  for (const u of units) {
    const k = `${u.isPlatform ? 'P' : 'S'}|${u.hullId}|${u.designName}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(u);
  }
  const strength = sideStrength(battle, side);
  const hp = (f: (u: BattleUnit) => number) => units.reduce((a, u) => a + f(u), 0);
  const sh = hp((u) => u.shields); const ar = hp((u) => u.armour); const hu = hp((u) => u.hull);
  const total = Math.max(1, sh + ar + hu);
  const isYou = side === ctx.humanSide;
  return h('div', { class: `bt-brief-card panel ${isYou ? 'mine' : 'foe'}`, style: `--side:${ctx.colors[side]}` },
    h('div', { class: 'bt-brief-card-head' },
      h('div', { class: 'bt-brief-role' }, side === 0 ? 'Attacker' : 'Defender', isYou ? ' — you' : ''),
      h('h2', { style: `color:${ctx.colors[side]}` }, ctx.names[side])),
    h('div', { class: 'bt-brief-count dim' }, plural(ships.length, 'ship'), plats.length ? ` + ${plural(plats.length, 'defence platform')}` : ''),
    h('div', { class: 'bt-brief-list' },
      [...groups.values()].map((g) => {
        const u = g[0];
        const wtypes = new Map<string, { type: WeaponType; n: number }>();
        for (const w of u.weapons) { const e = wtypes.get(w.name) ?? { type: w.type, n: 0 }; e.n++; wtypes.set(w.name, e); }
        const hurt = g.filter((x) => x.hull < x.maxHull - 0.5 || x.armour < x.maxArmour - 0.5).length;
        const extras: string[] = [];
        if (u.pointDefence > 0) extras.push('point defence');
        if (u.flak > 0) extras.push('flak');
        return h('div', { class: 'bt-brief-row' },
          shipIcon(u.hullId, ctx.colors[side], 38, side === 1),
          h('div', { class: 'grow' },
            h('div', null, h('b', null, `${g.length}× ${u.designName}`), h('span', { class: 'dim' }, ` · ${hullName(u)}`),
              hurt ? h('span', { class: 'warn' }, ` · ${hurt} damaged`) : null),
            h('div', { class: 'bt-brief-weapons' },
              wtypes.size ? [...wtypes.entries()].map(([name, e]) => h('span', { title: WEAPON_PLURAL[e.type] }, dot(COLOR[e.type]), `${e.n > 1 ? `${e.n}× ` : ''}${name}`)) : h('span', { class: 'faint' }, 'unarmed'),
              extras.length ? h('span', { class: 'faint' }, `+ ${extras.join(', ')}`) : null)),
          h('div', { class: 'bt-brief-hp mono dim', title: 'Shields / armour / hull of one ship' },
            h('span', { style: `color:${COLOR.shields}` }, fmt(Math.round(u.maxShields))), ' / ',
            h('span', { style: `color:${COLOR.armour}` }, fmt(Math.round(u.maxArmour))), ' / ',
            h('span', { style: `color:${COLOR.hull}` }, fmt(Math.round(u.maxHull)))));
      }),
      units.length === 0 ? h('div', { class: 'dim' }, 'Nothing to fight with.') : null),
    h('div', { class: 'bt-brief-totals' },
      h('div', { class: 'spread' }, h('span', { class: 'dim' }, 'Fleet strength'), h('b', { class: 'mono' }, fmt(Math.round(strength)))),
      h('div', { class: 'bt-brief-strength', title: 'A rough rating of staying power × firepower. The longer bar is the stronger fleet.' },
        h('span', { style: `width:${Math.max(2, (strength / Math.max(1, maxStrength)) * 100)}%;background:${ctx.colors[side]}` })),
      h('div', { class: 'spread', style: 'margin-top:6px' }, h('span', { class: 'dim' }, 'Total protection'),
        h('span', { class: 'mono' }, h('span', { style: `color:${COLOR.shields}` }, `${fmt(Math.round(sh))} shields`), ' · ',
          h('span', { style: `color:${COLOR.armour}` }, `${fmt(Math.round(ar))} armour`), ' · ', h('span', { style: `color:${COLOR.hull}` }, `${fmt(Math.round(hu))} hull`))),
      h('div', { class: 'bt-brief-layers' },
        h('span', { style: `flex:${sh / total};background:${COLOR.shields}` }), h('span', { style: `flex:${ar / total};background:${COLOR.armour}` }),
        h('span', { style: `flex:${hu / total};background:${COLOR.hull}` }))),
  );
}

export interface BriefingActions { fight(): void; auto(): void; retreat(): void }

export function mountBriefing(root: HTMLElement, ctx: BattleCtx, act: BriefingActions): HTMLElement {
  const { battle, humanSide } = ctx;
  const s0 = sideStrength(battle, 0);
  const s1 = sideStrength(battle, 1);
  const max = Math.max(s0, s1, 1);
  const mine = humanSide === 0 ? s0 : s1;
  const theirs = humanSide === 0 ? s1 : s0;
  const ratio = theirs > 0 ? mine / theirs : 9;
  const odds = ratio > 1.6 ? ['Strongly in your favour', 'good'] : ratio > 1.15 ? ['In your favour', 'good'] : ratio > 0.87 ? ['Evenly matched', 'warn']
    : ratio > 0.6 ? ['Against you', 'bad'] : ['Heavily against you', 'bad'];
  const attacking = humanSide === 0;
  const mayRetreat = attacking && canRetreat(battle, 0);
  const hints = matchupHints(battle, humanSide);
  const el = h('div', { class: 'bt-briefing' },
    h('div', { class: 'bt-brief-head' },
      h('div', { class: 'bt-brief-kicker' }, attacking ? 'You are attacking' : `${ctx.names[enemyOf(humanSide)]} is attacking you`),
      h('h1', null, `Battle at ${ctx.place}`),
      h('div', { class: 'bt-brief-terrain' }, h('b', null, `${TERRAIN_TITLE[battle.terrain]}. `), TERRAIN_BLURB[battle.terrain](battle))),
    h('div', { class: 'bt-brief-sides' },
      sideCard(ctx, 0, max),
      h('div', { class: 'bt-brief-vs' }, h('div', { class: 'bt-vs' }, 'VS'),
        h('div', { class: 'dim' }, 'The odds'), h('div', { class: `bt-odds ${odds[1]}` }, odds[0])),
      sideCard(ctx, 1, max)),
    h('div', { class: 'bt-brief-hints panel' },
      h('div', { class: 'panel-title' }, 'What to expect'),
      h('div', { class: 'panel-body' }, hints.map((x) => h('div', { class: `bt-hint-line ${x.kind}` }, h('span', { class: 'bt-hint-mark' }, x.kind === 'good' ? '▲' : x.kind === 'warn' ? '▼' : '●'), x.text)))),
    h('div', { class: 'bt-brief-actions' },
      h('div', { class: 'bt-brief-action' },
        h('button', { class: 'btn btn-primary btn-big', id: 'bt-fight', onclick: () => act.fight() }, 'Fight battle ', h('span', { class: 'kbd' }, 'Enter')),
        h('div', { class: 'faint' }, 'Command your ships yourself, turn by turn.')),
      h('div', { class: 'bt-brief-action' },
        h('button', { class: 'btn btn-big', id: 'bt-auto', onclick: () => act.auto() }, 'Auto-resolve'),
        h('div', { class: 'faint' }, 'The computer fights for both sides. Same rules, instant result.')),
      attacking ? h('div', { class: 'bt-brief-action' },
        h('button', { class: 'btn btn-danger btn-big', id: 'bt-brief-retreat', disabled: !mayRetreat, onclick: () => act.retreat() }, 'Retreat'),
        h('div', { class: 'faint' }, 'Call off the attack. Your fleet stays where it is; ships may take a parting hit.')) : null),
  );
  root.appendChild(el);
  return el;
}
