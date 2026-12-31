# kerald

A Discord bot with music guessing games drawn from your own Last.fm history.

| Command | What it does |
| --- | --- |
| `!link` | Links your Last.fm account through Last.fm's login page. `!link <username>` skips the login. |
| `!j`, `!jumble` | Guess an artist or album from its scrambled name (25 seconds) |
| `!px`, `!pixel` | Guess an album from its pixelated cover (40 seconds) |

The prefix is `!` (`PREFIXES` changes it). Anyone in the channel can guess by typing the answer:
✅ is correct (small typos are fine), 🤏 is close and ❌ is wrong.

## Setup

1. Create an application in the [Discord developer portal](https://discord.com/developers/applications).
   Under **Bot**, copy the token and turn on **Message Content Intent**.
2. Invite it with the `bot` scope and these permissions: View Channels, Send Messages,
   Send Messages in Threads, Attach Files, Read Message History, Add Reactions.
3. Create a [Last.fm API account](https://www.last.fm/api/account/create) for a key and shared secret.
4. Copy `.env.example` to `.env` and fill in the three required values.
5. With Node.js 22.13 or newer:

   ```sh
   npm install
   npm start
   ```

Links and game results are stored in a SQLite file, `data/kerald.db` by default.

## How answers are picked

40% of picks come from your last 6 months, the rest from everything you've ever scrobbled
(`RECENT_BIAS` changes the split). Within each, more plays means better odds on a log scale, so
an album you played once can still come up. In `!px`, albums with 3 plays or fewer are 50 times less
likely on top of that. Your last 50 answers are skipped while there's
something else to pick. Listening history is cached for an hour.

## Hints

Three hints are free; **Add hint** reveals the rest, with the biggest giveaways last. A hint that
contains the answer is never shown. In `!px`, each hint also sharpens the cover, and **Jumbled name**
shows the album's scrambled name.

- **Artists:** plays, popularity, genre, gender or group, description, country, first letter, an
  album, a popular track, similar artists, birth or founding year, their rank in your library, and
  plays in the last 6 months
- **Albums:** plays, popularity, genre, artist gender or group, artist country, label, first letter,
  artist, release date, track count and length, opening track, its rank in your library, and plays in
  the last 6 months

Popularity is worked out from Last.fm listener counts. Gender, country, description, label and years
come from MusicBrainz, which is often busy. Rounds don't wait for it: slow hints are added to the
round when they arrive, or left out.

## Tests

```sh
npm test
```
