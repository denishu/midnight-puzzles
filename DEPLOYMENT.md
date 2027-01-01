# Midnight Puzzles — VPS Deployment Guide

## Stack

- Hetzner CX23 VPS, Ubuntu 22.04, Nuremberg
- Node.js 20, PM2, nginx, Let's Encrypt SSL
- Domain on Namecheap, pointing to Hetzner IP via A records

---

## Initial Server Setup

```bash
apt update && apt upgrade -y
curl -fsSL https://deb.nodesource.com/setup_20.x | bash - && apt install -y nodejs
npm install -g pm2
apt install -y nginx
```

---

## Deploy Code

```bash
git clone https://github.com/denishu/midnight-puzzles.git
cd midnight-puzzles
npm install
npm run build
```

**Important:** `tsc` only compiles `.ts` files. Any non-TypeScript assets (`.sql`, `.json`, data files) must be manually copied to `dist/`:

```bash
cp core/storage/schema-sqlite.sql dist/core/storage/schema-sqlite.sql
cp core/storage/schema.sql dist/core/storage/schema.sql
```

Large data files not in git (GloVe vectors, precomputed rankings) must be copied from your local machine via scp:

```bash
scp data/dictionaries/vectors-840b.bin root@YOUR_IP:/root/midnight-puzzles/data/dictionaries/
scp data/dictionaries/rankings-840b.json root@YOUR_IP:/root/midnight-puzzles/data/dictionaries/
scp data/dictionaries/semantic-vectors.txt root@YOUR_IP:/root/midnight-puzzles/data/dictionaries/
# Semantle "abtt" data set (filler-word fix); see "Semantle data sets" below
scp data/dictionaries/vectors-840b-abtt.bin root@YOUR_IP:/root/midnight-puzzles/data/dictionaries/
scp data/dictionaries/rankings-840b-abtt.json root@YOUR_IP:/root/midnight-puzzles/data/dictionaries/
```

### Semantle data sets

Semantle loads one consistent set of vectors, rankings and map angles:

| Set | Files | Cold/tepid cut-off |
|---|---|---|
| `abtt` | `vectors-840b-abtt.bin`, `rankings-840b-abtt.json`, `semantle-angles-abtt.bin`, `semantle-wordclass.bin` | 15.5% |
| `legacy` | `vectors-840b.bin`, `rankings-840b.json`, `semantle-angles.bin` | 25% |

It uses `abtt` when that set's vectors, rankings and word-class file are all
present, otherwise `legacy`. The angle and word-class files are in git; the
vectors and rankings must be scp'd (above). Check which set loaded with
`pm2 logs semantle-web`: the startup line says `data set "abtt"` or `"legacy"`.

- **Switching over:** guesses keep the rank they were scored with, so switch
  just **after 00:00 UTC** (new puzzle, few guesses yet): scp the two files,
  then `pm2 restart semantle semantle-web`. Until the files are there, pulling
  new code changes nothing.
- **Rolling back:** add `SEMANTLE_DATA=legacy` to `.env` and
  `pm2 restart semantle semantle-web`. No code change or file deletion needed.
- **Rebuilding the data** (local): `build-wordclass.ts`, `build-vectors-abtt.ts`,
  `precompute-rankings.ts --abtt`, then `build-angles.ts --abtt`, all in
  `scripts/semantle/`.

The Discord SDK bundle (`web/*/dist/discord-sdk.js`) is **built automatically** by
`npm run build` — the `build` script runs `tsc && npm run build:sdk`, which bundles
`web/travle/discord-sdk.js` with Vite and copies the result to every game. As long
as you run `npm run build` on the server (or anywhere the repo + devDependencies are
installed), the bundle is regenerated from source and can never go stale.

> Requires `vite` (a devDependency). If the server was set up with `npm install
> --omit=dev`, run `npm install` first so the build tooling is present.

Only if you build the frontend on a **different** machine than the server do you need to
copy the bundles over manually:

```bash
scp web/travle/dist/discord-sdk.js root@YOUR_IP:/root/midnight-puzzles/web/travle/dist/
scp web/semantle/dist/discord-sdk.js root@YOUR_IP:/root/midnight-puzzles/web/semantle/dist/
scp web/duotrigordle/dist/discord-sdk.js root@YOUR_IP:/root/midnight-puzzles/web/duotrigordle/dist/
scp web/betweenle/dist/discord-sdk.js root@YOUR_IP:/root/midnight-puzzles/web/betweenle/dist/
scp web/worldle/dist/discord-sdk.js root@YOUR_IP:/root/midnight-puzzles/web/worldle/dist/
```

