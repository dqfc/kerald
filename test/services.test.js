import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createHints, flagEmoji, popularity, releaseDate } from '../src/hints.js';
import { createLastfm } from '../src/lastfm.js';
import { createLibrary } from '../src/library.js';
import { createMusicbrainz } from '../src/musicbrainz.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

test('Last.fm calls are signed, paged and retried', async () => {
  const seen = [];
  let failures = 1;
  const lastfm = createLastfm({
    apiKey: 'key',
    secret: 'shh',
    retryDelayMs: 1,
    fetch: async (url) => {
      const q = Object.fromEntries(new URL(url).searchParams);
      seen.push(q);
      if (q.method === 'auth.getToken') return json({ token: 't' });
      if (q.page === '2' && failures-- > 0) return json({ error: 8, message: 'try again' }, 500);
      return json({ topalbums: { album: q.page === '3' ? { name: 'p3' } : [{ name: `p${q.page}` }], '@attr': { totalPages: '3' } } });
    },
  });
  assert.equal(await lastfm.getToken(), 't');
  assert.equal(seen[0].api_sig, createHash('md5').update('api_keykeymethodauth.getTokenshh').digest('hex'));
  assert.deepEqual((await lastfm.getTopAlbums('u', 'overall')).map((a) => a.name), ['p1', 'p2', 'p3']);
});

test('permanent Last.fm errors are not retried', async () => {
  let calls = 0;
  const lastfm = createLastfm({ apiKey: 'k', secret: 's', fetch: async () => (calls++, json({ error: 6, message: 'nope' }, 404)) });
  await assert.rejects(lastfm.getUser('x'), { code: 6 });
  assert.equal(calls, 1);
});

const album = (name, playcount, artist = 'A') => ({
  name, playcount: String(playcount), artist: { name: artist, mbid: '' }, image: [{ size: 'extralarge', '#text': `https://x/300x300/${name}.png` }],
});

