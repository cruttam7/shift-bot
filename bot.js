// Shift bot: watches Humanforce Shift Bidding and bids when you tap on your Apple Watch.
// Modes:  node bot.js scout   -> logs in, saves screenshots + page structure to ./scout
//         node bot.js watch   -> during the active window, checks every CHECK_SECONDS
//
// Logs never print shift details (this repo is public). Details go only to ntfy.

import { chromium } from 'playwright';
import fs from 'node:fs';

const HF_BASE = process.env.HF_BASE || 'https://southerncrosscare.humanforce.com';
const USER = process.env.HF_USERNAME;
const PASS = process.env.HF_PASSWORD;
const TOPIC = process.env.NTFY_TOPIC;
const CHECK_SECONDS = Number(process.env.CHECK_SECONDS || 90);
const MAX_RUN_MIN = 660; // covers the longest window (10h) in one run
const STATE = 'state.json'; // saved login cookies, so we don't log in every run

// Active windows, Adelaide local time. 0 = Sunday.
const WINDOWS = {
  weekend: { days: [0, 6], start: 5, end: 15, filter: () => true },
  weekday: { days: [1, 2, 3, 4, 5], start: 8, end: 14, filter: isAfternoon },
};

// Filled in after the scouting run (Claude sets these from the screenshots).
const SEL = {
  biddingUrl: null,      // e.g. HF_BASE + '/...'
  shiftRow: null,        // CSS selector for one shift in the list
  bidButton: null,       // selector, inside a row, for the Bid button
  confirmButton: null,   // selector for a confirm dialog button, if any
};

const log = (...a) => console.log(new Date().toISOString(), ...a);

/* ---------- time helpers ---------- */
function adelaideNow() {
  const s = new Date().toLocaleString('en-US', { timeZone: 'Australia/Adelaide' });
  return new Date(s);
}
function activeWindow() {
  const now = adelaideNow();
  const h = now.getHours() + now.getMinutes() / 60;
  for (const w of Object.values(WINDOWS)) {
    if (w.days.includes(now.getDay()) && h >= w.start && h < w.end) return w;
  }
  return null;
}
function isAfternoon(shift) {
  // Afternoon shift = starts at or after 12:00. Adjusted after scouting if needed.
  const m = /(\d{1,2}):(\d{2})\s*(am|pm)?/i.exec(shift.label || '');
  if (!m) return false;
  let h = Number(m[1]);
  if (m[3]) h = (h % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0);
  return h >= 12;
}

/* ---------- ntfy ---------- */
async function push(title, body) {
  if (!TOPIC) return;
  await fetch('https://ntfy.sh/' + TOPIC, {
    method: 'POST',
    body,
    headers: { Title: title, Priority: 'high', Tags: 'calendar' },
  }).catch(() => {});
}
let cmdSince = Math.floor(Date.now() / 1000);
async function bidRequested() {
  // Your Watch Shortcut posts "bid" to ntfy.sh/<NTFY_TOPIC>-cmd
  const r = await fetch(`https://ntfy.sh/${TOPIC}-cmd/json?poll=1&since=${cmdSince}`).catch(() => null);
  cmdSince = Math.floor(Date.now() / 1000);
  if (!r || !r.ok) return false;
  const lines = (await r.text()).trim().split('\n').filter(Boolean);
  return lines.some(l => {
    try { const j = JSON.parse(l); return j.event === 'message' && /^bid\b/i.test(j.message || ''); }
    catch { return false; }
  });
}

/* ---------- Humanforce ---------- */
async function login(page) {
  await page.goto(HF_BASE, { waitUntil: 'networkidle', timeout: 60000 });
  const pass = page.locator('input[type=password]').first();
  await pass.waitFor({ timeout: 30000 });
  const user = page.locator('input[type=email], input[type=text], input:not([type])').first();
  await user.fill(USER);
  await pass.fill(PASS);
  await Promise.all([
    page.waitForLoadState('networkidle').catch(() => {}),
    pass.press('Enter'),
  ]);
  await page.waitForTimeout(4000);
  if (await page.locator('input[type=password]').count()) {
    throw new Error('Still on login page (wrong password, or a one-time code is needed)');
  }
  log('Logged in');
}

