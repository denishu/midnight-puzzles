import { config } from 'dotenv';
import { Express } from 'express';
import { SemantleGame } from '../../games/semantle/SemantleGame';
import { SemanticEngine } from '../../games/semantle/SemanticEngine';
import { DailyPuzzleRepository } from '../../core/storage/DailyPuzzleRepository';
import { resolveUserId, issueSessionToken } from '../../core/auth/ActivityAuth';
import { validateGuessText } from '../../core/utils/InputValidator';
import { BaseGameServer, GameServerConfig } from '../../core/web/BaseGameServer';
import { Logger } from '../../core/utils/Logger';

config();

const log = new Logger('semantle-web');

const CONFIG: GameServerConfig = {
  gameType: 'semantle',
  dbFile: 'semantle-bot.db',
  clientIdEnv: 'SEMANTLE_CLIENT_ID',
  clientSecretEnv: 'SEMANTLE_CLIENT_SECRET',
  botTokenEnv: 'SEMANTLE_BOT_TOKEN',
  requiredEnv: ['SEMANTLE_CLIENT_ID', 'SEMANTLE_CLIENT_SECRET', 'SEMANTLE_BOT_TOKEN'],
  port: process.env.SEMANTLE_PORT || 3001,
  staticDir: 'web/semantle',
  configLabel: 'semantle-web',
  rateLimits: [
    { paths: '/game', maxRequests: 120, windowMs: 60_000, bucket: 'semantle-all' },
    { paths: ['/game/guess', '/game/hint'], maxRequests: 30, windowMs: 60_000, bucket: 'semantle-play' },
  ],
  completeEmbed: { title: '🔮 Semantle Results', color: 0x9932cc, channelKey: 'semantle' },
};

const server = new BaseGameServer(CONFIG);
let semantleGame: SemantleGame;
let semanticEngine: SemanticEngine;

/** Map fields for one guess: full rank (no 1000 cap) and unit-disc position. Empty if the map is off. */
function mapFields(targetWord: string, word: string): { mapRank?: number; x?: number; y?: number } {
  const p = semanticEngine.getMapPoint(targetWord, word);
  return p ? { mapRank: p.rank, x: p.x, y: p.y } : {};
}

