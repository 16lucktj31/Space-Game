# Space Game — Design Document

A turn-based space strategy game that runs entirely in the browser. You expand across a hex-grid
galaxy, research technology, design your own warships and fight tactical fleet battles against
2–4 AI factions.

This document is the contract every part of the code follows. The *exact* shared types live in
`src/core/types.ts` and the exact function signatures live in the module files under `src/core/`.

---

## 1. Decisions made (no questions asked)

| Topic | Decision | Why |
|---|---|---|
| Rendering | HTML Canvas 2D for the galaxy map and battles, plain HTML/CSS for panels and screens | No heavy dependency, crisp text, easy to test; the game is not sprite-heavy enough to need PixiJS |
| UI framework | None — small TypeScript modules + a tiny `h()` DOM helper | Fewer moving parts, fast load |
| Hex layout | Pointy-top hexes, axial coordinates `{q, r}`, hexagon-shaped galaxy | Standard, simple maths |
| Colonies | A claimed **star system is one colony** with one build queue. Its planets add up to the colony's base yields and building slots | "A build queue per planet" would mean 20+ queues late game; one per system keeps it Civ-like without the busywork |
| Fleets | Ships always travel in fleets (a fleet can be one ship). Fleets can merge and split | Keeps the map readable |
| Turn order | Human moves → AI factions move → battles involving the human are fought → everyone's economy is processed at once | Simple, fair, easy to resume from a save |
| Shields | Shields refill between battles; hull and armour damage persist | Makes the shield/armour choice meaningful |
| Outpost ship | A fixed, unarmed design (not a seventh hull class in the designer) that is consumed when it claims a system | Keeps the six hull classes clean |
| AI honesty | The AI only uses what its own sensors have seen on every difficulty. Easy/Hard change AI income (×0.75 / ×1.3) and aggression, never vision | "No cheating with hidden info" |
| State | One plain-JSON `GameState` object, mutated in place by core functions; seeded RNG stored in the state | Saves are just `JSON.stringify`; games are reproducible from the seed |
| Capitals | Every capital has one free "home guard" defence platform | Stops a single early raider eliminating a faction |
| Pacing | Later-era tech costs are scaled down and the Dyson Sphere costs 1,800 production | AI-vs-AI playtests ended before the late eras were reached |
| Fonts | Orbitron (headings) + Exo 2 (body), bundled locally | Sci-fi look, works offline |

---

## 2. Folder structure

```
index.html
src/
  main.ts                 entry point — builds the UI shell and wires modules together
  core/                   PURE GAME LOGIC — no DOM, no canvas, no audio. Unit-tested.
    types.ts              every shared type (lead-owned)
    hex.ts  rng.ts  state.ts   hex maths, seeded RNG, small state helpers (lead-owned)
    data/
      hulls.ts components.ts buildings.ts rules.ts   game data + constants (lead-owned ids)
      techs.ts            the tech tree data
    setup.ts              createGame(settings)
    galaxy.ts             random galaxy generation
    visibility.ts         fog of war
    movement.ts           fleets: pathfinding, moving, merge/split, claiming, black holes
    economy.ts            colonies, yields, build queues, upkeep, repairs
    turn.ts               endTurn / finishTurn
    designs.ts            ship designs → stats
    combat/               tactical battle engine, battle AI, auto-resolve
    research.ts           tech tree logic
    diplomacy.ts          war / peace / pacts / attitude
    victory.ts            elimination + the three victory conditions
    save.ts               serialise, localStorage slots, file export/import
    ai/                   AI factions
  ui/                     everything on screen
    app.ts  dom.ts  actions.ts  theme.css     UI shell (lead-owned)
    map/                  galaxy map canvas, minimap, tooltips
    hud/                  top bar, panels, notifications, menus
    battle/               tactical battle screen
    screens/              research tree, ship designer, diplomacy
    tutorial/             interactive tutorial
  audio/                  Web Audio sound effects + ambient music
tests/                    Vitest unit tests (core only)
sim/
  balance.ts              design-vs-design battle simulator → BALANCE.md
  playtest.ts             headless AI-vs-AI full-game run (smoke test)
```

**Dependency rule:** `src/core` imports nothing from `src/ui` or `src/audio`. The UI calls core
functions, then calls `ui.refresh()`.