test('draws lean recent, but everything can come up', async () => {
  const old = Array.from({ length: 90 }, (_, i) => album(`old${i}`, 1 + i));
  const recent = Array.from({ length: 10 }, (_, i) => album(`new${i}`, 5));
  const library = createLibrary({
    recentBias: 0.4,
    lastfm: { getTopAlbums: async (_, period) => (period === 'overall' ? [...old, ...recent, album('(null)', 99), album('÷', 99)] : recent) },
  });
  const pool = await library.getPool('u', 'album');
  assert.equal(pool.all.length, 100);
  const counts = new Map();
  for (let i = 0; i < 20_000; i++) {
    const { name } = library.draw(pool, () => true);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  assert.equal(counts.size, 100);
  const share = [...counts].filter(([n]) => n.startsWith('new')).reduce((s, [, c]) => s + c, 0) / 20_000;
  assert.ok(share > 0.4 && share < 0.5, `recent share ${share}`);
  assert.equal(library.draw(pool, () => false), null);
});

test('rarely played albums can be made much less likely, but not impossible', async () => {
  // 1500 albums with 1-3 plays, 300 with more; the recent pool has only rare ones left.
  const rare = Array.from({ length: 1500 }, (_, i) => album(`rare${i}`, 1 + (i % 3)));
  const liked = Array.from({ length: 300 }, (_, i) => album(`liked${i}`, 4 + i));
  const library = createLibrary({
    recentBias: 0.4,
    lastfm: { getTopAlbums: async (_, period) => (period === 'overall' ? [...liked, ...rare] : rare.slice(0, 50)) },
  });
  const pool = await library.getPool('u', 'album');
  const share = (options) => {
    let hits = 0;
    for (let i = 0; i < 4000; i++) hits += library.draw(pool, () => true, options).plays <= 3;
    return hits / 4000;
  };
  assert.ok(share({}) > 0.5);
  const lowered = share({ rareWeight: 0.02 });
  assert.ok(lowered > 0 && lowered < 0.05, `rare share ${lowered}`);
  assert.equal(library.draw(pool, (entry) => entry.plays === 1, { rareWeight: 0.02 }).plays, 1);
});

test('versions of an album keep their own play counts', async () => {
  const library = createLibrary({
    recentBias: 0,
    lastfm: { getTopAlbums: async (_, period) => (period === 'overall' ? [album('X', 3), album('X (Remixes)', 40)] : [album('X (Remixes)', 30)]) },
  });
  const { all } = await library.getPool('u', 'album');
  assert.deepEqual(all.map((e) => [e.name, e.plays, e.recentPlays]), [['X', 3, 0], ['X', 40, 30]]);
});

test('a remix album does not get the label of the original', async () => {
  const release = (title, date, name) => ({ title, date, 'label-info': [{ label: { name } }] });
  const mb = createMusicbrainz({
    userAgent: 'test',
    gapMs: 0,
    fetch: async () => json({ releases: [release('X (Deluxe)', '2001', 'Original'), release('X (Remixes)', '2005', 'Remix Co')] }),
  });
  assert.deepEqual(await mb.findAlbum('A', 'X (Remixes)'), { date: '2005', label: 'Remix Co' });
  assert.deepEqual(await mb.findAlbum('A', 'X'), { date: '2001', label: 'Original' });
});

test('MusicBrainz retries when busy and refuses ambiguous names', async () => {
  let calls = 0;
  const mb = createMusicbrainz({
    userAgent: 'test',
    gapMs: 0,
    fetch: async (url) => {
      if (++calls === 1) return json({}, 503);
      if (url.includes('Nirvana')) return json({ artists: [{ name: 'Nirvana' }, { name: 'Nirvana' }] });
      return json({ artists: [{ name: 'Björk', country: 'IS' }, { name: 'Bjork Tribute' }] });
    },
  });
  assert.equal((await mb.findArtist('Björk')).country, 'IS');
  assert.equal(calls, 2);
  assert.equal(await mb.findArtist('Nirvana'), null);
});

test('hints never contain the answer, and slow sources arrive late', async () => {
  const late = [];
  let release;
  const collect = createHints({
    deadlineMs: 1000,
    lastfm: {
      getArtistTags: async () => [{ name: 'seen live', count: 100 }, { name: 'Weezer', count: 90 }, { name: 'power pop', count: 80 }],
      getArtistInfo: async () => ({ stats: { listeners: '4000000' } }),
      getArtistTracks: async () => [{ name: 'Weezer Song' }, { name: 'Buddy Holly' }],
      getArtistAlbums: async () => [{ name: 'Weezer (Blue Album)' }],
      getSimilarArtists: async () => { throw new Error('down'); },
    },
    musicbrainz: {
      findArtist: () => new Promise((resolve) => (release = () => resolve({ type: 'Group', country: 'US', 'life-span': { begin: '1992-02' }, disambiguation: 'the band Weezer' }))),
    },
  });
  const startedAt = Date.now();
  const hints = await collect(
    { kind: 'artist', name: 'Weezer', plays: 1234, rank: 3, recentPlays: 1 },
    { signal: new AbortController().signal, onLate: (h) => late.push(...h) },
  );
  assert.ok(Date.now() - startedAt < 800, 'MusicBrainz does not hold up the round');
  const text = hints.map((h) => h.text).join('\n');
  assert.doesNotMatch(text, /weezer|seen live/i);
  for (const part of [/\*\*1,234\*\* plays/, /\*\*#3\*\*/, /\*\*1 time\*\*/, /power pop/, /Buddy Holly/, /out of 100/]) assert.match(text, part);
  assert.match(hints.at(-1).text, /starts with|popular tracks/);
  release();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(late.map((h) => h.text), ['They are a **group**', 'Their country flag: 🇺🇸', 'They started in **1992**']);
});

test('album hints say whether the artist is a group or their gender', async () => {
  const hintsFor = async (artist) => {
    const found = [];
    const collect = createHints({
      deadlineMs: 50,
      lastfm: { getArtistTags: async () => [], getAlbumInfo: async () => ({}) },
      musicbrainz: { findArtist: async () => artist, findAlbum: async () => null },
    });
    const entry = { kind: 'album', name: 'With Teeth', lastfmName: 'With Teeth', artist: 'Someone', plays: 1, rank: 1, recentPlays: 0 };
    found.push(...(await collect(entry, { signal: new AbortController().signal, onLate: (late) => found.push(...late) })));
    return found.map((hint) => hint.text);
  };
  const group = await hintsFor({ type: 'Group', country: 'US' });
  assert.ok(group.includes('Artist is a **group**') && group.includes('Artist country flag: 🇺🇸'));
  assert.ok((await hintsFor({ type: 'Person', gender: 'Female' })).includes('Artist is **female**'));
  for (const unknown of [null, {}, { type: 'Other' }, { type: 'Person', gender: 'Not applicable' }]) {
    assert.ok(!(await hintsFor(unknown)).some((text) => text.startsWith('Artist is')));
  }
});

test('release dates are as exact as MusicBrainz knows them', async () => {
  assert.deepEqual(releaseDate('2024-07-30'), ['on', 'July 30, 2024']);
  assert.deepEqual(releaseDate('1997-09'), ['in', 'September 1997']);
  assert.deepEqual(releaseDate('1997'), ['in', '1997']);
  assert.equal(releaseDate(null), null);
  const dates = ['1998-01-01', undefined, '1997', '1997-09-22', '1997-09', ''];
  const mb = createMusicbrainz({ userAgent: 'test', gapMs: 0, fetch: async () => json({ releases: dates.map((date) => ({ title: 'X', date })) }) });
  assert.equal((await mb.findAlbum('A', 'X')).date, '1997-09-22');
});

test('popularity and flags', () => {
  assert.equal(popularity(50), 0);
  assert.equal(popularity(9_000_000), 100);
  assert.equal(flagEmoji('US'), '🇺🇸');
  assert.equal(flagEmoji('XW'), null);
  assert.equal(flagEmoji(undefined), null);
});
