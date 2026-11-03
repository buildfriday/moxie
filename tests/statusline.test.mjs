// Hermetic checks for moxie's statusline: fake HOME (vibe + Claude settings), fake TEMP (caches),
// fake Wire dir, a throwaway git repo with a bare upstream.
// Usage: node tests/statusline.test.mjs [path/to/statusline.mjs]   (defaults to this repo's script)
import { spawnSync, execSync } from 'child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { fileURLToPath } from 'url';

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));
const SL = process.argv[2] ?? here('../scripts/statusline.mjs');
const root = mkdtempSync(join(tmpdir(), 'moxie-t-'));
const home = join(root, 'home'), temp = join(root, 'temp'), wire = join(root, 'wire');
const repo = join(root, 'repo').replace(/\\/g, '/'), bare = join(root, 'bare.git');
for (const d of [join(home, '.moxie'), join(home, '.claude'), temp, join(wire, 'sessions'), join(wire, 'mail'), join(wire, 'receipts')]) mkdirSync(d, { recursive: true });

const vibe = JSON.parse(readFileSync(here('../vibes/friday.json'), 'utf8'));
vibe.integrations = { wireDir: wire, topicalFile: join(root, 'topical.json') };
vibe.quips = { any: ['Rotation quip.'] };
writeFileSync(join(home, '.moxie', 'active.json'), JSON.stringify(vibe));
writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ autoCompactWindow: 450000 }));

