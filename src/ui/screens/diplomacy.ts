/** DIPLOMACY screen. */
import { PERSONALITIES } from '../../core/data/rules';
import { TECH_LIST } from '../../core/data/techs';
import * as diplo from '../../core/diplomacy';
import { victoryProgress } from '../../core/victory';
import { HUMAN, type DiploStatus, type Player } from '../../core/types';
import type { Screen, UI } from '../app';
import { fmt, h, setChildren, signed } from '../dom';
import './diplomacy.css';
import { confirmDialog, hideTip, icon, screenHeader, tip, turnsText, type IconName, type Modal } from './shared';

const {
  getStatus, getAttitude, getAttitudeModifiers, attitudeLabel, diplomacyActions, declareWar, proposePeace, proposePact,
  cancelPact, pendingProposals, respondToProposal, hasContact, playerStrength, turnsInStatus,
} = diplo;

const STATUS: Record<DiploStatus, { label: string; icon: IconName; cls: string; blurb: string }> = {
  war: { label: 'At war', icon: 'war', cls: 'war', blurb: 'Your fleets attack each other on sight and colonies can be captured.' },
  peace: { label: 'At peace', icon: 'peace', cls: 'peace', blurb: 'Neither side may attack the other. Either side can still declare war.' },
  pact: { label: 'Non-aggression pact', icon: 'pact', cls: 'pact', blurb: 'Both sides have promised not to attack. Breaking the promise angers every faction.' },
};

const ACTION_LABEL: Record<diplo.DiplomacyActionId, string> = {
  declare_war: 'Declare war', propose_peace: 'Propose peace', propose_pact: 'Propose pact', cancel_pact: 'Cancel pact',
};
const ACTION_HELP: Record<diplo.DiplomacyActionId, string> = {
  declare_war: 'Go to war at once. You will be able to attack their fleets and capture their colonies — and they yours.',
  propose_peace: 'Ask to end the war. They decide based on how they feel about you and who is winning.',
  propose_pact: 'A non-aggression pact: both sides promise not to attack. They only sign if they like you enough.',
  cancel_pact: 'End the pact and go back to ordinary peace.',
};

function strengthHint(theirs: number, mine: number): { label: string; level: number; cls: string } {
  const r = theirs / Math.max(1, mine);
  if (r >= 1.6) return { label: 'Much stronger than you', level: 5, cls: 'bad' };
  if (r >= 1.2) return { label: 'Stronger than you', level: 4, cls: 'warn' };
  if (r > 0.83) return { label: 'About equal to you', level: 3, cls: '' };
  if (r > 0.62) return { label: 'Weaker than you', level: 2, cls: 'good' };
  return { label: 'Much weaker than you', level: 1, cls: 'good' };
}

function emblem(p: Player | null, size = 44): HTMLElement {
  if (!p) return h('span', { class: 'dp-emblem unknown', style: `width:${size}px;height:${size}px` }, icon('unknown', undefined, size * 0.45));
  return h('span', { class: 'dp-emblem', style: `--fc:${p.color};width:${size}px;height:${size}px;font-size:${Math.round(size * 0.42)}px`, text: p.name.trim().charAt(0).toUpperCase() });
}

