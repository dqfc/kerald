import { Client, Events, GatewayIntentBits } from 'discord.js';
import { createHandlers } from './bot.js';
import { loadConfig } from './config.js';
import { openDatabase } from './db.js';
import { createGames } from './games.js';
import { createHints } from './hints.js';
import { createLastfm } from './lastfm.js';
import { createLibrary } from './library.js';
import { createLinking } from './link.js';
import { createMusicbrainz } from './musicbrainz.js';

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

let config;
try {
  config = loadConfig();
} catch (error) {
  fail(error.message);
}

const db = openDatabase(config.databasePath);
const lastfm = createLastfm({ apiKey: config.lastfmKey, secret: config.lastfmSecret });
const musicbrainz = createMusicbrainz({ userAgent: config.musicbrainzUserAgent });
const library = createLibrary({ lastfm, recentBias: config.recentBias });
const [prefix] = config.prefixes;
const games = createGames({ db, library, collectHints: createHints({ lastfm, musicbrainz }), prefix });
const linking = createLinking({ db, lastfm, prefix });
const { onMessage, onInteraction } = createHandlers({ db, games, linking, prefixes: config.prefixes });

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
});
client.once(Events.ClientReady, (ready) => console.log(`Logged in as ${ready.user.tag}`));
client.on(Events.MessageCreate, onMessage);
client.on(Events.InteractionCreate, onInteraction);
client.on(Events.Error, (error) => console.error('Discord client error:', error));

client.login(config.discordToken).catch((error) =>
  fail(
    /disallowed intents/i.test(error.message)
      ? 'Discord refused the connection: turn on "Message Content Intent" under Bot in the Discord developer portal.'
      : `Couldn't log in to Discord: ${error.message}`,
  ),
);
