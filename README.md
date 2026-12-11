# Antigravity HUD

[![CI](https://github.com/JasonYeYuhe/antigravity-hud/actions/workflows/ci.yml/badge.svg)](https://github.com/JasonYeYuhe/antigravity-hud/actions/workflows/ci.yml)

A clean, zero-dependency context, prompt-cache, tool-bloat & cost HUD for **Google Antigravity** — built **macOS-first** with cross-platform support (Windows & Linux).

## Why Antigravity HUD

Instead of patching `app.asar` (which breaks macOS `ElectronAsarIntegrity` code signing) or bundling heavy proxies, **Antigravity HUD** reads local transcripts incrementally and injects an optional Shadow DOM HUD pill over CDP:

- **Active Context Meter & Prompt Cache Advisor**: Real-time context window usage (`%` + tokens), turn-by-turn sparkline, live 5-minute cache TTL countdown, model-switch & cold-cache drop detection, and bilingual actionable tips.
- **Context Bloat & Tool Attribution Inspector**: Pinpoints which tools (`read_file`, `run_command`, etc.) and which turns drove the largest context jumps so you know exactly when to `/compact`.
- **Subagent Task Rollup**: Links parent conversations with spawned subagent threads to show the true total tokens and cost of complex multi-agent tasks.
- **Draggable Floating HUD Pill (Zero Disk Patch)**: Injects a Shadow DOM floating pill + expandable drawer into Antigravity via CDP (`--remote-debugging-port=9223`, auto-fallback when a port like `9222` is occupied by Chrome) with drag-to-move, position persistence, double-click collapse, and live **SSE** streaming.
- **Threshold Alerts & Native OS Notifications**: Configurable daily budget, context warning %, and cache-expiring alerts with macOS / Linux / Windows desktop notifications.
- **Sessions Explorer, Custom Pricing & Export**: Search and filter sessions by keyword, model, or date range; customize model pricing in `~/.config/antigravity-hud/config.json` or the Web UI; export CSV or JSON reports.
- **Incremental Parse Cache + SSE Stream**: Caches parsed `transcript.jsonl` files by `(mtimeMs, size)` and pushes real-time updates over `/api/stream`.
- **Zero External Dependencies**: Uses only Node.js built-ins (`node >= 20`).

## Quick Start

```bash
# 1. One-command setup: enable login autostart + install 1-click OS launcher (macOS .app / Win .vbs / Linux .desktop)
node bin/cli.js setup

# 2. Check local Antigravity paths, config, autostart, launcher & CDP status
node bin/cli.js check

# 2. One-command launch of Antigravity with CDP debugging enabled
node bin/cli.js launch

# 3. Print a quick terminal summary (context, cache, top bloat tool, alerts)
node bin/cli.js summary

# 4. Start the Web HUD and open it in your browser
node bin/cli.js serve --open

# 5. Start continuous watch daemon (auto re-injects HUD pill + desktop alerts)
node bin/cli.js watch --launch

# 6. Export usage report (CSV or JSON)
node bin/cli.js export --format csv --out usage.csv

# 7. View or update config (~/.config/antigravity-hud/config.json)
node bin/cli.js config show
node bin/cli.js config set alerts.dailyBudgetUsd 15

# 8. Manage login autostart or 1-click OS launcher individually
node bin/cli.js autostart enable|disable|status
node bin/cli.js launcher install|uninstall|status

# 9. CLI Pulse integration bridge (status, standardized JSON payload, or open CLI Pulse)
node bin/cli.js pulse status
node bin/cli.js pulse export
node bin/cli.js pulse open
```

## CLI Pulse Integration

**Antigravity HUD** includes a built-in local bridge for [CLI Pulse](https://github.com/cli-pulse/cli-pulse):

- **Telemetry Bridge (`GET /api/pulse` & `~/.config/antigravity-hud/pulse-snapshot.json`)**: Exposes a versioned (`schemaVersion: 1`) JSON snapshot of Antigravity's active session context, burn rate, cache TTL, tool bloat, 5H/7D rolling usage, and alerts.
- **Multi-Provider Sync**: Place or point `cliPulse.snapshotPath` to a JSON file (`~/.config/antigravity-hud/cli-pulse-providers.json`) with `{ "providers": [{ "name": "Claude", "plan": "Max", "usedPct": 42, "costTodayUsd": 3.5 }] }` to display multi-provider quotas directly inside Antigravity's floating HUD and Web UI.
- **One-Click Launch**: Auto-detects locally installed `CLI Pulse.app` on macOS (without reading any private credentials or Keychain) for one-click access from the HUD drawer.

## Cross-Platform Support

| Platform | Data Directory | Client Detection | Live Injection |
| --- | --- | --- | --- |
| **macOS** (Primary) | `~/.gemini/antigravity` | `/Applications/Antigravity.app`, `~/Applications/...` | `agy-hud launch` / CDP |
| **Windows** | `%USERPROFILE%\.gemini\antigravity` | `%LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe` | `agy-hud launch` / CDP |
| **Linux** | `~/.gemini/antigravity` | `/opt/Antigravity/antigravity`, `/usr/bin/antigravity` | `agy-hud launch` / CDP |

Override paths anytime via `ANTIGRAVITY_DATA_DIR=/custom/path` or `ANTIGRAVITY_HUD_CONFIG=/custom/config.json`.

## Testing

```bash
npm test
```

## License

MIT
