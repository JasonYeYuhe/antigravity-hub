# Antigravity Good UI

A clean, lightweight, zero-dependency context, token & cost dashboard for **Google Antigravity** — built **macOS-first** with cross-platform support (Windows & Linux).

## Why this exists

Instead of patching `app.asar` (which breaks macOS `ElectronAsarIntegrity` code signing) or bundling heavy proxies and visual gimmicks, **Antigravity Good UI** focuses strictly on what matters:

- **Active Context Meter**: Real-time context window usage (`%` + tokens), turn-by-turn growth sparkline, and session switcher.
- **Usage & Cost Summary**: Today / This Month / All-Time token totals, estimated API-equivalent cost, and prompt cache savings.
- **20-Week Activity Heatmap**: GitHub-style daily token activity grid.
- **Model Breakdown & Recent Calls**: Per-model cache hit rate, turns, and recent call log.
- **Zero-Disk-Patch Live Pill (Optional)**: Injects a minimal Shadow DOM floating pill into Antigravity via CDP (`--remote-debugging-port=9222`) without touching `app.asar`.
- **Zero External Dependencies**: Uses only Node.js built-ins (`node >= 20`, tested on Node 26).

## Quick Start

```bash
# 1. Check local Antigravity paths & CDP status
node bin/cli.js check

# 2. Print a quick terminal summary
node bin/cli.js summary

# 3. Start the Web Dashboard and open it in your browser
node bin/cli.js serve --open

# 4. (Optional) Start continuous watch daemon (auto re-injects on restart/reload)
node bin/cli.js watch

# 5. Enable login autostart (macOS LaunchAgent / Windows Startup / Linux systemd)
node bin/cli.js autostart enable
node bin/cli.js autostart status
node bin/cli.js autostart disable
```

On macOS, to enable CDP live injection without modifying the app bundle:

```bash
open -a "/Applications/Antigravity.app" --args --remote-debugging-port=9222
```

## Cross-Platform Support

| Platform | Data Directory | Client Detection | Live Injection |
| --- | --- | --- | --- |
| **macOS** (Primary) | `~/.gemini/antigravity` | `/Applications/Antigravity.app`, `~/Applications/...` | CDP (`open -a ... --args --remote-debugging-port=9222`) |
| **Windows** | `%USERPROFILE%\.gemini\antigravity` | `%LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe` | CDP (`Antigravity.exe --remote-debugging-port=9222`) |
| **Linux** | `~/.gemini/antigravity` | `/opt/Antigravity/antigravity`, `/usr/bin/antigravity` | CDP (`antigravity --remote-debugging-port=9222`) |

You can override the data directory anytime with `ANTIGRAVITY_DATA_DIR=/custom/path`.

## Testing

```bash
npm test
```

## License

MIT
