import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import sharp from 'sharp';
import { createHandlers, parseCommand } from '../src/bot.js';
import { openDatabase } from '../src/db.js';
import { createGames } from '../src/games.js';
import { createLinking } from '../src/link.js';
import { LastfmError } from '../src/lastfm.js';
import { createLibrary } from '../src/library.js';
import { sleep } from '../src/util.js';

// Drives the real handlers with a fake Discord channel and a fake Last.fm.
const cover = await sharp({ create: { width: 512, height: 512, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).png().toBuffer();
const art = [{ '#text': 'https://img/300x300/a.png' }];
let clock, sent, db, handlers, channel, lastfm, late;

const wire = (payload) => ({ ...payload, components: (payload.components ?? []).map((c) => c.toJSON?.() ?? c) });
const allText = (m) => JSON.stringify(m.payload.components) + (m.payload.content ?? '');
const buttons = (m) => {
  const found = [];
  const walk = (c) => (c.custom_id ? found.push(c) : (c.components ?? []).forEach(walk));
  m.payload.components.forEach(walk);
  return Object.fromEntries(found.map((b) => [b.custom_id.split(':')[0], b]));
};

function post(payload) {
  const m = { payload: wire(payload), createdTimestamp: (clock += 1000), edit: async (p) => void (m.payload = wire(p)), reply: async (p) => post(p), channelId: 'c' };
  Object.defineProperty(m, 'components', { get: () => m.payload.components.map((c) => ({ toJSON: () => structuredClone(c) })) });
  sent.push(m);
  return m;
}

async function say(content, id = 'u1') {
  const reactions = [];
  await handlers.onMessage({
    content, channel, channelId: 'c', createdTimestamp: (clock += 1000), inGuild: () => true,
    author: { id, bot: false, displayName: id }, member: { displayName: `name-${id}` },
    react: async (e) => reactions.push(e), reply: async (p) => post(p),
  });
  return reactions;
}

async function click(m, name, id = 'u1') {
  const b = buttons(m)[name];
  assert.ok(b && !b.disabled, `button ${name} is clickable`);
  const replies = [];
  const i = {
    customId: b.custom_id, message: m, channel, channelId: 'c', user: { id, displayName: id }, member: { displayName: `name-${id}` },
    isButton: () => true, inCachedGuild: () => true, replied: false, deferred: false,
    update: async (p) => { i.replied = true; m.payload = { ...m.payload, ...wire(p) }; },
    reply: async (p) => { i.replied = true; replies.push(p.content); },
    deferReply: async () => { i.deferred = true; },
    editReply: async (p) => { if (p.content) replies.push(p.content); else m.payload = { ...m.payload, ...wire(p) }; },
    followUp: async (p) => replies.push(p.content),
  };
  await handlers.onInteraction(i);
  return replies;
}

function setup({ seconds = { jumble: 60, pixel: 60 } } = {}) {
  clock = 0;
  sent = [];
  db = openDatabase(':memory:');
  channel = { id: 'c', send: async (p) => post(p), sendTyping: async () => {} };
  lastfm = {
    getTopArtists: async () => [{ name: 'Sylendanna', playcount: '48' }],
    getTopAlbums: async () => [{ name: 'Sylendanna', playcount: '15', artist: { name: 'Freddie Gibbs' }, image: art }],
  };
  const games = createGames({
    db, seconds,
    library: createLibrary({ lastfm, recentBias: 0.4 }),
    loadCover: async () => cover,
    collectHints: async (_, { onLate }) => ((late = onLate), [1, 2, 3, 4].map((n) => ({ text: `hint ${n}`, order: n }))),
  });
  const linking = createLinking({ db, pollMs: 1, lastfm: {
    getToken: async () => 'tok', authUrl: (t) => `https://www.last.fm/api/auth/?token=${t}`,
    getSession: async () => { if (lastfm.pending-- > 0) throw new LastfmError(14, 'wait'); return { name: 'RJ' }; },
    getUser: async (n) => { if (n === 'nobody') throw new LastfmError(6, 'no'); return { name: 'RJ' }; },
  } });
  handlers = createHandlers({ db, games, linking, prefixes: ['!'] });
  db.linkUser('u1', 'RJ');
}
beforeEach(() => setup());

test('command parsing', () => {
  assert.deepEqual(parseCommand('.J', ['!', '.']), { command: 'jumble', args: [] });
  assert.deepEqual(parseCommand('!link rj', ['!', '.']), { command: 'link', args: ['rj'] });
  assert.equal(parseCommand('!constructor', ['!']), null);
  assert.equal(parseCommand('px', ['!']), null);
});

test('jumble: hint, late hint, close, correct, stats, play again', async () => {
  await say('!j');
  const [puzzle] = sent;
  assert.match(allText(puzzle), /Jumble - Guess the (artist|album)\*\*\\n- hint 1\\n- hint 2\\n- hint 3"/);
  assert.doesNotMatch(allText(puzzle), /sylendanna/i);
  const before = allText(puzzle);
  await click(puzzle, 'reshuffle');
  assert.notEqual(allText(puzzle), before);

  await click(puzzle, 'hint');
  assert.match(allText(puzzle), /\(1 extra hint\)/);
  assert.equal(buttons(puzzle).hint.disabled, true);
  late([{ text: 'late hint', order: 0 }]);
  await sleep(5);
  assert.equal(buttons(puzzle).hint.disabled, false);
  const drawn = puzzle.payload;
  late([{ text: 'later hint', order: 9 }]);
  await sleep(5);
  assert.equal(puzzle.payload, drawn, 'hidden hints cause no edit');

  await say('!px', 'u1');
  assert.match(sent[1].payload.content, /already a game/);
  assert.deepEqual(await say('!play something'), []);
  assert.deepEqual(await say('.pixeljumble'), []);
  assert.deepEqual(await say('...baby one more time'), ['❌']);
  assert.deepEqual(await say('radiohead', 'u2'), ['❌']);
  assert.deepEqual(await say('sylvedanna', 'u2'), ['🤏']);
  assert.deepEqual(await say('sylvendanna', 'u2'), ['✅']);
  const result = sent.at(-1);
  assert.match(allText(result), /\*\*name-u2\*\* got it! It was `Sylendanna`/);
  assert.match(allText(result), /Answered in \d+\.\ds/);
  assert.deepEqual(buttons(puzzle), {});
  assert.deepEqual(await say('sylendanna'), []);

  assert.match((await click(result, 'stats', 'u2'))[0], /Correct answers in any game: \*\*1\*\*/);
  assert.match((await click(result, 'again', 'u2'))[0], /Link your Last\.fm/);
  await click(result, 'again');
  assert.equal(buttons(result).again.label, 'name-u1 is playing again!');
  assert.equal(buttons(result).again.disabled, true);
  assert.ok(buttons(sent.at(-1)).reshuffle);
  await say('sylendanna'); // ends the round, and with it the timer
});

test('pixel: hints sharpen the cover, jumbled name, give up is for the starter', async () => {
  await say('.px'); // .fmbot's command, not ours
  assert.equal(sent.length, 0);
  await say('!px');
  const [puzzle] = sent;
  assert.match(allText(puzzle), /attachment:\/\/cover-0\.png/);
  assert.equal(puzzle.payload.files.length, 1);
  assert.notDeepEqual(puzzle.payload.files[0].attachment, cover);
  assert.deepEqual(Object.values(buttons(puzzle)).map((b) => b.label), ['Add hint', 'Jumbled name', 'Give up']);
  for (let i = 1; i <= 5; i++) {
    await click(puzzle, 'hint');
    assert.match(allText(puzzle), new RegExp(`cover-${i}\\.png`));
  }
  assert.equal(buttons(puzzle).hint.disabled, true);

  await click(puzzle, 'reshuffle');
  const letters = allText(puzzle).match(/\*\*`([A-Z]+)`\*\*/)[1];
  assert.equal([...letters].sort().join(''), [...'SYLENDANNA'].sort().join(''));
  assert.notEqual(letters, 'SYLENDANNA');
  assert.equal(buttons(puzzle).reshuffle.label, 'Reshuffle');
  assert.match((await click(puzzle, 'giveup', 'u2'))[0], /Only the person/);
  await click(puzzle, 'giveup');
  assert.deepEqual(puzzle.payload.files[0].attachment, cover);
  assert.match(allText(sent.at(-1)), /name-u1\*\* gave up! It was `Sylendanna` by Freddie Gibbs/);
});

test('rounds time out', async () => {
  setup({ seconds: { jumble: 0.03, pixel: 0.03 } });
  await say('!j');
  await sleep(80);
  assert.match(allText(sent.at(-1)), /Time's up/);
  assert.deepEqual(buttons(sent[0]), {});
});

test('a failed start frees the channel and restores Play again', async () => {
  await say('!j');
  await say('sylendanna');
  const result = sent.at(-1);
  setup(); // fresh handlers without a cached library, and a broken Last.fm
  lastfm.getTopArtists = lastfm.getTopAlbums = async () => { throw new LastfmError(17, 'private'); };
  assert.match((await click(result, 'again'))[0], /private/);
  assert.equal(buttons(result).again.label, 'Play again');
  await say('!j');
  assert.match(sent.at(-1).payload.content, /private/);
});

test('linking through Last.fm login and by username', async () => {
  await say('!link', 'u3');
  lastfm.pending = 3;
  assert.match((await click(sent[0], 'link', 'u3')).at(-1), /Linked to \*\*RJ\*\*/);
  assert.equal(db.getLastfmUsername('u3'), 'RJ');
  await say('!link nobody', 'u4');
  assert.match(sent.at(-1).payload.content, /couldn't find/);
  await say('!link rj', 'u4');
  assert.equal(db.getLastfmUsername('u4'), 'RJ');
  await say('!j', 'u5');
  assert.match(sent.at(-1).payload.content, /`!link`/);
});