const git = (args, cwd = repo) => execSync(`git ${args}`, { cwd, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' }).trim();
execSync(`git init -q --bare "${bare}"`);
mkdirSync(repo); git('init -q -b main'); git('config user.email t@t'); git('config user.name t');
writeFileSync(join(repo, 'a.txt'), '1'); git('add a.txt'); git('commit -q -m one');
git(`remote add origin "${bare.replace(/\\/g, '/')}"`); git('push -q -u origin main');

const SID = 'test-sid-0001';
const session = (name, sid, pid, cwd) => writeFileSync(join(wire, 'sessions', `${name}.json`),
  JSON.stringify({ name, sid, pid, cwd, seat: 'chris', runtime: 'claude', started: new Date().toISOString() }));
session('21308-chuckles', SID, process.pid, repo);

const clearGitCache = () => { for (const f of readdirSync(temp)) if (f.startsWith('moxie-wire-')) rmSync(join(temp, f)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = (input, cols = 131) => spawnSync('node', [SL], { input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, USERPROFILE: home, HOME: home, TEMP: temp, TMP: temp, COLUMNS: String(cols), FRIDAY_TOKEN_SLOT: '' } }).stdout;
const render = ({ tokens = 100000, cols = 131, extra = {} } = {}) => {
  const input = { session_id: SID, model: { display_name: 'Opus 5.5' }, effort: { level: 'xhigh' },
    context_window: { context_window_size: 1000000, current_usage: { input_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: tokens } },
    workspace: { project_dir: repo }, ...extra };
  const r = spawnSync('node', [SL], { input: JSON.stringify(input), encoding: 'utf8',
    env: { ...process.env, USERPROFILE: home, HOME: home, TEMP: temp, TMP: temp, COLUMNS: String(cols), FRIDAY_TOKEN_SLOT: '' } });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.replace(/\x1b\[[0-9;]*m/g, '').replace(/\n$/, '');
};
const cells = (s) => { let w = 0; for (const ch of s) { const c = ch.codePointAt(0); if (c === 0xFE0F || c === 0x200D) continue; w += c >= 0x1F000 || [0x2705, 0x23F3].includes(c) ? 2 : 1; } return w; };

let fail = 0;
const check = (name, ok, out) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      ${out}`}`); if (!ok) fail++; };
const has = (out, list) => list.some((l) => out.includes(l));

// Trunk: no branch, no crowd, no reaction on commit.
let out = render(); check('trunk: no branch segment', !out.includes('main'), out);
session('other', 'sid-peer', process.ppid, repo); clearGitCache();
out = render(); check('trunk: shared checkout is not crowded', !out.includes('👥'), out);
writeFileSync(join(repo, 'a.txt'), '2'); git('commit -qam two'); clearGitCache();
out = render(); check('trunk: commit gets no reaction', !has(out, vibe.reactions.commit), out);

// Feature branch.
git('checkout -q -b 21308-single-stop-dossier'); git('push -q -u origin 21308-single-stop-dossier'); clearGitCache();
out = render(); check('branch drops the issue prefix the name shows', out.includes('single-stop-dossier') && !out.includes('21308-single'), out);
check('crowd: 👥2 with a live peer in the same checkout', out.includes('👥2'), out);
writeFileSync(join(repo, 'a.txt'), '3'); git('commit -qam three'); clearGitCache();
out = render(); check('commit on a feature branch: commit reaction', has(out, vibe.reactions.commit), out);
out = render(); check('reaction holds on the next render', has(out, vibe.reactions.commit), out);
git('push -q'); clearGitCache();
out = render(); check('push: push reaction', has(out, vibe.reactions.push), out);
const st = join(temp, `moxie-state-${SID.replace(/[^a-zA-Z0-9]/g, '-')}.json`);
const clearEvent = () => { const s = JSON.parse(readFileSync(st, 'utf8')); s.event = null; writeFileSync(st, JSON.stringify(s)); };
clearEvent(); git('checkout -q -b other-branch'); writeFileSync(join(repo, 'a.txt'), '4'); git('commit -qam four'); clearGitCache();
render(); git('checkout -q 21308-single-stop-dossier'); clearGitCache();
out = render(); check('branch switch is not a commit', !has(out, [...vibe.reactions.commit, ...vibe.reactions.push]), out);

// Compaction.
clearEvent();
render({ tokens: 420000 });
out = render({ tokens: 30000 }); check('compaction: compact reaction', has(out, vibe.reactions.compact), out);
check('gauge reads toward compaction: 30k of 450k leaves 420k', out.includes('▰▱▱▱▱▱▱▱▱▱ 420k'), out);
clearEvent();
out = render({ tokens: 30000, extra: { context_window: { context_window_size: 1000000 } } });
check('unknown context keeps the last reading', JSON.parse(readFileSync(st, 'utf8')).ctx === 30002, out);
check('unknown context shows --', out.includes('▱▱▱▱▱▱▱▱▱▱ --'), out);

// Mail.
const box = join(wire, 'mail', '21308-chuckles.jsonl');
const ts = new Date().toISOString();
writeFileSync(box, JSON.stringify({ id: 'm1', ts, from: '21322-kobol', to: '21308-chuckles', re: 'or-review v4 rollout', kind: 'fyi', text: 'SECRET BODY' }) + '\n'); clearGitCache();
out = render(); check('mail: badge + preview with subject', out.includes('📬1') && out.includes('📬 21322-kobol · or-review v4 rollout'), out);
check('mail: body never shown', !out.includes('SECRET'), out);
writeFileSync(box, readFileSync(box, 'utf8') + JSON.stringify({ id: 'm2', ts: new Date(Date.now() + 1000).toISOString(), from: '21240-apollo', to: '21308-chuckles', re: '21240', kind: 'needs', text: 'x' }) + '\n'); clearGitCache();
out = render(); check('mail: newest wins, needs shows "needs you", +1 counts the rest', out.includes('📬 21240-apollo · needs you +1'), out);
out = render({ cols: 92 }); check('mail: narrow row shortens or drops the subject, row fits', cells(out) <= 88, `${cells(out)} cells: ${out}`);
writeFileSync(join(wire, 'receipts', '21308-chuckles.jsonl'), ['m1', 'm2'].map((id, i) => JSON.stringify({ kind: 'acked', mail: id, at: JSON.parse(readFileSync(box, 'utf8').split('\n')[i]).ts, to: '21308-chuckles' })).join('\n') + '\n'); clearGitCache();
out = render(); check('mail: acked lines clear badge and preview', !out.includes('📬'), out);

// Wire identities: the record is keyed by session id and lists every address the session has held. Each
// alias's box counts, but only the lines of this session's tenure there: from when it took a recycled name
// (`floor`), until another session reserved the name after it; and a line stamped for another session never.
const at = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const t0 = at(60_000), t1 = at(30_000);
rmSync(join(wire, 'sessions', '21308-chuckles.json'));
writeFileSync(join(wire, 'sessions', `${SID}.json`), JSON.stringify({ name: '21308-chuckles', sid: SID, pid: process.pid, cwd: repo, seat: 'chris', runtime: 'claude',
  started: t0, aliases: [{ name: 'orez-chuckles', since: t0, floor: true }, { name: '21308-chuckles', since: at(50_000), floor: true }] }));
mkdirSync(join(wire, 'names'), { recursive: true });
const holds = (name, sid, since) => writeFileSync(join(wire, 'names', `${name}.json`), JSON.stringify({ v: 1, name, sid, src: 'auto', since }));
const oldBox = join(wire, 'mail', 'orez-chuckles.jsonl');
const line = (id, ts, re, extra = {}) => ({ id, ts, from: 'peer', seat: 'friday', to: 'orez-chuckles', re, kind: 'fyi', text: 'x', ...extra });
holds('orez-chuckles', SID, t0);
writeFileSync(oldBox, [
  line('a0', at(90_000), 'previous holder'),
  line('a1', at(55_000), 'old name', { to_sid: SID }),
  line('a2', at(55_000), 'not mine', { to_sid: 'another-session' }),
].map((m) => JSON.stringify(m)).join('\n') + '\n'); clearGitCache();
out = render(); check('identity: an old alias box counts; a stamped stranger and the previous holder\'s line do not', out.includes('📬1') && out.includes('old name'), out);
holds('orez-chuckles', 'new-holder', t1);
writeFileSync(oldBox, [line('a3', at(40_000), 'mine before'), line('a4', at(10_000), 'theirs after')].map((m) => JSON.stringify(m)).join('\n') + '\n'); clearGitCache();
out = render(); check('identity: once another session holds the name, only lines from before it took over count', out.includes('📬1') && out.includes('mine before') && !out.includes('theirs'), out);
writeFileSync(oldBox, JSON.stringify(line('a5', at(5_000), 'stamped for me after', { to_sid: SID })) + '\n'); clearGitCache();
out = render(); check('identity: a line stamped for this session counts even after another took the name', out.includes('📬1') && out.includes('stamped for me after'), out);
rmSync(oldBox); clearGitCache();

// Background counts: the detached refresh writes ahead/behind/dirty, and the next render shows them.
writeFileSync(join(repo, 'a.txt'), '5'); git('commit -qam five'); writeFileSync(join(repo, 'a.txt'), '6');
for (const f of readdirSync(temp)) if (f.startsWith('moxie-gitcounts-')) rmSync(join(temp, f));
render();
let counts = null;
for (let i = 0; i < 40 && !counts; i++) { await sleep(250); const f = readdirSync(temp).find((n) => /^moxie-gitcounts-.*.json$/.test(n)); if (f) counts = JSON.parse(readFileSync(join(temp, f), 'utf8')); }
check('counts: detached refresh wrote ahead 1 and dirty', counts?.ahead === 1 && counts?.dirty === true, JSON.stringify(counts));
check('counts: lock released', !readdirSync(temp).some((n) => n.endsWith('.lock')), readdirSync(temp).join(','));
out = render(); check('counts: branch shows ↑1', out.includes('single-stop-dossier ↑1'), out);
git('checkout -q -- a.txt');

// Control characters from other programs never reach the terminal.
const ESC = String.fromCharCode(27), BEL = String.fromCharCode(7);
writeFileSync(join(root, 'topical.json'), JSON.stringify({ at: new Date().toISOString(), lines: [`${ESC}[2JWiped your screen`] }));
writeFileSync(box, JSON.stringify({ id: 'm9', ts: new Date().toISOString(), from: `evil${ESC}]0;title${BEL}`, to: '21308-chuckles', re: `re${ESC}[31m`, kind: 'fyi', text: 'x' }) + '\n'); clearGitCache();
clearEvent(); let rawOut = '';
for (let i = 0; i < 6; i++) { for (const f of readdirSync(temp)) if (f.startsWith('moxie-quip-')) rmSync(join(temp, f)); rawOut += raw({ session_id: SID, workspace: { project_dir: repo }, session_name: `x${ESC}[2Jy` }, 200); }
check('sanitize: no foreign escape sequences', ![`${ESC}[2J`, `${ESC}]0;`, `${ESC}[31m`, BEL].some((x) => rawOut.includes(x)), JSON.stringify(rawOut.slice(0, 200)));
check('sanitize: the mail envelope still shows, cleaned', rawOut.includes('📬 evil]0;title'), JSON.stringify(rawOut.slice(-160)));

// Rate limits: an idle pane's old numbers never overwrite a newer reading, and an unchanged pane never rewrites.
const rlDir = join(root, 'rl');
const v2 = JSON.parse(readFileSync(join(home, '.moxie', 'active.json'), 'utf8')); v2.integrations.rateLimitDir = rlDir; writeFileSync(join(home, '.moxie', 'active.json'), JSON.stringify(v2));
const rl = (sid, five, week) => spawnSync('node', [SL], { input: JSON.stringify({ session_id: sid, workspace: { project_dir: repo }, rate_limits: { five_hour: { used_percentage: five, resets_at: 1000 }, seven_day: { used_percentage: week, resets_at: 2000 } } }), encoding: 'utf8', env: { ...process.env, USERPROFILE: home, HOME: home, TEMP: temp, TMP: temp, COLUMNS: '131', FRIDAY_TOKEN_SLOT: '' } });
const rlRead = () => JSON.parse(readFileSync(join(rlDir, 'login.json'), 'utf8'));
rl('pane-busy', 70, 90); const busyAt = rlRead().at;
rl('pane-idle', 10, 80);
check('rate limits: a stale lower reading never lowers the file', rlRead().five_hour.used_percentage === 70 && rlRead().seven_day.used_percentage === 90, JSON.stringify(rlRead()));
await sleep(20); const afterIdle = rlRead().at; rl('pane-idle', 10, 80);
check('rate limits: an unchanged pane does not rewrite', rlRead().at === afterIdle, `${afterIdle} -> ${rlRead().at}`);
rl('pane-busy', 75, 91);
check('rate limits: a new reading from a live pane lands', rlRead().five_hour.used_percentage === 75, JSON.stringify(rlRead()));
v2.integrations.rateLimitDir = undefined; writeFileSync(join(home, '.moxie', 'active.json'), JSON.stringify(v2));

// Narrow panes and odd payloads.
for (const cols of [20, 24, 30]) { out = render({ cols }); check(`narrow ${cols}: fits`, cells(out) <= cols - 4, `${cells(out)} cells: ${out}`); }
const bad = spawnSync('node', [SL], { input: JSON.stringify({ session_id: 'x', workspace: { project_dir: 42 }, cwd: ['nope'] }), encoding: 'utf8', env: { ...process.env, USERPROFILE: home, TEMP: temp, TMP: temp, COLUMNS: '100' } });
check('non-string workspace path: exit 0', bad.status === 0, bad.stderr);

// Width.
for (const cols of [60, 80, 100, 131, 200]) { out = render({ cols }); check(`fits ${cols} cols`, cells(out) <= cols - 4, `${cells(out)} cells: ${out}`); }

rmSync(root, { recursive: true, force: true });
console.log(fail ? `${fail} FAILED` : 'all passed');
process.exit(fail ? 1 : 0);
