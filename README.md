# Askesis

Askesis is the Stoics' word for daily practice. This app is a habit tracker that also tells you when it's time to start.

Each person has their own account at https://akesisapp.com with their own habits, history and daily focus block. Every day at the block's start time, Askesis nudges you through the habits in it, one after another. Each nudge has a **Start** button. Clicking it starts a timer, and when the timer ends the habit is checked off and the next one is offered. If you ignore a nudge, it reminds you twice more, 15 minutes apart, then stays quiet. A habit you've already checked off is never nudged.

The tracker page has your habits in a weekly grid, like a paper habit sheet. Click a cell to check it off. Any habit can be timed with its ▶ button, and a running timer can be paused and resumed.

## Inviting someone

Only invited people can use Askesis. As the admin, open **People** at the bottom of the tracker page, type their email address and click **Invite**.

Then tell them to go to https://akesisapp.com and enter that email. Cloudflare emails them a one-time code; they type it in, and their account is set up on the spot. A sign-in lasts a month on each device.

New accounts start with five habits (Read, Exercise, Meditate, Journal, Walk) and an empty daily block, so there are no nudges until they choose some. Each person changes their own habits under **Your habits** and their block under **Daily block**.

**People** also shows who has joined and when they were last on. **Remove** deletes that person's account and all of their tracker data. An invite that hasn't been used yet can be cancelled the same way.

Anyone who isn't invited can still get a sign-in code, but after signing in they only see a page saying they need an invite.

## Notifications

Nudges reach you two ways. Turn on whichever suit your devices; you can use several at once. Open **Notifications** on the tracker page to set them up, see which devices get them, and remove any. **Send a test notification** sends one to every device you've set up.

**iPhone or iPad** (iOS 16.4 or later). Notifications only work from the home screen app:

1. Open https://akesisapp.com in Safari and sign in.
2. Tap the Share button, then **Add to Home Screen**.
3. Open Askesis from the home screen, sign in again if asked, and open **Notifications**.
4. Tap **Turn on notifications** and allow them.

**Android phone.** Open https://akesisapp.com in Chrome, open **Notifications** and tap **Turn on notifications**. Adding it to the home screen (menu, then **Add to Home screen**) is optional.

**Mac or PC browser.** Open https://akesisapp.com in Chrome, Edge, Firefox or Safari, open **Notifications** and click **Turn on notifications**. They arrive while the browser is running, even with no Askesis tab open. On a Mac, also allow notifications for the browser in System Settings > Notifications.

**Windows app.** The tray app plays a loud chime with each nudge and works with no browser open. It needs Python 3.11 or newer.

1. Get this folder onto the PC and set it up:
   ```powershell
   python -m venv .venv
   .venv\Scripts\pip install -r requirements.txt
   ```
2. On the tracker page, open **Notifications**, name the PC under **Windows app** and click **Connect a Windows PC**. Copy the key it shows; it's only shown once.
3. Run this and paste the key when it asks:
   ```powershell
   .venv\Scripts\python -m askesis.connect
   ```
4. Start it with `.venv\Scripts\pythonw.exe askesis.pyw`. To start it whenever you sign in to Windows, run `.\install-startup.ps1`.

The key is kept in Windows Credential Manager and the address in `%APPDATA%\Askesis\cloud.json`. Removing the PC under **Notifications** cuts it off straight away.

A PC connected before accounts existed used a shared Cloudflare token, which no longer works. The app says so when it starts; make a key and run `askesis.connect` again.

## Matching Freedom schedule

Askesis nudges, but it doesn't block anything. Blocking is left to [Freedom](https://freedom.to), and Askesis can't start a Freedom session itself, so the two only line up if Freedom has a schedule that matches the block.

Set up one recurring session in Freedom, in the Windows app or on the freedom.to dashboard:

| Freedom setting | Set it to |
| --- | --- |
| Start | The block's start time (10:30 by default) |
| End | The time shown under **Daily block** as "The block ends at..." |
| Days | The same days ticked under **Daily block** |
| Blocklist | The sites and apps that pull you away, such as YouTube, eBay and Instagram |
| Locked Mode | On, so the session can't be ended early |

**Update Freedom whenever you change the block.** Moving the start time, adding or removing a habit, or changing a habit's minutes all move the end time, and Freedom won't know. With Locked Mode on, a session that's already running can't be changed, so make the change before the next block starts.

## Settings

Open **Daily block** on the tracker page to change the start time and days, and to reorder the habits in the block, set each one's minutes, or add and remove habits. The same panel sets the reminders, the time nudges stop for the day (17:00 by default), your time zone, and whether the Windows app plays its chime. After saving, update your [Freedom schedule](#matching-freedom-schedule) to match.

**Your habits** adds, renames, reorders and removes habits. Renaming keeps a habit's check marks. Removing one hides it from the tracker and the block; adding a habit with the same name later brings its history back.

## How it's put together

- **Cloudflare.** A Worker in `cloud/` serves the page and API, keeps everyone's data in a D1 database and runs the nudge rules for each person every minute. Nudges go out by web push (`cloud/src/push.js`, received by `web/sw.js`) and through an outbox the Windows apps collect from every 20 seconds.
- **Sign-in.** Cloudflare Access emails the sign-in code. The Worker checks Access's signed token on every request, reads the email from it and only lets invited emails in. Paths under `/public/` (icons and the phone install file) and `/api/device/` (the Windows app, which uses its own key) skip Access.
- **Local.** If the tray app isn't connected to an account, it runs everything itself for one person: the page at http://127.0.0.1:8730, the nudge rules and the data in `%APPDATA%\Askesis\data.json`.

The nudge rules exist twice, in `askesis/core.py` and `cloud/src/core.js`. The tests in `tests/` and `cloud/test/` cover the same cases, so change both together.

## Cloudflare setup

From `cloud/`, after `npm install`:

```powershell
npx wrangler d1 migrations apply askesis --remote
npx wrangler deploy
```

Web push needs a key pair. `node ../tools/make_vapid_keys.mjs` makes one, stores the private half as the `VAPID_PRIVATE_KEY` secret without printing it, and prints the public half for `VAPID_PUBLIC_KEY` in `wrangler.jsonc`. A new pair turns off notifications on every device until they're turned on again.

The Worker refuses every request until Access is set up. In the Cloudflare dashboard, under Zero Trust > Access controls > Applications:

1. A self-hosted application for `akesisapp.com` with one **Allow** policy that includes **Everyone**. Askesis decides who's invited. The session duration is 1 month.
2. A second self-hosted application for `akesisapp.com/public` and `akesisapp.com/api/device` with one **Bypass** policy that includes **Everyone**.
3. The team domain (for example `https://yourteam.cloudflareaccess.com`) and the first application's **AUD tag** go in `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in `cloud/wrangler.jsonc`. `ADMIN_EMAILS` lists who can invite people.

## Tests

```powershell
.venv\Scripts\python -m unittest
cd cloud; node --test
```

`tools/gates/` has the larger checks: the push encryption against Node's own crypto, the database migration, and a run of the Worker on this PC as three different people (`check-multiuser-e2e.mjs`).

To try the Worker on this PC, run `npx wrangler dev --test-scheduled` in `cloud/` with `DEV_SKIP_ACCESS=1` in `cloud/.dev.vars`. Requests then sign in as whatever email is in an `X-Dev-Email` header. That file is git-ignored and never deployed.