Worldle's data (`data/geography/countries.json`, `data/geography/shapes/`,
`web/worldle/flags/`) is committed to git and read from the project root, so it
needs no copying. The raw downloads in `data/raw/` are only needed to rebuild it.

> If you edit `web/*/app-game.js` to import a new SDK export, bump the `?v=` query on the
> `discord-sdk.js` import (and the `app-game.js?v=` tag in `index.html`) so browsers fetch
> the fresh bundle instead of a cached copy.

---

## Environment Variables

```bash
cp .env.example .env
nano .env  # fill in real values, set NODE_ENV=production
```

---

## Database Migration

```bash
npm run migrate
```

The migration runs automatically on process startup, but you can run it manually if needed.

---

## TypeScript Path Fix

- Use `process.cwd()` instead of `__dirname` when resolving paths to data files. `__dirname` in compiled JS points to `dist/` not the project root. `process.cwd()` resolves to wherever PM2 is launched from — always launch PM2 from the project root.
- Make sure `web/**/*.ts` is in `tsconfig.json` include array or web server files won't compile.

---

## PM2 Process Management

### Start processes

```bash
pm2 start dist/bot/semantle-bot.js --name semantle
pm2 start dist/bot/travle-bot.js --name travle
pm2 start dist/bot/duotrigordle-bot.js --name duotrigordle
pm2 start dist/bot/betweenle-bot.js --name betweenle
pm2 start dist/bot/worldle-bot.js --name worldle
pm2 start dist/web/semantle/server.js --name semantle-web
pm2 start dist/web/travle/server.js --name travle-web
pm2 start dist/web/duotrigordle/server.js --name duotrigordle-web
pm2 start dist/web/betweenle/server.js --name betweenle-web
pm2 start dist/web/worldle/server.js --name worldle-web
```

### Save and enable startup

```bash
pm2 save
pm2 startup  # run the output command it gives you
```

### Useful commands

```bash
pm2 logs NAME --lines 20
pm2 restart NAME
pm2 list
```

---

## nginx Config

Located at `/etc/nginx/sites-available/midnightpuzzles`, symlinked to `sites-enabled`.

Each game needs two blocks — a redirect and a proxy:

```nginx
location = /semantle {
    return 301 /semantle/;
}

location /semantle/ {
    proxy_pass http://localhost:3001/;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection 'upgrade';
    proxy_set_header Host $host;
    proxy_cache_bypass $http_upgrade;
}
```

Ports: semantle `3001`, travle `3002`, duotrigordle `3003`, betweenle `3004`, worldle `3005`.

Landing page served from:

```nginx
location / {
    root /root/midnight-puzzles/web/landing;
    index index.html;
}
```

**Fix 403 errors:** nginx runs as `www-data` and can't read files under `/root` by default. Fix permissions:

```bash
chmod 755 /root
chmod -R 755 /root/midnight-puzzles/web/landing
chmod -R 755 /root/midnight-puzzles/web/landing/assets
```

Test and restart nginx:

```bash
nginx -t
systemctl restart nginx
```

---

## SSL

```bash
apt install -y certbot python3-certbot-nginx
certbot --nginx -d playmidnightpuzzles.com -d www.playmidnightpuzzles.com
```

DNS must have propagated before certbot will work. After adding A records on Namecheap, wait at least 15 minutes.

---

## DNS on Namecheap

Advanced DNS → Add two A records:

| Host | Value |
|------|-------|
| `@` | Hetzner IP |
| `www` | Hetzner IP |

---

## Discord Developer Portal

Register Activity URLs under URL Mappings for each app:

- `playmidnightpuzzles.com/semantle`
- `playmidnightpuzzles.com/travle`
- `playmidnightpuzzles.com/duotrigordle`
- `playmidnightpuzzles.com/betweenle`
- `playmidnightpuzzles.com/worldle`

---

## Deploying Updates

```bash
git pull
npm run build   # tsc + regenerates & copies the Discord SDK bundle to every game
# Re-copy any non-TypeScript assets (.sql, data files) if changed
pm2 restart all
```

