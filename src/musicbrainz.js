import { normalize, stripEdition } from './text.js';
import { sleep, TtlCache } from './util.js';

const API_URL = 'https://musicbrainz.org/ws/2/';
/** Editions share a label and year closely enough, but a remix album is its own release. */
const releaseTitle = (name) => (/\bremix/i.test(name) ? name : stripEdition(name));
const phrase = (text) => `"${text.replace(/["\\]/g, '\\$&')}"`;

/**
 * MusicBrainz allows one request a second per IP and answers 503 when busy, so
 * calls run one at a time with a gap, and busy answers are retried a few times.
 */
export function createMusicbrainz({ userAgent, fetch = globalThis.fetch, gapMs = 1100 }) {
  const cache = new TtlCache({ ttlMs: 24 * 60 * 60 * 1000, max: 1000 });
  let queue = Promise.resolve();

  /** Returns null for "not found"; throws when aborted or still busy after retrying. */
  async function get(path, params, signal) {
    const url = `${API_URL}${path}?${new URLSearchParams({ ...params, fmt: 'json' })}`;
    const cached = cache.get(url);
    if (cached !== undefined) return cached;

    for (let tries = 1; ; tries++) {
      const turn = queue.then(() => {
        signal?.throwIfAborted();
        return fetch(url, { headers: { 'User-Agent': userAgent }, signal: AbortSignal.timeout(8000) });
      });
      // An aborted call never reached the network, so the next one needn't wait.
      queue = turn.then(() => sleep(gapMs), () => (signal?.aborted ? undefined : sleep(gapMs)));
      const response = await turn.catch((error) => {
        if (signal?.aborted || tries === 5) throw error;
        return null; // dropped connection or timeout: try again
      });
      if (!response) continue;
      if (response.ok || response.status === 404) {
        const body = response.ok ? await response.json() : null;
        cache.set(url, body);
        return body;
      }
      if (response.status !== 503 || tries === 5) throw new Error(`MusicBrainz HTTP ${response.status}`);
    }
  }

  async function findArtist(name, mbid, signal) {
    const sameName = (artist) => normalize(artist.name) === normalize(name);
    if (mbid) {
      const artist = await get(`artist/${mbid}`, {}, signal);
      // Last.fm's ids are sometimes stale or point to someone else.
      if (artist && sameName(artist)) return artist;
    }
    const result = await get('artist', { query: `artist:${phrase(name)}`, limit: 10 }, signal);
    const matches = (result?.artists ?? []).filter(sameName);
    // Several artists share this name: no hint is better than a wrong one.
    return matches.length === 1 ? matches[0] : null;
  }

  async function findAlbum(artist, album, signal) {
    const title = releaseTitle(album);
    const query = `release:${phrase(title)} AND artist:${phrase(artist)}`;
    const result = await get('release', { query, limit: 25 }, signal);
    const releases = (result?.releases ?? [])
      .filter((release) => normalize(releaseTitle(release.title)) === normalize(title))
      .sort((a, b) => (sortableDate(a) < sortableDate(b) ? -1 : 1));
    if (!releases.length) return null;
    const labelled = releases.find((release) => labelOf(release));
    return { date: releases[0].date || null, label: labelled ? labelOf(labelled) : null };
  }

  return { findArtist, findAlbum };
}

/** Dates can be "1997", "1997-09" or "1997-09-22". Padding puts a vague one after the exact ones it covers. */
const sortableDate = (release) => (release.date ?? '').padEnd(10, '~');

function labelOf(release) {
  const names = (release['label-info'] ?? []).map((info) => info.label?.name);
  return names.find((name) => name && name !== '[no label]') ?? null;
}
