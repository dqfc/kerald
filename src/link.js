import { ActionRowBuilder, ButtonBuilder, ButtonStyle, escapeMarkdown, MessageFlags } from 'discord.js';
import { LastfmError } from './lastfm.js';
import { sleep, UserError } from './util.js';
import { plain } from './views.js';

const NOT_YET_AUTHORIZED = 14;

export function createLinking({ db, lastfm, prefix = '!', pollMs = 3000, timeoutMs = 3 * 60 * 1000 }) {
  const linkedText = (username) =>
    `Linked to **${escapeMarkdown(username)}** on Last.fm. Try \`${prefix}j\` for a jumble or \`${prefix}px\` for a pixel jumble.`;
  const attempts = new Map(); // Discord id -> newest attempt; older ones stop polling

  /** `!link` offers the Last.fm login, `!link <username>` skips it. */
  async function command(message, username) {
    if (username) {
      const user = await lastfm.getUser(username).catch((error) => {
        if (error instanceof LastfmError && error.code === 6) {
          throw new UserError(`I couldn't find a Last.fm user called **${escapeMarkdown(username)}**.`);
        }
        throw error;
      });
      attempts.delete(message.author.id);
      db.linkUser(message.author.id, user.name);
      await message.reply(plain(linkedText(user.name)));
      return;
    }

    const current = db.getLastfmUsername(message.author.id);
    const intro = current
      ? `You're linked to **${escapeMarkdown(current)}** on Last.fm. Use the button to link a different account.`
      : 'Link your Last.fm account to play with your own listening history.';
    const start = new ButtonBuilder().setCustomId('link').setLabel('Link Last.fm').setStyle(ButtonStyle.Primary);
    await message.reply({ ...plain(intro), components: [new ActionRowBuilder().addComponents(start)] });
  }

  /**
   * The login link is personal: whoever opens it links *their* Last.fm account to
   * the person who clicked. So it's only ever shown to that person.
   */
  async function button(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const attempt = Symbol('link attempt');
    const userId = interaction.user.id;
    attempts.set(userId, attempt);

    const token = await lastfm.getToken();
    const open = new ButtonBuilder().setLabel('Open Last.fm').setStyle(ButtonStyle.Link).setURL(lastfm.authUrl(token));
    await interaction.editReply({
      content: "Allow access on Last.fm, then come back here. I'll notice when you're done.",
      components: [new ActionRowBuilder().addComponents(open)],
    });

    const session = await waitForLogin(token, () => attempts.get(userId) === attempt);
    if (attempts.get(userId) !== attempt) {
      await interaction.editReply({ content: 'This link was replaced by a newer one.', components: [] });
      return;
    }
    attempts.delete(userId);
    if (session) db.linkUser(userId, session.name);
    await interaction.editReply({
      content: session ? linkedText(session.name) : 'That took too long, so the link expired. Press the button to try again.',
      components: [],
    });
  }

  async function waitForLogin(token, isCurrent) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && isCurrent()) {
      await sleep(pollMs);
      try {
        return await lastfm.getSession(token);
      } catch (error) {
        const keepWaiting = !(error instanceof LastfmError) || [NOT_YET_AUTHORIZED, 8, 11, 16].includes(error.code);
        if (!keepWaiting) throw error;
      }
    }
    return null;
  }

  return { command, button };
}
