/**
 * War, peace, pacts and AI attitude. Owned by the RESEARCH, DIPLOMACY & SAVES agent. See DESIGN.md §9.
 *
 *  - Status between two players: 'war' | 'peace' | 'pact' (everyone starts at peace).
 *  - Attitude (how `from` feels about `to`) = sum of named modifiers, clamped to −100…100.
 *    One-off modifiers (addAttitude) stack per reason (±60 per reason) and decay toward 0 each turn.
 *    Situational modifiers (setAttitude) are recomputed every turn by tickDiplomacy and do not stack.
 *  - AI recipients answer proposals at once. Proposals from an AI to the HUMAN are stored in
 *    state.ext.diplomacy.proposals until the UI answers them with respondToProposal (they expire after
 *    PROPOSAL_TTL turns).
 *  - Module-private saved data lives in state.ext.diplomacy.
 */
import { PACT_MIN_TURNS } from './data/rules';
import { fleetPower } from './designs';
import { distance } from './hex';
import { addEvent, getDesign, newId } from './state';
import type { AttitudeModifier, DiploStatus, GameState, Id, Personality, PlayerId, Relation } from './types';

export const pairKey = (a: PlayerId, b: PlayerId): string => (a < b ? `${a}-${b}` : `${b}-${a}`);

/** Relation between two players (created as 'peace' on first access). */
export function getRelation(state: GameState, a: PlayerId, b: PlayerId): Relation {
  const k = pairKey(a, b);
  if (!state.diplomacy[k]) state.diplomacy[k] = { status: 'peace', since: state.turn, modifiers: {} };
  return state.diplomacy[k];
}
export const getStatus = (state: GameState, a: PlayerId, b: PlayerId): DiploStatus => (a === b ? 'peace' : getRelation(state, a, b).status);
export const atWar = (state: GameState, a: PlayerId, b: PlayerId): boolean => a !== b && getRelation(state, a, b).status === 'war';

// ───────────────────────────── constants ─────────────────────────────

/** A war must last this many turns before peace can be proposed. */
export const MIN_WAR_TURNS = 5;
/** Turns an AI→human proposal stays open. */
export const PROPOSAL_TTL = 3;
/** After the human declines, the same AI will not repeat the same offer for this many turns. */
export const PROPOSAL_COOLDOWN = 8;
/** One reason can never be worth more than ± this. */
export const MAX_PER_REASON = 60;
const DEFAULT_DECAY = 0.5;
/** Strength points per colony (a starter frigate is worth roughly 30). */
const COLONY_STRENGTH = 20;

export const REASON = {
  declaredWar: 'You declared war on us',
  brokePact: 'You broke a pact',
  brokeOurPact: 'You broke our pact',
  attackedFriend: 'You attacked our friend',
  madePeace: 'We made peace',
  pact: 'Non-aggression pact',
  rejected: 'You rejected our offer',
  fleetsNear: 'Your fleets are near our colonies',
  longPeace: 'Long peace',
  weaker: 'You are weaker than us',
  stronger: 'You are stronger than us',
  wantSystems: 'You hold systems we want',
  warlord: 'Warlords respect no one',
  scientist: 'Scientists are open-minded',
  turtle: 'Turtles value quiet neighbours',
} as const;

/** Minimum attitude an AI needs before it signs a non-aggression pact. */
export const PACT_THRESHOLD: Record<Personality, number> = { warlord: 30, coloniser: 15, scientist: 5, turtle: 0 };
/** Minimum "war weariness" score an AI needs before it accepts peace (warlords are stubborn, turtles keen). */
export const PEACE_THRESHOLD: Record<Personality, number> = { warlord: 30, coloniser: 10, scientist: 0, turtle: -15 };

// ───────────────────────────── module-private saved data ─────────────────────────────

export type ProposalKind = 'peace' | 'pact';
export interface Proposal { id: Id; from: PlayerId; to: PlayerId; kind: ProposalKind; turn: number }

interface DiploExt {
  proposals: Proposal[];
  /** pairKey → turn the current unbroken stretch of peace began */
  peaceSince: Record<string, number>;
  /** pairKey → who declared the current war */
  aggressor: Record<string, PlayerId>;
  /** `${from}>${to}:${kind}` → turn the human last declined that offer */
  declined: Record<string, number>;
}

