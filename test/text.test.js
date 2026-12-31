import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkGuess, leaksAnswer, normalize, scramble, stripEdition } from '../src/text.js';

test('guesses are judged like in the reference screenshots', () => {
  assert.equal(checkGuess('sylvedanna', 'Sylendanna'), 'close');
  assert.equal(checkGuess('sylvendanna', 'Sylendanna'), 'correct');
  assert.equal(checkGuess('alfredo 2', 'Alfredo 2'), 'correct');
});

test('sequels are not typos of each other', () => {
  assert.equal(checkGuess('alfredo 1', 'Alfredo 2'), 'close');
  assert.notEqual(checkGuess('led zeppelin ii', 'Led Zeppelin III'), 'correct');
  assert.equal(checkGuess('led zeppelin 3', 'Led Zeppelin III'), 'correct');
});

test('punctuation, accents, "the" and brackets are optional', () => {
  for (const [guess, answer] of [
    ['bjork', 'Björk'],
    ['kesha', 'Ke$ha'],
    ['beatles', 'The Beatles'],
    ['acdc', 'AC/DC'],
    ['simon and garfunkel', 'Simon & Garfunkel'],
    ['morning glory', "(What's the Story) Morning Glory?"],
    ['red', "Red (Taylor's Version)"],
    ['baby one more time', '...Baby One More Time'],
  ]) assert.equal(checkGuess(guess, answer), 'correct', `${guess} / ${answer}`);
});

test('short and empty guesses are strict', () => {
  assert.equal(checkGuess('must', 'Muse'), 'close');
  assert.equal(checkGuess('u3', 'U2'), 'wrong');
  assert.equal(checkGuess('???', 'Muse'), 'wrong');
  assert.equal(checkGuess('hello everyone how are you', 'Muse'), 'wrong');
});

test('edition suffixes go, meaningful ones stay', () => {
  assert.equal(stripEdition('OK Computer (Deluxe Edition) [2009 Remaster]'), 'OK Computer');
  assert.equal(stripEdition('Abbey Road - 2019 Remaster'), 'Abbey Road');
  assert.equal(stripEdition('Hopeless - EP'), 'Hopeless');
  assert.equal(stripEdition("Red (Taylor's Version)"), "Red (Taylor's Version)");
  assert.equal(stripEdition('(Deluxe)'), '(Deluxe)');
  assert.equal(
    stripEdition('Negro Y Azul: The Ballad of Heisenberg (From "Breaking Bad" TV Series)'),
    'Negro Y Azul: The Ballad of Heisenberg',
  );
  assert.equal(stripEdition('Song [From "Film (Part 1)"]'), 'Song');
  assert.equal(stripEdition('BRAT (Remixes)'), 'BRAT');
  for (const kept of ['Postcards From Italy', 'Greetings (Live From Paris)', 'Homework (Fromage)', 'Reanimation (Remixology)']) {
    assert.equal(stripEdition(kept), kept);
  }
});

test('scramble keeps the letters of each word and never shows the answer', () => {
  const sorted = (s) => [...s].sort().join('');
  for (let i = 0; i < 200; i++) {
    const out = scramble('Kid Cudi');
    assert.notEqual(out, 'KID CUDI');
    assert.deepEqual(out.split(' ').map(sorted), ['KID', 'CUDI'].map(sorted));
  }
  for (let i = 0; i < 50; i++) assert.equal(scramble('U2'), '2U');
  assert.equal(scramble('U2', '2U'), '2U');
  assert.equal(scramble('X'), null);
  assert.equal(scramble('!!!'), null);
});

test('leaks are found on word boundaries', () => {
  assert.ok(leaksAnswer('Weezer (Blue Album)', 'Weezer'));
  assert.ok(!leaksAnswer('Redemption', 'Red'));
  assert.equal(normalize('The The'), 'the');
});
