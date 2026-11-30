# Askesis

Askesis is the Stoics' word for daily practice. This app is a habit tracker that also tells you when it's time to start.

It runs in the Windows system tray. Every day at 10:30 it nudges you through a focus block:

1. Work, 30 minutes
2. Academic reading, 30 minutes
3. PhD, 30 minutes

Each nudge is a Windows notification with a **Start** button. Clicking it starts a timer, and when the timer ends the habit is checked off and the next one is offered. If you ignore a nudge, it reminds you twice more, 15 minutes apart, then stays quiet. A habit you've already checked off is never nudged.

The tracker page at http://127.0.0.1:8730 has your eleven habits in a weekly grid, like the paper sheet. Click a cell to check it off. Any habit can be timed with its ▶ button.

Blocking distractions is left to [Freedom](https://freedom.to). Set up a recurring Freedom session for the same days and times as the block, with Locked Mode on.

## Setup

Needs Python 3.11 or newer on Windows 10 or 11.

```powershell
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
```

Start it without a console window:

```powershell
.venv\Scripts\pythonw.exe askesis.pyw
```

To start it whenever you sign in to Windows, run `.\install-startup.ps1`. That adds a shortcut to your Startup folder. Delete the shortcut to undo it.

## Settings

Open **Block settings** on the tracker page to change the start time, the days, each habit's minutes, the reminders and the time nudges stop for the day (17:00 by default).

## Data

Your history is saved to `%APPDATA%\Askesis\data.json`. Set the `ASKESIS_DATA` environment variable to keep it somewhere else.

## Tests

```powershell
.venv\Scripts\python -m unittest
```
