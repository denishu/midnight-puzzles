import { config } from 'dotenv';
import * as fs from 'fs';
import { Express } from 'express';
import { BaseGameServer, GameServerConfig } from '../../core/web/BaseGameServer';
import { resolveUserId } from '../../core/auth/ActivityAuth';
import { Logger } from '../../core/utils/Logger';
import { puzzleNumber } from '../../core/utils/puzzleNumber';
import { WorldleCountries, WorldleGame, WorldleState, MAX_GUESSES, guessesRemaining, shareText, shareGrid } from '../../games/worldle';

config();
const log = new Logger('worldle-web');

const CONFIG: GameServerConfig = {
  gameType: 'worldle',
  dbFile: 'worldle-bot.db',
  clientIdEnv: 'WORLDLE_CLIENT_ID',
  clientSecretEnv: 'WORLDLE_CLIENT_SECRET',
  botTokenEnv: 'WORLDLE_BOT_TOKEN',
  requiredEnv: ['WORLDLE_CLIENT_ID', 'WORLDLE_CLIENT_SECRET', 'WORLDLE_BOT_TOKEN'],
  port: process.env.WORLDLE_PORT || 3005,
  staticDir: 'web/worldle',
  configLabel: 'worldle-web',
  rateLimits: [
    { paths: '/game', maxRequests: 120, windowMs: 60_000, bucket: 'worldle-all' },
    { paths: ['/game/guess'], maxRequests: 45, windowMs: 60_000, bucket: 'worldle-play' },
  ],
  completeEmbed: { title: '🌍 Worldle Results', color: 0x2563eb, channelKey: 'worldle' },
};

/** Longest country name in the data is well under this; anything longer is junk. */
const MAX_INPUT_LENGTH = 100;

const server = new BaseGameServer(CONFIG);
let countries: WorldleCountries;
let game: WorldleGame;
/** Cached /game/countries payload (static for the life of the process). */
let countryList: Array<{ name: string; keys: string[] }> = [];

// Ephemeral states for anonymous/local (non-Discord) users only.
const anonStates: Map<string, WorldleState> = new Map();
function getAnonState(id: string): WorldleState {
  const today = new Date().toISOString().split('T')[0]!;
  let s = anonStates.get(id);
  if (!s || s.puzzleDate !== today) { s = game.newState(new Date()); anonStates.set(id, s); }
  return s;
}

/** Client-safe view of the state: the target is hidden until the game is over. */
function view(state: WorldleState) {
  const over = state.isComplete;
  const target = over ? countries.get(state.targetIso) : undefined;
  return {
    puzzleDate: state.puzzleDate,
    puzzleNumber: puzzleNumber(new Date(state.puzzleDate + 'T12:00:00Z')),
    guesses: state.guesses.map(g => ({
      iso: g.iso, name: g.name, distanceKm: g.distanceKm, direction: g.direction, proximity: g.proximity,
    })),
    guessesUsed: state.guesses.length,
    guessesRemaining: guessesRemaining(state),
    maxGuesses: MAX_GUESSES,
    isComplete: over,
    isWin: state.isWin,
    target: target ? { iso: target.iso, name: target.name } : undefined,
    share: over ? shareText(state, puzzleNumber(new Date(state.puzzleDate + 'T12:00:00Z'))) : undefined,
    // Grid rows only, for the Discord completion post (no "Worldle #N" header).
    grid: over ? shareGrid(state) : undefined,
  };
}

server.listen(
  // --- init: load countries, build the game, return session hooks ---
  async (ctx) => {
    countries = new WorldleCountries();
    countries.loadFromDisk();
    game = new WorldleGame(countries);
    // Names + aliases for client-side autocomplete. No ISO codes or answer-pool
    // flags, so the list says nothing about which countries can be answers.
    countryList = countries.allNames().map(({ iso, name }) => ({ name, keys: countries.get(iso)!.aliases }));
    log.info(`Loaded ${countries.size} countries, ${countries.answerPool.length} in the answer pool`);

    return {
      startSession: async (userId, serverId) => {
        const existing = await ctx.sessionRepo.getActiveSession(userId, 'worldle', new Date());
        if (existing && (existing.gameData as any)?.targetIso) {
          if (serverId && serverId !== 'activity' && existing.serverId === 'activity') {
            await ctx.sessionRepo.updateServerId(existing.id, serverId);
          }
          return existing.id;
        }
        const state = game.newState(new Date());
        const created = await ctx.sessionRepo.createSession({
          userId, serverId, gameType: 'worldle',
          puzzleDate: new Date(), maxAttempts: MAX_GUESSES, gameData: state as any,
        });
        return created.id;
      },
      onDailyCleanup: () => anonStates.clear(),
    };
  },
  // --- registerRoutes: Worldle gameplay endpoints ---
  (app: Express, base: BaseGameServer) => {
    const ctx = base.context;

    async function loadPersisted(sessionId: string): Promise<WorldleState | null> {
      const s = await ctx.sessionRepo.getSession(sessionId);
      if (!s || !(s.gameData as any)?.targetIso) return null;
      return s.gameData as unknown as WorldleState;
    }

    async function savePersisted(sessionId: string, state: WorldleState): Promise<void> {
      await ctx.sessionRepo.updateGameData(sessionId, state as any);
      if (state.isComplete) {
        await ctx.sessionRepo.completeSession(sessionId, {
          isWin: state.isWin, guessCount: state.guesses.length, score: state.score,
        });
      }
    }

    /** The caller's current state (persisted for Discord users, in-memory otherwise). */
    async function currentState(req: any, username?: string): Promise<{ state: WorldleState | null; sessionId: string | null }> {
      const id = resolveUserId(req);
      const guildId = req.query.guildId as string | undefined;
      const sessionId = await base.getOrCreateSession(id, username, guildId);
      const state = sessionId ? await loadPersisted(sessionId) : getAnonState(id);
      return { state, sessionId };
    }

    app.get('/game/state', async (req, res) => {
      const username = req.authUsername ?? (req.query.username as string | undefined);
      const { state } = await currentState(req, username);
      if (!state) { res.status(500).json({ error: 'failed to load session' }); return; }
      res.json(view(state));
    });

    // The puzzle silhouette. Served under a fixed URL from the caller's own
    // session, because the files on disk are named by ISO code.
    app.get('/game/silhouette', async (req, res) => {
      const { state } = await currentState(req, req.authUsername);
      if (!state) { res.status(500).json({ error: 'failed to load session' }); return; }
      const file = countries.shapePath(state.targetIso, 'svg');
      if (!fs.existsSync(file)) {
        log.error(`Missing silhouette for puzzle ${state.puzzleDate}`);
        res.status(404).json({ error: 'silhouette unavailable' });
        return;
      }
      res.type('image/svg+xml').send(fs.readFileSync(file, 'utf-8'));
    });

    app.get('/game/countries', (_req, res) => {
      res.json(countryList);
    });

    app.post('/game/guess', async (req, res) => {
      const username = req.authUsername ?? req.body?.username;
      const input = req.body?.country;
      if (typeof input !== 'string' || !input.trim() || input.length > MAX_INPUT_LENGTH) {
        res.status(400).json({ isValid: false, error: 'Enter a country name.' });
        return;
      }

      const { state, sessionId } = await currentState(req, username);
      if (!state) { res.status(500).json({ isValid: false, error: 'session not found' }); return; }
      const outcome = game.guess(state, input);
      if (!outcome.ok) { res.json({ isValid: false, error: outcome.error }); return; }
      if (sessionId) await savePersisted(sessionId, state);

      res.json({ isValid: true, ...view(state) });
    });
  },
);
