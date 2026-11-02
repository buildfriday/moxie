// moxie statusline for Claude Code and Grok Build (Node.js, cross-platform)
// Reads personality from ~/.moxie/active.json, shows metrics + git info + rotating quip
//
// Usage:
//   Claude Code, ~/.claude/settings.json:
//     "statusLine": { "type": "command", "command": "node ~/.moxie/statusline.mjs" }
//   Grok Build, ~/.grok/config.toml:
//     [ui.status_line]
//     type = "command"
//     command = "node ~/.moxie/statusline.mjs --runtime grok"
//
// Bridge mode (for ccstatusline widget):
//   node ~/.moxie/statusline.mjs --bridge
//   Outputs: AgentName · "quip" (no git info, reads cache only)
//
// Input: JSON on stdin. Claude Code and Grok send the same core fields (session_id, model,
// effort, context_window.used_percentage); they differ in where the project lives
// (Claude: workspace.project_dir, Grok: workspace.repo_root) and Grok sends no rate limits.
// Output: Single-line ANSI status bar
//
// Optional integrations, switched on by keys in the vibe's `integrations` block:
//   wireDir      a Wire coordination dir (sessions/, mail/, receipts/): shows this session's
//                Wire name and its unread mail count
//   topicalFile  JSON { at, lines[] } written by an agent run: fresh lines join the quip pool

import { readFileSync, writeFileSync, existsSync, statSync, mkdirSync, renameSync, readdirSync, unlinkSync } from 'fs';
import { join } from 'path';
import { homedir, tmpdir } from 'os';
import { execSync } from 'child_process';

const MOXIE_DIR = join(homedir(), '.moxie');
const VIBE_FILE = join(MOXIE_DIR, 'active.json');

const argValue = (flag) => { const i = process.argv.indexOf(flag); return i >= 0 ? process.argv[i + 1] ?? null : null; };
const runtime = argValue('--runtime') || 'claude';

// --- Load vibe config ---
let vibe = null;
try { vibe = JSON.parse(readFileSync(VIBE_FILE, 'utf8')); } catch {}

let agentName = 'Claude';
let nameColorCode = '44';
let primaryColor = '44';
let accentColor = '214';
let warningColor = '204';
let dimColor = '245';

if (vibe) {
  if (vibe.agent?.name) agentName = vibe.agent.name;
  if (vibe.agent?.nameColor) nameColorCode = vibe.agent.nameColor;
  if (vibe.palette?.primary) primaryColor = vibe.palette.primary;
  if (vibe.palette?.accent) accentColor = vibe.palette.accent;
  if (vibe.palette?.warning) warningColor = vibe.palette.warning;
  if (vibe.palette?.dim) dimColor = vibe.palette.dim;
}

let worktreeColor = accentColor;
if (vibe?.palette?.worktree) worktreeColor = vibe.palette.worktree;

// --- ANSI Colors (256-color) ---
const C = {
  Name:    `\x1b[38;5;${nameColorCode}m`,
  Primary: `\x1b[38;5;${primaryColor}m`,
  BarLow:  `\x1b[38;5;${primaryColor}m`,
  BarMid:  `\x1b[38;5;${accentColor}m`,
  BarHigh: `\x1b[38;5;${warningColor}m`,
  Quip:    `\x1b[38;5;${dimColor}m`,
  Dim:     `\x1b[38;5;${dimColor}m`,
  Accent:  `\x1b[38;5;${accentColor}m`,
  Warning: `\x1b[38;5;${warningColor}m`,
  Worktree: `\x1b[38;5;${worktreeColor}m`,
  Reset:   '\x1b[0m',
};

// --- Read stdin JSON ---
let inputJson = null;
try {
  const raw = readFileSync(0, 'utf8');
  if (raw) inputJson = JSON.parse(raw);
} catch {}

const sessionId = typeof inputJson?.session_id === 'string' ? inputJson.session_id : null;
const fileSafe = (s) => String(s).replace(/[^a-zA-Z0-9]/g, '-').replace(/-+$/, '');

// --- Context percentage (unknown when the client sent none; shown as --, never as 0) ---
const ctxRaw = inputJson?.context_window?.used_percentage;
const contextKnown = ctxRaw != null && Number.isFinite(Number(ctxRaw));
const contextPct = contextKnown ? Math.max(0, Math.min(100, Math.floor(Number(ctxRaw)))) : 0;