function ext(state: GameState): DiploExt {
  if (!state.ext) state.ext = {};
  let e = state.ext.diplomacy as DiploExt | undefined;
  if (!e || typeof e !== 'object') { e = { proposals: [], peaceSince: {}, aggressor: {}, declined: {} }; state.ext.diplomacy = e; }
  if (!Array.isArray(e.proposals)) e.proposals = [];
  if (!e.peaceSince) e.peaceSince = {};
  if (!e.aggressor) e.aggressor = {};
  if (!e.declined) e.declined = {};
  return e;
}

// ───────────────────────────── small helpers ─────────────────────────────

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const valid = (state: GameState, a: PlayerId, b: PlayerId): boolean =>
  a !== b && !!state.players[a] && !!state.players[b] && state.players[a].alive && state.players[b].alive;
const nameOf = (state: GameState, pid: PlayerId): string => state.players[pid]?.name ?? `Player ${pid}`;

/** True if either player has met the other (seen a ship or colony). Diplomacy needs contact. */
export function hasContact(state: GameState, a: PlayerId, b: PlayerId): boolean {
  const pa = state.players[a];
  const pb = state.players[b];
  if (!pa || !pb || a === b) return false;
  return (pa.contacts ?? []).includes(b) || (pb.contacts ?? []).includes(a);
}

function makeContact(state: GameState, a: PlayerId, b: PlayerId): void {
  const pa = state.players[a];
  const pb = state.players[b];
  if (!pa.contacts.includes(b)) pa.contacts.push(b);
  if (!pb.contacts.includes(a)) pb.contacts.push(a);
}

/** Rough military + territorial strength: power of every fleet plus a value per colony. */
export function playerStrength(state: GameState, pid: PlayerId): number {
  let s = 0;
  for (const id in state.fleets) {
    const f = state.fleets[id];
    if (f.owner !== pid) continue;
    try { s += fleetPower(state, f); } catch { /* a ship with a missing design counts for nothing */ }
  }
  for (const id in state.systems) if (state.systems[id].owner === pid) s += COLONY_STRENGTH;
  return s;
}

/** Turns the two players have been in their current status. */
export const turnsInStatus = (state: GameState, a: PlayerId, b: PlayerId): number => state.turn - getRelation(state, a, b).since;

// ───────────────────────────── attitude ─────────────────────────────

function modList(state: GameState, from: PlayerId, to: PlayerId): AttitudeModifier[] {
  const rel = getRelation(state, from, to);
  if (!rel.modifiers[from]) rel.modifiers[from] = [];
  return rel.modifiers[from];
}

/** How `from` feels about `to`: sum of modifiers, clamped to -100..100 (rounded to a whole number). */
export function getAttitude(state: GameState, from: PlayerId, to: PlayerId): number {
  if (from === to) return 0;
  const sum = (getRelation(state, from, to).modifiers[from] ?? []).reduce((a, m) => a + m.value, 0);
  return Math.round(clamp(sum, -100, 100));
}

/** The named reasons behind getAttitude (a copy, biggest effect first). */
export function getAttitudeModifiers(state: GameState, from: PlayerId, to: PlayerId): AttitudeModifier[] {
  if (from === to) return [];
  return (getRelation(state, from, to).modifiers[from] ?? [])
    .map((m) => ({ ...m }))
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
}

/**
 * Add (or stack onto an existing same-reason) modifier. The value per reason is clamped to ±60.
 * `decay` is how far it moves toward 0 each turn (default 0.5; 0 = permanent); when stacking, a given
 * decay replaces the old one.
 */
export function addAttitude(state: GameState, from: PlayerId, to: PlayerId, reason: string, value: number, decay?: number): void {
  if (from === to || !state.players[from] || !state.players[to]) return;
  const list = modList(state, from, to);
  const m = list.find((x) => x.reason === reason);
  if (m) {
    m.value = clamp(m.value + value, -MAX_PER_REASON, MAX_PER_REASON);
    if (decay !== undefined) m.decay = decay;
    if (m.value === 0) list.splice(list.indexOf(m), 1);
  } else if (value !== 0) {
    list.push({ reason, value: clamp(value, -MAX_PER_REASON, MAX_PER_REASON), decay: decay ?? DEFAULT_DECAY });
  }
}

