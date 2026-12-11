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
```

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

The code is in place. Worldle's landing-page cards are present but `hidden`
until these steps are done.

1. **Discord app:** create a "Worldle" application in the Developer Portal. Enable
   the bot, then enable Activities (Web platform) and add the URL mapping
   `playmidnightpuzzles.com/worldle`.
2. **Secrets:** add `WORLDLE_BOT_TOKEN`, `WORLDLE_CLIENT_ID` and
   `WORLDLE_CLIENT_SECRET` to `.env` on the server (and locally to test).
3. **Client ID in code:** put the client ID in the `discord-client-id` meta tag
   in `web/worldle/index.html` (empty until then, which forces anonymous mode)
   and in the "Add to Discord" link in `web/landing/index.html` (replace
   `WORLDLE_CLIENT_ID`).
4. **Commands:** `npm run deploy:worldle` (once, or whenever commands change).
5. **nginx:** add the `/worldle` redirect and `location /worldle/` →
   `http://localhost:3005/` blocks (same shape as the other games), then
   `nginx -t && systemctl restart nginx`.
6. **PM2:** after `git pull && npm run build`, start `worldle` and `worldle-web`
   (commands above), then `pm2 save`.
7. **Landing page:** add `web/landing/assets/worldle_logo.png`, remove `hidden`
   from the Worldle bot card and leaderboard card, and change "Four nocturnal
   friends" to "Five".
