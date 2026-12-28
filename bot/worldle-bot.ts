#!/usr/bin/env node
import { config } from 'dotenv';
import * as fs from 'fs';
import { AttachmentBuilder, AutocompleteInteraction, PermissionsBitField } from 'discord.js';
import { BaseBotApplication } from './shared/BaseBotApplication';
import { resolveSendableChannel } from './shared/resolveSendableChannel';
import { Logger } from '../core/utils/Logger';
import { puzzleNumber } from '../core/utils/puzzleNumber';
import {
  WorldleCountries,
  WorldleGame,
  WorldleState,
  WorldleGuess,
  MAX_GUESSES,
  guessesRemaining,
  guessArrow,
  resultMessage,
  proximitySquares,
  flagEmoji,
} from '../games/worldle';
import { EmbedBuilder } from '../core/discord/EmbedBuilder';
import { DatabaseConnectionFactory } from '../core/storage/DatabaseConnection';
import { UserRepository } from '../core/storage/UserRepository';
import { GameStateRepository } from '../core/storage/GameStateRepository';
import { ConfigRepository } from '../core/storage/ConfigRepository';
import { StreakRepository } from '../core/storage/StreakRepository';
import { updateStreaks, clientGuildResolver } from './shared/updateStreaks';
import { makeStreakHandler } from './shared/streakCommand';
import { MigrationManager } from '../core/storage/migrations/migrate';
// @ts-expect-error node-cron has no type declarations
import cron from 'node-cron';

config();

/**
 * Every silhouette is uploaded under this neutral name. The files on disk are
 * named by ISO code, so sending the real filename would give away the answer.
 */
const SILHOUETTE_NAME = 'silhouette.png';

export class WorldleBot extends BaseBotApplication {
  private game!: WorldleGame;
  private countries!: WorldleCountries;
  private userRepo!: UserRepository;
  private sessionRepo!: GameStateRepository;
  private configRepo!: ConfigRepository;
  private streakRepo!: StreakRepository;

  constructor() {
    super({
      botName: 'Worldle', gameType: 'worldle',
      token: process.env.WORLDLE_BOT_TOKEN!,
      clientId: process.env.WORLDLE_CLIENT_ID!,
    });
  }

  public async start(): Promise<void> {
    const db = await DatabaseConnectionFactory.create({
      type: (process.env.NODE_ENV === 'production' ? 'postgresql' : 'sqlite') as 'sqlite' | 'postgresql',
      database: process.env.DATABASE_URL || 'worldle-bot.db',
    });
    await new MigrationManager(db).migrate();
    this.userRepo = new UserRepository(db);
    this.sessionRepo = new GameStateRepository(db);
    this.configRepo = new ConfigRepository(db);
    this.streakRepo = new StreakRepository(db);

    this.loadCountries();
    await super.start();
    this.scheduleDailyMessage();
  }

  private loadCountries(): void {
    this.countries = new WorldleCountries();
    this.countries.loadFromDisk();
    this.game = new WorldleGame(this.countries);
    this.logger.info(`Loaded ${this.countries.size} countries, ${this.countries.answerPool.length} in the answer pool`);
  }

  private scheduleDailyMessage(): void {
    // Stagger after the other four bots (00:01–00:04) at 00:05 UTC so recaps
    // land in order in shared servers.
    cron.schedule('5 0 * * *', () => {
      this.postDailyPuzzleMessage();
    }, { timezone: 'UTC' });
    this.logger.info('Daily puzzle message scheduled for 00:05 UTC');
  }

  /** Today's silhouette as a Discord attachment, or null if the file is missing. */
  private silhouetteAttachment(state: WorldleState): AttachmentBuilder | null {
    const file = this.countries.shapePath(state.targetIso, 'png');
    if (!fs.existsSync(file)) {
      this.logger.error(`Missing silhouette for puzzle ${state.puzzleDate}`);
      return null;
    }
    return new AttachmentBuilder(fs.readFileSync(file), { name: SILHOUETTE_NAME });
  }