// --- Model and effort ---
const modelName = typeof inputJson?.model?.display_name === 'string' ? inputJson.model.display_name : null;
const effortLevel = typeof inputJson?.effort?.level === 'string' ? inputJson.effort.level : null;

// --- Session duration ---
let sessionMs = 0;
if (inputJson?.cost?.total_duration_ms != null) {
  sessionMs = Number(inputJson.cost.total_duration_ms);
}
const sessionMin = Math.floor(sessionMs / 60000);

// --- Rate-limit headroom -> D:/chatter/state/rate-limits/<slot>.json (Claude only) ---
// Friday's launcher (`dispatch`) picks which Max subscription a new session runs on by
// headroom, and headroom is only visible from inside a session that has already talked to
// the API: the long-lived setup-token slots get HTTP 403 on the usage endpoint. So
// every pane leaves its own numbers on disk for the next launch to read. `rate_limits` is
// absent until the first API response of a session, and a render with no numbers must NOT
// blank out numbers an earlier render already wrote — it leaves the file alone instead, so
// the file's `at` ages honestly and the reader's staleness rule can do its job. Other
// runtimes never write here: their context and session would land in a Claude sub's file.
const RATE_LIMIT_DIR = 'D:/chatter/state/rate-limits';
const tokenSlot = process.env.FRIDAY_TOKEN_SLOT || 'login';
const fiveHour = runtime === 'claude' ? inputJson?.rate_limits?.five_hour ?? null : null;
const sevenDay = runtime === 'claude' ? inputJson?.rate_limits?.seven_day ?? null : null;
const fiveHourPct = typeof fiveHour?.used_percentage === 'number' ? Math.round(fiveHour.used_percentage) : null;

