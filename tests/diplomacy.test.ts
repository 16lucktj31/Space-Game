import { describe, expect, it } from 'vitest';
import { PACT_MIN_TURNS } from '../src/core/data/rules';
import {
  MIN_WAR_TURNS, PROPOSAL_TTL, REASON, addAttitude, aiPropose, atWar, attitudeLabel, cancelPact, declareWar,
  diplomacyActions, getAttitude, getAttitudeModifiers, getRelation, getStatus, hasContact, pactAcceptance,
  pairKey, peaceAcceptance, pendingProposals, playerStrength, proposePact, proposePeace, respondToProposal,
  setAttitude, tickDiplomacy,
} from '../src/core/diplomacy';
import { addFleet, addSystem, eventsFor, makeState } from './helpers-c';

const mod = (state: ReturnType<typeof makeState>, from: number, to: number, reason: string) =>
  getAttitudeModifiers(state, from, to).find((m) => m.reason === reason)?.value ?? 0;

describe('relations', () => {
  it('start at peace and use symmetric keys', () => {
    const s = makeState();
    expect(pairKey(2, 1)).toBe('1-2');
    expect(getStatus(s, 0, 1)).toBe('peace');
    expect(getStatus(s, 1, 1)).toBe('peace');
    expect(atWar(s, 0, 1)).toBe(false);
    expect(getRelation(s, 1, 0)).toBe(getRelation(s, 0, 1));
  });
});

describe('attitude maths', () => {
  it('sums, stacks per reason, clamps and labels', () => {
    const s = makeState();
    expect(getAttitude(s, 1, 0)).toBe(0);
    addAttitude(s, 1, 0, 'Gift', 10, 1);
    addAttitude(s, 1, 0, 'Gift', 10);
    addAttitude(s, 1, 0, 'Insult', -5);
    expect(getAttitudeModifiers(s, 1, 0)).toHaveLength(2);
    expect(mod(s, 1, 0, 'Gift')).toBe(20);
    expect(getAttitude(s, 1, 0)).toBe(15);
    expect(getAttitude(s, 0, 1)).toBe(0); // one-directional
    addAttitude(s, 1, 0, 'Gift', 500);
    expect(mod(s, 1, 0, 'Gift')).toBe(60);
    for (const r of ['a', 'b', 'c']) addAttitude(s, 1, 0, r, 60);
    expect(getAttitude(s, 1, 0)).toBe(100);
    for (const r of ['d', 'e', 'f', 'g', 'h', 'i']) addAttitude(s, 1, 0, r, -60);
    expect(getAttitude(s, 1, 0)).toBe(-100);
    expect(attitudeLabel(-80)).toBe('Hostile');
    expect(attitudeLabel(-20)).toBe('Wary');
    expect(attitudeLabel(0)).toBe('Neutral');
    expect(attitudeLabel(20)).toBe('Cordial');
    expect(attitudeLabel(70)).toBe('Friendly');
  });

  it('setAttitude replaces instead of stacking and 0 removes', () => {
    const s = makeState();
    setAttitude(s, 1, 0, 'Border', -10);
    setAttitude(s, 1, 0, 'Border', -10);
    expect(mod(s, 1, 0, 'Border')).toBe(-10);
    setAttitude(s, 1, 0, 'Border', 0);
    expect(getAttitudeModifiers(s, 1, 0)).toHaveLength(0);
  });

  it('decays toward zero each tick and drops spent modifiers', () => {
    const s = makeState(['coloniser']);
    addAttitude(s, 1, 0, 'Grudge', -2, 0.5);
    addAttitude(s, 1, 0, 'Favour', 1, 2);
    addAttitude(s, 1, 0, 'Forever', 7, 0);
    tickDiplomacy(s);
    expect(mod(s, 1, 0, 'Grudge')).toBe(-1.5);
    expect(mod(s, 1, 0, 'Favour')).toBe(0);
    for (let i = 0; i < 5; i++) tickDiplomacy(s);
    expect(getAttitudeModifiers(s, 1, 0).map((m) => m.reason)).toEqual(['Forever']);
    expect(mod(s, 1, 0, 'Forever')).toBe(7);
  });
});