/** Set a non-stacking, non-decaying modifier to exactly `value` (0 removes it). Used for situational reasons. */
export function setAttitude(state: GameState, from: PlayerId, to: PlayerId, reason: string, value: number): void {
  if (from === to || !state.players[from] || !state.players[to]) return;
  const list = modList(state, from, to);
  const i = list.findIndex((x) => x.reason === reason);
  const v = clamp(value, -MAX_PER_REASON, MAX_PER_REASON);
  if (v === 0) { if (i >= 0) list.splice(i, 1); return; }
  if (i >= 0) { list[i].value = v; list[i].decay = 0; } else list.push({ reason, value: v, decay: 0 });
}

/** Word for an attitude number: Hostile / Wary / Neutral / Cordial / Friendly. */
export function attitudeLabel(value: number): string {
  if (value <= -40) return 'Hostile';
  if (value <= -15) return 'Wary';
  if (value < 15) return 'Neutral';
  if (value < 40) return 'Cordial';
  return 'Friendly';
}

// ───────────────────────────── acceptance logic (pure) ─────────────────────────────

export interface Acceptance { accepts: boolean; score: number; threshold: number; reason: string }

/**
 * Would `recipient` (an AI) accept peace from `proposer`? War weariness = attitude + 2 per turn at war
 * + up to ±40 for relative strength (a stronger proposer is more persuasive) − 15 if the recipient started
 * the war. Compared with a personality threshold.
 */
export function peaceAcceptance(state: GameState, proposer: PlayerId, recipient: PlayerId): Acceptance {
  const p = state.players[recipient]?.personality ?? 'coloniser';
  const threshold = PEACE_THRESHOLD[p];
  const sP = playerStrength(state, proposer);
  const sR = playerStrength(state, recipient);
  const strength = Math.round((40 * (sP - sR)) / Math.max(sP, sR, 1));
  const started = ext(state).aggressor[pairKey(proposer, recipient)] === recipient ? -15 : 0;
  const score = getAttitude(state, recipient, proposer) + 2 * turnsInStatus(state, proposer, recipient) + strength + started;
  const accepts = score >= threshold;
  let reason = 'Peace accepted';
  if (!accepts) reason = strength < -10 ? 'They refuse: they believe they are winning' : 'They refuse: they are not ready to forgive';
  return { accepts, score, threshold, reason };
}

/** Would `recipient` (an AI) sign a non-aggression pact with `proposer`? Attitude vs a personality threshold. */
export function pactAcceptance(state: GameState, proposer: PlayerId, recipient: PlayerId): Acceptance {
  const p = state.players[recipient]?.personality ?? 'coloniser';
  const threshold = PACT_THRESHOLD[p];
  const score = getAttitude(state, recipient, proposer);
  const accepts = score >= threshold;
  return { accepts, score, threshold, reason: accepts ? 'Pact signed' : 'They refuse: they do not trust you enough' };
}

// ───────────────────────────── status changes ─────────────────────────────

function dropProposals(state: GameState, keep: (p: Proposal) => boolean): void {
  const e = ext(state);
  e.proposals = e.proposals.filter(keep);
}
const between = (a: PlayerId, b: PlayerId) => (p: { from: PlayerId; to: PlayerId }): boolean =>
  (p.from === a && p.to === b) || (p.from === b && p.to === a);

/** Tell the human about something between two other factions (only if they have met one of them). */
function tellHuman(state: GameState, a: PlayerId, b: PlayerId, text: string): void {
  for (const pl of state.players) {
    if (!pl.isHuman || !pl.alive || pl.id === a || pl.id === b) continue;
    if (hasContact(state, pl.id, a) || hasContact(state, pl.id, b)) addEvent(state, pl.id, 'diplomacy', text);
  }
}

