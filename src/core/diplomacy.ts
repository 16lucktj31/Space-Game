/** STUB — owned by the RESEARCH, DIPLOMACY & SAVES agent. War, peace, pacts and AI attitude. */
import type { AttitudeModifier, DiploStatus, GameState, PlayerId, Relation } from './types';

export const pairKey = (a: PlayerId, b: PlayerId): string => (a < b ? `${a}-${b}` : `${b}-${a}`);

/** Relation between two players (created as 'peace' on first access). */
export function getRelation(state: GameState, a: PlayerId, b: PlayerId): Relation {
  const k = pairKey(a, b);
  if (!state.diplomacy[k]) state.diplomacy[k] = { status: 'peace', since: state.turn, modifiers: {} };
  return state.diplomacy[k];
}
export const getStatus = (state: GameState, a: PlayerId, b: PlayerId): DiploStatus => (a === b ? 'peace' : getRelation(state, a, b).status);
export const atWar = (state: GameState, a: PlayerId, b: PlayerId): boolean => a !== b && getRelation(state, a, b).status === 'war';

/** How `from` feels about `to`: sum of modifiers, clamped to -100..100. */
export function getAttitude(state: GameState, from: PlayerId, to: PlayerId): number { void state; void from; void to; return 0; }
export function getAttitudeModifiers(state: GameState, from: PlayerId, to: PlayerId): AttitudeModifier[] { void state; void from; void to; return []; }
/** Add (or stack onto an existing same-reason) modifier. */
export function addAttitude(state: GameState, from: PlayerId, to: PlayerId, reason: string, value: number, decay?: number): void { void state; void from; void to; void reason; void value; void decay; }
/** Word for an attitude number: Hostile / Wary / Neutral / Cordial / Friendly. */
export function attitudeLabel(value: number): string { void value; return 'Neutral'; }

/** Immediately go to war. Breaking a pact angers everyone. Raises events. */
export function declareWar(state: GameState, from: PlayerId, to: PlayerId): void { void state; void from; void to; }
/** Ask for peace. AI recipients decide from attitude + how the war is going. Returns whether accepted (and applies it). */
export function proposePeace(state: GameState, from: PlayerId, to: PlayerId): { accepted: boolean; reason: string } { void state; void from; void to; return { accepted: false, reason: '' }; }
/** Ask for a non-aggression pact (must be at peace). */
export function proposePact(state: GameState, from: PlayerId, to: PlayerId): { accepted: boolean; reason: string } { void state; void from; void to; return { accepted: false, reason: '' }; }
/** End a pact and return to plain peace. */
export function cancelPact(state: GameState, from: PlayerId, to: PlayerId): void { void state; void from; void to; }
/** Per-turn: decay modifiers, apply ongoing modifiers (border friction, long peace, …). */
export function tickDiplomacy(state: GameState): void { void state; }
