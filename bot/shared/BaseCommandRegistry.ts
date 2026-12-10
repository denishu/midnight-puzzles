import { AutocompleteInteraction, ChatInputCommandInteraction, SlashCommandBuilder } from 'discord.js';
import { Logger } from '../../core/utils/Logger';

export interface CommandOption {
  name: string;
  description: string;
  type: 'STRING' | 'INTEGER' | 'BOOLEAN' | 'USER' | 'CHANNEL' | 'ROLE';
  required?: boolean;
  choices?: { name: string; value: string | number }[];
  /**
   * STRING only: Discord asks the bot for suggestions as the user types. The
   * command must define `autocomplete`. Cannot be combined with `choices`.
   */
  autocomplete?: boolean;
}

export interface CommandDefinition {
  name: string;
  description: string;
  options?: CommandOption[];
  handler: (interaction: ChatInputCommandInteraction) => Promise<void>;
  /** Responds with suggestions for options marked `autocomplete: true`. */
  autocomplete?: (interaction: AutocompleteInteraction) => Promise<void>;
}

export class BaseCommandRegistry {
  private commands: Map<string, CommandDefinition> = new Map();
  private logger: Logger;

  constructor(logger: Logger) {
    this.logger = logger;
  }

  public register(command: CommandDefinition): void {
    this.commands.set(command.name, command);
    this.logger.debug(`Registered command: ${command.name}`);
  }

  public async handleCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    const command = this.commands.get(interaction.commandName);
    
    if (!command) {
      this.logger.warn(`Unknown command: ${interaction.commandName}`);
      await interaction.reply({
        content: 'Unknown command!',
        ephemeral: true
      });
      return;
    }

    try {
      await command.handler(interaction);
    } catch (error) {
      this.logger.error(`Error handling command ${interaction.commandName}:`, error);
      
      const errorMessage = 'There was an error executing this command!';
      
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp({
          content: errorMessage,
          ephemeral: true
        });
      } else {
        await interaction.reply({
          content: errorMessage,
          ephemeral: true
        });
      }
    }
  }

  /**
   * Answer an autocomplete request. Failures respond with no suggestions rather
   * than throwing: Discord only waits 3 seconds and shows nothing either way.
   */
  public async handleAutocomplete(interaction: AutocompleteInteraction): Promise<void> {
    const command = this.commands.get(interaction.commandName);
    try {
      if (!command?.autocomplete) {
        await interaction.respond([]);
        return;
      }
      await command.autocomplete(interaction);
    } catch (error) {
      this.logger.error(`Error handling autocomplete for ${interaction.commandName}:`, error);
      if (!interaction.responded) await interaction.respond([]).catch(() => undefined);
    }
  }

  public getCommandsForDeployment(): any[] {
    return Array.from(this.commands.values()).map(command => {
      const builder = new SlashCommandBuilder()
        .setName(command.name)
        .setDescription(command.description);

      if (command.options) {
        for (const option of command.options) {
          switch (option.type) {
            case 'STRING':
              builder.addStringOption(opt => {
                opt.setName(option.name)
                   .setDescription(option.description)
                   .setRequired(option.required ?? false);
                
                if (option.autocomplete) {
                  opt.setAutocomplete(true);
                } else if (option.choices) {
                  opt.addChoices(...option.choices.map(choice => ({
                    name: choice.name,
                    value: choice.value as string
                  })));
                }
                
                return opt;
              });
              break;
            case 'INTEGER':
              builder.addIntegerOption(opt =>
                opt.setName(option.name)
                   .setDescription(option.description)
                   .setRequired(option.required ?? false)
              );
              break;
            case 'BOOLEAN':
              builder.addBooleanOption(opt =>
                opt.setName(option.name)
                   .setDescription(option.description)
                   .setRequired(option.required ?? false)
              );
              break;
            // Add other option types as needed
          }
        }
      }

      return builder.toJSON();
    });
  }

  public getCommands(): Map<string, CommandDefinition> {
    return new Map(this.commands);
  }
}