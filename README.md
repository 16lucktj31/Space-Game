# Space Game

A turn-based space strategy game that runs in your web browser. Explore a randomly generated
hex-grid galaxy, grow an empire, research technology, design your own warships and fight
tactical fleet battles against 2–4 computer-controlled factions.

Everything runs on your own computer — there is no server and no account.

## How to run it

You need **Node.js** (version 20 or newer). If you don't have it, download the "LTS" installer
from <https://nodejs.org> and run it with the default options.

1. Download this project (green **Code** button on GitHub → **Download ZIP**, then unzip it),
   or clone it with git.
2. Open a terminal in the project folder:
   - **Windows:** open the folder in File Explorer, click the address bar, type `cmd` and press Enter.
   - **Mac:** right-click the folder → **New Terminal at Folder**.
3. Type this and press Enter (only needed the first time; it downloads the tools the game needs):
   ```
   npm install
   ```
4. Type this and press Enter:
   ```
   npm run dev
   ```
5. Your browser opens the game at <http://localhost:5173>. If it doesn't, type that address into
   your browser yourself. To stop the game, close the terminal window.

Next time you only need step 2 and step 4.

## How to play (the short version)

- **Left-click** a star or a ship to select it. **Right-click** a hex to send the selected fleet there.
- Drag to pan the map, scroll to zoom.
- Select your home star and add buildings or ships to its **build queue**.
- Press **R** to pick research, **B** to design ships, **P** for diplomacy, **H** for the full help.
- Press **Enter** (or the big button, bottom right) to end your turn.
- Build an **Outpost Ship**, move it to an unclaimed star and press **Claim** to expand.
- Tick "Tutorial" when starting a new game for a two-minute guided start.

You win by eliminating every rival (**Conquest**), building the Dyson Sphere (**Science**) or
owning 60% of all star systems (**Dominance**).

### What beats what

| Weapon | Good against | Stopped by |
|---|---|---|
| Lasers | Shields | Armour |
| Railguns | Armour | Shields, staying out of their short range |
| Missiles | Anything, from far away | Point defence |
| Fighters (carriers only) | Big ships | Flak |

In battles, attacking a ship from the side or from behind does extra damage and partly bypasses
its shields. The game shows your hit chance and expected damage before you confirm an attack.

## Saving

The game autosaves every turn ("Continue" on the main menu). You can also make named saves,
quick-save with **F5** / quick-load with **F9**, and export a save to a file or import one from
the Save/Load screen. Saves live in your browser's storage for this address, so use
**Export to file** if you want a backup or to move a game to another computer.

## For the curious

| Command | What it does |
|---|---|
| `npm run dev` | Start the game |
| `npm test` | Run the automated tests of the game rules |
| `npm run balance` | Simulate tens of thousands of battles and rewrite `BALANCE.md` |
| `npm run playtest` | Let the AI play whole games against itself to check nothing breaks |
| `npm run build` | Produce a static copy of the game in `dist/` that can be hosted anywhere |

`DESIGN.md` describes the rules and how the code is organised. `BALANCE.md` holds the latest
balance simulation results.
