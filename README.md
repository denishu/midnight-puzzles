# Midnight Puzzles

A suite of five daily puzzle games for Discord, each playable through both slash commands and embedded Discord Activities (web UIs inside Discord).

- **Semantle** — guess the secret word using semantic similarity scores
- **Travle** — connect two countries by hopping through land borders
- **Duotrigordle** — solve 32 Wordle puzzles simultaneously in 37 guesses
- **Betweenle** — find the secret word by alphabetical order, binary-search style
- **Worldle** — name the country from its silhouette using distance and direction clues

## How It Works

Each game runs as two processes:

1. **Discord Bot** — handles slash commands (`/play`, `/results`, `/help`, `/setchannel`), daily midnight recaps with server streaks, and puzzle announcements
2. **Web Server** — serves the Activity UI (embedded in Discord via the Embedded App SDK), handles game logic via API endpoints, authenticates players via Discord OAuth

Players get the same daily puzzle. Completed games are saved to a shared database so the bot can post recaps at midnight UTC.

## The Games

### 🔮 Semantle
Guess the secret word — you get a similarity percentage and ranking instead of letter feedback. Words in the top 1000 most similar show their exact rank. Uses GloVe word vectors (100k words) for cosine similarity calculations.

- Bot: `/play`, `/guess`, `/hint`, `/results`, `/help`, `/setchannel`
- Activity: light purple theme, similarity bars, hint button, auto-post results on win

### 🧭 Travle
Connect two countries through their land borders in as few guesses as possible. Uses 0-1 BFS weighted pathfinding on a 196-country adjacency graph. Guesses are colored green (shortened path), yellow (nearby), or red (far).

- Bot: `/play`, `/guess`, `/results`, `/help`, `/setchannel`
- Activity: Leaflet map with country highlighting, autocomplete, auto-post results

### 🟧 Duotrigordle
32 simultaneous Wordle grids, 37 total guesses. Each guess applies to all grids at once with standard green/yellow/gray feedback. Gameplay is Activity-only — the grids are too large for Discord embeds.

- Bot: `/play`, `/results`, `/help`, `/setchannel` (no `/guess` — Activity only)
- Activity: 4×8 grid layout with letter overlays, QWERTY keyboard with cross-grid letter tracking, early loss detection with give-up option

### 🔤 Betweenle
Find the daily secret 5-letter word by **alphabetical order** (not meaning). Each guess is marked before/after the secret in the dictionary, with a distance showing how close you are (percent of the dictionary between the guess and the secret). Binary-search your way to the answer in 14 guesses; score is 5/4/3/2/1 based on which guess cluster (5-3-3-2-1) you solve in. Answers come from the curated Wordle answer list; any word in the larger valid-guesses list is accepted.

- Bot: `/play`, `/guess`, `/results`, `/streak`, `/help`, `/setchannel`
- Activity: cranberry/hermit-crab theme, a number line showing the tightening bounds with a proportional position dot, an A–Z letter line that greys out-of-range letters as you type, and a 5-3-3-2-1 dot scoreboard

