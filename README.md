# Max Mode List

A GitHub-Pages-hosted max mode list with two lists (Median / Absolute), leaderboards (per list + combined), packs, changelog, titles, Discord login with an admin-approved waiting list, and an admin panel.

GitHub Pages only serves static files, so the accounts and data live in a free **Supabase** project (login, database, security rules). The website itself is plain HTML/CSS/JS in this repo.

## Setup (about 15 minutes)

### 1. Supabase project
1. Create a free project at https://supabase.com.
2. **SQL Editor → New query** → paste all of `supabase/schema.sql` → **Run**.
3. **Project Settings → API**: copy the *Project URL* and the *anon public* key into `js/config.js`.
   (Never use the `service_role` key.)

### 2. Discord login
1. https://discord.com/developers/applications → **New Application** → **OAuth2**.
2. Add this redirect: `https://<your-project-ref>.supabase.co/auth/v1/callback`
3. Copy the Client ID and Client Secret.
4. Supabase → **Authentication → Providers → Discord** → enable, paste the ID and secret.

### 3. Host on GitHub Pages
1. Create a GitHub repo and upload everything in this folder.
2. **Settings → Pages** → Deploy from branch → `main` / root.
3. Your site is at `https://<username>.github.io/<repo>/`.
4. Supabase → **Authentication → URL Configuration**: set *Site URL* to that address and add it under *Redirect URLs*.

### 4. Create your admin account
1. Supabase → **Authentication → Users → Add user**: enter your admin email and a **new, strong password** (tick *Auto Confirm*).
2. Run this in the SQL Editor (edit the email):
   ```sql
   update public.profiles set role = 'admin'
    where id = (select id from auth.users where email = 'gamingplant58@gmail.com');
   ```
3. On your site, log in with Discord first, then open **Settings** (top right) and use the *Admin login* form there. The Admin login only appears after a Discord login.
4. Recommended: **Authentication → Providers → Email** → turn off *Allow new users to sign up* so only Discord logins (and your admin) can create accounts.

> **Why the admin password isn't in the code:** this repo is public, so anything written in it — including a password or its hash — can be read and cracked by anyone. Supabase stores the password securely and the database rules decide who is an admin, so the login works without a secret ever being in the repo.

## Using the site
- **Waiting list:** anyone who logs in with Discord lands on a waiting page. In **Admin → Users**, click *Whitelist* to let them in. Only whitelisted players can submit completions.
- **Modes:** Admin → Modes. Set name, creator, list, position, **skill points** (difficulty), **RNG 0–10**, thumbnail and video. Moving or inserting a mode shifts everything else automatically.
- **Thumbnails:** paste any image URL, or commit images to the `images/` folder and enter `images/name.png`.
- **Submissions:** players submit a proof link on a mode; approve in Admin → Submissions. Approved completions earn the mode's skill points.
- **Packs:** Admin → Packs. Pick the modes in the pack, a reward text and optional reward points. Completing every mode shows the pack as complete and awards the points.
- **Changelog:** Admin → Changelog. Pick Placed / Moved / Swapped, type mode X and click **Auto-fill** (it fills the neighbours and who gets pushed out of the Main/Extended lists), then **Generate text**, edit if you like, and post. Examples of what it produces:
  - `X has been placed at #12, above Y and below Z (pushing W out of the Main List (Top 75) and U out of the Extended List (Top 150)).`
  - `X has been moved to #5, above Y and below Z.`
  - `X has been swapped with Y, with X now sitting above Y.`
- **Titles:** Admin → Titles to create them, then give them to players from Admin → Users.
- **Site:** Admin → Site for name, tagline, logo, Discord invite, About text, and the Main/Extended cutoffs (75 / 150 by default).

## Points
- Mode completion = the mode's **skill points**. RNG (0–10) is shown on every mode as its luck rating.
- Median / Absolute leaderboards count that list's completions (plus pack rewards for that list). Combined adds both, plus pack rewards set to "Combined board only".

## Notes
- Anyone can *view* the lists; logging in is needed to submit.
- A mode's list can't be changed after creation (delete and re-add instead).