/** Immediately go to war. Breaking a pact angers everyone. Raises events. No-op if already at war or either is dead. */
export function declareWar(state: GameState, from: PlayerId, to: PlayerId): void {
  if (!valid(state, from, to)) return;
  const rel = getRelation(state, from, to);
  if (rel.status === 'war') return;
  const wasPact = rel.status === 'pact';
  const k = pairKey(from, to);
  const e = ext(state);

  // who counted `to` as a friend BEFORE the war (so the order of updates below cannot matter)
  const friends = state.players.filter((p) => p.alive && p.id !== from && p.id !== to && !atWar(state, p.id, to)
    && (getStatus(state, p.id, to) === 'pact' || getAttitude(state, p.id, to) >= 20)).map((p) => p.id);

  rel.status = 'war';
  rel.since = state.turn;
  e.aggressor[k] = from;
  delete e.peaceSince[k];
  makeContact(state, from, to);
  dropProposals(state, (p) => !between(from, to)(p));
  for (const [x, y] of [[from, to], [to, from]] as const) {
    setAttitude(state, x, y, REASON.pact, 0);
    setAttitude(state, x, y, REASON.longPeace, 0);
    setAttitude(state, x, y, REASON.fleetsNear, 0);
    const list = modList(state, x, y);
    const i = list.findIndex((m) => m.reason === REASON.madePeace);
    if (i >= 0) list.splice(i, 1);
  }

  if (wasPact) {
    addAttitude(state, to, from, REASON.brokeOurPact, -50, 0.2);
    for (const p of state.players) {
      if (!p.alive || p.id === from || p.id === to) continue;
      addAttitude(state, p.id, from, REASON.brokePact, -25, 0.2);
    }
  } else {
    addAttitude(state, to, from, REASON.declaredWar, -40, 0.5);
  }
  for (const pid of friends) addAttitude(state, pid, from, REASON.attackedFriend, -10, 0.5);

  const pactNote = wasPact ? ' — breaking the non-aggression pact' : '';
  addEvent(state, from, 'diplomacy', `We have declared war on ${nameOf(state, to)}${pactNote}.`);
  addEvent(state, to, 'diplomacy', `${nameOf(state, from)} has declared war on us${pactNote}!`);
  tellHuman(state, from, to, `${nameOf(state, from)} has declared war on ${nameOf(state, to)}${pactNote}.`);
}

function makePeace(state: GameState, a: PlayerId, b: PlayerId): void {
  const rel = getRelation(state, a, b);
  const k = pairKey(a, b);
  const e = ext(state);
  rel.status = 'peace';
  rel.since = state.turn;
  e.peaceSince[k] = state.turn;
  delete e.aggressor[k];
  addAttitude(state, a, b, REASON.madePeace, 10, 0.25);
  addAttitude(state, b, a, REASON.madePeace, 10, 0.25);
  state.pendingBattles = state.pendingBattles.filter((pb) =>
    !((pb.attacker === a && pb.defender === b) || (pb.attacker === b && pb.defender === a)));
  dropProposals(state, (p) => !between(a, b)(p));
  addEvent(state, a, 'diplomacy', `We are at peace with ${nameOf(state, b)}.`);
  addEvent(state, b, 'diplomacy', `We are at peace with ${nameOf(state, a)}.`);
  tellHuman(state, a, b, `${nameOf(state, a)} and ${nameOf(state, b)} have made peace.`);
}

function makePact(state: GameState, a: PlayerId, b: PlayerId): void {
  const rel = getRelation(state, a, b);
  const e = ext(state);
  const k = pairKey(a, b);
  if (e.peaceSince[k] === undefined) e.peaceSince[k] = rel.since;
  rel.status = 'pact';
  rel.since = state.turn;
  setAttitude(state, a, b, REASON.pact, 15);
  setAttitude(state, b, a, REASON.pact, 15);
  dropProposals(state, (p) => !between(a, b)(p));
  addEvent(state, a, 'diplomacy', `We signed a non-aggression pact with ${nameOf(state, b)}.`);
  addEvent(state, b, 'diplomacy', `We signed a non-aggression pact with ${nameOf(state, a)}.`);
  tellHuman(state, a, b, `${nameOf(state, a)} and ${nameOf(state, b)} signed a non-aggression pact.`);
}

function peaceBlocker(state: GameState, from: PlayerId, to: PlayerId): string | null {
  if (!valid(state, from, to)) return 'Not possible';
  if (!hasContact(state, from, to)) return 'No contact yet';
  if (!atWar(state, from, to)) return 'Not at war';
  const left = MIN_WAR_TURNS - turnsInStatus(state, from, to);
  if (left > 0) return `Too soon — the war has only just begun (${left} more turn${left === 1 ? '' : 's'})`;
  return null;
}