describe('war', () => {
  it('declaring war changes status, angers the victim and raises events', () => {
    const s = makeState(['turtle', 'scientist']);
    s.turn = 7;
    declareWar(s, 0, 1);
    expect(atWar(s, 0, 1)).toBe(true);
    expect(atWar(s, 1, 0)).toBe(true);
    expect(getRelation(s, 0, 1).since).toBe(7);
    expect(mod(s, 1, 0, REASON.declaredWar)).toBe(-40);
    expect(mod(s, 2, 0, REASON.brokePact)).toBe(0);
    expect(eventsFor(s, 0, 'diplomacy')).toHaveLength(1);
    expect(eventsFor(s, 1, 'diplomacy')).toHaveLength(1);
    // declaring again does nothing
    declareWar(s, 1, 0);
    expect(mod(s, 1, 0, REASON.declaredWar)).toBe(-40);
    expect(mod(s, 0, 1, REASON.declaredWar)).toBe(0);
  });

  it('the human hears about wars between factions they have met', () => {
    const s = makeState(['warlord', 'turtle']);
    declareWar(s, 1, 2);
    expect(eventsFor(s, 0, 'diplomacy')).toHaveLength(1);
    const quiet = makeState(['warlord', 'turtle'], false);
    declareWar(quiet, 1, 2);
    expect(eventsFor(quiet, 0, 'diplomacy')).toHaveLength(0);
    expect(hasContact(quiet, 1, 2)).toBe(true); // war forces contact
  });

  it("friends of the victim think less of the attacker", () => {
    const s = makeState(['turtle', 'scientist', 'coloniser']);
    addAttitude(s, 2, 1, 'Old allies', 30, 0);
    declareWar(s, 0, 1);
    expect(mod(s, 2, 0, REASON.attackedFriend)).toBe(-10);
    expect(mod(s, 3, 0, REASON.attackedFriend)).toBe(0);
  });

  it('breaking a pact by declaring war damages reputation with everyone', () => {
    const s = makeState(['turtle', 'scientist', 'coloniser']);
    expect(proposePact(s, 0, 1).accepted).toBe(true);
    expect(getStatus(s, 0, 1)).toBe('pact');
    expect(mod(s, 1, 0, REASON.pact)).toBe(15);
    declareWar(s, 0, 1);
    expect(atWar(s, 0, 1)).toBe(true);
    expect(mod(s, 1, 0, REASON.brokeOurPact)).toBe(-50);
    expect(mod(s, 1, 0, REASON.pact)).toBe(0);
    expect(mod(s, 2, 0, REASON.brokePact)).toBe(-25);
    expect(mod(s, 3, 0, REASON.brokePact)).toBe(-25);
    expect(mod(s, 2, 1, REASON.brokePact)).toBe(0);
  });

  it('dead players cannot be involved', () => {
    const s = makeState();
    s.players[1].alive = false;
    declareWar(s, 0, 1);
    expect(atWar(s, 0, 1)).toBe(false);
  });
});

