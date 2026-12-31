import { existsSync } from 'node:fs';

export function loadConfig() {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const { env } = process;

  const missing = ['DISCORD_TOKEN', 'LASTFM_API_KEY', 'LASTFM_API_SECRET'].filter((name) => !env[name]);
  if (missing.length) {
    throw new Error(`Missing environment variables: ${missing.join(', ')} (see .env.example)`);
  }

  const recentBias = Number(env.RECENT_BIAS || 0.4);
  if (!(recentBias >= 0 && recentBias <= 1)) throw new Error('RECENT_BIAS must be between 0 and 1');

  return {
    discordToken: env.DISCORD_TOKEN,
    lastfmKey: env.LASTFM_API_KEY,
    lastfmSecret: env.LASTFM_API_SECRET,
    prefixes: (env.PREFIXES || '!,.').split(',').map((p) => p.trim()).filter(Boolean),
    databasePath: env.DATABASE_PATH || './data/kerald.db',
    recentBias,
    musicbrainzUserAgent: env.MUSICBRAINZ_USER_AGENT || 'discord-jumble-bot/1.0',
  };
}