function pactBlocker(state: GameState, from: PlayerId, to: PlayerId): string | null {
  if (!valid(state, from, to)) return 'Not possible';
  if (!hasContact(state, from, to)) return 'No contact yet';
  const st = getStatus(state, from, to);
  if (st === 'war') return 'You are at war';
  if (st === 'pact') return 'You already have a pact';
  return null;
}

function createProposal(state: GameState, from: PlayerId, to: PlayerId, kind: ProposalKind): { accepted: boolean; reason: string; proposalId?: Id } {
  const e = ext(state);
  const existing = e.proposals.find((p) => p.from === from && p.to === to && p.kind === kind);
  if (existing) return { accepted: false, reason: 'Proposal already sent', proposalId: existing.id };
  const last = e.declined[`${from}>${to}:${kind}`];
  if (last !== undefined && state.turn - last < PROPOSAL_COOLDOWN) return { accepted: false, reason: 'They declined recently' };
  const prop: Proposal = { id: newId(state, 'prop'), from, to, kind, turn: state.turn };
  e.proposals.push(prop);
  addEvent(state, to, 'diplomacy', kind === 'peace'
    ? `${nameOf(state, from)} offers peace. Answer in the Diplomacy screen.`
    : `${nameOf(state, from)} proposes a non-aggression pact. Answer in the Diplomacy screen.`);
  return { accepted: false, reason: 'Proposal sent', proposalId: prop.id };
}

const isHumanTarget = (state: GameState, from: PlayerId, to: PlayerId): boolean =>
  !!state.players[to]?.isHuman && !state.players[from]?.isHuman;

/**
 * Ask for peace (must have been at war for MIN_WAR_TURNS, else refused with "Too soon…").
 * AI recipients decide at once (see peaceAcceptance) and peace is applied if they accept.
 * An AI asking the HUMAN creates a pending proposal instead (accepted: false, reason 'Proposal sent').
 */
export function proposePeace(state: GameState, from: PlayerId, to: PlayerId): { accepted: boolean; reason: string } {
  const block = peaceBlocker(state, from, to);
  if (block) return { accepted: false, reason: block };
  if (isHumanTarget(state, from, to)) return createProposal(state, from, to, 'peace');
  const a = peaceAcceptance(state, from, to);
  if (a.accepts) makePeace(state, from, to);
  return { accepted: a.accepts, reason: a.reason };
}

/** Ask for a non-aggression pact (must be at peace). Same AI/human handling as proposePeace. */
export function proposePact(state: GameState, from: PlayerId, to: PlayerId): { accepted: boolean; reason: string } {
  const block = pactBlocker(state, from, to);
  if (block) return { accepted: false, reason: block };
  if (isHumanTarget(state, from, to)) return createProposal(state, from, to, 'pact');
  const a = pactAcceptance(state, from, to);
  if (a.accepts) makePact(state, from, to);
  return { accepted: a.accepts, reason: a.reason };
}

/**
 * End a pact and return to plain peace. Before rules.PACT_MIN_TURNS have passed this counts as breaking it:
 * every other living player (the partner included) thinks 20 worse of `from`.
 */
export function cancelPact(state: GameState, from: PlayerId, to: PlayerId): void {
  if (!valid(state, from, to)) return;
  const rel = getRelation(state, from, to);
  if (rel.status !== 'pact') return;
  const early = state.turn - rel.since < PACT_MIN_TURNS;
  rel.status = 'peace';
  rel.since = state.turn;
  setAttitude(state, from, to, REASON.pact, 0);
  setAttitude(state, to, from, REASON.pact, 0);
  if (early) {
    for (const p of state.players) {
      if (!p.alive || p.id === from) continue;
      addAttitude(state, p.id, from, REASON.brokePact, -20, 0.2);
    }
  }
  addEvent(state, from, 'diplomacy', `We ended our non-aggression pact with ${nameOf(state, to)}.`);
  addEvent(state, to, 'diplomacy', `${nameOf(state, from)} has ended our non-aggression pact${early ? ' early' : ''}.`);
  tellHuman(state, from, to, `${nameOf(state, from)} ended its pact with ${nameOf(state, to)}.`);
}

// ───────────────────────────── proposals to the human ─────────────────────────────

