/**
 * The 'battle' screen (owned by the BATTLE agent): briefing → tactical battle → summary.
 *
 * Opened by actions.fightBattle with params { pendingId, onDone }. The screen fights the pending
 * battle with the combat engine, applies the result ONCE (combat.applyBattleResult) and then calls
 * params.onDone(result) exactly once; the action closes the screen. Whatever goes wrong, the pending
 * battle is always resolved or removed so the game can never get stuck here.
 */
import {
  applyBattleResult, autoResolve, battleResult, createBattle, resolvePendingAuto, retreat,
  type BattleState, type SideIndex,
} from '../../core/combat';
import { systemAt } from '../../core/state';
import { HUMAN, type BattleResult, type GameState, type Id } from '../../core/types';
import type { UI } from '../app';
import { clear, h } from '../dom';
import './battle.css';
import { mountBriefing } from './briefing';
import { moodOf, mountSummary } from './summary';
import { mountTactical, type BattleCtx, type TacticalApi } from './tactical';
import { openModal, type Modal } from './util';

interface Params { pendingId: Id; onDone?: (result: BattleResult) => void }

export function initBattleScreen(ui: UI): void {
  let finished = true;
  let cleanup: (() => void) | null = null;

  ui.registerScreen('battle', {
    canClose: () => finished,
    unmount() { cleanup?.(); cleanup = null; finished = true; },
    mount(root: HTMLElement, params: Params) {
      finished = false;
      const state: GameState = ui.game;
      const pendingId = params?.pendingId;
      const pending = state.pendingBattles.find((p) => p.id === pendingId);
      let doneCalled = false;
      let dead = false;
      let tactical: TacticalApi | null = null;
      let modal: Modal | null = null;
      let enterAction: (() => void) | null = null;
      let timer = 0;

      const done = (result: BattleResult) => {
        if (doneCalled) return;
        doneCalled = true;
        finished = true;
        if (params?.onDone) params.onDone(result);
        else ui.closeScreen(true);
      };
      const dropPending = () => {
        const i = state.pendingBattles.findIndex((p) => p.id === pendingId);
        if (i >= 0) state.pendingBattles.splice(i, 1);
      };
      const minimal = (): BattleResult => ({
        pendingId, attacker: pending?.attacker ?? HUMAN, defender: pending?.defender ?? HUMAN, winner: null, rounds: 0, retreated: false,
        destroyedShipIds: [], survivors: [], summary: {}, systemCaptured: null, log: [],
      });
      /** Something broke: resolve the battle without the screen so the game carries on. */
      const bail = (err: unknown) => {
        console.warn('Battle screen could not run this battle; auto-resolving instead.', err);
        root.appendChild(h('div', { class: 'bt-resolving' }, h('div', { class: 'bt-resolving-title' }, 'Resolving battle…')));
        // not synchronously: the screen is still being opened
        timer = window.setTimeout(() => {
          let result: BattleResult;
          try {
            result = resolvePendingAuto(state, pendingId);
          } catch (err2) {
            console.warn('Auto-resolve failed too; dropping the battle.', err2);
            dropPending();
            ui.toast('A battle could not be fought and was called off.', 'bad');
            result = minimal();
          }
          done(result);
        }, 0);
      };

      const onKey = (ev: KeyboardEvent) => {
        if (dead || ev.ctrlKey || ev.metaKey || ev.altKey) return;
        if (modal) {
          if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); modal.confirm(); }
          else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); modal.cancel(); }
          return;
        }
        if (ev.key === 'Enter' && enterAction && !tactical) { ev.preventDefault(); ev.stopPropagation(); enterAction(); }
      };
      window.addEventListener('keydown', onKey, true);
      cleanup = () => {
        dead = true;
        window.clearTimeout(timer);
        window.removeEventListener('keydown', onKey, true);
        tactical?.unmount();
        tactical = null;
      };

      let battle: BattleState;
      try {
        if (!pending) throw new Error(`Pending battle ${pendingId} not found`);
        battle = createBattle(state, pendingId);
      } catch (err) {
        bail(err);
        return;
      }

      const humanSide: SideIndex = battle.sides[0].player === HUMAN ? 0 : 1;
      const system = systemAt(state, pending.hex);
      const ctx: BattleCtx = {
        ui, battle, humanSide,
        colors: [state.players[battle.sides[0].player]?.color ?? '#4db8ff', state.players[battle.sides[1].player]?.color ?? '#ff5e7a'],
        names: [state.players[battle.sides[0].player]?.name ?? 'Attacker', state.players[battle.sides[1].player]?.name ?? 'Defender'],
        starColor: system?.starColor ?? null,
        place: system ? system.name : `sector ${pending.hex.q},${pending.hex.r}`,
      };

      const show = (build: () => void) => {
        tactical?.unmount();
        tactical = null;
        modal = null;
        enterAction = null;
        clear(root);
        build();
      };

      function showSummary(): void {
        let result: BattleResult;
        try {
          result = battleResult(battle);
          applyBattleResult(state, result);
        } catch (err) {
          console.error('Applying the battle result failed', err);
          dropPending();
          ui.toast('The battle result could not be applied.', 'bad');
          done(minimal());
          return;
        }
        ui.refresh();
        show(() => {
          const mood = moodOf(ctx, result);
          ui.audio.play(mood === 'victory' ? 'victory' : mood === 'defeat' ? 'defeat' : 'notify');
          mountSummary(root, ctx, state, result, () => done(result));
          enterAction = () => done(result);
        });
      }

      function showTactical(): void {
        show(() => {
          try {
            tactical = mountTactical(root, ctx, () => { if (!dead) showSummary(); });
          } catch (err) {
            console.error('Tactical view failed; auto-resolving', err);
            tactical = null;
            autoResolveNow();
          }
        });
      }

      function autoResolveNow(): void {
        show(() => {
          root.appendChild(h('div', { class: 'bt-resolving' },
            h('div', { class: 'bt-resolving-title' }, 'Resolving battle…'),
            h('div', { class: 'bt-resolving-bar' }, h('span')),
            h('div', { class: 'dim' }, 'The computer is fighting for both sides.')));
          ui.audio.play('laser', { volume: 0.4 });
          timer = window.setTimeout(() => {
            if (dead) return;
            try { autoResolve(battle); } catch (err) { console.error(err); battle.over = true; }
            showSummary();
          }, 1100);
        });
      }

      function showBriefing(): void {
        show(() => {
          const el = mountBriefing(root, ctx, {
            fight: () => { ui.audio.play('click'); showTactical(); },
            auto: () => { ui.audio.play('click'); autoResolveNow(); },
            retreat: () => {
              if (modal) return;
              modal = openModal(el, {
                title: 'Call off the attack?',
                body: [h('p', null, 'Your fleet stays on the hex it came from and cannot move again this turn.'),
                  h('p', { class: 'dim' }, 'Each ship may take a parting hit as it turns away (never fatal).')],
                confirm: 'Retreat', cancel: 'Stay', danger: true,
                onConfirm: () => { modal = null; retreat(battle, humanSide); if (!battle.over) battle.over = true; showSummary(); },
                onCancel: () => { modal = null; },
              });
            },
          });
          enterAction = () => { ui.audio.play('click'); showTactical(); };
        });
      }

      ui.audio.setMusic('battle');
      ui.audio.play('battle_start');
      if (battle.over) showSummary();
      else showBriefing();
    },
  });
}