---

## 3. Data model (summary — see `src/core/types.ts`)

```
GameState
 ├─ settings {seed, galaxySize, aiCount, difficulty, …}      rngState, turn, phase, nextId
 ├─ galaxy {radius}
 ├─ tiles:    Record<"q,r", Tile{terrain, systemId?}>
 ├─ systems:  Record<Id, StarSystem{name, hex, planets[], owner, colony{buildings[], queue[]}}>
 ├─ players:  Player[]   (index = PlayerId, human = 0)
 │     credits, research{researched, current, progress, queue}, unlocked hulls/components/buildings/projects,
 │     designs[], explored, visible, systemIntel, contacts, lastIncome, ai (AI memory), stats
 ├─ fleets:   Record<Id, Fleet{owner, hex, shipIds[], movesLeft, path}>
 ├─ ships:    Record<Id, Ship{owner, designId, hull, armour, fleetId}>
 ├─ diplomacy: Record<"lo-hi", Relation{status, since, modifiers}>
 ├─ pendingBattles: PendingBattle[]
 ├─ events:   GameEvent[]     (notifications, per player)
 └─ winner, tutorial, ext
```

Static data (never saved): `HULLS`, `COMPONENTS`, `BUILDINGS`, `PROJECTS`, `TECHS`, rule constants.

---

## 4. Game rules

### 4.1 Galaxy
- Hexagon-shaped map: radius 9 (small), 12 (medium), 15 (large). Generated from a text seed; the same
  seed and settings always give the same galaxy. The seed is shown in-game.
- Tile types and effects:

| Terrain | Movement | Effect |
|---|---|---|
| Empty space | 1 | — |
| Star system | 1 | 1–3 planets, claimable |
| Nebula | 1 | Sensors cannot see into it; a fleet inside is only seen from an adjacent hex; a fleet inside has sensor range 1 |
| Asteroid field | 2 | Defender in a battle here is harder to hit; slow to cross |
| Black hole | impassable | At end of turn, fleets within 2 hexes are pulled one hex closer; ships adjacent to it lose 15% hull |

- About 9–10% of hexes are star systems; nebulas and asteroids come in clumps; a few black holes.
- Home systems are spread evenly and each has guaranteed good planets plus 2–3 claimable systems nearby.

### 4.2 Fog of war
- Each ship and colony has a sensor range. A hex within range is **visible**. Seen-before hexes are
  **explored** (drawn dimmed, showing terrain and last-known owner). Everything else is hidden.
- Foreign fleets are only shown on visible hexes. Cloaked fleets (every ship has a cloaking device)
  and fleets in nebulas are only seen from an adjacent hex.

### 4.3 Economy
- Three resources: **Credits** (empire-wide stockpile: pays upkeep, rush-buys), **Production**
  (per colony, poured into that colony's build queue), **Research** (empire-wide, poured into the
  current tech).
- Colony yields = sum of its planets' base yields + building yields, then % bonuses (buildings, techs).
- Building slots per colony = 2 + sum of planet sizes (+ tech bonuses).
- Buildings: Shipyard (needed to build ships; faster repairs), Asteroid Mine (+production),
  Research Lab (+research), Trade Hub (+credits), Defence Platform (fights in battles here),
  Sensor Array, and later-era % boosters (Orbital Foundry, Research Institute, Stellar Exchange).
- Build queue: ships, buildings, or the Dyson Sphere project. Production overflow carries over.
  Rush-buy costs 2 credits per missing production point.
- Ships and buildings cost upkeep in credits each turn. If credits would go negative, credits stay
  at 0, colony production is halved that turn, and the player is warned.
- **Claiming:** move an Outpost Ship onto an unowned system and use "Claim" — the ship is consumed
  and the system becomes a colony.
- **Capturing:** win a battle at (or move an armed ship into an undefended) enemy system while at
  war. The colony changes hands, its queue is cleared and its platforms are destroyed.
- **Repairs:** damaged ships regain 10% of max hull+armour per turn at a friendly colony (25% with
  a Shipyard). Repair Drones repair 6% per turn anywhere.

### 4.4 Ships
- Attributes: Hull, Armour, Shields, Speed, Sensor range, Weapon slots, Utility slots, Cost, Upkeep
  (plus tactical speed and evasion used in battles).