async function readShifts(page) {
  if (!SEL.shiftRow) throw new Error('Selectors not set yet - run scout first');
  if (page.url().startsWith(SEL.biddingUrl)) await page.reload({ waitUntil: 'networkidle', timeout: 60000 });
  else await page.goto(SEL.biddingUrl, { waitUntil: 'networkidle', timeout: 60000 });
  const rows = page.locator(SEL.shiftRow);
  const n = await rows.count();
  const shifts = [];
  for (let i = 0; i < n; i++) {
    const label = (await rows.nth(i).innerText()).replace(/\s+/g, ' ').trim();
    shifts.push({ id: label, label, index: i });
  }
  return shifts;
}

async function bid(page, shift) {
  await page.goto(SEL.biddingUrl, { waitUntil: 'networkidle', timeout: 60000 });
  const row = page.locator(SEL.shiftRow).filter({ hasText: shift.label.slice(0, 40) }).first();
  await row.locator(SEL.bidButton).click();
  if (SEL.confirmButton) {
    await page.locator(SEL.confirmButton).first().click({ timeout: 10000 }).catch(() => {});
  }
  await page.waitForTimeout(3000);
}

/* ---------- modes ---------- */
async function scout() {
  fs.mkdirSync('scout', { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const snap = async (name) => {
    await page.screenshot({ path: `scout/${name}.png`, fullPage: true });
    fs.writeFileSync(`scout/${name}.html`, await page.content());
    const items = await page.$$eval('a,button,[role=button],[role=menuitem]', els =>
      els.map(e => `${e.tagName} | ${(e.innerText || '').trim().slice(0, 60)} | ${e.getAttribute('href') || ''}`));
    fs.writeFileSync(`scout/${name}-links.txt`, page.url() + '\n' + items.join('\n'));
  };
  try {
    await page.goto(HF_BASE, { waitUntil: 'networkidle', timeout: 60000 });
    await snap('1-login');
    if (/confirm you are human|captcha|verify you are/i.test(await page.content())) {
      log('Scout: human check shown - stopping (not bypassing it)');
      return;
    }
    await login(page);
    await snap('2-home');
    const link = page.getByText(/shift bid|bidding|open shifts|available shifts/i).first();
    if (await link.count()) {
      await link.click();
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.waitForTimeout(3000);
      await snap('3-bidding');
    } else {
      log('No Shift Bidding link found on home page');
    }
  } catch (e) {
    log('Scout error:', e.message);
    await snap('9-error').catch(() => {});
  } finally {
    await browser.close();
  }
}

async function watch() {
  if (!activeWindow()) { log('Outside active window - nothing to do'); return; }
  if (!SEL.shiftRow) { log('Waiting for Claude to set selectors from the scout run'); return; }
  const started = Date.now();
  const seen = new Set();
  let latest = null;
  let first = true;

  const browser = await chromium.launch();
  const context = await browser.newContext(fs.existsSync(STATE) ? { storageState: STATE } : {});
  const page = await context.newPage();
  await page.goto(SEL.biddingUrl, { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
  if (await page.locator('input[type=password]').count()) {
    await login(page);
  } else {
    log('Still logged in from last time');
  }
  await context.storageState({ path: STATE });

  while (activeWindow() && Date.now() - started < MAX_RUN_MIN * 60000) {
    const w = activeWindow();
    try {
      const shifts = (await readShifts(page)).filter(w.filter);
      for (const s of shifts) {
        if (seen.has(s.id)) continue;
        seen.add(s.id);
        if (!first) { // don't alert for shifts already listed when the run started
          latest = s;
          await push('New shift', s.label + '\nTap "Bid shift" on your Watch to bid.');
        }
      }
      first = false;
      log(`Checked: ${shifts.length} matching shift(s)`);

      if (await bidRequested()) {
        if (!latest) await push('Nothing to bid on', 'No new shift since this run started.');
        else {
          await bid(page, latest);
          await push('Bid sent ✅', latest.label);
          log('Bid placed');
          latest = null;
        }
      }
    } catch (e) {
      log('Check failed:', e.message);
      if (/login/i.test(e.message) || page.url().includes('login') || await page.locator('input[type=password]').count()) {
        await login(page).then(() => context.storageState({ path: STATE })).catch(() => {});
      }
    }
    await page.waitForTimeout(CHECK_SECONDS * 1000);
  }
  await browser.close();
  log('Run finished');
}

const mode = process.argv[2];
if (!USER || !PASS) { console.error('HF_USERNAME / HF_PASSWORD secrets missing'); process.exit(1); }
await (mode === 'scout' ? scout() : watch());
