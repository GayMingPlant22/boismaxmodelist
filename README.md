# Max Mode List

Two lists (Median / Absolute), leaderboards (per list + combined), packs, changelog, titles, Discord login with an admin-approved waiting list, and an admin panel.

**Where things live**

| Part | Where |
|---|---|
| Website (HTML/CSS/JS) | this repo → GitHub Pages (or Cloudflare Pages) |
| API + Discord login + admin login | Cloudflare **Worker** (`worker/`) |
| Data (modes, users, packs, changelog…) | Cloudflare **D1** |
| Images (thumbnails, logo) | Cloudflare **R2** |

Everything below can be done in the Cloudflare and GitHub websites — no local tools required.

## Setup

### 1. Cloudflare database and image bucket
1. Cloudflare dashboard → **Storage & Databases → D1 → Create database** named `maxmode`. Copy its **Database ID**.
2. Open the database → **Console** → paste all of `worker/schema.sql` → run.
3. **R2 Object Storage → Create bucket** named `maxmode-images` (keep it private; the Worker serves the images).

### 2. Discord application
1. https://discord.com/developers/applications → **New Application** → **OAuth2**.
2. Add this redirect: `https://maxmode-api.<your-workers-subdomain>.workers.dev/auth/discord/callback` (you'll know the exact address after step 3; you can add it afterwards).
3. Copy the **Client ID** and **Client Secret**.

### 3. Deploy the Worker
Edit `worker/wrangler.toml`: set `SITE_URL` (your site address), `DISCORD_CLIENT_ID` and the D1 `database_id`.

Deploy either way:
- **From GitHub (recommended):** add repo secrets `CLOUDFLARE_API_TOKEN` (token template "Edit Cloudflare Workers") and `CLOUDFLARE_ACCOUNT_ID`, then push — `.github/workflows/deploy-worker.yml` deploys on every change inside `worker/`. Run it once manually from the **Actions** tab.
- **Or from a terminal:** `cd worker && npx wrangler deploy`.

Then set the **secrets** (dashboard → Workers → `maxmode-api` → **Settings → Variables and Secrets**, type *Secret*):

| Secret | Value |
|---|---|
| `DISCORD_CLIENT_SECRET` | from Discord |
| `JWT_SECRET` | any long random string (60+ characters) |
| `ADMIN_EMAIL` | your admin email |
| `ADMIN_PASSWORD_HASH` | run `node worker/hash-password.mjs "your NEW password"` and paste the output |

Finally put the Worker's address into `js/config.js` (`API_URL`) and finish the Discord redirect from step 2.

### Updating an existing database (only if you set it up before verifiers/game/both-lists existed)
Run these in the D1 console **before** deploying the new Worker, one statement at a time if it complains, and only the ones you haven't run yet. Fresh installs skip this, since `schema.sql` already includes everything.
1. `worker/migration.sql` (verifiers, game, both-lists)
2. `worker/migration-2.sql` (automatic points)

### 4. Publish the site
Repo **Settings → Pages** → deploy from `main` / root. (Or connect the repo to Cloudflare Pages.) Make sure `SITE_URL` in `wrangler.toml` matches this address exactly.

## Using the site
- **Login popup:** visitors see a Discord login popup on arrival (they can dismiss it and browse).
- **Waiting list:** new Discord logins land on a waiting page until you click *Whitelist* in **Admin → Users**. Only whitelisted players can submit completions.
- **Becoming admin:** log in with Discord → **Settings** → *Admin login*. The server checks the email and password and promotes *that Discord account* to admin. The form only works for someone already logged in with Discord, and failed attempts are rate-limited (5 per 15 minutes per IP).
- **Modes:** Admin → Modes. Name, **verifier**, **game**, list, position, **skill points override** (optional), **RNG 0–10**, thumbnail (paste a URL or **upload** — stored in R2), video, description.
  - **List = Both lists** adds the mode to the Median and Absolute lists at once, each with its own position. Details, verifier and points are shared, and finishing it counts for both lists (once in Combined).
  - **Verifier = player account:** a verifier name that matches a player's Discord name (capitals don't matter) is linked to that account automatically, and it earns the mode's points as a victor (shown as "verifier"). You can also pick the account yourself in the form. If nobody has that name yet, the name just shows, and it links as soon as that player logs in.
  - Inserting or moving a mode shifts the rest of the list.
  - Click a mode on the list to see its **game**, verifier, and every **victor**.
- **Submissions:** players submit a proof link; approve in Admin → Submissions. Approved completions earn the mode's skill points.
- **Packs:** pick modes, a reward text and optional reward points; finishing every mode completes the pack and awards the points.
- **Changelog:** pick Placed / Moved / Swapped, type mode X, **Auto-fill**, **Generate text**, edit, post. It produces e.g.
  `X has been placed at #12, above Y and below Z (pushing W out of the Main List (Top 75) and U out of the Extended List (Top 150)).`
  `X has been moved to #5, above Y and below Z.`
  `X has been swapped with Y, with X now sitting above Y.`
- **Titles:** create in Admin → Titles, give them in Admin → Users.
- **Site:** Admin → Site for name, tagline, logo, Discord invite, About text and the Main/Extended cutoffs (75 / 150).

## Points
Points come from the position on each list: **#1 = 2000**, and every place below is **3% lower** than the one above (#2 = 1940, #3 = 1882, #4 = 1825…). Change the 2000 and the 3% under Admin → Site.

To give one mode a different number, type it into **Skill points override** when editing the mode (leave it blank for automatic). Only that mode changes. Its neighbours keep whatever their own positions give them. An override stays with the mode if it moves, and clearing the box puts it back on the automatic value.

A completion earns the mode's points, and so does the verifier account. Every whitelisted player appears on the leaderboards, even with 0 points, together with their hardest maxmode beaten (the one worth the most points). Median/Absolute boards count that list (plus pack rewards for that list); Combined counts a both-lists mode once, plus "combined only" pack rewards. RNG (0–10) is shown on each mode as its luck rating and doesn't change the points.

## Security notes
- No password, key or secret is in this repo. The admin password is stored only as a salted hash in a Cloudflare secret.
- Revoke an admin: `npx wrangler d1 execute maxmode --remote --command "UPDATE users SET role='member' WHERE username='Name'"`.
- To change the admin password: make a new hash and replace the `ADMIN_PASSWORD_HASH` secret.
- After Discord login the site receives a login token in the address bar once, stores it in the browser and removes it from the URL. Tokens last 14 days.
- A mode's list can't be changed after creation (delete and re-add).
