# Chess Club

[![ci](https://github.com/karamanburak/chess-club/actions/workflows/ci.yml/badge.svg)](https://github.com/karamanburak/chess-club/actions/workflows/ci.yml)

**The whole club in one place: players and Elo, club nights, tournaments, seasons and a hall of fame.**
Runs on one laptop from a JSON file, or on Vercel with a free Postgres database. No accounts. English and German,
light and dark, phone friendly. Set up in ten minutes, used on club night from phones around the room.

<p align="center">
  <img src="docs/screenshots/home.jpg" alt="Home page: quote of the day, key numbers, rankings and recent games" width="100%">
</p>

<p align="center">
  <img src="docs/screenshots/mobile.png" alt="Phone view: home with the bottom tab bar, and a tournament round as board cards" width="62%">
</p>

## Contents

- [Who it is for](#who-it-is-for)
- [Quick start](#quick-start)
- [Features](#features)
- [Screenshots](#screenshots)
- [How it works](#how-it-works)
- [Configuration](#configuration)
- [Deploying to Vercel](#deploying-to-vercel)
- [Security](#security)
- [What it is not](#what-it-is-not)
- [Development](#development)
- [License](#license)

## Who it is for

A workplace or neighbourhood chess club of 5 to 50 people that meets regularly, wants a real rating list and the
occasional tournament, and does not want to manage user accounts. One person is the admin; everyone else opens the
address on their phone, taps their face, and enters their own results.

## Quick start

```bash
bun install
bun run dev              # http://localhost:5173
```

Open `/admin` once to create the admin password, add a few players, and start a club night. For phones on the same
Wi-Fi use `bun run dev:lan`; the Admin page shows the addresses and a QR code.

## Features

| | |
|---|---|
| **Elo ratings** | FIDE-style K factors, replayed from every game in order, so edits and deletions stay consistent. Forfeits count for standings, never for Elo. |
| **Club night** | Tick who is here, get random boards with balanced colours, play several rounds, results with undo. Late arrivals join, early leavers drop out. |
| **Tournaments** | Open pairing, Swiss, round robin (Berger) and knockout brackets with tiebreak games. Configurable tiebreaks, crosstable, performance rating, podium. |
| **Seasons and titles** | A season table with a champion crowned at the end; Club Player to Club Grandmaster titles by rating; achievements earned over the board. |
| **Hall of Fame and stats** | Champions, tournament winners, player of the month, records, rating race, activity per month. |
| **Identity without accounts** | Each device picks a face and a four-digit PIN once. Members start club nights, pair rounds and enter their own results; a device that has not picked a face only browses. |
| **Challenges** | Propose a game to another member with date, time and place; they accept, decline or suggest another time. Agreed games show on the home page, export to Google Calendar or any calendar app, and turn into a friendly game with one tap once played. |
| **Phone first** | Bottom tab bar, board cards with full-width result buttons, installable as a web app. |
| **Admin tools** | Snapshots, import and export, data health checks, duplicate merge, a danger zone with an undo path, activity log. |
| **Two languages, two themes** | English and German, light and dark, both chosen per device. |

## Screenshots

| Tournament, live | Club night |
|---|---|
| ![Running Swiss tournament with round boards and standings](docs/screenshots/tournament.jpg) | ![A finished club night: two rounds of boards and the results of the night](docs/screenshots/club-night.jpg) |

| Player profile | Hall of Fame |
|---|---|
| ![Player profile with rating history, achievements and rivals](docs/screenshots/player.jpg) | ![Hall of Fame with season table, title holders and most decorated](docs/screenshots/hall-of-fame.jpg) |

| Stats, dark theme |
|---|
| ![Club statistics in the dark theme](docs/screenshots/stats-dark.jpg) |

## How it works

```mermaid
flowchart LR
  phone[Phones and laptops] -->|server actions| actions[actions/*.ts]
  actions -->|mutate| db[(db.json or Postgres)]
  actions --> recompute[recomputeRatings]
  recompute --> db
  db -->|readDb| pages[Server-rendered pages]
  pages --> phone
  db -.->|daily + before risky changes| snapshots[(snapshots)]
```

- **One document.** The club is a single JSON document: players, games, tournaments, club nights, seasons, settings
  and an activity log. Locally it is `data/db.json`; on Vercel it is one row in Postgres. Old files are upgraded on every
  read.
- **Ratings are derived.** Nothing stores a rating by hand. After every change the games are replayed in order and
  the ratings recomputed, so a corrected result three weeks back simply flows through.
- **Server does the work.** Pages are server components, every change is a server action with its own authorisation
  check, and writes are versioned so two phones entering results at the same moment cannot overwrite each other.
- **Snapshots are the undo.** One automatic copy a day, plus one before every import, restore or bulk delete, plus the
  ones you take by hand. Restore from the Admin page.

## Configuration

| Variable | Purpose | Default |
|---|---|---|
| `DATABASE_URL` | Postgres connection string. Set on Vercel (Neon). Empty means the JSON file. | empty |
| `CHESS_DATA_DIR` | Folder for `db.json` and `backups/` in file mode. Handy for a second club or a test copy. | `./data` |
| `ADMIN_RESET_TOKEN` | Enables *Forgot the password?* on `/admin` (at least 32 characters, shorter values keep it off). Set it, reset, remove it again. | empty |
| `CLUB_TIME_ZONE` | IANA zone the club lives in. The server runs in UTC on Vercel; all shown times, "today", challenge dates and month tables use this zone. | `Europe/Berlin` |
| `NTFY_TOPIC` | Pushes every activity-log line to this [ntfy](https://ntfy.sh) topic, see *Phone notifications*. | empty |
| `NTFY_URL` | Self-hosted ntfy server. | `https://ntfy.sh` |
| `SLACK_WEBHOOK_URL` | Posts new, agreed and played challenges to one Slack channel, see *Slack channel*. | empty |
| `BACKUP_GITHUB_REPO`, `BACKUP_GITHUB_TOKEN` | Commits the whole club as `club.json` to a private GitHub repository after every change (a copy outside the database), see `.env.example`. | empty |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Push notifications to members' own phones, see *Member notifications*. | empty |
| `VAPID_SUBJECT` | A `mailto:` or `https:` contact the push services may use. | placeholder |
| `NEXT_DIST_DIR` | Build folder, so a second instance does not fight the first one over `.next`. | `.next` |

Club-level settings (starting Elo, bye points, default tiebreaks, language, passwords, member code) live in the app
under Admin, not in the environment. A `.env.example` is included.

## Deploying to Vercel

1. Push the repo to GitHub and import it in Vercel. Bun is detected from `bun.lock`.
2. In the Vercel project open **Storage → Create Database → Neon** and connect it. This sets `DATABASE_URL`. Any
   Postgres works.
3. Deploy. The app creates its two tables on the first request.
4. Open `/admin`, create the admin password, then **Data → Import** your local `data/db.json` to carry the club over.
5. On **Security** set a member code, so the public address is not an open door.

## Member notifications

Members can get their own challenge news on their phone (Web Push, no extra app): someone challenged them, answered,
proposed another time, withdrew, or a result was recorded. Never anything about other people's games.

1. Generate a key pair once: `bunx web-push generate-vapid-keys`.
2. Put both keys into `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` (Vercel: Settings → Environment Variables), plus
   `VAPID_SUBJECT=mailto:you@example.org`, and redeploy.
3. Each member opens their own profile and taps **Turn on** under *Notifications on this phone*, then **Send a test**.
   On an iPhone this works only from the club added to the Home Screen (Share → Add to Home Screen, iOS 16.4+).

It needs HTTPS (Vercel, or `localhost`); a laptop on the club Wi-Fi at `http://192.168…` cannot do push. The Admin
**Switches** card turns it off for everyone. The admin's feed of every activity line stays on ntfy (below).

## Phone notifications

Everything that lands in the Admin activity log (results, pairings, challenges, new tournaments, sign-ins…) can be
pushed to your phone through [ntfy](https://ntfy.sh), a free open-source push service with no account.

1. Install the ntfy app (iOS or Android) and subscribe to a topic with a long random name, e.g.
   `chess-club-7f3k9q2m`. The name is the only secret: anyone who knows it can read along.
2. Set `NTFY_TOPIC` to that name (Vercel: Settings → Environment Variables, locally `.env.local`) and redeploy or
   restart. The activity card on the Admin page shows *Phone: on* once the server sees it.
3. Each notification carries the club name as title, the log line as text, a tag telling whether the admin or a
   member did it, and opens the activity log when tapped. Sending happens after the response is out and never blocks
   or fails an action; an unreachable ntfy is only noted in the server log.

Self-hosted ntfy: set `NTFY_URL` to its address. Empty `NTFY_TOPIC` switches the feature off.

## Slack channel

Challenge news can go to one Slack channel, so the club sees who plays whom: a new challenge, an agreed game (date,
place, time control or session length) and the result. Declined, withdrawn and rescheduled challenges, notes and
anything else stay in the app.

1. In Slack create an app for your workspace (api.slack.com/apps → *Create New App* → *From scratch*), open
   *Incoming Webhooks*, switch it on and *Add New Webhook to Workspace*, then pick the channel. In a company
   workspace a Slack admin may have to approve the app.
2. Copy the webhook address (`https://hooks.slack.com/services/…`) into `SLACK_WEBHOOK_URL` (Vercel: Settings →
   Environment Variables) and redeploy. Treat it like a password: anyone who has it can post to that channel.
3. The *Slack channel* switch on Admin turns the posts on and off. Posts are in the club language and never block or
   fail an action; an unreachable Slack is only noted in the server log. Only Slack's own webhook host is accepted.

## Security

- **Admin password** – salted scrypt hash; the signed httpOnly cookie is bound to that hash, so changing the password
  signs every other admin device out.
- **Member code** – optional shared code for the whole club, like a Wi-Fi password. Devices are remembered for 90 days;
  a new code signs everyone out.
- **Player PIN** – four digits per player; only that device (or the admin) can touch that player's results and profile.
  Devices without a claimed player are guests: every organising action is refused server-side, not only hidden.
- **Brute-force brake** – five wrong tries lock a PIN, password or code for ten minutes, twice as long after each further lock.
- **Sign out everyone** – rotates the cookie secret; every device signs in again.
- **Headers** – Content-Security-Policy, frame and sniffing protection, referrer and permissions policies, `noindex`.
- **Recovery** – set `ADMIN_RESET_TOKEN`, open `/admin` → *Forgot the password?*, set a new admin password, then
  remove the variable. Locally you can also delete the hash field from `data/db.json`.

## What it is not

- **Not a chess server.** It records results, not moves. No board, no clock, no engine.
- **Not a federation tool.** No DWZ, Elo or FIDE reporting, no PGN export.
- **Not multi-club.** One installation is one club. Run a second instance with another `CHESS_DATA_DIR` for another club.
- **Not a messenger.** Challenges let two members agree on a date, but nothing is pushed or mailed: people see what
  waits for them when they open the site (a badge in the header), or via the calendar file they can download.

## Development

```bash
bun test                 # unit tests in src/lib/__tests__
bun run e2e              # browser tests (Playwright) against a seeded instance on port 3001; uses the installed Chrome
bunx tsc --noEmit
bun run lint
bun run build

# a second, isolated instance with its own data and build folder
CHESS_DATA_DIR=.demo-data NEXT_DIST_DIR=.next-e2e bun run dev -- -p 3001
```

Next.js 16 (App Router, server components and actions), Bun, Tailwind v4, `@neondatabase/serverless` and `qrcode`.
The domain logic (`src/lib`: Elo, pairing, knockout, standings, seasons, reset, merge, health, lockout, tokens) is pure
TypeScript with unit tests; pages and actions are thin on top of it. `CLAUDE.md` documents the conventions, and
`.claude/skills/` holds repo-specific skills for Claude Code (`check`, `seed-demo`, `inspect-db`, `new-action`,
`new-page`, `write-test`).

## License

[MIT](LICENSE)
