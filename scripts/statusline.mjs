// moxie statusline for Claude Code and Grok Build (Node.js, cross-platform)
// Reads personality from ~/.moxie/active.json, shows the session's state + a rotating quip
//
// Usage:
//   Claude Code, ~/.claude/settings.json:
//     "statusLine": { "type": "command", "command": "node ~/.moxie/statusline.mjs", "refreshInterval": 60 }
//   Grok Build, ~/.grok/config.toml (Grok runs a command containing a path as one executable,
//   so the arguments live in a wrapper; on macOS/Linux point at a two-line shell script instead):
//     [ui.status_line]
//     type = "command"
//     command = "C:/Users/<you>/.moxie/statusline-grok.cmd"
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

import { readFileSync, writeFileSync, statSync, mkdirSync, renameSync, readdirSync, unlinkSync, openSync, readSync, fstatSync, closeSync } from 'fs';
import { join, resolve, dirname } from 'path';
import { homedir, tmpdir } from 'os';
import { execFileSync, spawn } from 'child_process';
import { fileURLToPath } from 'url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);

/** Background refresh of ahead/behind/dirty for one repo: one `git status`, written atomically,
 *  then the lock released. Runs detached (`--git-counts`) or in-line under Grok. */
function refreshCounts(top, out, lock) {
  const tmp = `${out}.${process.pid}.tmp`;
  try {
    // --no-optional-locks: a status line must never take index.lock out from under an agent's commit.
    const s = execFileSync('git', ['--no-optional-locks', '-C', top, 'status', '--porcelain=v2', '--branch', '--untracked-files=normal'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 15_000 });
    const ab = /^# branch\.ab \+(\d+) -(\d+)$/m.exec(s);
    const dirty = s.split(/\r?\n/).some((l) => l && !l.startsWith('#'));
    writeFileSync(tmp, JSON.stringify({ ahead: ab ? +ab[1] : 0, behind: ab ? +ab[2] : 0, dirty, at: new Date().toISOString() }));
    renameSync(tmp, out);
  } catch { try { unlinkSync(tmp); } catch {} }
  try { unlinkSync(lock); } catch {}
}
if (process.argv[2] === '--git-counts') {
  refreshCounts(process.argv[3], process.argv[4], process.argv[5]);
  process.exit(0);
}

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
  const cps = [...s.replace(/\x1b\[[0-9;]*m/g, '')].map((ch) => ch.codePointAt(0));
  let w = 0;
  for (let i = 0; i < cps.length; i++) {
    const cp = cps[i];
    if (cp === 0x200D || (cp >= 0xFE00 && cp <= 0xFE0F) || (cp >= 0x0300 && cp <= 0x036F)) continue;
    // A following U+FE0F asks for the emoji form (⚠️), which terminals draw two cells wide.
    w += cp >= 0x1F000 || cps[i + 1] === 0xFE0F || WIDE_BMP.some(([a, b]) => cp >= a && cp <= b) ? 2 : 1;
  }
  return w;
};
const visibleWidth = cellWidth;
// Text another program wrote (an agent's topical lines, a mail envelope, a session title) loses
// control characters before it is printed: an escape sequence in it would repaint the terminal.
const clean = (s) => String(s ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim();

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
// Claude: the last request's input (fresh + cache write + cache read) is what the window holds.
const cu = cw.current_usage && typeof cw.current_usage === 'object' ? cw.current_usage : null;
let ctxTokens = runtime === 'grok' ? cw.context_tokens
  : cu ? (cu.input_tokens ?? 0) + (cu.cache_creation_input_tokens ?? 0) + (cu.cache_read_input_tokens ?? 0)
  : cw.total_input_tokens;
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
// leaves its own numbers on disk for the next launch to read.
//
// A pane's `rate_limits` are from its own last API response, which for an idle pane can be hours
// old, and the reader trusts the newest `at`. So a pane writes only when its numbers changed
// since its own last write (a new response), and never lowers a window's reading for the same
// reset: within one window usage only rises, so a lower number is someone's stale one. Then
// `at` is when the reading last moved, and it ages honestly for the reader's staleness rule.
const tokenSlot = process.env.FRIDAY_TOKEN_SLOT || 'login';
const rateLimits = runtime === 'claude' && inputJson?.rate_limits && typeof inputJson.rate_limits === 'object' ? inputJson.rate_limits : null;
if (integrations.rateLimitDir && runtime === 'claude' && !bridgeMode && sessionId && (rateLimits?.five_hour || rateLimits?.seven_day)) {
  const rlFile = join(integrations.rateLimitDir, `${tokenSlot}.json`);
  const sigFile = join(tmpdir(), `moxie-rl-${fileSafe(sessionId)}.json`);
  const sig = JSON.stringify({ slot: tokenSlot, five_hour: rateLimits.five_hour ?? null, seven_day: rateLimits.seven_day ?? null });
  const tmp = `${rlFile}.${process.pid}.tmp`;
  try {
    let last = null;
    try { last = readFileSync(sigFile, 'utf8'); } catch {}
    if (sig !== last) {
      let cur = null;
      try { cur = JSON.parse(readFileSync(rlFile, 'utf8')); } catch {}
      const higher = (mine, theirs) => mine && theirs?.resets_at === mine.resets_at
        && Number(theirs.used_percentage) > Number(mine.used_percentage) ? theirs : mine ?? theirs ?? null;
      mkdirSync(integrations.rateLimitDir, { recursive: true });
      writeFileSync(tmp, JSON.stringify({
        slot: tokenSlot,
        session_id: sessionId,
        five_hour: higher(rateLimits.five_hour, cur?.five_hour),
        seven_day: higher(rateLimits.seven_day, cur?.seven_day),
        context_pct: Number.isFinite(cw.used_percentage) ? cw.used_percentage : null,
        at: new Date().toISOString(),
      }, null, 2) + '\n');
      renameSync(tmp, rlFile); // atomic on NTFS — a half-written file would read as unknown headroom
      writeFileSync(sigFile, sig);
    }
  } catch {
    // The status bar never fails over telemetry. A rename that loses to another pane
    // (EPERM while the target is open) must not leave its temp file behind.
    try { unlinkSync(tmp); } catch {}
  }
}

// --- Wire: this session's name and unread mail (optional) ---
// Mirrors Friday's scripts/src/wire/core.ts read path (`readerEntries`, `readBox`): a session reads
// the box of every address it has held (`aliases`, else its name), plus its seat's box when it is
// the newest live Claude session of that seat. In its own boxes it counts only the lines of its tenure
// (`tenureOf`: from a recycled name's `since`, until a later holder's `names/<name>.json` reservation),
// and a line stamped `to_sid` only when it is that session's.
// A line is unread until it carries an `ack` or a settling receipt for that exact line.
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
  const boxKey = (n) => sanitize(n).toLowerCase();
  const own = [];
  for (const n of [...(Array.isArray(me.aliases) ? me.aliases.map((a) => a?.name) : []), me.name]) {
    if (typeof n === 'string' && !own.some((o) => boxKey(o) === boxKey(n))) own.push(n);
  }
  const boxes = own.map((box) => ({ box, own: true }));
  if (readsSeat && me.seat && !own.some((o) => boxKey(o) === boxKey(me.seat))) boxes.push({ box: me.seat, own: false });
  const key = (id, ts, to) => `${id} ${ts} ${String(to).toLowerCase()}`;
  let unread = 0;
  let newest = null;
  // core.ts `tenureOf` + `inTenure`: in a box it holds or held, a session reads the lines of its tenure, from when it
  // took a recycled name (`floor`); an unstamped line also only until another session reserved the name after it
  // (a line stamped for this session is its own wherever it landed). A box it never held that another session
  // holds is not its at all.
  const tenure = (box) => {
    const k = boxKey(box);
    const first = (Array.isArray(me.aliases) ? me.aliases : [])
      .filter((a) => typeof a?.name === 'string' && typeof a?.since === 'string' && boxKey(a.name) === k)
      .sort((a, b) => a.since.localeCompare(b.since))[0];
    let res = null;
    try { res = JSON.parse(readFileSync(join(WIRE_DIR, 'names', `${k}.json`), 'utf8')); } catch {}
    const other = res && typeof res.sid === 'string' && res.sid !== sid && typeof res.since === 'string' ? res : null;
    if (!first) return other ? () => false : null;
    const floor = first.floor ? first.since : null;
    const until = other && other.since > first.since ? other.since : null;
    if (!floor && !until) return null;
    return (m) => (!floor || String(m.ts) >= floor) && (!!m.to_sid || !until || String(m.ts) < until);
  };
  for (const { box, own: isOwn } of boxes) {
    const lines = readLines(join(WIRE_DIR, 'mail', `${sanitize(box)}.jsonl`)).filter((m) => typeof m.id === 'string');
    if (!lines.length) continue;
    const inTenure = isOwn && me.runtime !== 'runner' ? tenure(box) : null;
    const settled = new Set(readLines(join(WIRE_DIR, 'receipts', `${sanitize(box)}.jsonl`))
      .filter((r) => r.kind === 'acked' || ((r.kind === 'body_fetched' || r.kind === 'body_injected') && r.role === 'recipient'))
      .map((r) => key(r.mail, r.at, r.to)));
    for (const m of lines) {
      // Another session's line in a box this one holds or held: stamped for it, or sent outside this one's tenure.
      if (isOwn && ((m.to_sid && m.to_sid !== sid) || (inTenure && !inTenure(m)))) continue;
      if (m.ack || settled.has(key(m.id, m.ts, m.to))) continue;
      unread++;
      if (!newest || String(m.ts) > String(newest.ts)) newest = m;
    }
  }
  // The envelope of the newest unread line, never its text: the row is on screen during a share.
  const preview = newest ? { from: clean(newest.from), re: clean(newest.re), kind: clean(newest.kind) } : null;
  // Other live sessions registered in this same folder, counted by process.
  const norm = (p) => String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const here = norm(me.cwd);
  const pids = new Set();
  for (const s of sessions) {
    if (!here || s.sid === sid || s.pid === me.pid || norm(s.cwd) !== here || !pidAlive(s.pid)) continue;
    pids.add(s.pid);
  }
  return { name: clean(me.name), unread, preview, peers: pids.size };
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

// --- Git: read the repository's own files ---
// About 50 panes render every minute, and on Windows each git process costs 100-270ms. Branch,
// HEAD, upstream and the last reflog entries are plain files, so a render reads them directly
// (well under a millisecond) and sees a commit or a push on its next render rather than up to
// 30s late. Only the dirty check and ahead/behind need git itself; see gitCounts.
const ws = inputJson?.workspace;
const projectDir = [ws?.project_dir, ws?.repo_root, ws?.current_dir, inputJson?.cwd].find((p) => typeof p === 'string' && p) ?? null;
const cacheSlug = projectDir ? fileSafe(projectDir) : '_default';

function findRepo(start) {
  let dir = resolve(start);
  for (;;) {
    const dot = join(dir, '.git');
    try {
      // A .git folder without HEAD is debris, not a repository; git walks past it, so do we.
      if (statSync(dot).isDirectory()) {
        if (statSync(join(dot, 'HEAD')).isFile()) return { top: dir, gitDir: dot, commonDir: dot, linked: false };
        throw new Error('not a repository');
      }
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dot, 'utf8'));
      if (m) {
        const gitDir = resolve(dir, m[1]);
        try {
          // A linked worktree names its shared repository in `commondir`; a submodule has none.
          return { top: dir, gitDir, commonDir: resolve(gitDir, readFileSync(join(gitDir, 'commondir'), 'utf8').trim()), linked: true };
        } catch { return { top: dir, gitDir, commonDir: gitDir, linked: false }; }
      }
    } catch {}
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

const SHA = /^[0-9a-f]{40,64}$/;
function readRef(repo, ref) {
  for (const d of [repo.gitDir, repo.commonDir]) {
    try { const v = readFileSync(join(d, ref), 'utf8').trim(); if (SHA.test(v)) return v; } catch {}
  }
  try {
    for (const l of readFileSync(join(repo.commonDir, 'packed-refs'), 'utf8').split(/\r?\n/)) {
      const sp = l.indexOf(' ');
      if (sp > 0 && l.slice(sp + 1) === ref) return l.slice(0, sp);
    }
  } catch {}
  return null;
}

/** The last line of a reflog, read from its tail: the vault's runs to hundreds of kilobytes. */
function lastLogLine(file) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const size = fstatSync(fd).size, len = Math.min(size, 4096);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8').split('\n').filter(Boolean).pop() ?? null;
  } catch { return null; } finally { if (fd !== undefined) try { closeSync(fd); } catch {} }
}
const logMessage = (line) => line?.split('\t').slice(1).join('\t') ?? '';

