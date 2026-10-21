# Putting Munshi on a server

Right now Munshi stops whenever the laptop sleeps. This guide moves it to a small server so it runs all day, every day.
It takes about 30 minutes, once. After that, an update is one command.

## What you need

| Thing | Where | Cost |
|---|---|---|
| A server (Ubuntu 24.04, 2 GB RAM) | DigitalOcean, **Bangalore (BLR1)** region | about $12 a month (~₹1,000) |
| Telegram bot token | @BotFather (you already have it) | free |
| Gemini API key | aistudio.google.com/apikey (you already have it) | free tier |
| Your Telegram user id | send any message to **@userinfobot** | free |

2 GB RAM runs voice notes with Whisper `small`. For the best voice accuracy (`large-v3-turbo`, the one on the laptop) pick the
4 GB server (~$24). Oracle Cloud's Always Free ARM server (12 GB) also works if it has capacity in Mumbai or Hyderabad.

## 1. Make the encryption key (on your laptop)

```bash
cd ~/Downloads/munshi && npm run keygen
```

Copy the `MUNSHI_DATA_KEY=…` line into **your password manager now**. Every khata and backup is locked with it. Lose the key and
nobody, including you, can open the data again.

## 2. Create the server (you click, in the browser)

1. cloud.digitalocean.com → **Create → Droplets**.
2. Region **Bangalore**. Image **Ubuntu 24.04 LTS**. Size **Basic → Regular → 2 GB / 1 CPU**.
3. Authentication: **SSH key** → add your laptop's key (`cat ~/.ssh/id_ed25519.pub`, or create one with `ssh-keygen -t ed25519`).
4. Turn on **Backups** if you want DigitalOcean's weekly disk copy too (adds 20%). Munshi already sends its own nightly backup to you.
5. **Create**, then copy the server's IP address.

## 3. Install Munshi on the server

```bash
ssh root@SERVER_IP
```

Then, on the server:

```bash
curl -fsSL https://get.docker.com | sh
ufw allow OpenSSH && ufw --force enable
git clone https://github.com/Shiwans/Munshi.git /opt/munshi && cd /opt/munshi
cp .env.example .env && nano .env
```

In `.env` fill in: `TELEGRAM_BOT_TOKEN`, `GEMINI_API_KEY`, `MUNSHI_DATA_KEY` (from step 1), `MUNSHI_ADMINS` (your Telegram id),
and on a 2 GB server `WHISPER_MODEL=small`. Leave `MUNSHI_ACCESS=invite`. Save with Ctrl+O, Enter, Ctrl+X.

```bash
chmod 600 .env
docker compose up -d --build
docker compose logs -f munshi
```

Wait for `Munshi on Telegram as @… · data encrypted · access invite`. Telegram also sends you "✅ Munshi started".
**Stop the laptop bot first** (Ctrl+C in its terminal): one bot token can only be polled from one place.

## 4. Move the hackathon khatas (optional)

On the laptop, encrypt the existing files with the same key, then copy them up:

```bash
cd ~/Downloads/munshi && npm run encrypt-existing
scp -r data/*.json root@SERVER_IP:/tmp/khata/
```

On the server:

```bash
docker compose cp /tmp/khata/. munshi:/var/munshi/data/
docker compose exec -u root munshi chown -R node:node /var/munshi
docker compose restart munshi && rm -rf /tmp/khata
```

## 5. Check it works (2 minutes)

- Send `/stats` to the bot from your account: you see traders, today's use, `encryption ON`.
- Send `/backup`: an encrypted `.mns` file arrives in your chat. That file is your off-site backup; one arrives every night at 02:30.
- Send `/invite 1 test` and open the link from another phone: it joins, a stranger without a link gets the polite "invite only" reply.
- `curl -s localhost:8080/healthz` on the server prints `{"ok":true,…}`.

## Everyday

| Do this | Command (on the server, in `/opt/munshi`) |
|---|---|
| See what it is doing | `docker compose logs -f --tail 50 munshi` |
| Update to the latest code | `git pull && docker compose up -d --build` |
| Restart | `docker compose restart munshi` |
| Stop | `docker compose stop munshi` |
| Turn on the Laya injection gate (needs 4 GB) | `docker compose --profile laya up -d` |

Outside alerts: add `http://SERVER_IP:8080/healthz` to a free uptime checker only if you open port 8080; simpler, the bot itself
messages you on errors, on the daily cap, on a low disk and on a failed backup.

## If something goes wrong

**Roll back an update**: `git log --oneline -5`, then `git checkout <previous-commit> && docker compose up -d --build`.
Data is on the `munshi` volume, so code roll-backs never touch khatas.

**Server lost or broken**: make a new server (steps 2–3, same `MUNSHI_DATA_KEY`), download the latest `munshi-backup-….mns`
from your Telegram chat, copy it to the server and run:

```bash
docker compose cp munshi-backup-2026-10-21.mns munshi:/tmp/b.mns
docker compose exec -u root munshi chmod 644 /tmp/b.mns
docker compose exec munshi node scripts/restore.js /tmp/b.mns --check   # proves the file and key work
docker compose exec munshi node scripts/restore.js /tmp/b.mns
```

**Practise this once a month** with `--check`: a backup you have never restored is only a hope.

## What is where

| | Path inside the container | On disk |
|---|---|---|
| Khatas (encrypted) | `/var/munshi/data/<id>.json` | docker volume `munshi` |
| Daily copies, 30 days | `/var/munshi/backups/<id>/<date>.json` | same volume |
| Deleted khatas, 30 days | `/var/munshi/trash/` | same volume |
| Invites, usage counters | `/var/munshi/data/_system/` | same volume |
| Whisper model | `/var/munshi/models/` | same volume (downloaded once) |
| Secrets | `/opt/munshi/.env` (chmod 600) | server only, never in git |
