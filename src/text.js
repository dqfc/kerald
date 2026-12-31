import { shuffle } from './util.js';

const EDITION = /\b(deluxe|remaster(ed)?|expanded|edition|anniversary|bonus|explicit|reissue)\b/i;
const EXTRA_BRACKET = /^\s*(from|deluxe|remix(es)?)\b/i;

/**
 * "Alfredo 2 (Deluxe Edition)" -> "Alfredo 2", 'Negro Y Azul (From "Breaking Bad")' -> "Negro Y Azul".
 * Keeps other brackets, like "(Taylor's Version)".
 */
export function stripEdition(name) {
  let out = name;
  for (;;) {
    const next = out
      // The bracket at the end, which may itself contain brackets one level deep.
      .replace(/\s*[([]((?:[^()[\]]|[([][^()[\]]*[)\]])*)[)\]]\s*$/, (whole, inner) =>
        EDITION.test(inner) || EXTRA_BRACKET.test(inner) ? '' : whole,
      )
      .replace(/\s+-\s+([^-]*)$/, (whole, tail) => (EDITION.test(tail) || /^(EP|Single)$/i.test(tail) ? '' : whole))
      .trim();
    if (!next) return out;
    if (next === out) return out;
    out = next;
  }
}

// Single letters are left alone: "V" or "X" are far more often titles than numbers.
const ROMAN = Object.fromEntries(
  ['ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x', 'xi', 'xii', 'xiii', 'xiv', 'xv']
    .map((numeral, i) => [numeral, String(i + 2)])
    .filter(([numeral]) => numeral.length > 1),
);

/** Lowercased words without accents, punctuation or a leading "the". */
export function normalize(text) {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\$/g, 's')
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .map((word) => (Object.hasOwn(ROMAN, word) ? ROMAN[word] : word))
    .join(' ')
    .replace(/^the (?=.)/, '');
}

export function editDistance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length];
}

const digitsOf = (text) => text.replace(/[^\p{N}]+/gu, ' ').trim();

function allowedTypos(length) {
  if (length < 5) return 0;
  return length < 12 ? 1 : 2;
}

/** Judges a guess: 'correct' (small typos allowed), 'close' or 'wrong'. */
export function checkGuess(guess, answer) {
  const guessed = normalize(guess);
  if (!guessed) return 'wrong';
  const accepted = [answer, stripEdition(answer), answer.replace(/[([][^()[\]]*[)\]]/g, ' ')];

  let verdict = 'wrong';
  for (const target of new Set(accepted.map(normalize))) {
    if (!target) continue;
    const a = guessed.replaceAll(' ', '');
    const b = target.replaceAll(' ', '');
    if (a === b) return 'correct';

    const typos = allowedTypos(b.length);
    const nearly = Math.max(typos + 1, Math.floor(b.length * 0.3));
    if (b.length < 3 || Math.abs(a.length - b.length) > nearly) continue;
    const distance = editDistance(a, b);
    // "Alfredo 1" is a different album than "Alfredo 2", not a typo.
    if (distance <= typos && digitsOf(guessed) === digitsOf(target)) return 'correct';
    if (distance <= nearly) verdict = 'close';
  }
  return verdict;
}

/** Whether showing `text` would give away `answer`. */
export function leaksAnswer(text, answer) {
  const target = normalize(stripEdition(answer));
  return target !== '' && ` ${normalize(text)} `.includes(` ${target} `);
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const lettersOf = (word) => [...segmenter.segment(word)].map((s) => s.segment);

/**
 * Shuffles the letters inside each word, uppercased. Never returns the original
 * or `avoid`; returns null when the name has no letters to move around.
 */
export function scramble(name, avoid) {
  const original = name.toUpperCase();
  const words = original.split(/\s+/).filter(Boolean).map(lettersOf);
  if (!normalize(name) || !words.some((letters) => new Set(letters).size > 1)) return null;

  let fallback = null;
  for (let attempt = 0; attempt < 50; attempt++) {
    const result = words.map((letters) => shuffle(letters).join('')).join(' ');
    if (result === words.map((letters) => letters.join('')).join(' ')) continue;
    if (result !== avoid) return result;
    fallback = result;
  }
  return fallback;
}
