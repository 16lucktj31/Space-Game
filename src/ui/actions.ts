/**
 * High-level player actions that span several systems (lead-owned glue).
 * UI modules call these instead of re-implementing the turn / battle flow.
 * For simple one-system actions (enqueue a building, set research…) call the core function
 * directly and then ui.refresh().
 */
import { resolvePendingAuto } from '../core/combat';
import { moveFleet, type MoveResult } from '../core/movement';
import { AUTOSAVE_SLOT, saveToSlot } from '../core/save';
import { createGame } from '../core/setup';
import { endTurn as coreEndTurn, finishTurn } from '../core/turn';
import { HUMAN, type BattleResult, type GameSettings, type GameState, type Hex, type Id } from '../core/types';
import type { UI } from './app';

export interface Actions {
  /** Start a brand-new game and show the map. */
  newGame(settings: GameSettings): void;
  /** Switch to a loaded save. */
  loadGame(state: GameState): void;
  /** Back to the main menu (autosaves first). */
  quitToMenu(): void;
  /** Give a move order to one of the human's fleets. Opens the battle screen if it leads to a fight. */
  moveFleet(fleetId: Id, target: Hex): MoveResult;
  /**
   * Fight one pending battle: opens the 'battle' screen with params { pendingId, onDone }.
   * The battle screen MUST call params.onDone(result) exactly once after it has applied the result
   * (combat.applyBattleResult) — it should NOT close itself; this action closes it.
   * Falls back to auto-resolve if no battle screen is registered.
   */
  fightBattle(pendingId: Id): Promise<BattleResult>;
  /** The full End Turn flow: AI turns → battles against the human → economy → autosave → new turn. */
  endTurn(): Promise<void>;
  autosave(): void;
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));

export function createActions(ui: UI): Actions {
  let endingTurn = false;
  let battleOpen = false;

  function startGame(state: GameState): void {
    ui.closeScreen(true);
    ui.state = state;
    ui.selection = { fleetId: null, systemId: null };
    ui.emit('game', true);
    ui.audio.setMusic('map');
    const cap = state.players[HUMAN].capitalSystemId;
    if (cap && state.systems[cap]) ui.focusHex(state.systems[cap].hex);
    ui.refresh();
    if (state.winner) ui.openScreen('victory');
    else void resolveHumanBattles();
  }

  /** Fight every pending battle that involves the human, one after another. */
  async function resolveHumanBattles(): Promise<void> {
    const g = ui.game;
    let guard = 0;
    while (g.pendingBattles.length > 0 && guard++ < 50) {
      const pb = g.pendingBattles[0];
      if (pb.attacker === HUMAN || pb.defender === HUMAN) await actions.fightBattle(pb.id);
      else resolvePendingAuto(g, pb.id);
      if (g.pendingBattles[0] === pb) g.pendingBattles.shift(); // safety: never loop forever on a stuck battle
      ui.refresh();
    }
  }

  const actions: Actions = {
    newGame(settings) { startGame(createGame(settings)); },
    loadGame(state) { startGame(state); },
    quitToMenu() {
      if (ui.state) actions.autosave();
      ui.state = null;
      ui.selection = { fleetId: null, systemId: null };
      ui.emit('game', false);
      ui.audio.setMusic('menu');
      ui.openScreen('menu');
    },

    moveFleet(fleetId, target) {
      const g = ui.game;
      const fleet = g.fleets[fleetId];
      if (!fleet || fleet.owner !== HUMAN || g.phase !== 'player' || endingTurn || battleOpen) {
        return { moved: [], outcome: 'blocked' };
      }
      const from = { ...fleet.hex };
      const res = moveFleet(g, fleetId, target);
      if (res.moved.length > 0) {
        ui.audio.play('move');
        ui.emit('fleetMoved', { fleetId, from, moved: res.moved });
      } else if (res.outcome === 'blocked') {
        ui.audio.play('error');
      }
      ui.refresh();
      if (res.outcome === 'battle' && g.pendingBattles.length > 0) void resolveHumanBattles().then(checkGameOver);
      return res;
    },

    fightBattle(pendingId) {
      return new Promise<BattleResult>((resolve) => {
        const g = ui.game;
        let done = false;
        const onDone = (result: BattleResult) => {
          if (done) return;
          done = true;
          battleOpen = false;
          if (ui.screen === 'battle') ui.closeScreen(true);
          ui.audio.setMusic('map');
          ui.refresh();
          resolve(result);
        };
        battleOpen = true;
        ui.openScreen('battle', { pendingId, onDone });
        if (ui.screen !== 'battle') onDone(resolvePendingAuto(g, pendingId)); // no battle screen registered
      });
    },

    async endTurn() {
      const g = ui.game;
      if (endingTurn || battleOpen || g.phase === 'gameover') return;
      endingTurn = true;
      ui.setBusy(true);
      ui.audio.play('end_turn');
      try {
        await nextFrame(); // let the "processing" indicator paint
        if (g.pendingBattles.length > 0) await resolveHumanBattles();
        if (g.phase === 'player') coreEndTurn(g);
        ui.refresh();
        // endTurn stops in phase 'battles' when AIs attacked the human
        if ((g.phase as string) === 'battles') {
          ui.setBusy(false);
          await resolveHumanBattles();
          ui.setBusy(true);
          await nextFrame();
          if ((g.phase as string) === 'battles') finishTurn(g);
        }
        actions.autosave();
        ui.emit('turn', g.turn);
        ui.audio.play('new_turn');
      } catch (err) {
        console.error('End turn failed', err);
        ui.toast('Something went wrong while ending the turn — see the browser console.', 'bad');
      } finally {
        endingTurn = false;
        ui.setBusy(false);
        ui.refresh();
        checkGameOver();
      }
    },

    autosave() {
      if (ui.state) saveToSlot(ui.state, AUTOSAVE_SLOT);
    },
  };

  let victoryShown: GameState | null = null;
  function checkGameOver(): void {
    const g = ui.state;
    if (g && g.winner && victoryShown !== g) {
      victoryShown = g;
      ui.audio.play(g.winner.player === HUMAN ? 'victory' : 'defeat');
      ui.openScreen('victory');
    }
  }

  return actions;
}