  /** Display name with flag, e.g. "🇫🇷 France". */
  private label(iso: string): string {
    const c = this.countries.get(iso);
    return `${flagEmoji(iso)} ${c ? c.name : iso.toUpperCase()}`;
  }

  private async postDailyPuzzleMessage(): Promise<void> {
    try {
      const today = new Date();
      const yesterday = new Date(today);
      yesterday.setUTCDate(yesterday.getUTCDate() - 1);

      const completedSessions = await this.sessionRepo.getCompletedSessionsForDate('worldle', yesterday);
      const byServer = new Map<string, Array<typeof completedSessions[0]>>();
      for (const session of completedSessions) {
        const list = byServer.get(session.serverId) || [];
        list.push(session);
        byServer.set(session.serverId, list);
      }

      // Update persisted streaks BEFORE the purge, membership-gated via REST.
      await updateStreaks('worldle', this.sessionRepo, this.streakRepo, clientGuildResolver(this.client, this.logger), this.logger);

      // Clean up old DB sessions.
      await this.sessionRepo.deleteOldSessions(7);

      const yesterdayAnswer = this.label(this.game.targetForDate(yesterday));
      const todayState = this.game.newState(today);

      for (const guild of this.client.guilds.cache.values()) {
        try {
          const serverConfig = await this.configRepo.getServerConfig(guild.id);
          const configuredChannelId = serverConfig ? this.configRepo.getChannelForGame(serverConfig, 'worldle') : null;
          const channel = resolveSendableChannel(guild, configuredChannelId, this.logger);
          if (!channel) continue;

          // --- Yesterday's recap ---
          const serverSessions = byServer.get(guild.id) || [];
          if (serverSessions.length > 0) {
            const puzzleNo = puzzleNumber(yesterday);
            const recapEmbed = EmbedBuilder.createGameEmbed('worldle', `🌍 Yesterday's Recap · Worldle #${puzzleNo}`);
            const lines = serverSessions.map(s => {
              const won = s.result?.isWin;
              const guessCount = s.result?.guessCount ?? s.gameData?.guesses?.length ?? '?';
              return `**${s.username}** — ${won ? `✅ ${guessCount}/${MAX_GUESSES}` : `❌ X/${MAX_GUESSES}`}`;
            });
            recapEmbed.setDescription(`The country was **${yesterdayAnswer}**.\n\n${lines.join('\n')}`);
            const serverStreak = await this.streakRepo.getServerStreak(guild.id, 'worldle');
            const streakCount = serverStreak?.currentCount ?? 0;
            if (streakCount > 0) {
              recapEmbed.setFooter({ text: `🔥 Server streak: ${streakCount} day${streakCount === 1 ? '' : 's'}` });
            }
            await (channel as any).send({ embeds: [recapEmbed] });
          }

          // --- Today's new puzzle ---
          const newEmbed = EmbedBuilder.createGameEmbed('worldle', '🌍 New Worldle Puzzle!');
          newEmbed.setDescription(
            'Which country is this? You have 6 guesses.\n\n' +
            'Use `/guess` or launch the Activity to play!'
          );
          const attachment = this.silhouetteAttachment(todayState);
          if (attachment) newEmbed.setImage(`attachment://${SILHOUETTE_NAME}`);
          await (channel as any).send({ embeds: [newEmbed], files: attachment ? [attachment] : [] });
        } catch (guildError) {
          this.logger.error(`Failed to post to guild ${guild.id}:`, guildError);
        }
      }

      this.logger.info('Daily puzzle message posted with recap');
    } catch (e) {
      this.logger.error('Failed to post daily message:', e);
    }
  }