/** Open offers waiting for this player's answer (AI → human). */
export function pendingProposals(state: GameState, pid: PlayerId): Proposal[] {
  return ext(state).proposals.filter((p) => p.to === pid).map((p) => ({ ...p }));
}

/** The human answers an offer. Accepting applies peace / the pact; declining costs a little goodwill. */
export function respondToProposal(state: GameState, proposalId: Id, accept: boolean): { accepted: boolean; reason: string } {
  const e = ext(state);
  const prop = e.proposals.find((p) => p.id === proposalId);
  if (!prop) return { accepted: false, reason: 'That offer is no longer open' };
  e.proposals = e.proposals.filter((p) => p.id !== proposalId);
  const { from, to, kind } = prop;
  if (!valid(state, from, to)) return { accepted: false, reason: 'That offer is no longer open' };
  if (!accept) {
    e.declined[`${from}>${to}:${kind}`] = state.turn;
    addAttitude(state, from, to, REASON.rejected, -5, 0.5);
    addEvent(state, from, 'diplomacy', `${nameOf(state, to)} rejected our offer.`);
    return { accepted: false, reason: 'Declined' };
  }
  const st = getStatus(state, from, to);
  if (kind === 'peace') {
    if (st !== 'war') return { accepted: false, reason: 'You are no longer at war' };
    makePeace(state, from, to);
    return { accepted: true, reason: 'Peace accepted' };
  }
  if (st !== 'peace') return { accepted: false, reason: st === 'war' ? 'You are at war' : 'You already have a pact' };
  makePact(state, from, to);
  return { accepted: true, reason: 'Pact signed' };
}

/**
 * For the AI module: make an offer. AI → AI resolves instantly with the usual acceptance logic;
 * AI → human creates a pending proposal (plus a 'diplomacy' event) and returns its id.
 */
export function aiPropose(state: GameState, from: PlayerId, to: PlayerId, kind: ProposalKind): { accepted: boolean; reason: string; proposalId?: Id } {
  return kind === 'peace' ? proposePeace(state, from, to) : proposePact(state, from, to);
}

// ───────────────────────────── UI helper ─────────────────────────────

export type DiplomacyActionId = 'declare_war' | 'propose_peace' | 'propose_pact' | 'cancel_pact';
export interface DiplomacyAction {
  action: DiplomacyActionId;
  enabled: boolean;
  /** why it is disabled — or, when enabled, a warning worth showing before confirming */
  reason?: string;
}

/** The four diplomacy buttons for `from` dealing with `to`, with enabled state and reasons. */
export function diplomacyActions(state: GameState, from: PlayerId, to: PlayerId): DiplomacyAction[] {
  const order: DiplomacyActionId[] = ['declare_war', 'propose_peace', 'propose_pact', 'cancel_pact'];
  const off = (reason: string): DiplomacyAction[] => order.map((action) => ({ action, enabled: false, reason }));
  if (from === to || !state.players[from] || !state.players[to]) return off('Not possible');
  if (!state.players[to].alive) return off('This faction has been eliminated');
  if (!state.players[from].alive) return off('You have been eliminated');
  if (!hasContact(state, from, to)) return off('No contact yet');
  const st = getStatus(state, from, to);
  const out: DiplomacyAction[] = [];

  if (st === 'war') out.push({ action: 'declare_war', enabled: false, reason: 'Already at war' });
  else if (st === 'pact') out.push({ action: 'declare_war', enabled: true, reason: 'Breaks your pact — every faction will trust you less' });
  else out.push({ action: 'declare_war', enabled: true });

  const pb = peaceBlocker(state, from, to);
  out.push(pb ? { action: 'propose_peace', enabled: false, reason: pb } : { action: 'propose_peace', enabled: true });

  const cb = pactBlocker(state, from, to);
  out.push(cb ? { action: 'propose_pact', enabled: false, reason: cb } : { action: 'propose_pact', enabled: true });

  if (st !== 'pact') out.push({ action: 'cancel_pact', enabled: false, reason: 'No pact to cancel' });
  else {
    const left = PACT_MIN_TURNS - turnsInStatus(state, from, to);
    out.push(left > 0
      ? { action: 'cancel_pact', enabled: true, reason: `Cancelling in the first ${PACT_MIN_TURNS} turns counts as breaking it (${left} to go)` }
      : { action: 'cancel_pact', enabled: true });
  }
  return out;
}

