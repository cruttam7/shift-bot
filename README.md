# shift-bot

Watches Southern Cross Care's Humanforce **Shift Bidding** page from a laptop at home and
sends a phone push (iPhone + Apple Watch, via the free ntfy app) and an email when a new shift appears.

- **Read only:** it never bids, accepts or changes anything in Humanforce.
- **Windows (Adelaide time):** weekends 5am-3pm, every shift; weekdays 8am-2pm, afternoon shifts only.
- **Every 60 seconds** inside those windows.
- **Why not GitHub Actions?** Humanforce asks cloud servers to confirm they're human, so it has to run from home internet.

Your login goes only in a `.env` file on your laptop. `.env` is in `.gitignore` and is never uploaded.

## Setup on Windows

1. Install Node.js LTS from nodejs.org.
2. Download this repo (Code > Download ZIP) and unzip it, for example to `Documents\shift-bot`.
3. In that folder, open PowerShell and run: `npm install` then `npx playwright install chromium`
4. Copy `.env.example` to `.env` and fill in your Humanforce login and ntfy topic.
5. Install the ntfy app on your iPhone and subscribe to the same topic.
6. Test: `node bot.js test` (alert only), then `node bot.js once` (one real check).
7. Run `powershell -ExecutionPolicy Bypass -File setup-windows.ps1` so it starts whenever you sign in.

Keep the laptop plugged in and set **Sleep** to **Never** when plugged in (Settings > System > Power).

If something goes wrong, screenshots are saved in the `debug` folder and the log is `logs\bot.log`.