- Hull classes: Scout → Frigate → Destroyer → Cruiser → Carrier → Dreadnought. See `data/hulls.ts`.
- A **design** = hull + weapons + utilities, saved as a reusable template. Stats are the hull's base
  numbers plus every fitted part (`designs.computeStats`).

## 5. The counter system

| Weapon | vs Shields | vs Armour | vs Hull | Range | Countered by |
|---|---|---|---|---|---|
| **Laser** | ×1.5 | ×0.5 | ×1 | medium | Armour plating |
| **Railgun** | ×0.5 | ×1.5 | ×1 | short | Shields, keeping your distance |
| **Missile** | ×1 | ×1 | ×1 | long, high damage, slow reload | Point defence (each point gives a chance to shoot the missile down) |
| **Fighters** (carriers only) | ×1 | ×1 | ×1 | medium, bonus vs big hulls (size ≥ 4), penalty vs small | Flak (each point removes a large share of fighter damage) |

Damage hits layers in order: Shields → Armour → Hull. A ship dies at 0 hull.

Rock-paper-scissors summary shown in-game:
*Lasers strip shields · Railguns crack armour · Missiles out-range everything unless shot down ·
Fighters kill capital ships unless there is flak.*

## 6. Tactical combat

- A battle happens when a fleet tries to enter a hex holding fleets (or defence platforms) of a
  player it is at war with. All of the defender's fleets on that hex take part.
- The battle is fought on its own small hex grid whose terrain depends on the galaxy tile
  (asteroid cover, nebula patches, debris).
- Rounds: sides alternate; in a side's turn each ship may **move** (up to its tactical speed, then
  choose a facing) and **fire** every weapon that is off cooldown.
- **Facing:** attacks into the front arc hit full shields. Flank attacks: +25% damage and 25% of it
  skips shields. Rear attacks: +50% damage and 50% of it skips shields.
- **Hit chance** = weapon accuracy − target evasion − cover − long-range penalty, clamped 5–95%.
  The UI shows hit chance and expected damage before you confirm.
- Missiles roll against the target's point defence first; fighter damage is cut by flak.
- **Auto-resolve** runs the exact same engine with the battle AI controlling both sides.
- A side may **retreat** (attackers go back to the hex they came from; defenders can only retreat
  if they are not defending a colony). Battles end in a draw after 30 rounds.
- Afterwards: destroyed ships are removed, survivors keep hull/armour damage, a winning attacker
  moves into the hex (and captures an enemy colony there).

Public combat API (in `src/core/combat/`), used by the battle screen, the AI and the simulator:

```ts
createBattle(state, pendingId): BattleState            // BattleState is plain JSON with its own rngState
legalMoves(battle, unitId): Record<HexKey, number>     // hexes this unit can move to → cost
moveUnit(battle, unitId, hex, facing?): boolean
previewAttack(battle, attackerId, weaponIndex, targetId): AttackPreview   // hitChance, expectedDamage, arc, inRange, notes
attack(battle, attackerId, weaponIndex, targetId): AttackOutcome           // hit/miss/intercepted, damage per layer, destroyed
endSideTurn(battle): void                              // passes play to the other side, ticks cooldowns/rounds
runBattleAi(battle): BattleAction[]                    // plays the whole current side's turn, returns actions for animation
retreat(battle, side): boolean
isOver(battle): boolean
autoResolve(battle): void                              // loops runBattleAi until over
battleResult(battle): BattleResult
applyBattleResult(state, result): void                 // writes damage/losses back, moves the winner, captures systems
resolvePendingAuto(state, pendingId): BattleResult     // createBattle → autoResolve → applyBattleResult
simulateDuel(designsA, designsB, seed): {winner, …}    // no GameState needed — used by sim/balance.ts
```

## 7. Research
- Four eras (Chemical → Fusion → Antimatter → Exotic) × five branches (Weapons, Defence,
  Propulsion, Economy, Special). Each tech has a cost, prerequisites and unlocks (components,
  hulls, buildings, the Dyson Sphere project) and/or empire bonuses.
- One tech is researched at a time, with an optional queue. Overflow carries over.
- The last Special tech unlocks the **Dyson Sphere** megaproject.

