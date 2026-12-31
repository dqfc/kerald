import { createHash } from 'node:crypto';
import { sleep } from './util.js';

const API_URL = 'https://ws.audioscrobbler.com/2.0/';
const PAGE_SIZE = 1000;
const PAGE_CONCURRENCY = 4;
// 8: operation failed, 11: service offline, 16: temporarily unavailable
const TEMPORARY_ERRORS = new Set([8, 11, 16]);

export class LastfmError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Last.fm's JSON turns one-element lists into bare objects and empty ones into "" or undefined. */
export const toArray = (value) => (Array.isArray(value) ? value : value ? [value] : []);

export function createLastfm({ apiKey, secret, fetch = globalThis.fetch, retryDelayMs = 700 }) {
  async function attempt(params) {
    const response = await fetch(`${API_URL}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(15_000) });
    const body = await response.json().catch(() => null);
    if (body?.error) throw new LastfmError(body.error, body.message);
    if (!response.ok || !body) throw new LastfmError(16, `HTTP ${response.status}`);
    return body;
  }

  async function call(method, params = {}, { signed = false } = {}) {
    const query = { method, api_key: apiKey };
    for (const [key, value] of Object.entries(params)) if (value !== undefined) query[key] = String(value);
    if (signed) {
      const base = Object.keys(query).sort().map((key) => key + query[key]).join('');
      query.api_sig = createHash('md5').update(base + secret, 'utf8').digest('hex');
    }
    query.format = 'json';

    for (let tries = 1; ; tries++) {
      try {
        return await attempt(query);
      } catch (error) {
        const temporary = !(error instanceof LastfmError) || TEMPORARY_ERRORS.has(error.code);
        if (!temporary || tries === 3) throw error;
        await sleep(retryDelayMs * tries);
      }
    }
  }

  /** Every page of a user's top list, in rank order. */
  async function allPages(method, root, item, user, period) {
    const fetchPage = async (page) => (await call(method, { user, period, limit: PAGE_SIZE, page }))[root];
    const first = await fetchPage(1);
    const pages = [toArray(first?.[item])];
    const total = Number(first?.['@attr']?.totalPages ?? 1);

    let next = 2;
    const worker = async () => {
      while (next <= total) {
        const page = next++;
        pages[page - 1] = toArray((await fetchPage(page))?.[item]);
      }
    };
    await Promise.all(Array.from({ length: PAGE_CONCURRENCY }, worker));
    return pages.flat();
  }

  return {
    getToken: async () => (await call('auth.getToken', {}, { signed: true })).token,
    getSession: async (token) => (await call('auth.getSession', { token }, { signed: true })).session,
    authUrl: (token) => `https://www.last.fm/api/auth/?${new URLSearchParams({ api_key: apiKey, token })}`,

    getUser: async (user) => (await call('user.getInfo', { user })).user,
    getTopAlbums: (user, period) => allPages('user.getTopAlbums', 'topalbums', 'album', user, period),
    getTopArtists: (user, period) => allPages('user.getTopArtists', 'topartists', 'artist', user, period),

    getArtistInfo: async (artist) => (await call('artist.getInfo', { artist })).artist,
    getArtistTags: async (artist) => toArray((await call('artist.getTopTags', { artist })).toptags?.tag),
    getArtistTracks: async (artist) => toArray((await call('artist.getTopTracks', { artist, limit: 10 })).toptracks?.track),
    getArtistAlbums: async (artist) => toArray((await call('artist.getTopAlbums', { artist, limit: 10 })).topalbums?.album),
    getSimilarArtists: async (artist) => toArray((await call('artist.getSimilar', { artist, limit: 10 })).similarartists?.artist),
    getAlbumInfo: async (artist, album) => (await call('album.getInfo', { artist, album })).album,
  };
}
