import { escapeMarkdown } from 'discord.js';
import { leaksAnswer, normalize, stripEdition } from './text.js';
import { pickRandom, sleep } from './util.js';

const NOT_A_GENRE = /seen live|favou?rite|albums?\b|artists?\b|vocalists?\b|owned|spotify|under \d|^\d+s?$|best|love|awesome/i;

/** Lower tiers are revealed first; order within a tier is random. */
const VAGUE = 0;
const GIVEAWAY = 1;

/** Last.fm has no popularity score, so put listener counts on a 0-100 log scale (100 listeners = 0, 8M = 100). */
export function popularity(listeners) {
  const score = ((Math.log10(Math.max(listeners, 1)) - 2) / 4.9) * 100;
  return Math.round(Math.min(100, Math.max(0, score)));
}

export function flagEmoji(country) {
  // Codes starting with X are MusicBrainz placeholders such as "Worldwide"; Kosovo is the exception.
  if (!/^[A-Z]{2}$/.test(country ?? '') || (country[0] === 'X' && country !== 'XK')) return null;
  return String.fromCodePoint(...[...country].map((letter) => 0x1f1e6 + letter.charCodeAt(0) - 65));
}

/** "2024-07-30" -> "on July 30, 2024", as [preposition, date]. Copes with a missing day or month. */
export function releaseDate(date) {
  const [, year, month, day] = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?/.exec(date ?? '') ?? [];
  if (!year) return null;
  if (!month) return ['in', year];
  const options = { year: 'numeric', month: 'long', day: day && 'numeric', timeZone: 'UTC' };
  return [day ? 'on' : 'in', new Date(Date.UTC(year, month - 1, day ?? 1)).toLocaleDateString('en-US', options)];
}

const plural = (count, noun) => `${count === 1 ? noun : `${noun}s`}`;
const number = (value) => value.toLocaleString('en-US');

/**
 * Collects hints for a library entry from Last.fm and MusicBrainz. Resolves once
 * Last.fm has answered or the deadline passes. MusicBrainz takes seconds, so it
 * never holds up a round: whatever comes in later is passed to `onLate`.
 */
