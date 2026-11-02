// moxie statusline for Claude Code and Grok Build (Node.js, cross-platform)
// Reads personality from ~/.moxie/active.json, shows the session's state + a rotating quip
//
// Usage:
//   Claude Code, ~/.claude/settings.json:
//     "statusLine": { "type": "command", "command": "node ~/.moxie/statusline.mjs", "refreshInterval": 60 }
//   Grok Build, ~/.grok/config.toml:
//     [ui.status_line]
//     type = "command"
//     command = "node ~/.moxie/statusline.mjs --runtime grok"
//     refresh_interval = 60
//
// Bridge mode (for ccstatusline widget):
//   node ~/.moxie/statusline.mjs --bridge
//   Outputs: AgentName · "quip" (no git info, reads cache only)
//
// The row, left to right (segments drop from the least important when the row is narrow):
//   [>_>]  totem; its mood follows the session (late, running hot, mail waiting, near compaction)
//   name   the session's Wire name and an unread-mail badge          (integrations.wireDir)
//   topic  the session's title (Claude: --name, /rename or its generated title; Grok: tab name)
//   ▰▰▰▱   context used toward auto-compaction, then the tokens still free before it fires
//   wk 86% the binding subscription cap (five-hour or weekly), with its reset from 90%
//   cache  the prompt cache's last minutes, or the re-cache a cold cache will cost
//   model  family + effort, e.g. "opus xh"
//   branch only when it is not main/master, minus an issue prefix the name already shows
//   quip   right-aligned; chosen to fit the room left, never cut mid-word
//
// Optional integrations, switched on by keys in the vibe's `integrations` block:
//   wireDir       a Wire coordination dir (sessions/, mail/, receipts/)
//   topicalFile   JSON { at, lines[] } written by an agent run: fresh lines join the quip pool
//   rateLimitDir  where each Claude pane records its subscription usage for a launcher to read

import { readFileSync, writeFileSync, existsSync, statSync, mkdirSync, renameSync, readdirSync, unlinkSync } from 'fs';
import { join } from 'path';
import { homedir, tmpdir } from 'os';
import { execSync } from 'child_process';

const MOXIE_DIR = join(homedir(), '.moxie');
const VIBE_FILE = join(MOXIE_DIR, 'active.json');

const argValue = (flag) => { const i = process.argv.indexOf(flag); return i >= 0 ? process.argv[i + 1] ?? null : null; };
const runtime = argValue('--runtime') || 'claude';
const bridgeMode = process.argv.includes('--bridge');

// --- Load vibe config ---
let vibe = null;
try { vibe = JSON.parse(readFileSync(VIBE_FILE, 'utf8')); } catch {}

const agentName = vibe?.agent?.name || 'Claude';
const nameColor = vibe?.agent?.nameColor || '44';
const primaryColor = vibe?.palette?.primary || '44';
const accentColor = vibe?.palette?.accent || '214';
const warningColor = vibe?.palette?.warning || '204';
const dimColor = vibe?.palette?.dim || '245';
const integrations = vibe?.integrations ?? {};

const fg = (code) => `\x1b[38;5;${code}m`;
const C = {
  Name: fg(nameColor), Primary: fg(primaryColor), Accent: fg(accentColor), Warning: fg(warningColor),
  Dim: fg(dimColor), Italic: '\x1b[3m', Reset: '\x1b[0m',
};
const paint = (color, text) => `${color}${text}${C.Reset}`;
// Terminal cells, not string length: an emoji takes two cells (📬 is two UTF-16 units, ⏳ is one),
// and joiners and variation selectors take none. Covers what a status line uses; avoid
// variation-selector emoji (✉️), where terminals disagree on the width.
const WIDE_BMP = [[0x231A, 0x231B], [0x23E9, 0x23EC], [0x23F0, 0x23F0], [0x23F3, 0x23F3], [0x25FD, 0x25FE],
  [0x2614, 0x2615], [0x2648, 0x2653], [0x267F, 0x267F], [0x2693, 0x2693], [0x26A1, 0x26A1], [0x26AA, 0x26AB],
  [0x26BD, 0x26BE], [0x26C4, 0x26C5], [0x26CE, 0x26CE], [0x26D4, 0x26D4], [0x26EA, 0x26EA], [0x26F2, 0x26F5],
  [0x26FA, 0x26FA], [0x26FD, 0x26FD], [0x2705, 0x2705], [0x270A, 0x270B], [0x2728, 0x2728], [0x274C, 0x274C],
  [0x274E, 0x274E], [0x2753, 0x2755], [0x2757, 0x2757], [0x2795, 0x2797], [0x27B0, 0x27B0], [0x27BF, 0x27BF],
  [0x2B1B, 0x2B1C], [0x2B50, 0x2B50], [0x2B55, 0x2B55]];
