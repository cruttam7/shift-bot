// Shift bot: watches Southern Cross Care's Humanforce Shift Bidding page from your
// home laptop and alerts you (phone push + email) when a new shift shows up.
//
// It only READS Humanforce. It never bids, accepts or changes anything.
//
//   node bot.js run     -> keeps running; checks every CHECK_SECONDS inside your windows
//   node bot.js once    -> one login + one check, then exits (good for testing)
//   node bot.js test    -> sends a test alert only, no Humanforce login
//
// Your login lives only in the .env file on your laptop. .env is in .gitignore,
// so it is never uploaded to GitHub. Logs never print shift details or your login.

import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
loadEnv(path.join(DIR, '.env'));

const HF_BASE = process.env.HF_BASE || 'https://southerncrosscare.humanforce.com';
const USER = process.env.HF_USERNAME;
const PASS = process.env.HF_PASSWORD;
const TOPIC = process.env.NTFY_TOPIC;           // ntfy app topic (push to iPhone + Watch)
const EMAIL = process.env.ALERT_EMAIL;          // email copy of each alert
const CHECK_SECONDS = Number(process.env.CHECK_SECONDS || 60);
const AFTERNOON_FROM = Number(process.env.AFTERNOON_FROM || 12); // weekday shifts starting at/after this hour
const SEEN_FILE = path.join(DIR, 'seen.json');
const DEBUG_DIR = path.join(DIR, 'debug');

// Check windows, Adelaide time. 0 = Sunday.
// Weekends: every shift, 5am-3pm. Weekdays: afternoon shifts only, checked 8am-2pm.
const WINDOWS = [
  { name: 'weekend', days: [0, 6], start: 5, end: 15, wants: () => true },
  { name: 'weekday', days: [1, 2, 3, 4, 5], start: 8, end: 14, wants: isAfternoon },
];

const log = (...a) => console.log(new Date().toLocaleString('en-AU', { timeZone: 'Australia/Adelaide' }), '|', ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- setup ---------- */
function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (line.trim().startsWith('#')) continue;
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (!(m[1] in process.env)) process.env[m[1]] = v;
  }
}

/* ---------- time ---------- */
function adelaideNow() {
  return new Date(new Date().toLocaleString('en-US', { timeZone: 'Australia/Adelaide' }));
}
function activeWindow() {
  const now = adelaideNow();
  const h = now.getHours() + now.getMinutes() / 60;
  return WINDOWS.find((w) => w.days.includes(now.getDay()) && h >= w.start && h < w.end) || null;
}
// Start hour of the first time in a shift's text, e.g. "2:30pm - 9:00pm" -> 14.5
function startHour(text) {
  const m = /\b(\d{1,2})[:.](\d{2})\s*(am|pm)?/i.exec(text || '');
  if (!m) return null;
  let h = Number(m[1]);
  if (m[3]) h = (h % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0);
  return h + Number(m[2]) / 60;
}
function isAfternoon(shift) {
  const h = startHour(shift.time);
  return h === null ? true : h >= AFTERNOON_FROM; // unknown time: alert rather than miss it
}

/* ---------- alerts ---------- */
async function alert(title, body, { urgent = true } = {}) {
  if (!TOPIC) { log('NTFY_TOPIC not set, so no alert was sent'); return false; }
  const headers = { Title: title, Priority: urgent ? 'high' : 'default', Tags: 'calendar', Click: HF_BASE };
  if (EMAIL) headers.Email = EMAIL;
  const r = await fetch('https://ntfy.sh/' + encodeURIComponent(TOPIC), { method: 'POST', body, headers }).catch(() => null);
  const ok = !!(r && r.ok);
  if (!ok) log('Alert failed to send:', r ? r.status : 'network error');
  return ok;
}

/* ---------- seen shifts (so restarts don't repeat alerts) ---------- */
function loadSeen() {
  try { return new Set(JSON.parse(fs.readFileSync(SEEN_FILE, 'utf8'))); } catch { return null; }
}
function saveSeen(seen) {
  fs.writeFileSync(SEEN_FILE, JSON.stringify([...seen].slice(-2000)));
}

/* ---------- Humanforce (read only) ---------- */
const HUMAN_CHECK = /confirm you are human|verify you are human|are you a robot|captcha/i;
class StopError extends Error {}

async function debugSnap(page, name) {
  fs.mkdirSync(DEBUG_DIR, { recursive: true });
  await page.screenshot({ path: path.join(DEBUG_DIR, name + '.png'), fullPage: true }).catch(() => {});
}
async function humanCheckShowing(page) {
  const text = await page.locator('body').innerText({ timeout: 5000 }).catch(() => '');
  return HUMAN_CHECK.test(text);
}

