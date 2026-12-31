import { MessageFlags } from 'discord.js';
import { UserError } from './util.js';
import { plain, playingAgainComponents, statsView } from './views.js';

const COMMANDS = { j: 'jumble', jumble: 'jumble', px: 'pixel', pixel: 'pixel', link: 'link' };

export function parseCommand(content, prefixes) {
  const prefix = prefixes.find((candidate) => content.startsWith(candidate));
  if (!prefix) return null;
  const [name, ...args] = content.slice(prefix.length).trim().split(/\s+/);
  const command = Object.hasOwn(COMMANDS, name.toLowerCase()) ? COMMANDS[name.toLowerCase()] : null;
  return command && { command, args };
}

/**
 * "!play" is for some bot, while "...Baby One More Time" is a guess. "." is .fmbot's
 * prefix, so its commands aren't guesses either.
 */
const looksLikeCommand = (content, prefixes) =>
  [...prefixes, '.'].some((prefix) => content.startsWith(prefix) && /^\p{L}/u.test(content.slice(prefix.length)));

const reportable = (error) => {
  if (error instanceof UserError) return plain(error.message);
  console.error(error);
  return plain('Something went wrong. Try again in a moment.');
};

export function createHandlers({ db, games, linking, prefixes }) {
  async function onMessage(message) {
    if (message.author.bot || !message.inGuild()) return;
    const name = message.member?.displayName ?? message.author.displayName;
    try {
      const parsed = parseCommand(message.content, prefixes);
      if (!parsed) {
        if (!looksLikeCommand(message.content, prefixes)) await games.guess(message, name);
        return;
      }
      if (parsed.command === 'link') return void (await linking.command(message, parsed.args[0]));
      await games.start({
        type: parsed.command,
        channel: message.channel,
        starter: { id: message.author.id, name },
        reply: (payload) => message.reply({ ...payload, failIfNotExists: false }),
      });
    } catch (error) {
      await message.reply(reportable(error)).catch((e) => console.warn(`Couldn't reply: ${e.message}`));
    }
  }

  async function playAgain(interaction, type) {
    const { message, user, channel } = interaction;
    const name = interaction.member?.displayName ?? user.displayName;
    games.assertCanStart(message.channelId, user.id);

    const before = message.components.map((component) => component.toJSON());
    // start() claims the channel before its first await, so a second click can't slip in between.
    const starting = games.start({
      type,
      channel,
      starter: { id: user.id, name },
      reply: (payload) => message.reply({ ...payload, failIfNotExists: false }),
    });
    const updating = interaction.update({
      flags: MessageFlags.IsComponentsV2,
      components: playingAgainComponents(message.components, name),
    });
    const [started, updated] = await Promise.allSettled([starting, updating]);
    if (started.status === 'rejected') {
      // Nothing started, so make the button usable again.
      if (updated.status === 'fulfilled') {
        await interaction.editReply({ flags: MessageFlags.IsComponentsV2, components: before });
      }
      throw started.reason;
    }
    if (updated.status === 'rejected') console.warn(`Couldn't update "Play again": ${updated.reason.message}`);
  }

  async function onInteraction(interaction) {
    if (!interaction.isButton() || !interaction.inCachedGuild()) return;
    const [action, argument] = interaction.customId.split(':');
    try {
      if (action === 'link') await linking.button(interaction);
      else if (action === 'again') await playAgain(interaction, argument);
      else if (action === 'stats') {
        const stats = db.getStats(interaction.user.id, argument);
        await interaction.reply({ ...statsView(argument, stats), flags: MessageFlags.Ephemeral });
      } else {
        await games.press({
          action,
          gameId: argument,
          channelId: interaction.channelId,
          userId: interaction.user.id,
          update: (payload) => interaction.update(payload),
        });
      }
    } catch (error) {
      const payload = { ...reportable(error), flags: MessageFlags.Ephemeral };
      const answered = interaction.deferred || interaction.replied;
      await (answered ? interaction.followUp(payload) : interaction.reply(payload)).catch((e) =>
        console.warn(`Couldn't answer a button: ${e.message}`),
      );
    }
  }

  return { onMessage, onInteraction };
}
