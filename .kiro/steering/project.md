# Midnight Puzzles — Project Context

Discord bots + web Activities (one of each per game) over a shared `core/` layer.
Live on Hetzner at playmidnightpuzzles.com.
Live games: Semantle, Travle, Duotrigordle, Betweenle, Worldle.
Newest: Worldle, launched December 2026 (see below).
Stack: TypeScript, Express, SQLite (dev) / PostgreSQL (prod), Jest.

## Background
These are existing browser puzzle games ported to Discord (bots + Activities),
inspired by the popularity of the Wordle Discord bot/Activity. None of the source
games expose a public API, so all game logic was re-implemented from scratch and all
game data was sourced manually (word dictionaries, country adjacency graph, GloVe
vectors, country shapes, etc.).

## Games
- **Semantle**: guess the word by semantic similarity (GloVe vectors). Port 3001.
- **Travle**: connect two countries through land borders. Uses the hand-edited
  `data/geography/country-adjacency.json` (196 countries, lowercase names). Port 3002.
- **Duotrigordle**: 32 Wordles at once in 37 guesses; gameplay is Activity-only. Port 3003.
- **Betweenle** (by Nebula Bytes): daily 5-letter word found by ALPHABETICAL order.
  Each guess is marked before/after the secret; 14 guesses, 5-3-3-2-1 scoring. Port 3004.
- **Worldle** (by Teuteuf Games, worldle.teuteuf.fr): name the country from its
  silhouette in 6 guesses. Each wrong guess shows centre-to-centre distance (km/mi),
  an 8-direction arrow toward the target (rhumb line, no pole-crossing) and a
  proximity % (0% at 20,000 km). Share grid: 5 squares, 🟩 = 20%, 🟨 = 10%, ⬛
  remainder (72% → 🟩🟩🟩🟨⬛). Bonus rounds (capital/flag/neighbours) out of scope.
  Port 3005.
  - **Status: live** (client ID `1581733951133974709`, PM2 `worldle` + `worldle-web`).
    Setup notes and Discord gotchas are in "Launching Worldle" in `DEPLOYMENT.md`.
    Invite permissions are `51200` (Attach Files is needed for the silhouette).
  - Code: `games/worldle/`, `bot/worldle-bot.ts`, `web/worldle/`.
  - Data: `data/geography/countries.json` (250 ISO-keyed entries; answer pool = 194
    independent countries + Kosovo + Palestine) and `data/geography/shapes/<iso>.svg|png`,
    built by `npm run build:worldle-data` from mledoze/countries (ODbL) + Natural Earth
    1:10m (public domain). Flags: Twemoji (CC-BY 4.0) in `web/worldle/flags/`.
  - Kept separate from Travle's adjacency list on purpose (Travle's borders are hand-edited).
  - Shape files are named by ISO code, so never serve them statically (answer leak).
    Bot uploads them as `silhouette.png`; the Activity serves them via `/game/silhouette`.
  - Daily answer = seeded shuffle, no repeats per cycle. Changing the answer pool
    reshuffles all future days.

## Where things live
- Roadmap / open work: `IMPROVEMENTS.md` (prioritized P0/P1/P2).
- Adding a game: `docs/ADDING_A_BOT.md` (checklist, including hardcoded game allowlists).
- Deployment: `DEPLOYMENT.md` (PM2, nginx, ports, Discord URL mappings).
- Feature spec: `.kiro/specs/discord-puzzle-bot-suite/` (requirements, design, tasks).
- Shared logic: `core/` (e.g. `core/utils/Logger.ts`, DB factory).
- Web servers: each `web/*/server.ts` extends `core/web/BaseGameServer.ts` (auth,
  rate limits, config fail-fast, token exchange, results post, leaderboard, health).
- Bots: extend `BaseBotApplication` / `BaseCommandRegistry` / `BaseEventHandlers`
  in `bot/shared/`. The registry supports slash-command autocomplete (used by Worldle).

## Open issues (see IMPROVEMENTS.md for detail)
The original P0s (server-side identity, rate limiting, config fail-fast) and the
`BaseGameServer` extraction are done. Still open:
- P1 #5: the per-process `userSessions` map is lost on restart and can't be shared
  across instances. Document it and sketch a DB/Redis path.
- P2 #9: many `no-explicit-any` lint warnings, mostly in storage repos and server
  response shapes.
- P2 #11: Semantle's answer list has ~16.5% plural-looking words to prune.
- `ConfigRepository.updateStreak` uses `UPDATE`, not an upsert, so a server that never
  ran `/setchannel` doesn't accumulate streaks.
- Bots read each player's game from the DB on every command (no in-memory cache),
  because the Activity writes to the same session. Don't reintroduce a per-user cache.
