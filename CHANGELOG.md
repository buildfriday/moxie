# Changelog

## Unreleased

### Changed
- **The row is rebuilt around what a session needs to know**, and fits itself to the width the client passes in `COLUMNS` (Claude indents 4; Grok's is the row itself). Segments drop from the least important when the row is narrow; the quip is chosen to fit the room left instead of being cut mid-word.
- **Context gauge measures toward auto-compaction**, not the whole window: Claude's `autoCompactWindow` setting, Grok's `auto_compact_threshold_percent`. It reads `▰▰▰▰▰▰▰▰▱▱ 63k`: the tokens still free before compaction. A 1M window compacting at 450k used to read 39% when it was 86% of the way there.
- **Subscription cap shows whichever of five-hour and weekly binds**, `wk 86%`, with its reset (`↺Wed`, `↺7a`) from 90%. A pane launched on a named slot with no reading yet shows `@<slot>`.
- **Prompt cache**: silent while warm, `⏳7m` in its last ten minutes, `🧊386k` once expired: what the next message re-sends uncached. `refreshInterval` keeps it counting while the pane sits idle.
- **Model is `opus xh`**: family and effort, lowercase. The session's title shows beside its name. The branch shows only off main/master, and drops an issue prefix the session's name already shows (`21308-chuckles` on `21308-single-stop-dossier` shows `single-stop-dossier`).
- **`layout.showName: false`** hides the agent's name; the totem carries the identity in the agent's colour. **`layout.showTitle: false`** hides the session title for terminals whose tabs already show it. The friday vibe sets both.
- **Rate-limit file is opt-in** via `integrations.rateLimitDir` (was a hard-coded `D:/chatter` path that any install would create).

### Added
- **Grok Build status line** -- `~/.moxie/statusline-grok.cmd` under `[ui.status_line] type = "command"` (Grok runs a command containing a path as one executable, so `node … --runtime grok` fails with os error 123; `moxie set` installs the wrapper on Windows). Reads Grok's `workspace.repo_root`, uses the row width Grok passes in `COLUMNS`, and never writes Claude's rate-limit files.
- **Mail preview** -- while mail waits, the quip slot shows its envelope: `📬 21322-kobol · or-review v4 +2`, `needs you` for a `needs` line. Never the text.
- **Reactions** -- vibe `reactions.{commit,push,compact}`: for a minute after a commit or push on a feature branch (read from the reflog, so a checkout, pull or rebase never counts), or a compaction, the quip slot reacts instead of rotating. Trunk commits are skipped so an auto-committing vault stays quiet.
- **`👥N`** -- N live Wire sessions registered in this feature checkout. Trunk checkouts are shared on purpose and never count.
- **Totem moods** -- a vibe's `totemMoods` (`default`, `late`, `hot`, `mail`, `critical`) picks the totem from the session's state; `totemStages` still works without it. The friday vibe ships `[>_>] [-_-] [o_o] [>_<] [x_x]`.
- **Integrations** (opt-in, vibe `integrations` block): `wireDir` shows the session's Wire name and an unread-mail badge (read-only, cached 10s); `topicalFile` mixes an agent's fresh `{ at, lines[] }` into the quips for four hours. A `mail` quip tag fires while mail waits.
- **Per-session quip cache** -- side-by-side panes in one project no longer say the same line.
- **Emoji signals** -- mail `📬2`, cache countdown `⏳7m`, cold cache `🧊386k`. Row width counts terminal cells, so emoji (two cells) and joiners (none) no longer throw off the fit. The friday vibe opens eleven quips with one.

### Fixed
- **Leaked temp files** -- a rate-limit write whose rename lost to another pane left `<slot>.json.<pid>.tmp` behind (60 found). The temp file is now removed on failure.
- **Unknown context shows `--`** -- a payload without context figures no longer renders as 0%.
- **Quips cut off early** -- the row assumed 30 columns of Claude chrome on the right and cut quips with `…` long before the edge.
- **Git no longer blocks a render** -- branch, HEAD, upstream and the last reflog entries are read from `.git` files (a render costs ~16ms over Node's own start, was 1.26s every 30s per repo for seven `git` calls). Ahead/behind/dirty come from one `git --no-optional-locks status` per repo per minute, run detached under a lock (in-line under Grok, which kills what a run leaves behind). The old inline `git status` could take `index.lock` out from under an agent's commit.
- **Idle panes no longer stamp stale rate limits as fresh** -- every render rewrote `<slot>.json` with a new `at`, so whichever idle pane drew last decided a launcher's headroom (seen live: five-hour readings of 1% to 73% within 4.5 minutes). A pane now writes only when its own numbers change, and never lowers a reading for the same reset.
- **Text from other programs loses control characters** (topical lines, mail envelopes, session titles), so an escape in them cannot repaint the terminal.
- **Narrow panes and odd payloads** -- the row falls back to the face, then nothing, instead of overflowing; `⚠️`-style emoji count two cells; a non-string workspace path no longer crashes; a detached HEAD is not a feature branch; untracked files count as dirty.

## v2.2.0 -- Burst Suppression + Grok/WSL Windows hooks (2026-07-28)

### Added
- **Burst suppression** -- machine-speed repetition (background subagent churn) detected and silenced after 3 rapid events (<1.5s apart). Recovery after 3s silence plays a burst-end sound. Human-speed prompts (2-5s apart) pass through normally.
- **Burst-end sounds** -- configurable per-hook `burstEnd` array in manifest. Warcraft: "whaddya want?" after UserPromptSubmit flood, "jobs done" after SubagentStop batch.
- **Burst state in health endpoint** -- `GET /health` now includes active burst states per hook for debugging.
- **Log rotation interval** -- daemon log trimmed every 60s (was: only at startup).

### Fixed
- **Windows sound hooks under WSL bash (Grok)** -- absolute `C:/Users/<name>/...` paths inside `cmd /c` were mangled when the parent invoker was WSL bash (error: `'hris' is not recognized`, exit 1 → red `stop [hooks:1]`). Hooks now use `%USERPROFILE%\.moxie\sounds\daemon.js` and always `exit /b 0` (parity with Unix `|| true`) so optional sounds never fail the harness. Claude/Git Bash and bare cmd still work.
- **`moxie set` no longer drops co-located non-moxie hooks** -- previously any matcher group that contained a moxie command was removed wholesale, wiping e.g. friday-hooks on SessionStart/UserPromptSubmit. Strip is per-command now.

### Changed
- **Base cooldowns raised** -- `DEFAULT_COOLDOWN` 100ms → 1000ms, `UserPromptSubmit` 100ms → 1000ms. No hook plays faster than 1/second.
- **Daemon version** -- 5.0 → 5.1

## v2.1.0 -- First-Run Sound Fix (2026-02-16)

### Fixed
- **duke soundPack mismatch** -- duke vibe pointed to serious-sam pack instead of its own duke pack (20 sounds)
- **First-run silence** -- `moxie set` now installs all sound packs (was: only matching pack). Demo and daemon can play any pack immediately.
- **Demo direct playback** -- when daemon isn't running, demo plays via ffplay/afplay directly. No more visual-only silence.
- **Demo daemon bootstrap** -- `ensureDaemon()` tries package source when deployed daemon doesn't exist
- **`moxie daemon start` on fresh install** -- auto-deploys daemon.js from package source
- **Packless vibe messaging** -- vibes without a matching sound pack show clear instructions instead of failing silently
- **README quick-start** -- uses a vibe with sounds for working one-command install
- **Demo pack playback** (PR #3) -- auto-installs packs and surfaces daemon errors instead of silent failure

## v2.0.0 -- 9 Sound Packs + Build Your Own (2026-02-15)

First npm release with the full sound system. 9 curated sound packs, custom pack scaffolding, comprehensive build-your-own guide, 2 new vibes, and massive package cleanup.

### Added
- **`moxie setup`** -- universal setup command: outputs daemon endpoint, curl examples, and a ready-to-paste AI prompt snippet for connecting any tool to Moxie's sound daemon
- **[Universal Setup guide](docs/universal-setup.md)** -- full docs for connecting Cursor, Copilot, Windsurf, or any AI tool with shell hooks to Moxie's daemon API
- **IDE Compatibility table** in README FAQ -- covers Claude Code, VS Code Copilot (native via shared `~/.claude/settings.json`), Copilot CLI, Cursor, JetBrains, Windsurf, and generic shell-hook tools
- **9 curated sound packs** -- warcraft, aoe, halo, glados, serious-sam, cnc, duke, unreal, doom
- **`moxie create <name>`** -- scaffold custom sound packs with template manifest
- **Build Your Own Pack guide** -- [`docs/build-your-own-pack.md`](docs/build-your-own-pack.md): sourcing, processing (ffmpeg pipeline), per-hook sound psychology, starter recipes for popular game themes, AI-assisted pack building prompt
- **Pack template** -- `examples/custom-pack/manifest.json` for custom pack starting point
- **Serious Sam vibe** -- Sam Stone, bombastic action hero personality
- **Chronically Online vibe** -- Unhinged, terminally internet-brained personality
- **Escalation pool support** -- `annoyedBarks` in UserPromptSubmit for rapid-fire submissions
- **Release checklist** -- `docs/release.md` reusable pre-publish verification

### Changed
- **14 vibes** (was 12) -- added serious-sam, chronically-online
- **9 sound packs** (was 12) -- curated down to 9
- **`sounds set` clean-install** -- cleans old files before copying to prevent stale WAV accumulation
- **README** -- sound pack listing table, build-your-own section, updated vibe tables, FAQ entry

## v2-dev-d -- Doubled Sound Fix + Polish (2026-02-12)

Fixes doubled stop sounds, adds cross-hook suppression, improves diagnostics.

### Fixed
- **Doubled stop sounds** -- per-hook default cooldowns based on max sound
  duration (Stop: 1500ms, Notification: 2000ms, SubagentStop: 1000ms,
  SessionStart: 3000ms). Packs without explicit cooldowns no longer default
  to 100ms for everything.
- **Notification + Stop pile-up** -- Stop suppressed within 1s of Notification
  (extends existing UserPromptSubmit suppression)
- **PID file race on reload** -- old daemon's exit handler deleted the PID
  file written by its replacement. `isReloading` flag skips PID cleanup
  during reload so the replacement's PID file survives.
- **`curl --connect-timeout 0.1` too tight via execSync** -- bumped to 0.5s
  in demo.js and moxie.js `daemon start/status`. Node's execSync→cmd.exe
  overhead made 100ms unreliable. Hook commands (via cmd.exe directly) keep 0.1s.
- **`moxie daemon status` reported "not running"** -- both the PID race and
  the connect-timeout caused false negatives. Both fixed.

### Added
- **`player` field in `/health`** -- reports `ffplay`, `afplay`, or Linux
  player name. Instant diagnostics.
- **Daemon auto-version check** -- `moxie set` compares running daemon version
  against source. If current, reloads manifest instead of full restart.
  Faster vibe switching, no audible gap.
- **`windowsHide: true` on build tools** -- process.js and audition-gen.js
  no longer flash terminal windows during sound remastering

## v2-dev-c -- ffplay Migration (2026-02-12)

mpv → ffplay. ffplay ships with ffmpeg (winget/scoop), reliably on PATH.
Sound Keeper eliminates ffplay's old DirectShow buffer concern.

### Changed
- **Audio player: mpv → ffplay** -- Windows and Linux now use ffplay.
  macOS unchanged (afplay). Linux fallback: aplay → paplay → ffplay.
- **ffplay flags**: `-nodisp -autoexit -vn -loglevel quiet`
- **All execSync() calls** now include `windowsHide: true` —
  fixes terminal window flash from SoundKeeper kill, curl health checks,
  and player detection (daemon.js, moxie.js, demo.js)
- **Install requirement**: ffmpeg (not mpv). `winget install ffmpeg` or
  `scoop install ffmpeg`

### Removed
- **mpv as audio player** -- removed from daemon.js, moxie.js, all docs.
  `daemon-mpv.js` stashed for reference.

## v2-dev-b -- Hardening (2026-02-12)

Crash fixes, race condition elimination, defense in depth. Carmack-style review surfaced 12 issues; 10 fixed here.

### Fixed
- **`/reload` port race (CRITICAL)** -- old daemon now calls `server.close()` before spawning replacement via `res.end()` callback. Eliminates EADDRINUSE on reload.
- **Windows exit cleanup** -- `process.on('exit')` handler ensures PID file cleanup on `process.exit()`, reload, and uncaught exceptions (SIGTERM doesn't fire on Windows `TerminateProcess`)
- **`playDirect` crash resilience** -- body wrapped in try/catch. Corrupt manifest JSON no longer hangs for 2s on safety timer.
- **EADDRINUSE losers retry via HTTP** -- cold-start race losers wait 200ms then route through the winning daemon (preserving cooldown, cross-hook suppression, history). Falls back to `playDirect` only on HTTP failure.
- **`stopDaemon` health check** -- queries `/health` first to get live PID. Falls back to PID file. Prevents killing innocent processes from recycled PIDs.
- **Sound Keeper restart backoff** -- exponential backoff (500ms → 1s → 2s). Three rapid failures (exit <5s) disables SK until daemon restart.
- **Path traversal belt-and-suspenders** -- `startsWith(SOUNDS_DIR)` check on resolved path in `/play-sound`, in addition to existing `..` string check

### Added
- **`version` field in `/health`** -- `DAEMON_VERSION` constant (`"4.1"`) in health response. Diagnoses stale daemon instantly.
- **Active child tracking** -- `playSound()` caps concurrent mpv processes at 10. Prevents fork-bomb from misconfigured `cooldown: 0`.
- **`/play-sound` history** -- direct file plays now appear in `moxie daemon status` history ring buffer

### Changed
- **`/play-file` → `/play-sound`** -- new `?pack=<name>&file=<filename>` API replaces raw filesystem paths. Path traversal rejected.
- **`playSound()` error handler** -- unhandled spawn errors (ENOENT when mpv missing) no longer crash the daemon
- **`moxie demo`** uses `http.request()` instead of `curl execSync` for sound playback
- **`moxie set` / `moxie sounds set`** bootstrap daemon for SessionStart instead of direct mpv spawn
- **`moxie daemon start`** adds `windowsHide: true` -- no console window flash
- **`hasAudioPlayer()`** cached at module level (was running `where mpv` 5 times)
- **`moxie test-sounds`** gutted to deprecation stub (3 lines → `moxie demo`)

## v2-dev-a -- Sound Engine v4 + Sound Packs (2026-02-12)

Full sound system: 8 sound packs, Sound Keeper for zero-clipping WASAPI playback, barks/clicks split, cross-hook suppression, demo mode, Linux native player support. Also: ccbridge merged into statusline, dead code cleanup, doc propagation.

### Added
- **`/play-sound` endpoint** -- play sound files by pack/filename through daemon (Sound Keeper warm)
- **`/status` alias** for `/health` endpoint
- **~~`moxie set` auto-removes `terminal_bell`~~** removed -- caused race conditions with Claude Code's concurrent writes to `~/.claude.json`
- **Sound packs** -- 5 initial packs (warcraft, aoe, glados, halo, serious-sam) with manifest.json + WAV files
- **Sound Keeper** -- 20KB binary keeps WASAPI warm, ~80ms playback latency vs ~200ms cold
- **Barks/clicks split** -- UserPromptSubmit supports voice barks (25% chance, 45s cooldown) + subtle clicks
- **Cross-hook suppression** -- Stop suppressed within 2s of UserPromptSubmit (prevents audio pile-up)
- **`moxie demo`** -- showcase mode: full session simulation, `--all` showreel, `--hook` taste test, `--record` clean output, `--list` dry run
- **Linux native players** -- `aplay` (ALSA) -> `paplay` (PulseAudio) -> `mpv` fallback chain, cached at startup
- **SessionStart on pack install** -- `moxie sounds set` and `moxie set` play a greeting immediately
- **`statusline.mjs --bridge`** -- ccstatusline integration via bridge flag (replaces standalone ccbridge.mjs)
- **Sound Keeper toggle** -- `moxie sounds keeper on|off` for systems that don't need WASAPI warming
- **Mute/unmute** -- `moxie sounds mute|unmute` silences playback without removing hooks
- **`MOXIE_SILENT`** -- env var suppresses all sounds in headless `claude -p` sessions
- **Serious Sam vibe** -- `vibes/serious-sam.json`
- **[`docs/sound-engine.md`](docs/sound-engine.md)** -- full v4 architecture, design decisions, troubleshooting
- **[`docs/sound-sourcing-guide.md`](docs/sound-sourcing-guide.md)** -- four-quadrant framework, variant guidance, pack building

### Changed
- **Bootstrap uses startup sound queue (`--play`)** -- Sound Keeper warms before first play, no WASAPI clipping
- **Hook `curl --connect-timeout`** reduced from 1s to 0.1s -- localhost is <1ms
- **`moxie demo` routes through daemon `/play-sound`** when available -- no direct mpv spawn
- **`daemon.js`** -- v4 engine: Sound Keeper + spawn-per-sound replaces v3 IPC/named-pipe approach
- **`moxie.js`** -- sound pack deployment, hook injection, daemon management, demo command, platform-aware player detection
- **`statusline.mjs`** -- absorbed ccbridge functionality via `--bridge` flag
- **`moxie set`** -- deploys daemon + Sound Keeper + sound pack, cleans up legacy scripts (ccbridge, old .ps1/.sh)
- **Hook commands** -- platform-aware `MOXIE_SILENT` guard (`cmd.exe` on Windows, `sh` on Unix); zero-overhead native shell syntax replaces `moxie-sound.mjs` Node.js wrapper
- **All manifests** -- normalized to version 4
- **STYLE_GUIDE.md** -- barks/clicks schema, sound categories, recommended cooldowns, pack building philosophy
- **CONTRIBUTING.md** -- sound pack section with category guidelines, barks/clicks guidance
- **README.md** -- sounds section, demo commands, silent mode, updated FAQ

### Removed
- **`scripts/ccbridge.mjs`** -- merged into `statusline.mjs --bridge`
- **`sounds/daemon-ipc.js`** -- archived v3 IPC daemon (in git history)
- **`cleanLegacyHooks()`** -- was a no-op (empty array)
- **Orphan files** -- `warcraft/working.wav`, `aoe/working.wav`, `serious-sam/_padded/`

## v1.5 — Node.js Unification + npm (2026-02-10)

Replaced 4 platform-split scripts with 2 cross-platform Node.js scripts. No more `jq` dependency. Faster Windows statusline (~30ms Node vs ~400ms PowerShell cold start). Now available via npm.

### Added
- **npm distribution** — `npx moxie-vibes set trail` for one-command install
- **`palette.worktree`** — optional color for worktree name display (falls back to accent)
- **Upgrade detection** — `moxie set` auto-updates moxie-owned statusLine commands (old `.ps1`/`.sh` → `.mjs`)
- **Old script cleanup** — removes leftover `.ps1`/`.sh` scripts from `~/.moxie/` on upgrade
- **ccstatusline warning** — detects ccstatusline and reminds to update widget commandPath

### Changed
- **`statusline.mjs`** replaces `statusline.ps1` + `statusline.sh` — single script, all platforms
- **`ccbridge.mjs`** replaces `ccbridge.ps1` + `ccbridge.sh` — single script, all platforms
- **`moxie.js`** — universal copy + settings injection, no platform branching
- **statusLine command** — now `node ~/.moxie/statusline.mjs` on all platforms
- **ccbridge commandPath** — now `node ~/.moxie/ccbridge.mjs`, 500ms timeout everywhere (no PowerShell cold start penalty)

### Removed
- `statusline.ps1`, `statusline.sh`, `ccbridge.ps1`, `ccbridge.sh`
- `jq` requirement for bash users

## v1.1 — Post-Install Fixes (2026-02-09)

Testing the full install flow (ccstatusline bridge, Windows, Mac/Linux) surfaced several issues. All fixed.

### Added
- **Quip layout option** — `layout.quipPosition` field in vibe JSON. `"right"` (default) for right-aligned quips, `"inline"` for compact quip-after-branch display. Implemented in both `statusline.ps1` and `statusline.sh`.
- **ccstatusline FAQ** in README
- **Hot-reload note** under "Switching Vibes" — settings.json changes apply without restarting

### Fixed
- **Bridge commandPath** — ccstatusline uses `execSync()`, so full command strings work. Windows: `pwsh -ExecutionPolicy Bypass -File ...` (no `.cmd` wrapper needed). Updated both bridge script headers and README.
- **Bridge maxWidth** — ANSI escape codes count against ccstatusline's character budget. Bumped recommended `maxWidth` from 60 to 120 in all docs and script comments.
- **Bridge timeout** — PowerShell cold start on Windows needs ~1-2s. Bumped recommended Windows timeout from 500ms to 3000ms.
- **Tag time ranges** — Docs said `late: 9pm-3am`, `morning: 3am-7am` but code does `late: 10pm-5am`, `morning: 5am-8am`. Fixed CONTRIBUTING.md and STYLE_GUIDE.md to match code.
- **`powershell` → `pwsh`** — statusline.ps1 header comment referenced old `powershell` executable. Updated to `pwsh`.

### Docs
- ccstatusline sequencing note: run ccstatusline first to generate config, then add moxie widget (it overwrites on first run)
- Layout option documented in README (schema example, How It Works section, Make Your Own) and STYLE_GUIDE.md

## v1.0 — Initial Release (2026-02-08)

12 built-in vibes, statusline scripts (PowerShell + bash), ccstatusline bridge, the interview flow.
