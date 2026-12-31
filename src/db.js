import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openDatabase(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      discord_id TEXT PRIMARY KEY,
      lastfm_username TEXT NOT NULL,
      linked_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS games (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,          -- jumble | pixel
      starter_id TEXT NOT NULL,
      answer_key TEXT NOT NULL,
      outcome TEXT NOT NULL,       -- won | gave_up | timed_out
      winner_id TEXT,
      answer_ms INTEGER,
      extra_hints INTEGER NOT NULL,
      ended_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS games_starter ON games (starter_id, type, ended_at);
    CREATE INDEX IF NOT EXISTS games_winner ON games (winner_id, type);
  `);

  const getUser = db.prepare('SELECT lastfm_username FROM users WHERE discord_id = ?');
  const setUser = db.prepare(`
    INSERT INTO users (discord_id, lastfm_username, linked_at) VALUES (?, ?, ?)
    ON CONFLICT (discord_id) DO UPDATE SET lastfm_username = excluded.lastfm_username, linked_at = excluded.linked_at
  `);
  const addGame = db.prepare(`
    INSERT INTO games (id, type, starter_id, answer_key, outcome, winner_id, answer_ms, extra_hints, ended_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const recentAnswers = db.prepare(
    'SELECT answer_key FROM games WHERE starter_id = ? AND type = ? ORDER BY ended_at DESC LIMIT 50',
  );
  const startedStats = db.prepare(`
    SELECT COUNT(*) AS started,
           COALESCE(SUM(winner_id = starter_id), 0) AS solved,
           AVG(extra_hints) AS hints
    FROM games WHERE starter_id = ? AND type = ?
  `);
  const wonStats = db.prepare(`
    SELECT COUNT(*) AS wins, AVG(answer_ms) AS averageMs, MIN(answer_ms) AS fastestMs
    FROM games WHERE winner_id = ? AND type = ?
  `);

  return {
    getLastfmUsername: (discordId) => getUser.get(discordId)?.lastfm_username ?? null,
    linkUser: (discordId, username) => void setUser.run(discordId, username, Date.now()),
    recordGame: (g) =>
      void addGame.run(
        g.id, g.type, g.starterId, g.answerKey, g.outcome, g.winnerId ?? null, g.answerMs ?? null, g.extraHints, Date.now(),
      ),
    recentAnswerKeys: (discordId, type) => new Set(recentAnswers.all(discordId, type).map((row) => row.answer_key)),
    getStats: (discordId, type) => ({ ...startedStats.get(discordId, type), ...wonStats.get(discordId, type) }),
    close: () => db.close(),
  };
}
