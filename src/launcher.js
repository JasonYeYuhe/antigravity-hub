'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { detectInstalledClients } = require('./platform');

const MAC_APP_NAME = 'Antigravity HUD.app';
const LEGACY_MAC_APP_NAMES = ['Antigravity Hub.app', 'Antigravity Good UI.app'];
const LEGACY_WIN_NAMES = ['Antigravity Hub.vbs', 'Antigravity Good UI.vbs'];
const LEGACY_LINUX_NAMES = ['antigravity-hub.desktop', 'antigravity-good-ui.desktop'];

function getLauncherPath(options = {}) {
  const platform = options.platform || process.platform;
  const homeDir = options.homeDir || os.homedir();
  const appDir = options.appDir;

  if (platform === 'darwin') {
    if (appDir) return path.join(appDir, MAC_APP_NAME);
    try {
      fs.accessSync('/Applications', fs.constants.W_OK);
      return path.join('/Applications', MAC_APP_NAME);
    } catch {
      return path.join(homeDir, 'Applications', MAC_APP_NAME);
    }
  }
  if (platform === 'win32') {
    const base = appDir || path.join(homeDir, 'Desktop');
    return path.join(base, 'Antigravity HUD.vbs');
  }
  const base = appDir || path.join(homeDir, '.local', 'share', 'applications');
  return path.join(base, 'antigravity-hud.desktop');
}