server.listen(// --- init: build the game object, return session hooks ---
async (ctx) => {
  const dailyPuzzleRepo = new DailyPuzzleRepository(ctx.db);
  semanticEngine = new SemanticEngine();
  semantleGame = new SemantleGame(semanticEngine, ctx.sessionManager, dailyPuzzleRepo);
  await semantleGame.initialize();
  log.info('Semantle game initialized');

  return {
    startSession: async (userId, serverId) => {
      const session = await semantleGame.startSession(userId, serverId);
      return session.id;
    },
  };
},
// --- registerRoutes: Semantle-specific gameplay endpoints ---
(app: Express, base: BaseGameServer) => {
  // Get current game state
  app.get('/game/state', async (req, res) => {
    const userId = resolveUserId(req);
    const username = req.authUsername ?? (req.query.username as string | undefined);
    const guildId = req.query.guildId as string | undefined;
    log.debug('[state] request', { userId });

    try {
      const sessionId = await base.getOrCreateSession(userId, username, guildId);
      if (!sessionId) {
        // Non-Discord user — return empty state without persisting
        res.json({ guessCount: 0, isComplete: false, guesses: [], thresholds: null });
        return;
      }

      const gameState = await semantleGame.getGameState(sessionId);
      const session = gameState.session;
      const targetWord = session.gameData.targetWord;
      const guesses = (session.gameData.guesses || []).map((g: any) => ({
        word: g.word,
        similarity: g.similarity,
        rank: g.rank,
        hinted: !!g.hinted,
        ...mapFields(targetWord, g.word),
      }));

      const thresholds = semantleGame.getSimilarityThresholds(targetWord);

      res.json({
        guessCount: session.attempts,
        isComplete: session.isComplete,
        bestRank: session.gameData.bestRank,
        guesses,
        thresholds,
        hasMap: semanticEngine.hasMap(),
        targetWord: session.isComplete ? session.gameData.targetWord : undefined,
      });
    } catch (e) {
      log.error('[state] error', { error: e });
      res.status(500).json({ error: 'failed to get state' });
    }
  });

  // Submit a guess
  app.post('/game/guess', async (req, res) => {
    const userId = resolveUserId(req);
    const guildId = req.query.guildId as string | undefined;
    const { word } = req.body;
    const username = req.authUsername ?? req.body.username;
    log.debug('[guess]', { userId, word });
    const validation = validateGuessText(word);
    if (!validation.ok) { res.status(400).json({ error: validation.error }); return; }
    const cleanWord = validation.value!;

    try {
      const sessionId = await base.getOrCreateSession(userId, username, guildId);
      if (!sessionId) {
        res.status(403).json({ isValid: false, feedback: 'Discord authentication required to play.' });
        return;
      }

      // Fix server_id if we have guild ID (handles cached sessions that missed it on creation)
      if (guildId) {
        const existingSession = await base.context.sessionRepo.getActiveSession(userId, 'semantle', new Date());
        if (existingSession && existingSession.serverId === 'activity') {
          await base.context.sessionRepo.updateServerId(existingSession.id, guildId);
        }
      }

      const result = await semantleGame.processGuess(sessionId, cleanWord);

      const currentState = await semantleGame.getGameState(sessionId);
      const serverGuessCount = currentState.session.gameData.guesses?.length || 0;
      const targetWord = currentState.session.gameData.targetWord;

      res.json({
        isValid: result.isValid,
        feedback: result.feedback,
        isComplete: result.isComplete,
        similarity: result.data?.similarity,
        rank: result.data?.rank,
        ...(result.isValid ? mapFields(targetWord, cleanWord) : {}),
        hinted: result.isValid
          ? !!(currentState.session.gameData.guesses || []).find((g: any) => g.word === cleanWord.toLowerCase().trim())?.hinted
          : undefined,
        bestRank: result.data?.bestRank,
        targetWord: result.isComplete ? result.data?.result?.targetWord : undefined,
        serverGuessCount,
      });
    } catch (e) {
      log.error('[guess] error', { error: e });
      res.status(500).json({ error: 'failed to process guess' });
    }
  });

  // Get a hint
  app.get('/game/hint', async (req, res) => {
    const userId = resolveUserId(req);
    const guildId = req.query.guildId as string | undefined;
    log.debug('[hint]', { userId });

    try {
      const sessionId = await base.getOrCreateSession(userId, undefined, guildId);
      if (!sessionId) { res.json({ hint: null }); return; }
      const hint = await semantleGame.getHint(sessionId);
      if (!hint) { res.json({ hint: null }); return; }
      res.json({ hint: hint.word, rank: hint.rank });
    } catch (e) {
      log.error('[hint] error', { error: e });
      res.status(500).json({ error: 'failed to get hint' });
    }
  });

  // Background dots for the map: binary Int16 (x, y) pairs, little-endian,
  // scaled by 32767, shuffled, with no words and without the answer itself.
  app.get('/game/map', async (req, res) => {
    const userId = resolveUserId(req);
    const guildId = req.query.guildId as string | undefined;

    try {
      const sessionId = await base.getOrCreateSession(userId, undefined, guildId);
      if (!sessionId) { res.status(403).json({ error: 'Discord authentication required' }); return; }
      const { session } = await semantleGame.getGameState(sessionId);
      const buf = semanticEngine.getMapBuffer(session.gameData.targetWord);
      if (!buf) { res.status(404).json({ error: 'map unavailable' }); return; }
      res.set({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.send(buf);
    } catch (e) {
      log.error('[map] error', { error: e });
      res.status(500).json({ error: 'failed to get map' });
    }
  });

  // Local testing only (needs ENABLE_DEV_ROUTES=1 in .env).
  if (BaseGameServer.devRoutesEnabled()) {
    // Session token for a fixed test user, so the page works in a plain
    // browser on localhost (outside Discord there's no signed-in user, and
    // anonymous play has no saved game or map).
    app.get('/game/dev-token', (_req, res) => {
      res.json({ sessionToken: issueSessionToken({ id: '100000000000000001', username: 'localdev' }) });
    });

    app.post('/game/reset', async (req, res) => {
      const userId = resolveUserId(req);
      log.debug('[reset]', { userId });
      base.forgetSession(userId);
      const dbSession = await base.context.sessionRepo.getActiveSession(userId, 'semantle', new Date());
      if (dbSession) await base.context.sessionRepo.deleteSession(dbSession.id);
      res.json({ ok: true, message: 'Reset. Restart the server to fully clear in-memory caches.' });
    });
  }
},);