> `npm run build` now rebuilds the frontend SDK bundle automatically, so a wrapper change
> in `discord-sdk.js` can't ship against a stale bundle. If you added/renamed an SDK export
> consumed by `app-game.js`, also bump the `?v=` cache-busters (see the frontend-assets note
> above) so clients fetch the new bundle.

---

## Launching Worldle (one-time)

**Status: done (December 2026).** Kept as a record and as a template for the
next game; the Discord gotchas below apply to any new app.

### Done (Discord app + local testing)

- [x] **Discord app** "Worldle" created (client ID `1581733951133974709`).
- [x] **Bot token** copied from the **Bot** tab (Reset Token). Not the Public Key
      on General Information: that is a single 64-character string with no dots,
      and Discord answers 401 Unauthorized.
- [x] **Invite** with `permissions=51200` (Send Messages + Embed Links + Attach
      Files). Attach Files is needed for the silhouette image; the other bots use
      `18432`. Use Slash Commands / Use Embedded Activities aren't needed.
- [x] **Activities enabled** (Activities → Settings, Web platform) and **Save
      Changes** clicked. Until it's saved, Discord has no "Launch" entry-point
      command and there's no launch button.
- [x] **OAuth2 → Redirects** has `https://127.0.0.1`. Without a redirect, Discord
      asks the player to authorize the app on every launch.
- [x] **Client ID in code:** `web/worldle/index.html` meta tag and the hidden
      "Add to Discord" link in `web/landing/index.html`.
- [x] **Commands registered** with `npm run deploy:worldle`. Commands live in
      Discord, not on the server, so this doesn't need re-running there.

### On the Hetzner box (done)

1. **Stop the local bot and tunnel first.** Two bot processes on the same token
   both answer every command (errors) and both post the daily message.
2. **Pull and build:**
   ```bash
   git pull
   npm install      # package-lock changed
   npm run build    # also copies the Discord SDK bundle to web/worldle/dist
   ```
   Worldle's data (`countries.json`, shapes, flags) is in git; nothing to scp.
3. **Secrets:** add `WORLDLE_BOT_TOKEN`, `WORLDLE_CLIENT_ID` and
   `WORLDLE_CLIENT_SECRET` to the server's `.env` (same values as local).
4. **nginx:** add to `/etc/nginx/sites-available/midnightpuzzles`, then
   `nginx -t && systemctl reload nginx`:
   ```nginx
   location = /worldle { return 301 /worldle/; }
   location /worldle/ {
       proxy_pass http://localhost:3005/;
       proxy_http_version 1.1;
       proxy_set_header Upgrade $http_upgrade;
       proxy_set_header Connection 'upgrade';
       proxy_set_header Host $host;
       proxy_cache_bypass $http_upgrade;
   }
   ```
5. **PM2:**
   ```bash
   pm2 start dist/bot/worldle-bot.js --name worldle
   pm2 start dist/web/worldle/server.js --name worldle-web
   pm2 save
   ```
6. **Check:** `curl https://playmidnightpuzzles.com/worldle/health` returns
   `{"status":"ok",...}`.

### Developer Portal (done)

7. **URL mapping:** change the `/` target from the `trycloudflare.com` host to
   `playmidnightpuzzles.com/worldle`.
8. **Fully quit Discord** (system tray icon → Quit Discord) and reopen it. Closing
   the window or Ctrl+R doesn't always reload an app's Activity settings. Browser
   Discord can keep a failed launch cached; a private window avoids that.

### Going public (done)

9. **Landing page:** logo at `web/landing/assets/worldle_logo.png`, cards
   un-hidden, "Five nocturnal friends". To stage a future game's cards, add
   `hidden` to its bot card and leaderboard card; the leaderboard script skips
   hidden cards. Use a logo with margin around the art, because the leaderboard
   and avatar crops are round.
10. **Bot profile:** avatar and banner (680×240 or larger at 17:6; keep the
    bottom-left clear for the avatar) set in the Developer Portal.

---

## Bot guess-overwrite fix (Betweenle, Travle, Worldle) — deployed

The bots used to keep each player's game in memory, so a slash-command guess
made after an Activity guess saved the stale copy over the database and wiped
the Activity guess. They now read the database on every command. Deployed with
`pm2 restart betweenle travle` (Worldle shipped with the fix).