function buildMacInfoPlist(version = '0.2.0') {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>launch</string>
  <key>CFBundleIconFile</key>
  <string>icon</string>
  <key>CFBundleIdentifier</key>
  <string>com.antigravity-hud.launcher</string>
  <key>CFBundleName</key>
  <string>Antigravity HUD</string>
  <key>CFBundleDisplayName</key>
  <string>Antigravity HUD</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${version}</string>
  <key>LSUIElement</key>
  <true/>
</dict>
</plist>
`;
}

function installLauncher(options = {}) {
  const platform = options.platform || process.platform;
  const homeDir = options.homeDir || os.homedir();
  const nodePath = options.nodePath || process.execPath;
  const cliPath = options.cliPath || path.resolve(__dirname, '..', 'bin', 'cli.js');
  const port = Number(options.port ?? 3789);
  const cdpPort = Number(options.cdpPort ?? 9223);
  const clients = options.clients || detectInstalledClients(platform, process.env, homeDir);
  const clientPath = options.clientPath || clients[0] || (platform === 'darwin' ? '/Applications/Antigravity.app' : 'antigravity');

  const launcherPath = getLauncherPath({ platform, homeDir, appDir: options.appDir });

  if (platform === 'darwin') {
    const macosDir = path.join(launcherPath, 'Contents', 'MacOS');
    const resDir = path.join(launcherPath, 'Contents', 'Resources');
    fs.mkdirSync(macosDir, { recursive: true });
    fs.mkdirSync(resDir, { recursive: true });

    const srcIcon = path.join(clientPath, 'Contents', 'Resources', 'icon.icns');
    if (fs.existsSync(srcIcon)) {
      fs.copyFileSync(srcIcon, path.join(resDir, 'icon.icns'));
    }

    fs.writeFileSync(path.join(launcherPath, 'Contents', 'Info.plist'), buildMacInfoPlist(), 'utf8');

    const launchScript = `#!/bin/zsh
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

if ! curl -sf --max-time 1 http://127.0.0.1:${port}/api/health >/dev/null 2>&1; then
  nohup "${nodePath}" "${cliPath}" watch --port ${port} >> "$HOME/Library/Logs/antigravity-hud.log" 2>&1 &
fi

# Check if Antigravity already has an active CDP target
HAS_CDP=$("${nodePath}" -e 'const { discoverCdpTargets } = require(process.argv[1]); discoverCdpTargets().then(t => console.log(t.length > 0 ? "1" : "0")).catch(() => console.log("0"));' "${path.resolve(__dirname, 'cdp.js')}" 2>/dev/null || echo "0")

if [ "$HAS_CDP" = "1" ]; then
  exec /usr/bin/open -a "${clientPath}"
fi

# If Antigravity is running without CDP, gracefully quit it so --remote-debugging-port takes effect
if pgrep -x "Antigravity" >/dev/null 2>&1; then
  /usr/bin/osascript -e 'tell application "Antigravity" to quit' >/dev/null 2>&1 || true
  for i in 1 2 3 4 5 6 7 8 9 10; do
    pgrep -x "Antigravity" >/dev/null 2>&1 || break
    sleep 0.5
  done
fi

# Pick the first available CDP port (avoids conflicts when Chrome uses 9222)
PICKED_PORT=${cdpPort}
for p in ${cdpPort} 9223 9224 9229 9333 9222; do
  if ! /usr/bin/nc -z 127.0.0.1 "$p" >/dev/null 2>&1; then
    PICKED_PORT="$p"
    break
  fi
done

exec /usr/bin/open -a "${clientPath}" --args --remote-debugging-port="$PICKED_PORT"
`;
    const execPath = path.join(macosDir, 'launch');
    fs.writeFileSync(execPath, launchScript, { encoding: 'utf8', mode: 0o755 });

    // Clean up legacy launchers if present in same parent directory
    for (const legacyName of LEGACY_MAC_APP_NAMES) {
      const legacyPath = path.join(path.dirname(launcherPath), legacyName);
      if (fs.existsSync(legacyPath)) {
        fs.rmSync(legacyPath, { recursive: true, force: true });
      }
    }

    return { installed: true, platform, launcherPath, clientPath, port, cdpPort };
  }

  if (platform === 'win32') {
    fs.mkdirSync(path.dirname(launcherPath), { recursive: true });
    const watchCmd = `"${nodePath}" "${cliPath}" watch --port ${port}`.replace(/"/g, '""');
    const appCmd = `"${clientPath}" --remote-debugging-port=${cdpPort}`.replace(/"/g, '""');
    const vbs = `Set WshShell = CreateObject("WScript.Shell")\r\nWshShell.Run "${watchCmd}", 0, False\r\nWshShell.Run "${appCmd}", 1, False\r\n`;
    fs.writeFileSync(launcherPath, vbs, 'utf8');
    for (const legacyName of LEGACY_WIN_NAMES) {
      const legacyPath = path.join(path.dirname(launcherPath), legacyName);
      if (fs.existsSync(legacyPath)) fs.rmSync(legacyPath, { force: true });
    }
    return { installed: true, platform, launcherPath, clientPath, port, cdpPort };
  }

  fs.mkdirSync(path.dirname(launcherPath), { recursive: true });
  const desktop = `[Desktop Entry]
Type=Application
Name=Antigravity HUD
Comment=Launch Antigravity with Antigravity HUD live overlay
Exec=/bin/sh -c '("${nodePath}" "${cliPath}" watch --port ${port} >/dev/null 2>&1 &); exec "${clientPath}" --remote-debugging-port=${cdpPort}'
Terminal=false
Categories=Development;Utility;
`;
  fs.writeFileSync(launcherPath, desktop, { encoding: 'utf8', mode: 0o755 });
  for (const legacyName of LEGACY_LINUX_NAMES) {
    const legacyPath = path.join(path.dirname(launcherPath), legacyName);
    if (fs.existsSync(legacyPath)) fs.rmSync(legacyPath, { force: true });
  }
  return { installed: true, platform, launcherPath, clientPath, port, cdpPort };
}

function uninstallLauncher(options = {}) {
  const platform = options.platform || process.platform;
  const homeDir = options.homeDir || os.homedir();
  const launcherPath = getLauncherPath({ platform, homeDir, appDir: options.appDir });

  if (fs.existsSync(launcherPath)) {
    fs.rmSync(launcherPath, { recursive: true, force: true });
  }
  return { installed: false, platform, launcherPath };
}

function getLauncherStatus(options = {}) {
  const platform = options.platform || process.platform;
  const homeDir = options.homeDir || os.homedir();
  const launcherPath = getLauncherPath({ platform, homeDir, appDir: options.appDir });
  return {
    installed: fs.existsSync(launcherPath),
    platform,
    launcherPath
  };
}

module.exports = {
  getLauncherPath,
  installLauncher,
  uninstallLauncher,
  getLauncherStatus
};