const cellWidth = (s) => {
  let w = 0;
  for (const ch of s.replace(/\x1b\[[0-9;]*m/g, '')) {
    const cp = ch.codePointAt(0);
    if (cp === 0x200D || (cp >= 0xFE00 && cp <= 0xFE0F) || (cp >= 0x0300 && cp <= 0x036F)) continue;
    w += cp >= 0x1F000 || WIDE_BMP.some(([a, b]) => cp >= a && cp <= b) ? 2 : 1;
  }
  return w;
};
const visibleWidth = cellWidth;

// --- Read stdin JSON ---
let inputJson = null;
try {
  const raw = readFileSync(0, 'utf8');
  if (raw) inputJson = JSON.parse(raw);
} catch {}

const sessionId = typeof inputJson?.session_id === 'string' ? inputJson.session_id : null;
const fileSafe = (s) => String(s).replace(/[^a-zA-Z0-9]/g, '-').replace(/-+$/, '');
const fmtTokens = (n) => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${Math.round(n)}`;

// --- Context toward auto-compaction ---
// The useful question is not "how full is the window" but "how far until it compacts". A 1M
// window that compacts at 450k reads 39% when it is 86% of the way there. Claude reports the
// window; the compaction point is the user's `autoCompactWindow` setting. Grok reports both.
function claudeCompactLimit(windowSize) {
  try {
    const s = JSON.parse(readFileSync(join(homedir(), '.claude', 'settings.json'), 'utf8'));
    if (s.autoCompactEnabled === false) return windowSize;
    if (Number.isFinite(s.autoCompactWindow) && s.autoCompactWindow > 0) return Math.min(s.autoCompactWindow, windowSize ?? Infinity);
  } catch {}
  return windowSize;
}

const cw = inputJson?.context_window ?? {};
const windowSize = Number.isFinite(cw.context_window_size) ? cw.context_window_size : null;
let ctxTokens = runtime === 'grok' ? cw.context_tokens : cw.total_input_tokens;
if (!Number.isFinite(ctxTokens) && Number.isFinite(cw.used_percentage) && windowSize) ctxTokens = cw.used_percentage / 100 * windowSize;
const compactAt = runtime === 'grok'
  ? (windowSize && Number.isFinite(cw.auto_compact_threshold_percent) ? windowSize * cw.auto_compact_threshold_percent / 100 : windowSize)
  : claudeCompactLimit(windowSize);
const ctxKnown = Number.isFinite(ctxTokens) && Number.isFinite(compactAt) && compactAt > 0;
// Fraction of the way to compaction (0..1); drives the gauge, the totem's mood and the quip tags.
const ctxFrac = ctxKnown ? Math.max(0, Math.min(1, ctxTokens / compactAt)) : 0;

// --- Session duration ---
const sessionMin = Math.floor(Number(inputJson?.cost?.total_duration_ms ?? 0) / 60000);

// --- Rate-limit headroom -> <rateLimitDir>/<slot>.json (Claude only, opt-in) ---
// A launcher that picks which subscription a new session runs on needs headroom, and headroom
// is only visible from inside a session that has already talked to the API. So every pane
// leaves its own numbers on disk for the next launch to read. `rate_limits` is absent until
// the first API response, and a render with no numbers must NOT blank out numbers an earlier
// render already wrote — the file's `at` then ages honestly for the reader's staleness rule.
const tokenSlot = process.env.FRIDAY_TOKEN_SLOT || 'login';
const rateLimits = runtime === 'claude' ? inputJson?.rate_limits ?? null : null;
if (integrations.rateLimitDir && runtime === 'claude' && !bridgeMode) {
  const rlFile = join(integrations.rateLimitDir, `${tokenSlot}.json`);
  const tmp = `${rlFile}.${process.pid}.tmp`;
  try {
    let skipWrite = false;
    if (rateLimits?.five_hour == null) {
      try { skipWrite = typeof JSON.parse(readFileSync(rlFile, 'utf8'))?.five_hour?.used_percentage === 'number'; } catch {}
    }
    if (!skipWrite) {
      mkdirSync(integrations.rateLimitDir, { recursive: true });
      writeFileSync(tmp, JSON.stringify({
        slot: tokenSlot,
        session_id: sessionId,
        five_hour: rateLimits?.five_hour ?? null,
        seven_day: rateLimits?.seven_day ?? null,
        context_pct: Number.isFinite(cw.used_percentage) ? cw.used_percentage : null,
        at: new Date().toISOString(),
      }, null, 2) + '\n');
      renameSync(tmp, rlFile); // atomic on NTFS — a half-written file would read as unknown headroom
    }
  } catch {
    // The status bar never fails over telemetry. A rename that loses to another pane
    // (EPERM while the target is open) must not leave its temp file behind.
    try { unlinkSync(tmp); } catch {}
  }
}

// --- Wire: this session's name and unread mail (optional) ---
// Mirrors Friday's scripts/src/wire/core.ts read path: a session reads its own box, plus its
// seat's box when it is the newest live Claude session of that seat (`recipientBoxes`); a line
// is unread until it carries an `ack` or a settling receipt for that exact line (`readBox`).
// Read-only: a status render never registers, renames or acknowledges anything.
const WIRE_DIR = integrations.wireDir || process.env.MOXIE_WIRE_DIR || null;
const WIRE_TTL = 10;

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; }
}

const readLines = (file) => {
  try {
    return readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
};

function wireLookup(sid) {
  const sessionsDir = join(WIRE_DIR, 'sessions');
  const sessions = [];
  for (const f of readdirSync(sessionsDir)) {
    if (!f.endsWith('.json')) continue;
    try {
      const s = JSON.parse(readFileSync(join(sessionsDir, f), 'utf8'));
      if (typeof s?.name === 'string' && typeof s?.sid === 'string') sessions.push(s);
    } catch {}
  }
  const me = sessions.find((s) => s.sid === sid);
  if (!me) return null;
  const sanitize = (s) => s.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 80) || 'session';
  const seatPeers = sessions
    .filter((s) => s.seat === me.seat && s.runtime === 'claude' && pidAlive(s.pid))
    .sort((a, b) => String(a.started).localeCompare(String(b.started)));
  const readsSeat = me.runtime !== 'runner' && (seatPeers.length === 0 || seatPeers[seatPeers.length - 1].sid === sid);
  const boxes = [...new Set(readsSeat && me.seat ? [me.name, me.seat] : [me.name])];
  const key = (id, ts, to) => `${id} ${ts} ${String(to).toLowerCase()}`;
  let unread = 0;
  for (const box of boxes) {
    const lines = readLines(join(WIRE_DIR, 'mail', `${sanitize(box)}.jsonl`)).filter((m) => typeof m.id === 'string');
    if (!lines.length) continue;
    const settled = new Set(readLines(join(WIRE_DIR, 'receipts', `${sanitize(box)}.jsonl`))
      .filter((r) => r.kind === 'acked' || ((r.kind === 'body_fetched' || r.kind === 'body_injected') && r.role === 'recipient'))
      .map((r) => key(r.mail, r.at, r.to)));
    unread += lines.filter((m) => !m.ack && !settled.has(key(m.id, m.ts, m.to))).length;
  }
  return { name: me.name, unread };
}

let wire = null;
if (WIRE_DIR && sessionId && !bridgeMode) {
  const wireCache = join(tmpdir(), `moxie-wire-${fileSafe(sessionId)}.json`);
  let cached = false;
  try {
    if ((Date.now() - statSync(wireCache).mtimeMs) / 1000 < WIRE_TTL) {
      wire = JSON.parse(readFileSync(wireCache, 'utf8')).wire ?? null;
      cached = true;
    }
  } catch {}
  if (!cached) {
    try { wire = wireLookup(sessionId); } catch { wire = null; }
    try { writeFileSync(wireCache, JSON.stringify({ wire })); } catch {}
  }
}
const unread = wire?.unread ?? 0;

// --- Git info (cached, 30s TTL, per-project) ---
const projectDir = inputJson?.workspace?.project_dir || inputJson?.workspace?.repo_root
  || inputJson?.workspace?.current_dir || inputJson?.cwd || null;
const cacheSlug = projectDir ? fileSafe(projectDir) : '_default';
const cacheFile = join(tmpdir(), `moxie-git-${cacheSlug}.json`);
const cacheTTL = 30;

let gitInfo = { branch: '', worktree: false, worktreeName: '', ahead: 0, dirty: false, behind: 0 };
let cacheValid = false;

// Bridge mode reads cache only (no git commands)
if (existsSync(cacheFile)) {
  try {
    const cacheAge = (Date.now() - statSync(cacheFile).mtimeMs) / 1000;
    if (cacheAge < (bridgeMode ? 60 : cacheTTL)) {
      gitInfo = JSON.parse(readFileSync(cacheFile, 'utf8'));
      cacheValid = true;
    }
  } catch {}
}

if (!cacheValid && !bridgeMode) {
  const git = (args) => execSync(`git ${projectDir ? `-C "${projectDir}" ` : ''}${args}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
  try { gitInfo.branch = git('branch --show-current'); } catch {}
  if (!gitInfo.branch) {
    try {
      const remoteRef = git('for-each-ref --points-at HEAD --format=%(refname:short) refs/remotes/').split('\n')[0];
      if (remoteRef) gitInfo.branch = remoteRef.replace(/^origin\//, '');
    } catch {}
  }
  if (!gitInfo.branch) { try { gitInfo.branch = git('rev-parse --short HEAD'); } catch {} }
  if (!gitInfo.branch) gitInfo.branch = 'detached';
  try {
    const toplevel = git('rev-parse --show-toplevel');
    const dotGit = join(toplevel, '.git');
    if (toplevel && existsSync(dotGit) && statSync(dotGit).isFile()) {
      gitInfo.worktree = true;
      gitInfo.worktreeName = toplevel.split(/[/\\]/).pop();
    }
  } catch {}
  try { const n = git('rev-list --count --left-only HEAD...@{upstream}'); if (/^\d+$/.test(n)) gitInfo.ahead = parseInt(n, 10); } catch {}
  try { gitInfo.dirty = git('status --porcelain').length > 0; } catch {}
  try { const n = git('rev-list --count --right-only HEAD...@{upstream}'); if (/^\d+$/.test(n)) gitInfo.behind = parseInt(n, 10); } catch {}
  try { writeFileSync(cacheFile, JSON.stringify(gitInfo)); } catch {}
}

// --- Build active tags ---
const activeTags = ['any'];
const now = new Date();
const hour = now.getHours();
const dow = now.getDay(); // 0=Sun, 6=Sat
const lateHour = hour >= 22 || hour < 5;
const ctxPctOfCompact = Math.round(ctxFrac * 100);

if (ctxPctOfCompact < 30) activeTags.push('chill');
else if (ctxPctOfCompact <= 70) activeTags.push('warm');
else activeTags.push('hot');
if (lateHour) activeTags.push('late');
if (hour >= 5 && hour < 8) activeTags.push('morning');
if (dow === 5) activeTags.push('friday');
if (dow === 0 || dow === 6) activeTags.push('weekend');
if (gitInfo.worktree) activeTags.push('worktree');
if (sessionMin > 60) activeTags.push('marathon');
if (sessionMin < 5) activeTags.push('fresh');
if (gitInfo.dirty) activeTags.push('dirty'); else activeTags.push('clean');
if (gitInfo.behind > 0) activeTags.push('behind');
if (unread > 0) activeTags.push('mail');

// --- Quip pool: tagged vibe quips, plus fresh topical lines (optional) ---
const TOPICAL_FILE = integrations.topicalFile || process.env.MOXIE_TOPICAL_FILE || null;
const TOPICAL_MAX_AGE_MS = 4 * 60 * 60 * 1000;
let topical = [];
if (TOPICAL_FILE) {
  try {
    const t = JSON.parse(readFileSync(TOPICAL_FILE, 'utf8'));
    if (Array.isArray(t?.lines) && Date.now() - Date.parse(t.at) < TOPICAL_MAX_AGE_MS) {
      topical = t.lines.filter((l) => typeof l === 'string' && l.trim()).map((l) => l.trim());
    }
  } catch {}
}

const pool = [];
for (const tag of activeTags) {
  const q = vibe?.quips?.[tag];
  if (Array.isArray(q)) pool.push(...q);
}
for (const key of Object.keys(vibe?.quips ?? {})) {
  if (!key.includes(',')) continue;
  if (key.split(',').map((t) => t.trim()).every((t) => activeTags.includes(t)) && Array.isArray(vibe.quips[key])) pool.push(...vibe.quips[key]);
}
if (!pool.length && Array.isArray(vibe?.quips?.any)) pool.push(...vibe.quips.any);

/** A quip no longer than `room`, cached 45s per session so side-by-side panes vary. Fresh
 *  topical lines win half the draws: they are about today, the pool is about always. */
function pickQuip(room) {
  const quipCacheFile = join(tmpdir(), `moxie-quip-${sessionId ? fileSafe(sessionId) : cacheSlug}.json`);
  try {
    if ((Date.now() - statSync(quipCacheFile).mtimeMs) / 1000 < 45) {
      const cached = JSON.parse(readFileSync(quipCacheFile, 'utf8')).quip || '';
      if (cellWidth(cached) <= room) return cached;
    }
  } catch {}
  const fits = (list) => list.filter((q) => cellWidth(q) <= room);
  const t = fits(topical), p = fits(pool);
  const from = t.length && (!p.length || Math.random() < 0.5) ? t : p;
  const quip = from.length ? from[Math.floor(Math.random() * from.length)] : '';
  try { writeFileSync(quipCacheFile, JSON.stringify({ quip })); } catch {}
  return quip;
}

// --- Bridge mode output ---
if (bridgeMode) {
  process.stdout.write(`${paint(C.Name, agentName)} ${paint(C.Dim, '·')} ${paint(C.Dim, pickQuip(80))}\n`);
  process.exit(0);
}

// --- Segments ---
// `keep`: lower survives longer when the row is narrow. Order in the array is display order.
const segments = [];
const add = (text, keep) => { if (text) segments.push({ text, keep }); };
const ladder = (frac) => frac >= 0.85 ? C.Warning : frac >= 0.6 ? C.Accent : C.Primary;

// Totem: Friday's face. Its mood follows the session; the colour stays the agent's own.
const totem = vibe?.totem || '';
let face = totem;
if (totem && vibe?.totemMoods && typeof vibe.totemMoods === 'object') {
  const m = vibe.totemMoods;
  const mood = ctxFrac >= 0.85 ? 'critical' : unread > 0 ? 'mail' : ctxFrac >= 0.6 ? 'hot' : lateHour ? 'late' : 'default';
  face = m[mood] || m.default || totem;
} else if (totem && vibe?.totemStages?.length) {
  for (let i = vibe.totemStages.length - 1; i >= 0; i--) {
    const st = vibe.totemStages[i];
    if (st?.threshold != null && st?.totem && ctxPctOfCompact >= st.threshold) { face = st.totem; break; }
  }
}
const showName = vibe?.layout?.showName !== false;
const head = [showName ? paint(C.Name, agentName) : '', face ? paint(C.Name, face) : ''].filter(Boolean).join(' ');

// Who: Wire name, mail badge.
const who = wire?.name ? `${paint(C.Accent, wire.name)}${unread > 0 ? ` ${paint(C.Warning, `📬${unread}`)}` : ''}` : '';
add([head, who].filter(Boolean).join(' '), 0);

// Topic: the session's title, when it says something the name does not. A vibe whose terminal
// tabs carry the title turns it off with layout.showTitle: false.
const title = vibe?.layout?.showTitle === false ? ''
  : typeof inputJson?.session_name === 'string' ? inputJson.session_name.trim() : '';
if (title && title !== wire?.name) add(paint(C.Dim + C.Italic, title.length > 34 ? `${title.slice(0, 33).trimEnd()}…` : title), 5);

// Context toward compaction: ten cells, then the tokens still free before it fires. The number
// sits where the empty cells end, so it reads as the room left without saying so.
if (ctxKnown) {
  const cells = Math.round(ctxFrac * 10);
  const left = Math.max(0, compactAt - ctxTokens);
  const tail = left > 0 ? fmtTokens(left) : 'compact';
  add(`${ladder(ctxFrac)}${'▰'.repeat(cells)}${C.Dim}${'▱'.repeat(10 - cells)}${C.Reset} ${paint(ladder(ctxFrac), tail)}`, 1);
} else {
  add(`${paint(C.Dim, '▱'.repeat(10))} ${paint(C.Dim, '--')}`, 1);
}

// Subscription cap: whichever of five-hour and weekly is closer to its limit.
const fivePct = rateLimits?.five_hour?.used_percentage;
const weekPct = rateLimits?.seven_day?.used_percentage;
if (Number.isFinite(fivePct) || Number.isFinite(weekPct)) {
  const weekly = Number.isFinite(weekPct) && (!Number.isFinite(fivePct) || weekPct >= fivePct);
  const pct = Math.round(weekly ? weekPct : fivePct);
  const resetsAt = (weekly ? rateLimits.seven_day : rateLimits.five_hour)?.resets_at;
  let reset = '';
  if (pct >= 90 && Number.isFinite(resetsAt)) {
    const d = new Date(resetsAt * 1000);
    const h = d.getHours(), hh = `${h % 12 || 12}${h < 12 ? 'a' : 'p'}`;
    reset = weekly && d.toDateString() !== now.toDateString() ? ` ↺${d.toLocaleDateString('en-US', { weekday: 'short' })}` : ` ↺${hh}`;
  }
  add(paint(pct >= 80 ? C.Warning : pct >= 60 ? C.Accent : C.Dim, `${weekly ? 'wk' : '5h'} ${pct}%${reset}`), 2);
} else if (process.env.FRIDAY_TOKEN_SLOT) {
  add(paint(C.Dim, `@${process.env.FRIDAY_TOKEN_SLOT}`), 2);
}

// Prompt cache: quiet while warm; its last ten minutes count down, and a cold cache shows what
// the next message will re-send uncached.
const pc = inputJson?.prompt_cache;
if (pc && Number.isFinite(pc.expires_at)) {
  const leftMs = pc.expires_at * 1000 - Date.now();
  const recache = Number(pc.recache_tokens_if_cold ?? 0);
  if (leftMs <= 0 || pc.warm === false) {
    if (recache >= 20_000) add(paint(C.Warning, `🧊${fmtTokens(recache)}`), 2);
  } else if (leftMs <= 10 * 60_000) {
    add(paint(C.Accent, `⏳${Math.ceil(leftMs / 60_000)}m`), 2);
  }
}

// Model: family + effort, lowercase.
const EFFORT = { low: 'lo', medium: 'med', high: 'hi', xhigh: 'xh', max: 'max' };
const family = typeof inputJson?.model?.display_name === 'string' ? inputJson.model.display_name.split(/\s+/)[0].toLowerCase() : '';
if (family) {
  const effort = EFFORT[inputJson?.effort?.level] ?? inputJson?.effort?.level ?? '';
  add(paint(C.Dim, [family, effort, inputJson?.fast_mode ? 'fast' : ''].filter(Boolean).join(' ')), 3);
}

// Branch: only when it is not the trunk. When the session's name already carries the issue
// number (21308-chuckles), the branch drops it (21308-single-stop-dossier -> single-stop-dossier).
if (gitInfo.branch && !/^(main|master)$/.test(gitInfo.branch)) {
  const issue = /^(\d+)-/.exec(wire?.name ?? '')?.[1];
  let b = issue && gitInfo.branch.startsWith(`${issue}-`) ? gitInfo.branch.slice(issue.length + 1) : gitInfo.branch;
  if (b.length > 28) b = `${b.slice(0, 27)}…`;
  add(`${paint(C.Primary, b)}${gitInfo.ahead > 0 ? ` ${paint(C.Dim, `↑${gitInfo.ahead}`)}` : ''}`, 4);
}

// --- Fit to the row ---
// Claude passes the terminal width in COLUMNS and indents the row; Grok passes the row itself.
const columns = parseInt(process.env.COLUMNS) || process.stdout.columns || 120;
const avail = columns - (runtime === 'grok' ? 0 : 4);
const SEP = ` ${paint(C.Dim, '·')} `;
const rowWidth = (segs) => segs.reduce((w, s, i) => w + visibleWidth(s.text) + (i ? 3 : 0), 0);
let shown = [...segments];
while (shown.length > 1 && rowWidth(shown) > avail) {
  const worst = shown.reduce((a, b) => (b.keep >= a.keep ? b : a));
  shown = shown.filter((s) => s !== worst);
}
const line = shown.map((s) => s.text).join(SEP);
const room = avail - visibleWidth(line) - 3;
const quip = room >= 12 ? pickQuip(room) : '';
const quipPosition = vibe?.layout?.quipPosition || 'right';
if (!quip) process.stdout.write(`${line}\n`);
else if (quipPosition === 'inline') process.stdout.write(`${line}${SEP}${paint(C.Dim, quip)}\n`);
else process.stdout.write(`${line}${' '.repeat(Math.max(3, avail - visibleWidth(line) - cellWidth(quip)))}${paint(C.Dim, quip)}\n`);