/** refs/remotes/<remote>/<branch> from [branch "<name>"], or null with no upstream configured. */
function upstreamRef(repo, branch) {
  try {
    let inSection = false, remote = null, merge = null;
    for (const raw of readFileSync(join(repo.commonDir, 'config'), 'utf8').split(/\r?\n/)) {
      const l = raw.trim();
      if (l.startsWith('[')) { inSection = l === `[branch "${branch}"]`; continue; }
      if (!inSection) continue;
      const m = /^(remote|merge)\s*=\s*(.+)$/.exec(l);
      if (m?.[1] === 'remote') remote = m[2]; else if (m?.[1] === 'merge') merge = m[2];
    }
    if (!remote || !merge?.startsWith('refs/heads/')) return null;
    const name = merge.slice('refs/heads/'.length);
    return remote === '.' ? `refs/heads/${name}` : `refs/remotes/${remote}/${name}`;
  } catch { return null; }
}

/** Ahead/behind and dirty need git. One `git status` per repo per minute, shared by every pane
 *  through a cache and a lock. Claude never waits: the pane that takes the lock starts a detached
 *  refresh and shows the previous counts. Grok kills whatever a run leaves behind, so there the
 *  pane that takes the lock refreshes in-line, once a minute. */
const COUNTS_TTL_MS = 60_000;
function gitCounts(top) {
  const out = join(tmpdir(), `moxie-gitcounts-${fileSafe(top)}.json`);
  const lock = `${out}.lock`;
  let cached = null, age = Infinity;
  try { cached = JSON.parse(readFileSync(out, 'utf8')); age = Date.now() - statSync(out).mtimeMs; } catch {}
  if (age > COUNTS_TTL_MS && !bridgeMode) {
    let mine = false;
    try { closeSync(openSync(lock, 'wx')); mine = true; } catch {
      try { if (Date.now() - statSync(lock).mtimeMs > 30_000) { unlinkSync(lock); closeSync(openSync(lock, 'wx')); mine = true; } } catch {}
    }
    if (mine) {
      if (runtime === 'grok') {
        refreshCounts(top, out, lock);
        try { cached = JSON.parse(readFileSync(out, 'utf8')); } catch {}
      } else {
        try {
          spawn(process.execPath, [SCRIPT_PATH, '--git-counts', top, out, lock], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
        } catch { try { unlinkSync(lock); } catch {} }
      }
    }
  }
  return { ahead: cached?.ahead ?? 0, behind: cached?.behind ?? 0, dirty: cached?.dirty ?? false };
}

let gitInfo = { branch: '', worktree: false, head: null, upstream: null, headLog: null, upstreamLog: null, ahead: 0, behind: 0, dirty: false };
const repo = projectDir ? findRepo(projectDir) : null;
if (repo) {
  let headRaw = '';
  try { headRaw = readFileSync(join(repo.gitDir, 'HEAD'), 'utf8').trim(); } catch {}
  const branch = /^ref:\s*refs\/heads\/(.+)$/.exec(headRaw)?.[1] ?? null;
  gitInfo.branch = branch ?? (SHA.test(headRaw) ? headRaw.slice(0, 7) : '');
  gitInfo.detached = !branch;
  gitInfo.head = branch ? readRef(repo, `refs/heads/${branch}`) : SHA.test(headRaw) ? headRaw : null;
  gitInfo.worktree = repo.linked;
  gitInfo.headLog = lastLogLine(join(repo.gitDir, 'logs', 'HEAD'));
  const up = branch ? upstreamRef(repo, branch) : null;
  if (up) {
    gitInfo.upstream = readRef(repo, up);
    gitInfo.upstreamLog = lastLogLine(join(repo.commonDir, 'logs', up));
  }
  Object.assign(gitInfo, gitCounts(repo.top));
}

// A detached HEAD (a bisect, a checked-out tag) is nobody's feature branch.
const offTrunk = !!gitInfo.branch && !gitInfo.detached && !/^(main|master)$/.test(gitInfo.branch);
// Two sessions in one feature checkout can overwrite each other's files. A trunk checkout (a
// notes vault, a main clone) is shared on purpose, so it never counts as crowded.
const crowd = offTrunk && wire?.peers > 0 ? wire.peers + 1 : 0;

// --- Events: the bar notices what just happened (optional, vibe `reactions`) ---
// Each render compares with what this session saw last time. A new HEAD reflog entry that says
// `commit` or a new upstream entry that says `update by push`, on a feature branch, or a context
// that halved, puts one reaction line in the quip slot for a minute. The reflog names the
// operation, so a checkout, pull, rebase or fetch never reads as a commit or a push. Commits on
// the trunk are skipped: a vault's auto-commits would make every pane cheer.
let reaction = '';
if (sessionId && !bridgeMode) {
  const stateFile = join(tmpdir(), `moxie-state-${fileSafe(sessionId)}.json`);
  let prev = null;
  try { prev = JSON.parse(readFileSync(stateFile, 'utf8')); } catch {}
  let kind = null;
  if (prev) {
    const sameBranch = offTrunk && prev.branch === gitInfo.branch;
    if (ctxKnown && Number.isFinite(prev.ctx) && prev.ctx >= compactAt * 0.5 && ctxTokens < prev.ctx * 0.5) kind = 'compact';
    else if (sameBranch && 'headLog' in prev && gitInfo.headLog && gitInfo.headLog !== prev.headLog && /^commit\b/.test(logMessage(gitInfo.headLog))) kind = 'commit';
    else if (sameBranch && 'upstreamLog' in prev && gitInfo.upstreamLog && gitInfo.upstreamLog !== prev.upstreamLog && logMessage(gitInfo.upstreamLog).startsWith('update by push')) kind = 'push';
  }
  let event = prev?.event ?? null;
  const lines = kind ? vibe?.reactions?.[kind] : null;
  if (Array.isArray(lines) && lines.length) event = { kind, line: lines[Math.floor(Math.random() * lines.length)], until: Date.now() + 60_000 };
  if (event && event.until > Date.now()) reaction = event.line; else event = null;
  const tmp = `${stateFile}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify({
      branch: gitInfo.branch,
      headLog: gitInfo.headLog,
      upstreamLog: gitInfo.upstreamLog,
      // An unknown reading (no API call yet after compaction) keeps the last known one to compare against.
      ctx: ctxKnown ? ctxTokens : prev?.ctx ?? null,
      event,
    }));
    renameSync(tmp, stateFile);
  } catch { try { unlinkSync(tmp); } catch {} }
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
if (crowd) activeTags.push('crowded');

// --- Quip pool: tagged vibe quips, plus fresh topical lines (optional) ---
const TOPICAL_FILE = integrations.topicalFile || process.env.MOXIE_TOPICAL_FILE || null;
const TOPICAL_MAX_AGE_MS = 4 * 60 * 60 * 1000;
let topical = [];
if (TOPICAL_FILE) {
  try {
    const t = JSON.parse(readFileSync(TOPICAL_FILE, 'utf8'));
    if (Array.isArray(t?.lines) && Date.now() - Date.parse(t.at) < TOPICAL_MAX_AGE_MS) {
      topical = t.lines.filter((l) => typeof l === 'string').map(clean).filter(Boolean);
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

// Who: Wire name, mail badge, and 👥N when N sessions share this feature checkout.
const who = wire?.name
  ? `${paint(C.Accent, wire.name)}${unread > 0 ? ` ${paint(C.Warning, `📬${unread}`)}` : ''}${crowd ? ` ${paint(C.Warning, `👥${crowd}`)}` : ''}`
  : '';
add([head, who].filter(Boolean).join(' '), 0);

// Topic: the session's title, when it says something the name does not. A vibe whose terminal
// tabs carry the title turns it off with layout.showTitle: false.
const title = vibe?.layout?.showTitle === false ? ''
  : typeof inputJson?.session_name === 'string' ? clean(inputJson.session_name) : '';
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
// The first segment never drops; in a very narrow pane it falls back to the bare face, then nothing.
if (rowWidth(shown) > avail) shown = face && cellWidth(face) <= avail ? [{ text: paint(C.Name, face), keep: 0 }] : [];
const line = shown.map((s) => s.text).join(SEP);
const room = avail - visibleWidth(line) - 3;

/** Who wrote and about what, shortened to fit: `📬 21322-kobol · or-review v4 +2`. A subject
 *  that only repeats the sender's issue number gives way to the mail's kind. */
function mailPreview(room) {
  const p = wire?.preview;
  if (!p || unread === 0) return '';
  const from = p.from || 'someone';
  const more = unread > 1 ? ` +${unread - 1}` : '';
  let subject = p.kind === 'needs' ? 'needs you' : p.re && !from.startsWith(`${p.re}-`) ? p.re : p.kind;
  const bare = `📬 ${from}${more}`;
  if (subject) {
    const fixed = cellWidth(`📬 ${from} · ${more}`);
    if (fixed + cellWidth(subject) > room && room - fixed >= 7) subject = `${[...subject].slice(0, room - fixed - 1).join('').trimEnd()}…`;
    const full = `📬 ${from} · ${subject}${more}`;
    if (cellWidth(full) <= room) return full;
  }
  return cellWidth(bare) <= room ? bare : '';
}

// The quip slot: a fresh reaction, then waiting mail, then the rotation.
let quip = '', quipColor = C.Dim;
if (reaction && cellWidth(reaction) <= room) { quip = reaction; quipColor = C.Primary; }
if (!quip) { quip = mailPreview(room); if (quip) quipColor = C.Accent; }
if (!quip && room >= 12) quip = pickQuip(room);
const quipPosition = vibe?.layout?.quipPosition || 'right';
if (!quip) process.stdout.write(`${line}\n`);
else if (quipPosition === 'inline') process.stdout.write(`${line}${SEP}${paint(quipColor, quip)}\n`);
else process.stdout.write(`${line}${' '.repeat(Math.max(3, avail - visibleWidth(line) - cellWidth(quip)))}${paint(quipColor, quip)}\n`);