describe('peace', () => {
  it('is refused when not at war or too soon', () => {
    const s = makeState(['turtle']);
    expect(proposePeace(s, 0, 1)).toEqual({ accepted: false, reason: 'Not at war' });
    declareWar(s, 0, 1);
    s.turn += MIN_WAR_TURNS - 1;
    const r = proposePeace(s, 0, 1);
    expect(r.accepted).toBe(false);
    expect(r.reason).toMatch(/^Too soon/);
    expect(atWar(s, 0, 1)).toBe(true);
  });

  it('turtles forgive sooner than warlords', () => {
    const s = makeState(['turtle', 'warlord']);
    for (const p of [0, 1, 2]) addSystem(s, { q: p * 3, r: 0 }, p);
    declareWar(s, 0, 1);
    declareWar(s, 0, 2);
    for (let i = 0; i < 12; i++) { s.turn += 1; tickDiplomacy(s); }
    expect(peaceAcceptance(s, 0, 1).accepts).toBe(true);
    expect(peaceAcceptance(s, 0, 2).accepts).toBe(false);
    expect(proposePeace(s, 0, 2).accepted).toBe(false);
    expect(atWar(s, 0, 2)).toBe(true);
    s.pendingBattles.push({ id: 'b1', attacker: 0, defender: 1, attackerFleetIds: [], fromHex: { q: 0, r: 0 }, hex: { q: 1, r: 0 } });
    const r = proposePeace(s, 0, 1);
    expect(r.accepted).toBe(true);
    expect(getStatus(s, 0, 1)).toBe('peace');
    expect(getRelation(s, 0, 1).since).toBe(s.turn);
    expect(mod(s, 1, 0, REASON.madePeace)).toBe(10);
    expect(mod(s, 0, 1, REASON.madePeace)).toBe(10);
    expect(mod(s, 1, 0, REASON.declaredWar)).toBeLessThan(0); // the grudge lingers…
    const before = mod(s, 1, 0, REASON.declaredWar);
    tickDiplomacy(s);
    expect(mod(s, 1, 0, REASON.declaredWar)).toBeGreaterThan(before); // …and keeps fading
    expect(s.pendingBattles).toHaveLength(0);
  });

  it('a much stronger proposer is more persuasive; a winning recipient refuses', () => {
    const make = (humanShips: number, aiShips: number) => {
      const s = makeState(['coloniser']);
      addSystem(s, { q: 0, r: 0 }, 0);
      addSystem(s, { q: 6, r: 0 }, 1);
      if (humanShips) addFleet(s, 0, { q: 0, r: 0 }, humanShips);
      if (aiShips) addFleet(s, 1, { q: 6, r: 0 }, aiShips);
      declareWar(s, 1, 0); // the AI started it
      s.turn += 6;
      return s;
    };
    const strong = make(10, 1);
    const weak = make(1, 10);
    expect(playerStrength(strong, 0)).toBeGreaterThan(playerStrength(strong, 1));
    expect(peaceAcceptance(strong, 0, 1).score).toBeGreaterThan(peaceAcceptance(weak, 0, 1).score);
    expect(proposePeace(strong, 0, 1).accepted).toBe(true);
    expect(proposePeace(weak, 0, 1).accepted).toBe(false);
  });
});

describe('pacts', () => {
  it('need peace, contact and enough goodwill (by personality)', () => {
    const s = makeState(['warlord', 'coloniser', 'scientist', 'turtle']);
    expect(proposePact(s, 0, 1).accepted).toBe(false); // warlord 30
    expect(proposePact(s, 0, 2).accepted).toBe(false); // coloniser 15
    expect(proposePact(s, 0, 4).accepted).toBe(true);  // turtle 0
    addAttitude(s, 2, 0, 'Trade', 15, 0);
    expect(pactAcceptance(s, 0, 2).accepts).toBe(true);
    expect(proposePact(s, 0, 2).accepted).toBe(true);
    expect(proposePact(s, 0, 2).reason).toMatch(/already/i);
    tickDiplomacy(s); // scientist base +10 ≥ 5
    expect(proposePact(s, 0, 3).accepted).toBe(true);
    declareWar(s, 0, 1);
    expect(proposePact(s, 0, 1).accepted).toBe(false);

    const far = makeState(['turtle'], false);
    expect(proposePact(far, 0, 1)).toEqual({ accepted: false, reason: 'No contact yet' });
  });

  it('cancelling early counts as breaking it, cancelling later is clean', () => {
    const s = makeState(['turtle', 'scientist']);
    proposePact(s, 0, 1);
    s.turn += PACT_MIN_TURNS - 1;
    cancelPact(s, 0, 1);
    expect(getStatus(s, 0, 1)).toBe('peace');
    expect(mod(s, 1, 0, REASON.brokePact)).toBe(-20);
    expect(mod(s, 2, 0, REASON.brokePact)).toBe(-20);
    expect(mod(s, 1, 0, REASON.pact)).toBe(0);

    const t = makeState(['turtle', 'scientist']);
    proposePact(t, 0, 1);
    t.turn += PACT_MIN_TURNS;
    cancelPact(t, 0, 1);
    expect(getStatus(t, 0, 1)).toBe('peace');
    expect(mod(t, 1, 0, REASON.brokePact)).toBe(0);
    expect(mod(t, 2, 0, REASON.brokePact)).toBe(0);
    // cancelling a pact that does not exist is a no-op
    cancelPact(t, 0, 2);
    expect(getStatus(t, 0, 2)).toBe('peace');
  });
});