async function login(page) {
  await page.goto(HF_BASE, { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
  if (await humanCheckShowing(page)) { await debugSnap(page, 'human-check'); throw new StopError('HUMAN_CHECK'); }
  const pass = page.locator('input[type=password]').first();
  const user = page.locator('input[type=email], input[type=text], input:not([type])').first();
  await user.waitFor({ timeout: 30000 });
  await user.fill(USER);
  if (!(await pass.isVisible().catch(() => false))) {
    await user.press('Enter'); // two-step sign-in: name first, then password
    await pass.waitFor({ timeout: 30000 });
  }
  await pass.fill(PASS);
  await Promise.all([page.waitForLoadState('networkidle').catch(() => {}), pass.press('Enter')]);
  await page.waitForTimeout(4000);
  if (await humanCheckShowing(page)) { await debugSnap(page, 'human-check'); throw new StopError('HUMAN_CHECK'); }
  if (await page.locator('input[type=password]').count()) { await debugSnap(page, 'login-failed'); throw new StopError('LOGIN_FAILED'); }
  log('Logged in');
}

// Finds the Shift Bidding page by its menu link, then reuses that address.
async function openBidding(page, known) {
  if (known) { await page.goto(known, { waitUntil: 'networkidle', timeout: 60000 }); return known; }
  const link = page.getByText(/shift bid|bidding|open shifts|available shifts/i).first();
  if (!(await link.count())) {
    const menu = page.getByRole('button', { name: /menu/i }).first();
    if (await menu.count()) { await menu.click().catch(() => {}); await page.waitForTimeout(1500); }
  }
  if (!(await link.count())) { await debugSnap(page, 'no-bidding-link'); throw new Error('Could not find the Shift Bidding link'); }
  await link.click();
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(3000);
  return page.url();
}

// Reads the bidding page as text and picks out anything that looks like a shift:
// a line with a time range, plus the lines just around it (date, place).
const TIME_RANGE = /\b\d{1,2}[:.]\d{2}\s*(am|pm)?\s*(-|–|to)\s*\d{1,2}[:.]\d{2}\s*(am|pm)?/i;
async function readShifts(page) {
  const text = await page.locator('body').innerText({ timeout: 15000 });
  const lines = text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const shifts = [];
  lines.forEach((line, i) => {
    const m = line.match(TIME_RANGE);
    if (!m) return;
    const label = lines.slice(Math.max(0, i - 2), i + 3).filter((l) => l.length < 120).join(' | ');
    shifts.push({ id: label, label, time: m[0] });
  });
  return shifts;
}

async function checkOnce(page, state) {
  state.biddingUrl = await openBidding(page, state.biddingUrl);
  if (await humanCheckShowing(page)) throw new StopError('HUMAN_CHECK');
  if (await page.locator('input[type=password]').count()) throw new Error('login expired');
  const w = activeWindow() || WINDOWS[0];
  const all = await readShifts(page);

  if (state.seen === null) {
    // Very first check on this laptop: remember what's already listed and send one summary
    state.seen = new Set(all.map((s) => s.id));
    saveSeen(state.seen);
    const listed = all.length ? all.map((s) => '• ' + s.label).join('\n') : 'No shifts listed right now.';
    await alert('Shift bot is watching', `Logged in fine. From now on you'll get an alert for each new shift.\n\nListed now:\n${listed}`, { urgent: false });
    log(`First check: ${all.length} shift(s) listed`);
    return;
  }
  let fresh = 0;
  for (const s of all) {
    if (state.seen.has(s.id)) continue;
    state.seen.add(s.id);
    if (w.wants(s)) { fresh++; await alert('New shift to bid on', s.label + '\n\nTap to open Humanforce.'); }
  }
  saveSeen(state.seen);
  log(`Checked: ${all.length} shift(s) listed, ${fresh} new alert(s)`);
}

/* ---------- main loop ---------- */
async function run({ loop }) {
  const state = { seen: loadSeen(), biddingUrl: null };
  let browser = null, page = null, failures = 0, pausedUntil = 0;
  const closeBrowser = async () => { if (browser) await browser.close().catch(() => {}); browser = page = null; state.biddingUrl = null; };

  log(loop ? 'Shift bot started. It checks only inside your windows.' : 'Running one check.');
  while (true) {
    if (loop && (!activeWindow() || Date.now() < pausedUntil)) { await closeBrowser(); await sleep(60000); continue; }
    try {
      if (!browser) {
        browser = await chromium.launch();
        page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        await login(page);
      }
      await checkOnce(page, state);
      failures = 0;
    } catch (e) {
      if (e instanceof StopError) {
        const msg = e.message === 'HUMAN_CHECK'
          ? 'Humanforce asked to confirm you are human, so the bot paused for 2 hours. Open Humanforce yourself to check for shifts.'
          : 'Humanforce did not accept the login. Check HF_USERNAME and HF_PASSWORD in the .env file. The bot paused for 2 hours.';
        log('Paused:', e.message);
        await alert('Shift bot paused', msg, { urgent: false });
        pausedUntil = Date.now() + 2 * 3600000;
      } else {
        failures++;
        log('Check failed:', e.message);
        if (page) await debugSnap(page, 'check-failed');
        if (failures === 5) await alert('Shift bot is having trouble', 'Five checks in a row failed. It keeps trying. Screenshots are in the debug folder on your laptop.', { urgent: false });
      }
      await closeBrowser();
    }
    if (!loop) break;
    await sleep(CHECK_SECONDS * 1000);
  }
  await closeBrowser();
}

const mode = process.argv[2] || 'run';
if (mode === 'test') {
  const ok = await alert('Shift bot test', 'If you can read this, alerts work.', { urgent: false });
  console.log(ok ? 'Test alert sent. Check your phone and email.' : 'Test alert did not send. Check NTFY_TOPIC in .env.');
} else {
  if (!USER || !PASS) { console.error('HF_USERNAME and HF_PASSWORD are missing from the .env file'); process.exit(1); }
  await run({ loop: mode !== 'once' });
}