### 🌍 Worldle
Name the mystery country from its silhouette in 6 guesses, after [Worldle](https://worldle.teuteuf.fr/) by Teuteuf Games. Each wrong guess shows the distance between the two countries' centres, an 8-way arrow toward the answer (never over a pole), and a proximity percentage (0% at 20,000 km). Daily answers come from a seeded shuffle of 196 countries (the 194 independent countries plus Kosovo and Palestine), so none repeats until all have appeared. Any of 250 countries and territories can be guessed, by name or common alias.

- Bot: `/play`, `/guess` (with country autocomplete), `/results`, `/streak`, `/help`, `/setchannel`; the silhouette is attached to the embed
- Activity: silhouette, autocomplete (Enter/Tab picks the highlighted suggestion), km/mi toggle, Twemoji flags, spoiler-free share grid

## Project Structure

```
midnight-puzzles/
├── bot/                     # Discord bot processes (one per game)
│   ├── shared/              # BaseBotApplication, command registry
│   ├── semantle-bot.ts
│   ├── travle-bot.ts
│   ├── duotrigordle-bot.ts
│   ├── betweenle-bot.ts
│   └── worldle-bot.ts
├── web/                     # Web Activity frontends (one per game)
│   ├── semantle/            # Express server (port 3001) + UI
│   ├── travle/              # Express server (port 3002) + Leaflet map UI
│   ├── duotrigordle/        # Express server (port 3003) + 32-grid UI
│   ├── betweenle/           # Express server (port 3004) + number-line UI
│   ├── worldle/             # Express server (port 3005) + silhouette UI, flags
│   ├── landing/             # Static landing page
│   └── shared/              # Design tokens
├── games/                   # Pure game logic (no Discord dependency)
│   ├── semantle/            # SemanticEngine, SemantleGame, SimilarityCalculator
│   ├── travle/              # CountryGraph, TravleGame, PuzzleGenerator
│   ├── duotrigordle/        # GridManager, WordValidator, ProgressTracker
│   ├── betweenle/           # BetweenleGame, BetweenleWords (alphabetical rank/distance)
│   └── worldle/             # WorldleGame, WorldleCountries, geo (distance/arrow/proximity)
├── core/                    # Shared infrastructure
│   ├── discord/             # EmbedBuilder, InteractionHandler, MessageFormatter
│   ├── storage/             # Repositories, migrations, SQLite/PostgreSQL schemas
│   ├── auth/                # SessionManager, GameSessionFactory
│   └── utils/               # Logger, ErrorHandler, Validators
├── data/                    # Static game data
│   ├── dictionaries/        # GloVe vectors, word lists, proper noun blacklist
│   └── geography/           # Travle adjacency graph; Worldle countries.json + silhouettes
├── tests/                   # Jest unit tests (Semantle, Travle, Duotrigordle, Betweenle)
├── scripts/                 # Utility & ops scripts — see scripts/README.md
│                            #   (streak backfill/prune, guild audit, diagnostics)
└── assets/                  # Logos and screenshots
```

## Setup

### Prerequisites
- Node.js 18+
- Five Discord applications (one per game) with Bot and Activity enabled

### Install and Configure

```bash
npm install
cp .env.example .env
# Fill in bot tokens, client IDs, and client secrets for each game
```

### Deploy Slash Commands (once per bot)

```bash
npm run deploy:semantle
npm run deploy:travle
npm run deploy:duotrigordle
npm run deploy:betweenle
npm run deploy:worldle
```

### Run in Development

```bash
# Bots (slash commands + daily cron)
npm run dev:semantle
npm run dev:travle
npm run dev:duotrigordle
npm run dev:betweenle
npm run dev:worldle

# Web Activities
npm run dev:semantle-web     # port 3001
npm run dev:travle-web       # port 3002
npm run dev:duotrigordle-web # port 3003
npm run dev:betweenle-web    # port 3004
npm run dev:worldle-web      # port 3005
```

For Activities to work inside Discord, you need a tunnel (e.g., `cloudflared`) pointing to each web server, with the URL mapped in the Discord dev portal under Activities.

### Run Tests

```bash
npm test              # run all tests
npm run test:watch    # watch mode
npm run test:coverage # with coverage
```

## Environment Variables

See `.env.example` for the full list. Each game needs:
- `<GAME>_BOT_TOKEN` — Discord bot token
- `<GAME>_CLIENT_ID` — Discord application/client ID
- `<GAME>_CLIENT_SECRET` — Discord OAuth2 client secret

## Database

SQLite for development (auto-created per-game `.db` files), PostgreSQL for
production via `DATABASE_URL`. Observed in production: all games' rows (servers,
users, sessions, streaks) live in a single shared database — a lone
`check-streaks.js` run returns semantle, travle, duotrigordle, and betweenle
rows together, and the per-game `*-bot.db` filenames are dev-only sqlite
defaults that don't exist on the prod box. The bot and web server for the same
game always share the same database.

## Daily Flow

At midnight UTC, each bot:
1. Queries yesterday's completed games from the database
2. Posts a recap embed per server with player scores and server streak
3. Announces the new daily puzzle
4. Cleans up old sessions (7 days)

## Tech Stack

TypeScript, Discord.js, Express, SQLite/PostgreSQL, Jest, Leaflet (Travle maps), Discord Embedded App SDK

## License

MIT

### Third-party data (Worldle)
- Country names, aliases and coordinates: [mledoze/countries](https://github.com/mledoze/countries), [ODbL](https://opendatacommons.org/licenses/odbl/1-0/)
- Country shapes: made with [Natural Earth](https://www.naturalearthdata.com/) (public domain)
- Flags: [Twemoji](https://github.com/jdecked/twemoji), graphics [CC-BY 4.0](https://creativecommons.org/licenses/by/4.0/)

See `data/geography/README.md` for how this data is built.