## 8. AI factions
- Personalities: **Warlord** (aggressive), **Turtle** (defensive), **Coloniser** (expansionist),
  **Scientist** (tech-rush → Dyson Sphere).
- Each turn an AI: updates what it has seen of rivals' ship designs, picks research, manages build
  queues, designs counter-ships (e.g. adds point defence if it has seen missiles, lasers if it has
  seen heavy shields), explores, claims systems, defends threatened colonies, and attacks when it
  judges its fleet stronger. It only uses information its sensors have revealed.

## 9. Diplomacy
- States between any two factions: **War**, **Peace**, **Non-aggression pact**. Everyone starts at peace.
- Each AI has an attitude toward every other faction (−100…+100): a list of named modifiers
  ("You declared war on us −40", "Long peace +10", "Your fleets are near our borders −10" …) shown
  in the diplomacy screen. Attitude drives whether the AI accepts peace/pacts and when it declares war.
- Breaking a pact by declaring war damages your reputation with everyone.

## 10. Victory
- **Conquest:** every rival has no colonies left.
- **Science:** research the final tech and complete the Dyson Sphere project.
- **Dominance:** own 60% of all star systems.
- AI factions can win the same ways (you then lose).

## 11. Turn flow

```
human acts (phase 'player')            moveFleet → may queue a PendingBattle → UI fights it at once
End Turn  → turn.endTurn(state)
              continue human multi-turn paths
              each AI: ai.runAiTurn      (AI-vs-AI battles auto-resolve immediately)
              battles vs the human are queued → phase 'battles' → UI fights each one
          → turn.finishTurn(state)
              every player: economy.processEconomy (income, upkeep, queues, research, repairs)
              black holes, diplomacy tick, elimination + victory checks
              turn += 1, movement points reset, visibility recomputed, phase 'player'
```

## 12. Module ownership & interfaces

Each core module file states its owner and its exported signatures. Cross-module calls only go
through those exports.

| Module | Key exports |
|---|---|
| `setup.ts` | `createGame(settings)` |
| `galaxy.ts` | `generateGalaxy(settings, rng)` |
| `visibility.ts` | `recomputeVisibility`, `isVisible`, `isExplored`, `canSeeFleet`, `visibleForeignFleets` |
| `movement.ts` | `findPath`, `reachableHexes`, `moveFleet`, `continueFleetPaths`, `resetMoves`, `spawnShip`, `mergeFleets`, `splitFleet`, `removeShip`, `canClaim`, `claimSystem`, `applyBlackHoles`, `fleetSpeed`, `fleetSensorRange`, `fleetCloaked` |
| `economy.ts` | `foundColony`, `captureSystem`, `colonyYields`, `playerIncome`, `maxBuildingSlots`, `buildOptions`, `enqueue`, `dequeue`, `moveQueueItem`, `rushCost`, `rushItem`, `processEconomy` |
| `turn.ts` | `endTurn`, `finishTurn` |
| `designs.ts` | `computeStats`, `shipStats`, `validateDesign`, `createDesign`, `retireDesign`, `starterDesigns`, `fleetPower` |
| `combat/` | see §6 |
| `research.ts` | `playerBonuses`, `getTech`, `canResearch`, `availableTechs`, `setResearch`, `turnsToResearch`, `processResearch`, `grantTech` |
| `diplomacy.ts` | `getRelation`, `getStatus`, `atWar`, `getAttitude`, `getAttitudeModifiers`, `addAttitude`, `declareWar`, `proposePeace`, `proposePact`, `cancelPact`, `tickDiplomacy` |
| `victory.ts` | `checkElimination`, `recordProjectBuilt`, `checkVictory`, `victoryProgress` |
| `save.ts` | `serialize`, `deserialize`, `saveToSlot`, `loadFromSlot`, `listSaves`, `deleteSave`, `exportToFile`, `importFromFile` |
| `ai/` | `runAiTurn(state, pid)` |

UI shell contract: see `src/ui/app.ts` (the `UI` object every UI module receives).

## 13. Testing & balance
- `npm test` — Vitest unit tests for hex maths, movement, fog of war, economy, combat resolution,
  the tech tree, diplomacy, victory and saves.
- `npm run balance` — pits ship designs against each other thousands of times and writes `BALANCE.md`.
- `npm run playtest` — runs a whole game headlessly with AI on every side to catch crashes and stalls.