describe('proposals to the human', () => {
  it('AI peace offers wait for an answer and can be accepted', () => {
    const s = makeState(['turtle']);
    declareWar(s, 1, 0);
    s.turn += MIN_WAR_TURNS;
    const r = aiPropose(s, 1, 0, 'peace');
    expect(r.accepted).toBe(false);
    expect(r.proposalId).toBeTruthy();
    expect(atWar(s, 0, 1)).toBe(true);
    const list = pendingProposals(s, 0);
    expect(list).toEqual([{ id: r.proposalId, from: 1, to: 0, kind: 'peace', turn: s.turn }]);
    expect(pendingProposals(s, 1)).toHaveLength(0);
    expect(eventsFor(s, 0, 'diplomacy').some((e) => /offers peace/.test(e.text))).toBe(true);
    // no duplicates while one is open
    expect(aiPropose(s, 1, 0, 'peace').proposalId).toBe(r.proposalId);
    expect(pendingProposals(s, 0)).toHaveLength(1);
    expect(respondToProposal(s, r.proposalId!, true).accepted).toBe(true);
    expect(getStatus(s, 0, 1)).toBe('peace');
    expect(pendingProposals(s, 0)).toHaveLength(0);
    expect(respondToProposal(s, r.proposalId!, true).accepted).toBe(false);
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  });

  it('declining costs a little goodwill and stops repeat offers for a while', () => {
    const s = makeState(['turtle']);
    const r = aiPropose(s, 1, 0, 'pact');
    expect(pendingProposals(s, 0)).toHaveLength(1);
    expect(respondToProposal(s, r.proposalId!, false)).toEqual({ accepted: false, reason: 'Declined' });
    expect(getStatus(s, 0, 1)).toBe('peace');
    expect(mod(s, 1, 0, REASON.rejected)).toBe(-5);
    expect(aiPropose(s, 1, 0, 'pact').proposalId).toBeUndefined();
    s.turn += 20;
    expect(aiPropose(s, 1, 0, 'pact').proposalId).toBeTruthy();
  });

  it('offers expire and are dropped when they stop making sense', () => {
    const s = makeState(['turtle', 'scientist']);
    aiPropose(s, 1, 0, 'pact');
    aiPropose(s, 2, 0, 'pact');
    declareWar(s, 0, 2);
    expect(pendingProposals(s, 0).map((p) => p.from)).toEqual([1]);
    s.turn += PROPOSAL_TTL;
    tickDiplomacy(s);
    expect(pendingProposals(s, 0)).toHaveLength(0);
  });

  it('AI to AI resolves at once', () => {
    const s = makeState(['turtle', 'turtle']);
    const r = aiPropose(s, 1, 2, 'pact');
    expect(r.accepted).toBe(true);
    expect(getStatus(s, 1, 2)).toBe('pact');
    expect(pendingProposals(s, 2)).toHaveLength(0);
  });
});

