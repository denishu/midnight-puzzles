# Midnight Puzzles — Project Context

3 Discord bots + 3 web Activities over a shared `core/` layer.
Live on Hetzner at playmidnightpuzzles.com.
Games: Semantle, Travle, Duotrigordle.
Stack: TypeScript, Express, SQLite (dev) / PostgreSQL (prod), Jest.

## Background
These are existing browser puzzle games ported to Discord (bots + Activities),
inspired by the popularity of the Wordle Discord bot/Activity. None of the source
games expose a public API, so all game logic was re-implemented from scratch and all
game data was sourced manually (word dictionaries, country adjacency graph, GloVe
vectors, etc.).

## Future games (planned)
- **Betweenle** (by Nebula Bytes): daily 5-letter word game based on ALPHABETICAL
  order, not meaning. Each guess is marked BEFORE ⬅️ or AFTER ➡️ the secret word in
  dictionary order; player binary-searches to the answer. Can likely reuse an
  existing 5-letter word list (e.g. from Duotrigordle). No public API.
- **Worldle** (by Teuteuf Games, worldle.teuteuf.fr): daily geography game. Player
  sees a country/territory silhouette (north-up, no labels) and has 6 guesses. Each
  wrong guess shows distance between country centre points (km/mi), an 8-direction
  arrow from guess toward target (no pole-crossing), and a proximity % (0% at
  ~20,000 km antipode, 100% correct). Share grid: 5 squares, 🟩 = 20%, 🟨 = 10%,
  ⬛ remainder (72% → 🟩🟩🟩🟨⬛). Bonus rounds (capital/flag/neighbours) out of
  scope for v1. No public API.
  **Status: code complete, not launched** (no Discord app yet; see "Launching
  Worldle" in `DEPLOYMENT.md`). Code in `games/worldle/`, `bot/worldle-bot.ts`,
  `web/worldle/` (port 3005). Data: `data/geography/countries.json` (250 ISO-keyed
  entries; answer pool = 194 independent countries + Kosovo + Palestine) and
  `data/geography/shapes/<iso>.svg|png`, built by `npm run build:worldle-data` from
  mledoze/countries (ODbL) + Natural Earth 1:10m (public domain). Kept separate
  from Travle's hand-edited adjacency list on purpose. Shape files are named by ISO
  code, so never serve them statically (answer leak). Daily answer = seeded shuffle,
  no repeats per cycle; changing the answer pool reshuffles future days.

## Where things live
- Roadmap / open work: `IMPROVEMENTS.md` (prioritized P0/P1/P2).
- Feature spec: `.kiro/specs/discord-puzzle-bot-suite/` (requirements, design, tasks).
- Shared logic: `core/` (e.g. `core/utils/Logger.ts`, DB factory).
- Web servers: `web/*/server.ts` (currently ~90% duplicated).
- Bots: mirror `BaseBotApplication` / `BaseCommandRegistry` / `BaseEventHandlers`.

## Known top issues (see IMPROVEMENTS.md for detail)
- P0: Server-side identity is unverified (IDOR). Endpoints trust `req.query.id`;
  Discord auth happens client-side but is never verified server-side.
- P0: No rate limiting on the Express game API.
- P0: No fail-fast config/env validation at boot.
- P1: `web/*/server.ts` duplication → extract a shared `BaseGameServer`.