  protected registerCommands(): void {
    this.commandRegistry.register({ name: 'play', description: "Start today's Worldle puzzle!", handler: this.handlePlay.bind(this) });
    this.commandRegistry.register({
      name: 'guess',
      description: 'Guess the country',
      options: [{ name: 'country', description: 'Country name', type: 'STRING', required: true, autocomplete: true }],
      handler: this.handleGuess.bind(this),
      autocomplete: this.handleAutocomplete.bind(this),
    });
    this.commandRegistry.register({ name: 'results', description: 'Share your Worldle results', handler: this.handleResults.bind(this) });
    this.commandRegistry.register({ name: 'help', description: 'Learn how to play Worldle', handler: this.handleHelp.bind(this) });
    this.commandRegistry.register({ name: 'streak', description: 'See your Worldle streak and the server record', handler: makeStreakHandler('worldle', this.streakRepo, this.logger) });
    this.commandRegistry.register({ name: 'setchannel', description: 'Set this channel for daily puzzle messages (admin only)', handler: this.handleSetChannel.bind(this) });
  }

  /**
   * Load or create today's session for a user. Always reads the database: the
   * Activity writes to the same session, so an in-memory copy would go stale and
   * the next save would overwrite the Activity's guesses.
   */
  private async getSession(userId: string, serverId: string): Promise<WorldleState> {
    const dbSession = await this.sessionRepo.getActiveSession(userId, 'worldle', new Date());
    if (dbSession && dbSession.gameData && (dbSession.gameData as any).targetIso) {
      return dbSession.gameData as unknown as WorldleState;
    }

    const state = this.game.newState(new Date());
    await this.sessionRepo.createSession({
      userId, serverId, gameType: 'worldle',
      puzzleDate: new Date(), maxAttempts: MAX_GUESSES,
      gameData: state as any,
    });
    return state;
  }

  private async saveState(userId: string, state: WorldleState): Promise<void> {
    const dbSession = await this.sessionRepo.getActiveSession(userId, 'worldle', new Date());
    if (dbSession) {
      await this.sessionRepo.updateGameData(dbSession.id, state as any);
      if (state.isComplete) {
        await this.sessionRepo.completeSession(dbSession.id, {
          isWin: state.isWin, guessCount: state.guesses.length, score: state.score,
        });
      }
    }
  }

  private guessLine(g: WorldleGuess): string {
    if (g.direction === 'correct') return `${flagEmoji(g.iso)} **${g.name}** — 🎉 correct!`;
    return `${flagEmoji(g.iso)} **${g.name}** — ${g.distanceKm.toLocaleString('en-US')} km ${guessArrow(g)} · ${proximitySquares(g.proximity)} ${g.proximity}%`;
  }

  private buildBoard(state: WorldleState): string {
    if (state.guesses.length === 0) return 'No guesses yet. Use `/guess` and start typing a country name.';
    return state.guesses.map(g => this.guessLine(g)).join('\n');
  }

  private async handleAutocomplete(interaction: AutocompleteInteraction): Promise<void> {
    const typed = String(interaction.options.getFocused() ?? '');
    const suggestions = this.countries.suggest(typed, 25);
    await interaction.respond(suggestions.map(s => ({ name: s.name, value: s.name })));
  }

  private async handlePlay(interaction: any): Promise<void> {
    try {
      await interaction.deferReply({ ephemeral: true });
      await this.userRepo.upsertUser(interaction.user.id, interaction.user.username);
      const state = await this.getSession(interaction.user.id, interaction.guildId ?? 'dm');
      const embed = EmbedBuilder.createGameEmbed('worldle', '🌍 Worldle — Guess the Country');
      if (state.isComplete) {
        embed.setDescription(state.isWin
          ? `You already found **${this.label(state.targetIso)}** in ${state.guesses.length}/${MAX_GUESSES}!\n\n${this.buildBoard(state)}`
          : `Today's puzzle is over. The country was **${this.label(state.targetIso)}**.\n\n${this.buildBoard(state)}`);
      } else {
        embed.setDescription(
          'Which country is this? Each wrong guess shows the distance, a direction arrow and how close you are.\n\n' +
          this.buildBoard(state)
        );
        embed.setFooter({ text: `Guesses remaining: ${guessesRemaining(state)} / ${MAX_GUESSES} · use /guess <country>` });
      }
      const attachment = this.silhouetteAttachment(state);
      if (attachment) embed.setImage(`attachment://${SILHOUETTE_NAME}`);
      await interaction.editReply({ embeds: [embed], files: attachment ? [attachment] : [] });
    } catch (error) {
      this.logger.error('Error in /play:', error);
      await interaction.editReply({ embeds: [EmbedBuilder.createError('Error', 'Something went wrong.')] });
    }
  }