describe('situational modifiers', () => {
  it('applies personality bases without stacking', () => {
    const s = makeState(['warlord', 'scientist', 'turtle', 'coloniser']);
    for (let i = 0; i < 3; i++) tickDiplomacy(s);
    expect(mod(s, 1, 0, REASON.warlord)).toBe(-15);
    expect(mod(s, 2, 0, REASON.scientist)).toBe(10);
    expect(mod(s, 3, 0, REASON.turtle)).toBe(5);
    expect(getAttitude(s, 4, 0)).toBe(0);
    expect(getAttitudeModifiers(s, 0, 1)).toHaveLength(0); // the human has no computed attitude
  });

  it('notices armed fleets near colonies (but not unarmed ones, and not during war)', () => {
    const s = makeState(['coloniser']);
    addSystem(s, { q: 0, r: 0 }, 1);
    addSystem(s, { q: 9, r: 0 }, 0);
    const scouts = addFleet(s, 0, { q: 2, r: 0 }, 1, false);
    tickDiplomacy(s);
    expect(mod(s, 1, 0, REASON.fleetsNear)).toBe(0);
    const war = addFleet(s, 0, { q: 3, r: 0 }, 2, true);
    tickDiplomacy(s);
    expect(mod(s, 1, 0, REASON.fleetsNear)).toBe(0);
    war.hex = { q: 1, r: 1 };
    tickDiplomacy(s);
    tickDiplomacy(s);
    expect(mod(s, 1, 0, REASON.fleetsNear)).toBe(-10);
    war.hex = { q: 8, r: 0 };
    tickDiplomacy(s);
    expect(mod(s, 1, 0, REASON.fleetsNear)).toBe(0);
    war.hex = scouts.hex;
    declareWar(s, 0, 1);
    tickDiplomacy(s);
    expect(mod(s, 1, 0, REASON.fleetsNear)).toBe(0);
  });

  it('rewards long peace up to a cap and resets after a war', () => {
    const s = makeState(['coloniser']);
    tickDiplomacy(s); // relations exist from turn 1
    s.turn = 35;
    tickDiplomacy(s);
    expect(mod(s, 1, 0, REASON.longPeace)).toBe(3);
    s.turn = 400;
    tickDiplomacy(s);
    expect(mod(s, 1, 0, REASON.longPeace)).toBe(15);
    declareWar(s, 1, 0);
    tickDiplomacy(s);
    expect(mod(s, 1, 0, REASON.longPeace)).toBe(0);
    s.turn += 10;
    respondToProposal(s, aiPropose(s, 1, 0, 'peace').proposalId!, true);
    s.turn += 20;
    tickDiplomacy(s);
    expect(mod(s, 1, 0, REASON.longPeace)).toBe(2);
  });

  it('reads relative strength through personality', () => {
    const s = makeState(['warlord', 'turtle']);
    addSystem(s, { q: 0, r: 0 }, 0);
    addSystem(s, { q: 6, r: 0 }, 1);
    addSystem(s, { q: -6, r: 0 }, 2);
    addFleet(s, 1, { q: 6, r: 0 }, 6);
    tickDiplomacy(s);
    expect(mod(s, 1, 0, REASON.weaker)).toBe(-10);  // warlord despises the weak human
    expect(mod(s, 2, 1, REASON.stronger)).toBe(-5); // turtle fears the strong warlord
    expect(mod(s, 2, 0, REASON.stronger)).toBe(0);
    expect(mod(s, 1, 2, REASON.weaker)).toBe(-10);
  });

  it('colonisers covet nearby systems', () => {
    const s = makeState(['coloniser']);
    addSystem(s, { q: 0, r: 0 }, 1);
    addSystem(s, { q: 2, r: 0 }, 0);
    addSystem(s, { q: 0, r: 4 }, 0);
    addSystem(s, { q: 9, r: -9 }, 0);
    tickDiplomacy(s);
    expect(mod(s, 1, 0, REASON.wantSystems)).toBe(-4);
    for (let i = 0; i < 10; i++) addSystem(s, { q: -1 - (i % 3), r: -1 + Math.floor(i / 3) }, 0);
    tickDiplomacy(s);
    expect(mod(s, 1, 0, REASON.wantSystems)).toBe(-15);
  });
});

describe('diplomacyActions', () => {
  const byId = (list: ReturnType<typeof diplomacyActions>) => Object.fromEntries(list.map((a) => [a.action, a]));
  it('disables everything without contact', () => {
    const s = makeState(['turtle'], false);
    const acts = diplomacyActions(s, 0, 1);
    expect(acts.map((a) => a.action)).toEqual(['declare_war', 'propose_peace', 'propose_pact', 'cancel_pact']);
    expect(acts.every((a) => !a.enabled && a.reason === 'No contact yet')).toBe(true);
  });
  it('follows the status', () => {
    const s = makeState(['turtle']);
    let a = byId(diplomacyActions(s, 0, 1));
    expect(a.declare_war.enabled).toBe(true);
    expect(a.propose_peace.enabled).toBe(false);
    expect(a.propose_pact.enabled).toBe(true);
    expect(a.cancel_pact.enabled).toBe(false);
    proposePact(s, 0, 1);
    a = byId(diplomacyActions(s, 0, 1));
    expect(a.declare_war.enabled).toBe(true);
    expect(a.declare_war.reason).toMatch(/pact/i);
    expect(a.propose_pact.enabled).toBe(false);
    expect(a.cancel_pact.enabled).toBe(true);
    expect(a.cancel_pact.reason).toBeTruthy();
    declareWar(s, 0, 1);
    a = byId(diplomacyActions(s, 0, 1));
    expect(a.declare_war.enabled).toBe(false);
    expect(a.propose_peace.enabled).toBe(false);
    expect(a.propose_peace.reason).toMatch(/^Too soon/);
    s.turn += MIN_WAR_TURNS;
    a = byId(diplomacyActions(s, 0, 1));
    expect(a.propose_peace.enabled).toBe(true);
    s.players[1].alive = false;
    expect(diplomacyActions(s, 0, 1).every((x) => !x.enabled)).toBe(true);
  });
});
