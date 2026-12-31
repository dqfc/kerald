import { normalize, stripEdition } from './text.js';
import { TtlCache } from './util.js';

const BLANK_IMAGE = '2a96cbd8b46e442fc41c2b86b821562f';

function imageOf(entry) {
  const images = Array.isArray(entry.image) ? entry.image : [];
  const url = images.findLast((image) => image['#text'])?.['#text'];
  return url && !url.includes(BLANK_IMAGE) ? url : null;
}

const toEntry = {
  artist: (raw, index) => ({
    kind: 'artist',
    key: normalize(raw.name),
    name: raw.name,
    mbid: raw.mbid || null,
    plays: Number(raw.playcount),
    rank: index + 1,
  }),
  album: (raw, index) => ({
    kind: 'album',
    key: `${normalize(raw.artist.name)}|${normalize(stripEdition(raw.name))}`,
    name: stripEdition(raw.name),
    lastfmName: raw.name,
    artist: raw.artist.name,
    artistMbid: raw.artist.mbid || null,
    image: imageOf(raw),
    plays: Number(raw.playcount),
    rank: index + 1,
  }),
};

// "(null)" is what broken scrobblers send. Symbol-only names can't be typed as a guess.
const isGuessable = (entry) => entry.name !== '(null)' && normalize(entry.name) !== '' && entry.plays > 0;

const RARELY_PLAYED = 3;
const isRare = (entry) => entry.plays <= RARELY_PLAYED;

/** A user's listening history as something to draw random artists and albums from. */
export function createLibrary({ lastfm, recentBias, random = Math.random }) {
  const cache = new TtlCache({ ttlMs: 60 * 60 * 1000, max: 200 });

  async function fetchPool(username, kind) {
    const fetchTop = kind === 'artist' ? lastfm.getTopArtists : lastfm.getTopAlbums;
    const [recentRaw, overallRaw] = await Promise.all([fetchTop(username, '6month'), fetchTop(username, 'overall')]);
    // Matched on Last.fm's own names: "X" and "X (Remixes)" share a key but have separate play counts.
    const identity = (entry) => JSON.stringify([entry.artist, entry.lastfmName ?? entry.name]);
    const recentPlays = new Map(recentRaw.map(toEntry[kind]).map((entry) => [identity(entry), entry.plays]));
    const all = overallRaw
      .map(toEntry[kind])
      .filter(isGuessable)
      .map((entry) => ({ ...entry, recentPlays: recentPlays.get(identity(entry)) ?? 0 }));
    return { all, recent: all.filter((entry) => entry.recentPlays > 0) };
  }

  function getPool(username, kind) {
    const key = `${username.toLowerCase()}|${kind}`;
    let pool = cache.get(key);
    if (!pool) {
      pool = fetchPool(username, kind);
      cache.set(key, pool);
      pool.catch(() => cache.delete(key));
    }
    return pool;
  }

  /**
   * Draws one entry. Everything ever played can come up; `recentBias` of the
   * draws come from the last six months only. Within a draw, more plays means
   * better odds, but on a log scale so rarely played entries still show up.
   * `rareWeight` scales the odds of entries with three plays or fewer.
   */
  function draw({ all, recent }, accept, { rareWeight = 1 } = {}) {
    const eligible = { all: all.filter(accept), recent: recent.filter(accept) };
    // With only unwanted rare entries left, the recent pool would hand them its whole share of draws.
    const recentIsWorthwhile = eligible.recent.some((entry) => rareWeight === 1 || !isRare(entry));
    const fromRecent = recentIsWorthwhile && random() < recentBias;
    const entries = fromRecent ? eligible.recent : eligible.all;
    if (!entries.length) return null;

    const weigh = (entry) =>
      Math.log2(1 + (fromRecent ? entry.recentPlays : entry.plays)) * (isRare(entry) ? rareWeight : 1);
    let target = random() * entries.reduce((sum, entry) => sum + weigh(entry), 0);
    return entries.find((entry) => (target -= weigh(entry)) < 0) ?? entries.at(-1);
  }

  return { getPool, draw };
}