// ───────────────────────────── per-turn tick ─────────────────────────────

function isArmed(state: GameState, fleetId: Id): boolean {
  const f = state.fleets[fleetId];
  for (const sid of f.shipIds) {
    const ship = state.ships[sid];
    const d = ship ? getDesign(state, ship.designId) : undefined;
    if (d && d.weapons.length > 0) return true;
  }
  return false;
}

/** Per-turn: decay modifiers, recompute situational modifiers (border friction, long peace, …), expire old proposals. */
export function tickDiplomacy(state: GameState): void {
  const e = ext(state);

  // 1. decay
  for (const k in state.diplomacy) {
    const rel = state.diplomacy[k];
    for (const pid in rel.modifiers) {
      const list = rel.modifiers[pid];
      for (const m of list) {
        if (!(m.decay > 0)) continue;
        m.value = m.value > 0 ? Math.max(0, m.value - m.decay) : Math.min(0, m.value + m.decay);
      }
      rel.modifiers[pid] = list.filter((m) => Math.abs(m.value) > 1e-9);
    }
  }

  // 2. situational modifiers — how each living AI (`from`) feels about each other living player (`to`)
  const living = state.players.filter((p) => p.alive);
  const strength: Record<number, number> = {};
  const colonies: Record<number, { q: number; r: number }[]> = {};
  for (const p of living) { strength[p.id] = playerStrength(state, p.id); colonies[p.id] = []; }
  for (const id in state.systems) {
    const s = state.systems[id];
    if (s.owner !== null && colonies[s.owner]) colonies[s.owner].push(s.hex);
  }
  const armed: Record<number, { q: number; r: number }[]> = {};
  for (const id in state.fleets) {
    const f = state.fleets[id];
    if (!colonies[f.owner] || !isArmed(state, id)) continue;
    (armed[f.owner] ??= []).push(f.hex);
  }

  for (const from of living) {
    if (from.isHuman || !from.personality) continue;
    for (const to of living) {
      if (to.id === from.id) continue;
      const a = from.id;
      const b = to.id;
      const pers = from.personality;
      setAttitude(state, a, b, REASON.warlord, pers === 'warlord' ? -15 : 0);
      setAttitude(state, a, b, REASON.scientist, pers === 'scientist' ? 10 : 0);
      setAttitude(state, a, b, REASON.turtle, pers === 'turtle' ? 5 : 0);

      const met = hasContact(state, a, b);
      const war = atWar(state, a, b);
      const k = pairKey(a, b);

      // long peace
      let longPeace = 0;
      if (met && !war) {
        if (e.peaceSince[k] === undefined) e.peaceSince[k] = getRelation(state, a, b).since;
        longPeace = Math.min(15, Math.floor((state.turn - e.peaceSince[k]) / 10));
      }
      setAttitude(state, a, b, REASON.longPeace, longPeace);

      // armed fleets near our colonies
      let near = false;
      if (met && !war) {
        for (const fh of armed[b] ?? []) {
          if (colonies[a].some((c) => distance(c, fh) <= 2)) { near = true; break; }
        }
      }
      setAttitude(state, a, b, REASON.fleetsNear, near ? -10 : 0);

      // relative strength
      const mine = strength[a];
      const theirs = strength[b];
      setAttitude(state, a, b, REASON.weaker, met && pers === 'warlord' && theirs < mine * 0.7 ? -10 : 0);
      setAttitude(state, a, b, REASON.stronger, met && pers === 'turtle' && theirs > mine * 1.3 ? -5 : 0);

      // coveted systems
      let want = 0;
      if (met && pers === 'coloniser') {
        for (const h of colonies[b]) if (colonies[a].some((c) => distance(c, h) <= 5)) want += 1;
      }
      setAttitude(state, a, b, REASON.wantSystems, -Math.min(15, 2 * want));
    }
  }

  // 3. proposals: drop expired ones and ones that no longer make sense
  e.proposals = e.proposals.filter((p) => {
    if (!valid(state, p.from, p.to)) return false;
    if (state.turn - p.turn >= PROPOSAL_TTL) return false;
    const st = getStatus(state, p.from, p.to);
    return p.kind === 'peace' ? st === 'war' : st === 'peace';
  });
}