if (runtime === 'claude') {
  const rlFile = join(RATE_LIMIT_DIR, `${tokenSlot}.json`);
  const tmp = `${rlFile}.${process.pid}.tmp`;
  try {
    let skipWrite = false;
    if (fiveHour == null) {
      try { skipWrite = typeof JSON.parse(readFileSync(rlFile, 'utf8'))?.five_hour?.used_percentage === 'number'; } catch {}
    }
    if (!skipWrite) {
      mkdirSync(RATE_LIMIT_DIR, { recursive: true });
      writeFileSync(tmp, JSON.stringify({
        slot: tokenSlot,
        session_id: sessionId,
        five_hour: fiveHour,
        seven_day: sevenDay,
        context_pct: contextKnown ? contextPct : null,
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

// --- Bridge mode (--bridge) ---
const bridgeMode = process.argv.includes('--bridge');

// --- Wire: this session's name and unread mail (optional) ---
// Mirrors Friday's scripts/src/wire/core.ts read path: a session reads its own box, plus its
// seat's box when it is the newest live Claude session of that seat (`recipientBoxes`); a line
// is unread until it carries an `ack` or a settling receipt for that exact line (`readBox`).
// Read-only: a status render never registers, renames or acknowledges anything.
const WIRE_DIR = vibe?.integrations?.wireDir || process.env.MOXIE_WIRE_DIR || null;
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
if (WIRE_DIR && sessionId && !process.argv.includes('--bridge')) {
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

// --- Context bar (10 chars) ---
const filled = Math.floor(contextPct / 10);
const empty = 10 - filled;
const barStr = '\u2588'.repeat(filled);
const emptyStr = '\u2591'.repeat(empty);

const barColor = contextPct >= 80 ? C.BarHigh : contextPct >= 60 ? C.BarMid : C.BarLow;
const bar = `${barColor}${barStr}${C.Dim}${emptyStr}${C.Reset}`;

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
  const gitC = projectDir ? ['-C', `"${projectDir}"`] : [];

  try {
    gitInfo.branch = execSync(`git ${gitC.join(' ')} branch --show-current`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
  } catch {}

  if (!gitInfo.branch) {
    try {
      const remoteRef = execSync(`git ${gitC.join(' ')} for-each-ref --points-at HEAD --format=%(refname:short) refs/remotes/`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim().split('\n')[0];
      if (remoteRef) gitInfo.branch = remoteRef.replace(/^origin\//, '');
    } catch {}
  }
  if (!gitInfo.branch) {
    try {
      gitInfo.branch = execSync(`git ${gitC.join(' ')} rev-parse --short HEAD`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
    } catch {}
  }
  if (!gitInfo.branch) gitInfo.branch = 'detached';

  // Worktree detection
  try {
    const toplevel = execSync(`git ${gitC.join(' ')} rev-parse --show-toplevel`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
    if (toplevel) {
      const dotGit = join(toplevel, '.git');
      if (existsSync(dotGit) && statSync(dotGit).isFile()) {
        gitInfo.worktree = true;
        gitInfo.worktreeName = toplevel.split(/[/\\]/).pop();
      }
    }
  } catch {}

  // Ahead
  try {
    const ahead = execSync(`git ${gitC.join(' ')} rev-list --count --left-only HEAD...@{upstream}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
    if (/^\d+$/.test(ahead)) gitInfo.ahead = parseInt(ahead, 10);
  } catch {}

  // Dirty
  try {
    const porcelain = execSync(`git ${gitC.join(' ')} status --porcelain`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
    gitInfo.dirty = porcelain.length > 0;
  } catch {}

  // Behind
  try {
    const behind = execSync(`git ${gitC.join(' ')} rev-list --count --right-only HEAD...@{upstream}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
    if (/^\d+$/.test(behind)) gitInfo.behind = parseInt(behind, 10);
  } catch {}

  // Write cache
  try { writeFileSync(cacheFile, JSON.stringify(gitInfo)); } catch {}
}

// --- Build active tags ---
const activeTags = ['any'];
const now = new Date();
const hour = now.getHours();
const dow = now.getDay(); // 0=Sun, 6=Sat
const lateHour = hour >= 22 || hour < 5;

if (contextPct < 30) activeTags.push('chill');
else if (contextPct <= 70) activeTags.push('warm');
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

// --- Topical lines (optional): an agent's notes on the day, mixed into the pool while fresh ---
const TOPICAL_FILE = vibe?.integrations?.topicalFile || process.env.MOXIE_TOPICAL_FILE || null;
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

// --- Select quip (cached 45s, per session so side-by-side panes don't say the same thing) ---
const quipCacheFile = join(tmpdir(), `moxie-quip-${sessionId ? fileSafe(sessionId) : cacheSlug}.json`);
const quipTTL = 45;
let quip = '';
let quipCacheValid = false;

if (existsSync(quipCacheFile)) {
  try {
    const quipAge = (Date.now() - statSync(quipCacheFile).mtimeMs) / 1000;
    if (quipAge < quipTTL) {
      const cached = JSON.parse(readFileSync(quipCacheFile, 'utf8'));
      quip = cached.quip || '';
      quipCacheValid = true;
    }
  } catch {}
}

if (!quipCacheValid && (vibe?.quips || topical.length)) {
  const eligible = [];

  // Match simple tags
  for (const tag of activeTags) {
    const tagQuips = vibe?.quips?.[tag];
    if (Array.isArray(tagQuips)) eligible.push(...tagQuips);
  }

  // Match combo tags (keys containing commas)
  for (const key of Object.keys(vibe?.quips ?? {})) {
    if (!key.includes(',')) continue;
    const comboTags = key.split(',').map(t => t.trim());
    if (comboTags.every(t => activeTags.includes(t))) {
      const comboQuips = vibe.quips[key];
      if (Array.isArray(comboQuips)) eligible.push(...comboQuips);
    }
  }

  // Fallback to 'any'
  if (eligible.length === 0 && Array.isArray(vibe?.quips?.any)) {
    eligible.push(...vibe.quips.any);
  }

  // Fresh topical lines win half the draws: they are about today, the pool is about always.
  if (topical.length && (eligible.length === 0 || Math.random() < 0.5)) {
    quip = topical[Math.floor(Math.random() * topical.length)];
  } else if (eligible.length > 0) {
    quip = eligible[Math.floor(Math.random() * eligible.length)];
  }

  try { writeFileSync(quipCacheFile, JSON.stringify({ quip })); } catch {}
}

// --- Bridge mode output ---
if (bridgeMode) {
  const bullet = `${C.Dim}\u00B7${C.Reset}`;
  process.stdout.write(`${C.Name}${agentName}${C.Reset} ${bullet} ${C.Quip}${quip}${C.Reset}\n`);
  process.exit(0);
}

// --- Layout option ---
const quipPosition = vibe?.layout?.quipPosition || 'right';

// --- ANSI 256 helper ---
function ansi256(code, text) {
  return `\x1b[38;5;${code}m${text}\x1b[0m`;
}

// --- Build status line ---
const bullet = `${C.Dim}\u00B7${C.Reset}`;
const parts = [];

parts.push(`${C.Name}${agentName}${C.Reset}`);

// --- Totem: a mood from the session's state when the vibe defines moods, else context stages ---
const totem = vibe?.totem || '';
if (totem) {
  let displayTotem = totem;
  const moods = vibe?.totemMoods;
  if (moods && typeof moods === 'object') {
    const mood = contextPct >= 85 ? 'critical'
      : unread > 0 ? 'mail'
      : contextPct >= 60 ? 'hot'
      : lateHour ? 'late'
      : 'default';
    displayTotem = moods[mood] || moods.default || totem;
  } else {
    const totemStages = vibe?.totemStages;
    if (totemStages?.length) {
      for (let i = totemStages.length - 1; i >= 0; i--) {
        const stage = totemStages[i];
        if (stage?.threshold != null && stage?.totem && contextPct >= stage.threshold) {
          displayTotem = stage.totem;
          break;
        }
      }
    }
  }
  const totemColor = contextPct > 80 ? warningColor
    : contextPct > 60 ? accentColor : primaryColor;
  parts.push(ansi256(totemColor, displayTotem));
}

// --- Who: the Wire name, with a mail badge when something is waiting ---
if (wire?.name) {
  parts.push(`${C.Accent}${wire.name}${C.Reset}${unread > 0 ? ` ${C.Warning}\u2709${unread}${C.Reset}` : ''}`);
  parts.push(bullet);
}

parts.push(contextKnown ? `${bar} ${C.Reset}${contextPct}%` : `${bar} ${C.Dim}--%${C.Reset}`);
if (fiveHourPct != null) {
  parts.push(bullet);
  parts.push(`${fiveHourPct >= 80 ? C.BarHigh : fiveHourPct >= 60 ? C.BarMid : C.Dim}5h ${fiveHourPct}%${C.Reset}`);
}
if (modelName) {
  parts.push(bullet);
  parts.push(`${C.Dim}${modelName}${effortLevel ? ` ${effortLevel}` : ''}${C.Reset}`);
}
parts.push(bullet);
parts.push(`${C.Primary}${gitInfo.branch}${C.Reset}`);

if (gitInfo.ahead > 0) {
  parts.push(`${C.Dim}\u2191${gitInfo.ahead}${C.Reset}`);
}

if (gitInfo.worktree) {
  const wtName = gitInfo.worktreeName || 'worktree';
  parts.push(bullet);
  parts.push(`${C.Worktree}${wtName}${C.Reset}`);
}

const visible = (s) => s.replace(/\x1b\[[0-9;]*m/g, '').length;

if (quipPosition === 'inline' && quip) {
  parts.push(bullet);
  parts.push(`${C.Quip}${quip}${C.Reset}`);
  process.stdout.write(parts.join(' ') + '\n');
} else {
  const line1 = parts.join(' ');
  const visibleLeft = visible(line1);
  // Grok sets COLUMNS to the row it paints; Claude Code's own chrome needs a margin.
  const termWidth = process.stdout.columns || parseInt(process.env.COLUMNS) || 120;
  const margin = runtime === 'grok' ? 0 : 30;
  const room = termWidth - visibleLeft - margin - 2;
  // A quip that cannot fit is shortened, and dropped when shortening would leave a stub.
  let shown = quip;
  if (shown.length > room) shown = room >= 16 ? `${shown.slice(0, room - 1).trimEnd()}\u2026` : '';
  const gap = Math.max(2, termWidth - visibleLeft - shown.length - margin);
  process.stdout.write(shown ? `${line1}${' '.repeat(gap)}${C.Quip}${shown}${C.Reset}\n` : `${line1}\n`);
}
