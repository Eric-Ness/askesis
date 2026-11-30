# Askesis

Askesis is the Stoics' word for daily practice. This app is a habit tracker that also tells you when it's time to start.

Every day at 10:30 it nudges you through a focus block:

1. Work, 30 minutes
2. Academic reading, 30 minutes
3. PhD, 30 minutes

Each nudge is a Windows notification with a **Start** button. Clicking it starts a timer, and when the timer ends the habit is checked off and the next one is offered. If you ignore a nudge, it reminds you twice more, 15 minutes apart, then stays quiet. A habit you've already checked off is never nudged.

The tracker page has your eleven habits in a weekly grid, like the paper sheet. Click a cell to check it off. Any habit can be timed with its ▶ button.

Blocking distractions is left to [Freedom](https://freedom.to). Set up a recurring Freedom session for the same days and times as the block, with Locked Mode on.

## How it's put together

There are two ways to run it. Both use the same page in `web/`.

- **Cloudflare (main).** The tracker lives at https://askesisapp.com, so it works from your phone too. A Worker in `cloud/` serves the page and API, keeps your data in a D1 database and checks timers and nudges every minute. Cloudflare Access handles sign-in. The Windows tray app collects notifications from it every 20 seconds and shows them.
- **Local.** If the tray app isn't connected to Cloudflare, it runs everything itself: the page at http://127.0.0.1:8730, the nudge rules and the data in `%APPDATA%\Askesis\data.json`.

The nudge rules exist twice, in `askesis/core.py` and `cloud/src/core.js`. The tests in `tests/` and `cloud/test/` cover the same cases, so change both together.

## Tray app setup

Needs Python 3.11 or newer on Windows 10 or 11.

```powershell
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
```

To connect it to the Cloudflare version, run this and paste in the Access service token:

```powershell
.venv\Scripts\python -m askesis.connect
```

The client ID is saved in `%APPDATA%\Askesis\cloud.json` and the secret in Windows Credential Manager. Delete `cloud.json` to go back to local mode.

Start it without a console window:

```powershell
.venv\Scripts\pythonw.exe askesis.pyw
```

To start it whenever you sign in to Windows, run `.\install-startup.ps1`. That adds a shortcut to your Startup folder. Delete the shortcut to undo it.

## Cloudflare setup

From `cloud/`, after `npm install`:

```powershell
npx wrangler d1 migrations apply askesis --remote
npx wrangler deploy
```

The Worker refuses every request until Access is set up. In the Cloudflare dashboard, under Zero Trust:

1. **Access > Applications > Add an application > Self-hosted.** Use the domain `askesisapp.com`. Add a policy that allows your email address. Add a second policy with the action **Service Auth** that includes the service token from step 2.
2. **Access > Service auth > Create service token.** Name it "Askesis tray". Copy the client ID and secret for `askesis.connect`.
3. Put your team domain (for example `https://yourteam.cloudflareaccess.com`) and the application's **AUD tag** into `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in `cloud/wrangler.jsonc`, then deploy again.

## Settings

Open **Block settings** on the tracker page to change the start time, the days, each habit's minutes, the reminders, the time nudges stop for the day (17:00 by default) and, on Cloudflare, your time zone.

## Tests

```powershell
.venv\Scripts\python -m unittest
cd cloud; node --test
```

To try the Worker on this PC, run `npx wrangler dev --test-scheduled` in `cloud/` with `DEV_SKIP_ACCESS=1` in `cloud/.dev.vars`. That file is git-ignored and never deployed.
