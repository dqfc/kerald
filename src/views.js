import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  escapeMarkdown,
  MediaGalleryBuilder,
  MessageFlags,
  SeparatorBuilder,
  TextDisplayBuilder,
} from 'discord.js';

const BLUE = 0x5b8def;
const GREEN = 0x67d07a;
const RED = 0xe5534b;

const NO_PINGS = { parse: [], repliedUser: false };

const text = (content) => new TextDisplayBuilder().setContent(content);
const button = (id, label, disabled = false) =>
  new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(ButtonStyle.Secondary).setDisabled(disabled);
const row = (...buttons) => new ActionRowBuilder().addComponents(...buttons);
const code = (value) => `\`${value.replaceAll('`', "'")}\``;

const message = (container, files = []) => ({
  flags: MessageFlags.IsComponentsV2,
  components: [container],
  files,
  // On edits this drops the previous cover, so only the newest one stays attached.
  attachments: [],
  allowedMentions: NO_PINGS,
});

export const plain = (content) => ({ content, allowedMentions: NO_PINGS });

/** In pixel games a hint also sharpens the cover, so the button works until both have run out. */
export const canAddHint = (game) =>
  game.shownHints < game.hints.length || (game.type === 'pixel' && game.pixelStep < game.lastPixelStep);

/** The puzzle itself, both while it's running and after it has ended. `cover` is the image for pixel games: a pixelated PNG, then the full JPEG. */
export function gameView(game, cover) {
  const over = game.outcome !== null;
  const container = new ContainerBuilder().setAccentColor(!over ? BLUE : game.outcome === 'won' ? GREEN : RED);
  const files = [];

  if (game.type === 'pixel') {
    // A fresh name per step, so clients never show a cached cover.
    const name = over ? 'cover-full.jpg' : `cover-${game.pixelStep}.png`;
    files.push(new AttachmentBuilder(cover, { name }));
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems({
        media: { url: `attachment://${name}` },
        description: over ? 'Album cover' : 'Pixelated album cover',
      }),
    );
  }
  // Always there in a jumble; in pixel games only after "Jumbled name" was pressed.
  if (game.letters) {
    container.addTextDisplayComponents(text(`**${code(game.letters)}**`)).addSeparatorComponents(new SeparatorBuilder());
  }

  const extra = game.shownHints - game.freeHints;
  const title = `${game.type === 'pixel' ? 'Pixel Jumble' : 'Jumble'} - Guess the ${game.entry.kind}`;
  const suffix = extra ? ` (${extra} extra ${extra === 1 ? 'hint' : 'hints'})` : '';
  const hints = game.hints.slice(0, game.shownHints).map((hint) => `- ${hint.text}`);
  container.addTextDisplayComponents(text([`**${title}${suffix}**`, ...hints].join('\n')));

  if (!over) {
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(text(`**Add answer**\nType your answer within ${game.seconds} seconds to make a guess`))
      .addActionRowComponents(
        row(
          button(`hint:${game.id}`, 'Add hint', !canAddHint(game)),
          button(`reshuffle:${game.id}`, game.letters ? 'Reshuffle' : 'Jumbled name', !game.canJumble),
          button(`giveup:${game.id}`, 'Give up'),
        ),
      );
  }
  return message(container, files);
}

export function resultView(game) {
  const { entry } = game;
  const answer = `${code(entry.name)}${entry.kind === 'album' ? ` by ${escapeMarkdown(entry.artist)}` : ''}`;
  const lines = {
    won: () => `**${escapeMarkdown(game.winner.name)}** got it! It was ${answer}\n-# Answered in ${(game.answerMs / 1000).toFixed(1)}s`,
    gave_up: () => `**${escapeMarkdown(game.starter.name)}** gave up! It was ${answer}`,
    timed_out: () => `Time's up, nobody guessed it! It was ${answer}`,
  };
  return message(
    new ContainerBuilder()
      .setAccentColor(game.outcome === 'won' ? GREEN : RED)
      .addTextDisplayComponents(text(lines[game.outcome]()))
      .addActionRowComponents(row(button(`again:${game.type}`, 'Play again'), button(`stats:${game.type}`, 'Stats'))),
  );
}

/** A result message's components with its "Play again" button used up. */
export function playingAgainComponents(components, name) {
  const visit = (component) => {
    if (component.custom_id?.startsWith('again:')) {
      return { ...component, label: `${name.slice(0, 50)} is playing again!`, disabled: true };
    }
    return component.components ? { ...component, components: component.components.map(visit) } : component;
  };
  return components.map((component) => visit(component.toJSON()));
}

export function statsView(type, stats) {
  const seconds = (ms) => (ms === null ? '-' : `${(ms / 1000).toFixed(1)}s`);
  const rate = stats.started ? ` (${Math.round((stats.solved / stats.started) * 100)}%)` : '';
  return plain(
    [
      `**Your ${type === 'pixel' ? 'Pixel Jumble' : 'Jumble'} stats**`,
      `- Games started: **${stats.started}**`,
      `- Solved yourself: **${stats.solved}**${rate}`,
      `- Correct answers in any game: **${stats.wins}**`,
      `- Average answer time: **${seconds(stats.averageMs)}**`,
      `- Fastest answer: **${seconds(stats.fastestMs)}**`,
      `- Extra hints per game: **${(stats.hints ?? 0).toFixed(1)}**`,
    ].join('\n'),
  );
}