  private async handleGuess(interaction: any): Promise<void> {
    try {
      await interaction.deferReply({ ephemeral: true });
      await this.userRepo.upsertUser(interaction.user.id, interaction.user.username);
      const state = await this.getSession(interaction.user.id, interaction.guildId ?? 'dm');
      const input = interaction.options.getString('country')?.trim();
      if (!input) { await interaction.editReply({ content: 'Please provide a country name.' }); return; }
      if (input.length > 100) { await interaction.editReply({ content: 'That name is too long.' }); return; }

      const outcome = this.game.guess(state, input);
      if (!outcome.ok) { await interaction.editReply({ content: outcome.error }); return; }
      await this.saveState(interaction.user.id, state);

      const embed = EmbedBuilder.createGameEmbed('worldle', '🌍 Worldle');
      embed.setDescription(this.buildBoard(state));
      let attachment: AttachmentBuilder | null = null;
      if (state.isComplete) {
        embed.addFields({
          name: state.isWin ? '🎉 Found it!' : '❌ Out of guesses',
          value: state.isWin
            ? `**${this.label(state.targetIso)}** in ${state.guesses.length}/${MAX_GUESSES}`
            : `The country was **${this.label(state.targetIso)}**.`,
          inline: false,
        });
      } else {
        // Keep the silhouette visible while the player is still guessing.
        attachment = this.silhouetteAttachment(state);
        if (attachment) embed.setImage(`attachment://${SILHOUETTE_NAME}`);
        embed.setFooter({ text: `Guesses remaining: ${guessesRemaining(state)} / ${MAX_GUESSES}` });
      }
      await interaction.editReply({ embeds: [embed], files: attachment ? [attachment] : [] });

      // Auto-post spoiler-free public results on win.
      if (state.isWin) {
        const rEmbed = EmbedBuilder.createGameEmbed('worldle', '🌍 Worldle Results');
        rEmbed.setDescription(resultMessage(interaction.user.username, state));
        await interaction.followUp({ embeds: [rEmbed], ephemeral: false });
      }
    } catch (error) {
      this.logger.error('Error in /guess:', error);
      await interaction.editReply({ embeds: [EmbedBuilder.createError('Error', 'Something went wrong.')] });
    }
  }

  private async handleResults(interaction: any): Promise<void> {
    try {
      await interaction.deferReply({ ephemeral: false });
      let state: WorldleState | undefined;
      const dbSession = await this.sessionRepo.getActiveSession(interaction.user.id, 'worldle', new Date());
      if (dbSession && dbSession.gameData && (dbSession.gameData as any).targetIso) {
        state = dbSession.gameData as unknown as WorldleState;
      }
      if (!state) { await interaction.editReply({ content: "You haven't played today. Use `/play` to start!" }); return; }
      if (!state.isComplete) { await interaction.editReply({ content: 'Finish the puzzle first!' }); return; }

      const embed = EmbedBuilder.createGameEmbed('worldle', '🌍 Worldle Results');
      embed.setDescription(resultMessage(interaction.user.username, state));
      await interaction.editReply({ embeds: [embed] });
    } catch (error) {
      this.logger.error('Error in /results:', error);
      await interaction.editReply({ embeds: [EmbedBuilder.createError('Error', 'Could not get results.')] });
    }
  }