export function createDiplomacyScreen(ui: UI): Screen {
  let root: HTMLElement | null = null;
  let body!: HTMLElement;
  let modal: Modal | null = null;
  const results: Record<number, { text: string; good: boolean; status: DiploStatus; turn: number }> = {};
  let proposalResult: { text: string; kind: 'good' | 'bad' | 'info'; turn: number } | null = null;

  const rerender = (): void => { ui.refresh(); render(); };

  // ───────────────────────────── victory strip ─────────────────────────────
  function victoryStrip(): HTMLElement {
    const v = victoryProgress(ui.game, HUMAN);
    const me = ui.game.players[HUMAN];
    const gone = v.conquest.rivalsTotal - v.conquest.rivalsAlive;
    const known = me.research.researched.length;
    const sciFrac = v.science.built ? 1 : v.science.hasTech ? 0.5 + 0.5 * (v.science.projectProgress / Math.max(1, v.science.projectCost)) : 0.5 * (known / TECH_LIST.length);
    const sciText = v.science.built ? 'Dyson Sphere complete'
      : v.science.hasTech ? `Dyson Sphere: ${fmt(v.science.projectProgress)} / ${fmt(v.science.projectCost)} built`
        : `Dyson Theory not researched yet (${known} / ${TECH_LIST.length} techs)`;
    const tile = (cls: string, ic: IconName, title: string, how: string, frac: number, text: string): HTMLElement =>
      h('div', { class: `dp-vic ${cls}`, dataset: { victory: cls } },
        h('div', { class: 'dp-vic-icon' }, icon(ic, undefined, 20)),
        h('div', { class: 'dp-vic-main' },
          h('div', { class: 'dp-vic-top' }, h('span', { class: 'dp-vic-title', text: title }), h('span', { class: 'dp-vic-how', text: how })),
          h('div', { class: 'progress dp-vic-bar' }, h('span', { style: `width:${Math.round(Math.max(0, Math.min(1, frac)) * 100)}%` })),
          h('div', { class: 'dp-vic-text', text }),
        ),
      );
    return h('div', { class: 'dp-victory' },
      h('div', { class: 'dp-victory-label' }, h('div', { text: 'Ways to win' }), h('span', { text: 'and where you stand' })),
      tile('conquest', 'war', 'Conquest', 'Eliminate every rival', gone / Math.max(1, v.conquest.rivalsTotal),
        `${gone} of ${v.conquest.rivalsTotal} rivals eliminated`),
      tile('science', 'project', 'Science', 'Build the Dyson Sphere', sciFrac, sciText),
      tile('dominance', 'star', 'Dominance', `Own ${v.dominance.needed} of ${v.dominance.total} star systems`, v.dominance.owned / Math.max(1, v.dominance.needed),
        `You own ${v.dominance.owned} — ${Math.max(0, v.dominance.needed - v.dominance.owned)} more to go`),
    );
  }

  // ───────────────────────────── incoming proposals ─────────────────────────────
  function proposals(): HTMLElement | null {
    const list = pendingProposals(ui.game, HUMAN).filter((p) => ui.game.players[p.from]);
    if (proposalResult && proposalResult.turn !== ui.game.turn) proposalResult = null;
    if (!list.length && !proposalResult) return null;
    const banner = proposalResult
      ? h('div', { class: `dp-result ${proposalResult.kind}`, attrs: { role: 'status' } },
        icon(proposalResult.kind === 'good' ? 'check' : 'close', undefined, 12), h('span', { text: proposalResult.text }))
      : null;
    return h('div', { class: 'dp-proposals' },
      list.length ? h('div', { class: 'dp-proposals-title' }, h('span', { class: 'dp-dot' }), `${list.length} offer${list.length === 1 ? '' : 's'} waiting for your answer`) : null,
      list.map((pr) => {
        const from = ui.game.players[pr.from];
        const left = Math.max(1, diplo.PROPOSAL_TTL - (ui.game.turn - pr.turn));
        const peace = pr.kind === 'peace';
        const answer = (accept: boolean): void => {
          const res = respondToProposal(ui.game, pr.id, accept);
          const good = accept && res.accepted;
          proposalResult = {
            kind: !accept ? 'info' : res.accepted ? 'good' : 'bad', turn: ui.game.turn,
            text: accept
              ? (res.accepted ? `${res.reason} — ${peace ? `you are now at peace with ${from.name}` : `you now have a pact with ${from.name}`}.` : `${from.name}: ${res.reason}.`)
              : `You declined ${from.name}'s offer.`,
          };
          ui.audio.play(good || !accept ? 'notify' : 'error');
          ui.toast(proposalResult.text, good ? 'good' : accept ? 'bad' : 'info');
          rerender();
        };
        return h('div', { class: `dp-proposal ${pr.kind}`, style: `--fc:${from.color}`, dataset: { proposal: pr.id } },
          emblem(from, 40),
          h('div', { class: 'grow dp-proposal-main' },
            h('div', { class: 'dp-proposal-title' }, h('b', { text: from.name }), peace ? ' proposes peace' : ' proposes a non-aggression pact'),
            h('div', { class: 'dp-proposal-text', text: peace
              ? 'Accept and the war ends at once: fleets stop fighting and colonies are safe again.'
              : 'Accept and you both promise not to attack each other. It also improves how they feel about you.' }),
            h('div', { class: 'dp-proposal-note', text: `The offer expires in ${turnsText(left)}. Declining costs a little goodwill.` }),
          ),
          h('button', { class: 'btn btn-ghost', attrs: { 'data-action': 'decline' }, onclick: () => answer(false) }, 'Decline'),
          h('button', { class: 'btn btn-primary', attrs: { 'data-action': 'accept' }, onclick: () => answer(true) }, 'Accept'),
        );
      }),
      banner,
    );
  }

  // ───────────────────────────── actions ─────────────────────────────
  function showResult(them: Player, good: boolean, text: string): void {
    results[them.id] = { good, text, status: getStatus(ui.game, HUMAN, them.id), turn: ui.game.turn };
    ui.audio.play(good ? 'notify' : 'error');
    ui.toast(text, good ? 'good' : 'bad');
    rerender();
  }

  function run(them: Player, a: diplo.DiplomacyAction): void {
    if (!root) return;
    if (!a.enabled) {
      ui.audio.play('error');
      ui.toast(`${ACTION_LABEL[a.action]}: ${a.reason ?? 'not possible right now'}.`, 'bad');
      return;
    }
    ui.audio.play('click');
    const state = ui.game;
    if (a.action === 'declare_war') {
      modal = confirmDialog(ui, root, {
        title: `Declare war on ${them.name}?`, danger: true, confirmLabel: 'Declare war',
        body: [
          h('p', { text: `Your fleets will be able to attack ${them.name} and capture its colonies — and theirs will do the same to you.` }),
          a.reason ? h('div', { class: 'dp-warning' }, h('b', { text: 'Warning: ' }), `${a.reason}.`) : null,
          h('ul', { class: 'dp-consequences' },
            h('li', { text: `${them.name} will remember that you started this war.` }),
            h('li', { text: 'Factions that are friendly with them will think less of you.' }),
            h('li', { text: `You cannot ask for peace during the first ${diplo.MIN_WAR_TURNS} turns.` }),
          ),
        ],
        onConfirm: () => {
          declareWar(state, HUMAN, them.id);
          const ok = getStatus(state, HUMAN, them.id) === 'war';
          results[them.id] = { good: false, text: ok ? `You declared war on ${them.name}.` : 'War could not be declared.', status: getStatus(state, HUMAN, them.id), turn: state.turn };
          ui.audio.play(ok ? 'notify' : 'error');
          ui.toast(results[them.id].text, 'bad');
          ui.emit('hint', 'war-declared');
          rerender();
        },
      });
    } else if (a.action === 'cancel_pact') {
      modal = confirmDialog(ui, root, {
        title: `Cancel the pact with ${them.name}?`, danger: !!a.reason, confirmLabel: 'Cancel the pact', cancelLabel: 'Keep it',
        body: [
          h('p', { text: `You go back to ordinary peace with ${them.name}. Either side may then declare war without breaking a promise.` }),
          a.reason ? h('div', { class: 'dp-warning' }, h('b', { text: 'Warning: ' }), `${a.reason}. Every faction will trust you less.`) : null,
        ],
        onConfirm: () => {
          cancelPact(state, HUMAN, them.id);
          showResult(them, true, `Your pact with ${them.name} has ended.`);
        },
      });
    } else {
      const peace = a.action === 'propose_peace';
      const res = peace ? proposePeace(state, HUMAN, them.id) : proposePact(state, HUMAN, them.id);
      showResult(them, res.accepted, res.accepted
        ? `${them.name} agreed — ${peace ? 'you are at peace' : 'the non-aggression pact is signed'}.`
        : `${them.name} refused: ${res.reason.replace(/^They refuse:\s*/i, '')}.`);
      ui.emit('hint', peace ? 'peace-proposed' : 'pact-proposed');
    }
  }

  // ───────────────────────────── faction cards ─────────────────────────────
  function unmetCard(p: Player): HTMLElement {
    return h('div', { class: 'dp-card unknown', dataset: { faction: p.id, state: 'unknown' } },
      h('div', { class: 'dp-card-head' }, emblem(null),
        h('div', { class: 'grow' },
          h('div', { class: 'dp-name', text: 'Unknown faction' }),
          h('div', { class: 'dp-sub', text: 'Not yet encountered' }))),
      h('div', { class: 'dp-unknown-text', text: 'Somewhere out there is another empire. Explore with scouts — once one of your ships or colonies sees theirs, you can talk to them here.' }),
    );
  }

  function deadCard(p: Player, met: boolean): HTMLElement {
    return h('div', { class: 'dp-card dead', dataset: { faction: p.id, state: 'eliminated' } },
      h('div', { class: 'dp-card-head' },
        h('span', { class: 'dp-emblem dead' }, icon('skull', undefined, 20)),
        h('div', { class: 'grow' },
          h('div', { class: 'dp-name', text: met ? p.name : 'Unknown faction' }),
          h('div', { class: 'dp-sub', text: 'Eliminated' })),
        h('span', { class: 'dp-status dead', text: 'Eliminated' })),
      h('div', { class: 'dp-unknown-text', text: met ? `${p.name} has lost its last colony and is out of the game.` : 'A faction you never met has been wiped out.' }),
    );
  }

  function metCard(p: Player): HTMLElement {
    const state = ui.game;
    const status = getStatus(state, HUMAN, p.id);
    const st = STATUS[status];
    const turns = Math.max(0, turnsInStatus(state, HUMAN, p.id));
    const att = getAttitude(state, p.id, HUMAN);
    const mods = getAttitudeModifiers(state, p.id, HUMAN).filter((m) => Math.round(m.value) !== 0);
    const pers = p.personality ? PERSONALITIES[p.personality] : null;
    const str = strengthHint(playerStrength(state, p.id), playerStrength(state, HUMAN));
    const known = Object.values(state.players[HUMAN].systemIntel ?? {}).filter((x) => x.owner === p.id).length;
    const others = state.players.filter((o) => o.id !== HUMAN && o.id !== p.id && o.alive && hasContact(state, HUMAN, o.id));
    const attCls = att <= -15 ? 'bad' : att >= 15 ? 'good' : '';
    const pos = (att + 100) / 2;
    const fillLeft = Math.min(50, pos); const fillW = Math.abs(pos - 50);
    let res: typeof results[number] | undefined = results[p.id];
    if (res && (res.status !== status || res.turn !== state.turn)) { delete results[p.id]; res = undefined; }

    const actions = diplomacyActions(state, HUMAN, p.id).map((a) => {
      const btn = h('button', {
        class: `btn dp-action${a.action === 'declare_war' ? ' btn-danger' : ''}${a.enabled ? '' : ' is-disabled'}${a.enabled && a.reason ? ' has-warning' : ''}`,
        dataset: { action: a.action }, attrs: { 'aria-disabled': !a.enabled },
        onclick: () => run(p, a),
      }, a.enabled && a.reason ? h('span', { class: 'dp-action-warn', text: '⚠ ' }) : null, ACTION_LABEL[a.action]);
      tip(btn, () => {
        let extra: string | null = null;
        if (a.enabled && a.action === 'propose_pact' && p.personality) {
          const need = diplo.PACT_THRESHOLD?.[p.personality];
          if (need !== undefined) extra = `A ${pers?.title ?? 'faction'} signs once its attitude is ${signed(need)} or better (now ${signed(att)}).`;
        }
        return h('div', {},
          h('h4', { text: ACTION_LABEL[a.action] }),
          a.enabled ? h('div', { text: ACTION_HELP[a.action] }) : h('div', { class: 'warn', text: `Not available: ${a.reason ?? 'not possible right now'}.` }),
          a.enabled && a.reason ? h('div', { class: 'warn', style: 'margin-top:4px', text: `Warning: ${a.reason}.` }) : null,
          extra ? h('div', { class: 'dim', style: 'margin-top:4px', text: extra }) : null,
        );
      });
      return btn;
    });

    return h('div', { class: `dp-card met ${st.cls}`, style: `--fc:${p.color}`, dataset: { faction: p.id, state: status } },
      h('div', { class: 'dp-card-head' },
        emblem(p),
        h('div', { class: 'grow dp-head-main' },
          h('div', { class: 'dp-name', text: p.name }),
          h('div', { class: 'dp-sub' },
            pers ? h('span', { class: 'dp-pers', text: pers.title }) : null,
            pers ? h('span', { text: pers.blurb }) : null)),
        tip(h('div', { class: `dp-status ${st.cls}` },
          icon(st.icon, undefined, 15),
          h('div', {}, h('div', { class: 'dp-status-label', text: st.label }),
            h('div', { class: 'dp-status-turns', text: turns === 0 ? 'since this turn' : `for ${turnsText(turns)}` }))), st.blurb),
      ),
      h('div', { class: 'dp-card-body' },
        h('div', { class: 'dp-att' },
          h('div', { class: 'dp-att-head' },
            h('span', { class: 'dp-label', text: 'How they feel about you' }),
            h('span', { class: `dp-att-value ${attCls}`, dataset: { attitude: att } }, h('b', { text: attitudeLabel(att) }), ` ${signed(att)}`)),
          h('div', { class: 'dp-meter', attrs: { role: 'meter', 'aria-valuemin': -100, 'aria-valuemax': 100, 'aria-valuenow': att, 'aria-label': `Attitude ${attitudeLabel(att)}` } },
            h('span', { class: `dp-meter-fill ${att < 0 ? 'neg' : 'pos'}`, style: `left:${fillLeft}%;width:${fillW}%` }),
            h('span', { class: 'dp-meter-mid' }),
            h('span', { class: 'dp-meter-knob', style: `left:${pos}%` })),
          h('div', { class: 'dp-meter-scale' }, h('span', { text: 'Hostile −100' }), h('span', { text: 'Neutral' }), h('span', { text: '+100 Friendly' })),
          h('div', { class: 'dp-label dp-why-title', text: 'Why' }),
          h('div', { class: 'dp-why' },
            mods.length
              ? mods.map((m) => h('div', { class: 'dp-mod' },
                h('span', { class: 'dp-mod-reason', text: m.reason }),
                m.decay > 0 ? tip(h('span', { class: 'dp-mod-fade', text: 'fading' }), 'This fades a little every turn.') : null,
                h('span', { class: `dp-mod-val mono ${m.value > 0 ? 'good' : 'bad'}`, text: signed(Math.round(m.value)) })))
              : h('div', { class: 'dp-mod none', text: 'No strong feelings yet — nothing has happened between you.' }),
          ),
        ),
        h('div', { class: 'dp-info' },
          h('div', { class: 'dp-label', text: 'Strength' }),
          tip(h('div', { class: 'dp-strength' },
            h('div', { class: 'dp-pips' }, [1, 2, 3, 4, 5].map((i) => h('span', { class: `dp-pip${i <= str.level ? ` on ${str.cls}` : ''}` }))),
            h('span', { class: `dp-strength-label ${str.cls}`, text: str.label })),
            'A rough comparison of fleets and colonies. Stronger empires are harder to bully into peace — and more likely to attack you.'),
          h('div', { class: 'dp-known' }, h('span', { class: 'dim', text: 'Colonies you know of' }), h('b', { class: 'mono', text: String(known) })),
          h('div', { class: 'dp-label', style: 'margin-top:8px', text: 'Their relations' }),
          others.length
            ? h('div', { class: 'dp-rels' }, others.map((o) => {
              const s2 = getStatus(state, p.id, o.id);
              return tip(h('div', { class: `dp-rel ${STATUS[s2].cls}`, style: `--fc:${o.color}` },
                h('span', { class: 'dp-rel-dot' }), h('span', { class: 'dp-rel-name', text: o.name }),
                icon(STATUS[s2].icon, undefined, 12), h('span', { class: 'dp-rel-status', text: s2 === 'pact' ? 'Pact' : s2 === 'war' ? 'War' : 'Peace' })),
                `${p.name} and ${o.name}: ${STATUS[s2].label.toLowerCase()}.`);
            }))
            : h('div', { class: 'dp-mod none', text: 'You have not met any other faction they deal with.' }),
        ),
      ),
      res ? h('div', { class: `dp-result ${res.good ? 'good' : 'bad'}`, attrs: { role: 'status' } }, icon(res.good ? 'check' : 'close', undefined, 12), h('span', { text: res.text })) : null,
      h('div', { class: 'dp-actions' }, actions),
    );
  }

  function render(): void {
    if (!root || !ui.state) return;
    hideTip();
    const state = ui.game;
    const top = body.scrollTop;
    const rivals = state.players.filter((p) => p.id !== HUMAN);
    const met = rivals.filter((p) => p.alive && hasContact(state, HUMAN, p.id));
    const unmet = rivals.filter((p) => p.alive && !hasContact(state, HUMAN, p.id));
    const dead = rivals.filter((p) => !p.alive);
    setChildren(body,
      victoryStrip(),
      proposals(),
      !met.length && unmet.length ? h('div', { class: 'dp-nobody' }, h('b', { text: 'You have not met anyone yet. ' }),
        'Send scouts out to explore — diplomacy opens up as soon as you find another empire.') : null,
      h('div', { class: `dp-grid n${rivals.length}` },
        met.map(metCard), unmet.map(unmetCard), dead.map((p) => deadCard(p, hasContact(state, HUMAN, p.id)))),
    );
    body.scrollTop = top;
  }

  return {
    mount(el) {
      root = el;
      body = h('div', { class: 'screen-body dp-body' });
      el.append(screenHeader(ui, 'Diplomacy', 'Deal with the other empires: make peace, sign pacts or declare war — and see why they like or dislike you.'), body);
      if (ui.state) render();
    },
    unmount() {
      modal?.close(); modal = null; hideTip(); root = null;
      for (const k of Object.keys(results)) delete results[Number(k)];
      proposalResult = null;
    },
    onStateChange() { render(); },
    canClose() {
      if (modal?.open) { modal.close(); return false; }
      return true;
    },
  };
}
