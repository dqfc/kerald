import { randomUUID } from 'node:crypto';
import { fetchCover, pixelate, PIXEL_STEPS } from './cover.js';
import { LastfmError } from './lastfm.js';
import { checkGuess, scramble } from './text.js';
import { pickRandom, UserError } from './util.js';
import { canAddHint, gameView, resultView } from './views.js';

const SECONDS = { jumble: 25, pixel: 40 };
const FREE_HINTS = 3;
// Nobody recognises the cover of an album they played once, and most libraries are full of those.
const DRAW_OPTIONS = { jumble: {}, pixel: { rareWeight: 0.02 } };

/** Runs the guessing games: at most one per channel, held in memory until it ends. */
export function createGames({ db, library, collectHints, loadCover = fetchCover, seconds = SECONDS, prefix = '!' }) {
  const byChannel = new Map();

  async function pickEntry(username, kind, starterId, type, accept) {
    const pool = await library.getPool(username, kind);
    const played = db.recentAnswerKeys(starterId, type);
    return (
      library.draw(pool, (entry) => accept(entry) && !played.has(entry.key), DRAW_OPTIONS[type]) ??
      // Small libraries run out of fresh entries; repeats beat not playing.
      library.draw(pool, accept, DRAW_OPTIONS[type])
    );
  }

  /** Chooses the answer and whatever the puzzle needs to show it. */
  async function preparePuzzle(type, username, starterId) {
    const rejected = new Set();
    const accept = (entry) => !rejected.has(entry.key) && (type === 'jumble' || entry.image !== null);

    if (type === 'jumble') {
      const kinds = pickRandom([['artist', 'album'], ['album', 'artist']]);
      for (const kind of kinds) {
        for (let tries = 0; tries < 20; tries++) {
          const entry = await pickEntry(username, kind, starterId, type, accept);
          if (!entry) break;
          const letters = scramble(entry.name);
          if (letters) return { entry, letters, canJumble: true };
          rejected.add(entry.key);
        }
      }
    } else {
      for (let tries = 0; tries < 5; tries++) {
        const entry = await pickEntry(username, 'album', starterId, type, accept);
        if (!entry) break;
        try {
          return {
            entry,
            cover: await loadCover(entry.image),
            pixelStep: 0,
            lastPixelStep: PIXEL_STEPS.length - 1,
            letters: null,
            canJumble: scramble(entry.name) !== null,
          };
        } catch (error) {
          console.warn(`Cover failed for "${entry.name}": ${error.message}`);
          rejected.add(entry.key);
        }
      }
    }
    throw new UserError(`I couldn't find anything to play with in **${username}**'s Last.fm history. Scrobble some more music first!`);
  }

  async function view(game) {
    if (game.type !== 'pixel') return gameView(game);
    return gameView(game, game.outcome ? game.cover : await pixelate(game.cover, PIXEL_STEPS[game.pixelStep]));
  }

  /**
   * Redraws the puzzle. Edits run one after another and each draws the state at
   * that moment, so a slow hint edit can't overwrite the finished puzzle.
   */
  function redraw(game, edit = (payload) => game.message.edit(payload)) {
    game.edits = game.edits
      .then(async () => edit(await view(game)))
      .catch((error) => console.warn(`Couldn't update game ${game.id}: ${error.message}`));
    return game.edits;
  }

  function addHints(game, hints) {
    const shownBefore = game.shownHints;
    const couldAdd = canAddHint(game);
    const hidden = [...game.hints.slice(game.shownHints), ...hints].sort((a, b) => a.order - b.order);
    game.hints = [...game.hints.slice(0, game.shownHints), ...hidden];
    if (game.shownHints < game.freeHints) game.shownHints = Math.min(game.freeHints, game.hints.length);
    // Most late hints only join the hidden ones. Skipping those edits keeps button clicks from queueing behind them.
    const looksDifferent = game.shownHints !== shownBefore || couldAdd !== canAddHint(game);
    if (game.message && !game.outcome && looksDifferent) redraw(game);
  }

  async function end(game, outcome, { winner = null, answerMs = null } = {}) {
    if (game.outcome) return;
    Object.assign(game, { outcome, winner, answerMs });
    clearTimeout(game.timer);
    game.abort.abort();
    byChannel.delete(game.channel.id);
    try {
      db.recordGame({
        id: game.id,
        type: game.type,
        starterId: game.starter.id,
        answerKey: game.entry.key,
        outcome,
        winnerId: winner?.id,
        answerMs,
        extraHints: Math.max(0, game.shownHints - game.freeHints),
      });
    } catch (error) {
      console.error(`Couldn't save game ${game.id}:`, error);
    }
    const sent = game.channel.send(resultView(game)).catch((error) => console.warn(`Couldn't send result: ${error.message}`));
    await Promise.all([redraw(game), sent]);
  }

  /** Returns the starter's Last.fm username, or throws a UserError if they can't start a round here. */
  function assertCanStart(channelId, starterId) {
    const username = db.getLastfmUsername(starterId);
    if (!username) throw new UserError(`Link your Last.fm account first with \`${prefix}link\`.`);
    if (byChannel.has(channelId)) throw new UserError("There's already a game running in this channel.");
    return username;
  }

  /**
   * Starts a round. `starter` is { id, name } and `reply` posts a message and
   * resolves with it. Throws UserError when the round can't start.
   */
  async function start({ type, channel, starter, reply }) {
    const username = assertCanStart(channel.id, starter.id);
    const game = {
      id: randomUUID(),
      type,
      channel,
      starter,
      seconds: seconds[type],
      freeHints: FREE_HINTS,
      hints: [],
      shownHints: 0,
      outcome: null,
      message: null,
      edits: Promise.resolve(),
      abort: new AbortController(),
    };
    // Claim the channel before the slow part, so two commands can't both start.
    byChannel.set(channel.id, game);
    try {
      channel.sendTyping().catch(() => {});
      Object.assign(game, await preparePuzzle(type, username, starter.id));
      const hints = await collectHints(game.entry, {
        signal: game.abort.signal,
        onLate: (late) => addHints(game, late),
      });
      addHints(game, hints);
      const sentHints = game.hints.length;
      game.message = await reply(await view(game));
      if (game.hints.length !== sentHints) redraw(game);
      game.timer = setTimeout(() => end(game, 'timed_out'), game.seconds * 1000);
    } catch (error) {
      byChannel.delete(channel.id);
      game.abort.abort();
      if (error instanceof LastfmError) throw new UserError(explainLastfmError(error, username, prefix));
      throw error;
    }
  }

  /** Treats a channel message as a guess if a game is running there. */
  async function guess(message, name) {
    const game = byChannel.get(message.channelId);
    if (!game?.message || message.createdTimestamp < game.message.createdTimestamp) return;
    if (!message.content || message.content.length > 150) return;

    const verdict = checkGuess(message.content, game.entry.name);
    const react = message
      .react({ correct: '✅', close: '🤏', wrong: '❌' }[verdict])
      .catch((error) => console.warn(`Couldn't react to a guess: ${error.message}`));
    if (verdict === 'correct') {
      const answerMs = message.createdTimestamp - game.message.createdTimestamp;
      await end(game, 'won', { winner: { id: message.author.id, name }, answerMs });
    }
    await react;
  }

  /** Handles a puzzle's own buttons. `update` edits the puzzle in response to the click. */
  async function press({ action, gameId, channelId, userId, update }) {
    const game = byChannel.get(channelId);
    if (game?.id !== gameId || !game.message) throw new UserError('This game is already over.');

    if (action === 'giveup') {
      if (userId !== game.starter.id) throw new UserError('Only the person who started this game can give up.');
      // Queue the click's own edit first; by the time it draws, the game has ended.
      const updated = redraw(game, update);
      await Promise.all([updated, end(game, 'gave_up')]);
      return;
    }
    if (action === 'hint') {
      game.shownHints = Math.min(game.shownHints + 1, game.hints.length);
      if (game.type === 'pixel') game.pixelStep = Math.min(game.pixelStep + 1, game.lastPixelStep);
    }
    if (action === 'reshuffle' && game.canJumble) game.letters = scramble(game.entry.name, game.letters);
    await redraw(game, update);
  }

  return { assertCanStart, start, guess, press };
}

function explainLastfmError(error, username, prefix) {
  if (error.code === 6) return `Last.fm doesn't know the user **${username}** anymore. Use \`${prefix}link\` to link again.`;
  if (error.code === 17) return 'Your Last.fm listening history is private. Turn off "Hide recent listening information" in your Last.fm privacy settings to play.';
  console.error('Last.fm error:', error.code, error.message);
  return 'Last.fm is having trouble right now. Try again in a minute.';
}