export function createHints({ lastfm, musicbrainz, deadlineMs = 3000 }) {
  return async function collectHints(entry, { signal, onLate }) {
    const isArtist = entry.kind === 'artist';
    const artistName = isArtist ? entry.name : entry.artist;

    /** hint(tier, 'before ', value, ' after') -> hint with the value in bold, or null if unusable. */
    const hint = (tier, before, value, after = '') => {
      if (value === null || value === undefined || value === '') return null;
      if (leaksAnswer(String(value), entry.name)) return null;
      return { text: `${before}**${escapeMarkdown(String(value))}**${after}`, order: tier + Math.random() };
    };

    const history = async () => [
      hint(VAGUE, 'You have ', number(entry.plays), ` ${plural(entry.plays, 'play')} on this ${entry.kind}`),
      hint(VAGUE, isArtist ? "They're your " : "It's your ", `#${number(entry.rank)}`, ` most played ${entry.kind}`),
      entry.recentPlays
        ? hint(VAGUE, 'You played this ', `${number(entry.recentPlays)} ${plural(entry.recentPlays, 'time')}`, ' in the last 6 months')
        : hint(VAGUE, 'You ', "haven't played this", ' in the last 6 months'),
      hint(GIVEAWAY, `${isArtist ? 'Their' : 'Its'} name starts with `, [...entry.name.toUpperCase()][0]),
    ];

    const genre = async () => {
      const tags = (await lastfm.getArtistTags(artistName))
        .filter((tag) => Number(tag.count) >= 10 && !NOT_A_GENRE.test(tag.name))
        .filter((tag) => normalize(tag.name) !== normalize(artistName) && !leaksAnswer(tag.name, entry.name));
      if (!tags.length) return [];
      return [hint(VAGUE, isArtist ? 'One of their genres is ' : "One of the artist's genres is ", pickRandom(tags.slice(0, 4)).name)];
    };

    const pickName = (list) => {
      const usable = list.map((item) => item.name).filter((name) => name && name !== '(null)' && !leaksAnswer(name, entry.name));
      return usable.length ? pickRandom(usable) : null;
    };

    const country = (artist) => flagEmoji(artist.country ?? artist.area?.['iso-3166-1-codes']?.[0]);

    /** "They are **female**" for a person, "They are a **group**" for anything else. */
    const genderOrType = (artist, subject) => {
      const known = (value) => (['not applicable', 'other'].includes(value) ? null : value);
      return artist.type === 'Person'
        ? hint(VAGUE, `${subject} `, known(artist.gender?.toLowerCase()))
        : hint(VAGUE, `${subject} a `, known(artist.type?.toLowerCase()));
    };

    const artistSources = [
      history,
      genre,
      async () => {
        const listeners = Number((await lastfm.getArtistInfo(entry.name)).stats?.listeners);
        return listeners ? [hint(VAGUE, 'They have a popularity of ', popularity(listeners), ' out of 100')] : [];
      },
      async () => [hint(GIVEAWAY, 'One of their popular tracks is ', pickName((await lastfm.getArtistTracks(entry.name)).slice(0, 5)))],
      async () => {
        const name = pickName((await lastfm.getArtistAlbums(entry.name)).slice(0, 5));
        return [hint(GIVEAWAY, 'They released the album ', name && stripEdition(name))];
      },
      async () => [hint(VAGUE, 'Their fans also listen to ', pickName((await lastfm.getSimilarArtists(entry.name)).slice(0, 5)))],
    ];
    const slowArtistSources = [
      async () => {
        const artist = await musicbrainz.findArtist(entry.name, entry.mbid, signal);
        if (!artist) return [];
        const isPerson = artist.type === 'Person';
        const flag = country(artist);
        return [
          genderOrType(artist, 'They are'),
          hint(VAGUE, 'They might be described as ', artist.disambiguation),
          flag && { text: `Their country flag: ${flag}`, order: VAGUE + Math.random() },
          hint(VAGUE, isPerson ? 'They were born in ' : 'They started in ', artist['life-span']?.begin?.slice(0, 4)),
        ];
      },
    ];

    const albumSources = [
      history,
      genre,
      async () => [hint(GIVEAWAY, 'The artist is ', entry.artist)],
      async () => {
        const info = await lastfm.getAlbumInfo(entry.artist, entry.lastfmName);
        const listeners = Number(info.listeners);
        const tracks = [info.tracks?.track ?? []].flat();
        const seconds = tracks.map((track) => Number(track.duration) || 0);
        const minutes = seconds.every(Boolean) ? Math.round(seconds.reduce((sum, s) => sum + s, 0) / 60) : 0;
        return [
          listeners ? hint(VAGUE, 'It has a popularity of ', popularity(listeners), ' out of 100') : null,
          tracks.length > 1
            ? hint(VAGUE, 'It has ', `${tracks.length} tracks`, minutes ? ` and runs for about ${minutes} ${plural(minutes, 'minute')}` : '')
            : null,
          tracks.length > 1 ? hint(GIVEAWAY, 'The opening track is ', tracks[0].name) : null,
        ];
      },
    ];
    const slowAlbumSources = [
      async () => {
        const artist = await musicbrainz.findArtist(entry.artist, entry.artistMbid, signal);
        if (!artist) return [];
        const flag = country(artist);
        return [
          genderOrType(artist, 'Artist is'),
          flag && { text: `Artist country flag: ${flag}`, order: VAGUE + Math.random() },
        ];
      },
      async () => {
        const album = await musicbrainz.findAlbum(entry.artist, entry.lastfmName, signal);
        const released = releaseDate(album?.date);
        return [
          hint(VAGUE, 'Album label is ', album?.label),
          released && hint(VAGUE, `Album was released ${released[0]} `, released[1]),
        ];
      },
    ];

    const collected = [];
    let started = false;
    const run = async (source) => {
      try {
        const hints = (await source()).filter(Boolean);
        if (!started) collected.push(...hints);
        else if (hints.length && !signal.aborted) onLate(hints);
      } catch (error) {
        // A missing hint never stops a round.
        if (!signal.aborted) console.warn(`Hint source failed for "${entry.name}": ${error.message}`);
      }
    };
    (isArtist ? slowArtistSources : slowAlbumSources).forEach(run);
    await Promise.race([Promise.all((isArtist ? artistSources : albumSources).map(run)), sleep(deadlineMs)]);
    started = true;
    return collected.sort((a, b) => a.order - b.order);
  };
}