  private async handleHelp(interaction: any): Promise<void> {
    const embed = EmbedBuilder.createHelp('worldle',
      'Guess the mystery country from its silhouette in 6 tries. After each wrong guess you get the distance between the two countries\' centres, an arrow pointing toward the answer, and a proximity score (100% = correct, 0% = the other side of the world).',
      ['`/play` — See today\'s silhouette', '`/guess France` — Guess a country (start typing for suggestions)', '`/results` — Share your results', '`/streak` — See your streak', '`/setchannel` — Set the daily channel (admin)']
    );
    embed.addFields({ name: 'Share squares', value: 'Each 🟩 is 20% proximity and 🟨 is 10%, so 72% shows as 🟩🟩🟩🟨⬛.', inline: false });
    await interaction.reply({ embeds: [embed], ephemeral: true });
  }

  /** Permissions the daily post needs (the silhouette is an uploaded file). */
  private static readonly DAILY_POST_PERMISSIONS: Array<[bigint, string]> = [
    [PermissionsBitField.Flags.ViewChannel, 'View Channel'],
    [PermissionsBitField.Flags.SendMessages, 'Send Messages'],
    [PermissionsBitField.Flags.EmbedLinks, 'Embed Links'],
    [PermissionsBitField.Flags.AttachFiles, 'Attach Files'],
  ];

  /** Names of the daily-post permissions the bot lacks in the interaction's channel. */
  private missingChannelPermissions(interaction: any): string[] {
    const all = WorldleBot.DAILY_POST_PERMISSIONS.map(([, name]) => name);
    const guild = interaction.guild;
    const me = guild?.members?.me;
    const channel = guild?.channels?.cache.get(interaction.channelId);
    if (!me || !channel || typeof channel.permissionsFor !== 'function') return all;
    const perms = channel.permissionsFor(me);
    if (!perms) return all;
    return WorldleBot.DAILY_POST_PERMISSIONS.filter(([flag]) => !perms.has(flag)).map(([, name]) => name);
  }

  private async handleSetChannel(interaction: any): Promise<void> {
    try {
      if (!interaction.memberPermissions?.has('ManageGuild')) {
        await interaction.reply({ content: 'You need the "Manage Server" permission to use this command.', ephemeral: true });
        return;
      }
      const guildId = interaction.guildId;
      if (!guildId) {
        await interaction.reply({ content: 'This command can only be used in a server.', ephemeral: true });
        return;
      }
      await this.configRepo.setChannelId(guildId, interaction.channelId, 'worldle');

      // Slash commands work in channels the bot itself can't see or post in, so
      // a successful /setchannel doesn't prove the daily post will land here.
      // If it can't, the daily post silently falls back to the system (welcome)
      // channel. Tell the admin up front which permissions are missing.
      const missing = this.missingChannelPermissions(interaction);
      if (missing.length > 0) {
        await interaction.reply({
          content:
            `⚠️ Saved <#${interaction.channelId}> as the daily channel, but I can't post here yet. ` +
            `I'm missing: **${missing.join(', ')}**.\n` +
            `Grant these to the Worldle bot (or its role) in this channel's permissions. ` +
            `Until then, daily puzzles go to the server's system channel instead.`,
          ephemeral: true,
        });
        return;
      }
      await interaction.reply({ content: `✅ Daily puzzle messages will now be posted in <#${interaction.channelId}>`, ephemeral: true });
    } catch (error) {
      this.logger.error('Error in /setchannel:', error);
      await interaction.reply({ content: 'Something went wrong.', ephemeral: true });
    }
  }
}

if (require.main === module) {
  const logger = new Logger('WorldleBot');
  if (!process.env.WORLDLE_BOT_TOKEN) { logger.error('WORLDLE_BOT_TOKEN required'); process.exit(1); }
  const bot = new WorldleBot();
  bot.start().catch((e: any) => { logger.error('Failed to start:', e); process.exit(1); });
}
