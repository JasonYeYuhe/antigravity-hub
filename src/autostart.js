'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const LABEL = 'com.antigravity-hud.watch';
const LEGACY_LABELS = ['com.antigravity-hub.watch', 'com.antigravity-good-ui.watch'];

function labelToFileBase(label) {
  if (label === LABEL) return 'antigravity-hud';
  if (label === 'com.antigravity-hub.watch') return 'antigravity-hub';
  return 'antigravity-good-ui';
}

function xmlEscape(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getAutostartConfigPath(platform = process.platform, homeDir = os.homedir(), env = process.env, label = LABEL) {
  const fileBase = labelToFileBase(label);
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'LaunchAgents', `${label}.plist`);
  }
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', `${fileBase}.vbs`);
  }
  return path.join(homeDir, '.config', 'systemd', 'user', `${fileBase}.service`);
}

function buildAutostartFileContent(options = {}) {
  const platform = options.platform || process.platform;
  const homeDir = options.homeDir || os.homedir();
  const nodePath = options.nodePath || process.execPath;
  const cliPath = options.cliPath || path.resolve(__dirname, '..', 'bin', 'cli.js');
  const port = Number(options.port ?? 3789);

  if (platform === 'darwin') {
    const logPath = path.join(homeDir, 'Library', 'Logs', 'antigravity-hud.log');
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(nodePath)}</string>
    <string>${xmlEscape(cliPath)}</string>
    <string>watch</string>
    <string>--port</string>
    <string>${port}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${xmlEscape(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(logPath)}</string>
</dict>
</plist>
`;
  }

  if (platform === 'win32') {
    const cmd = `"${nodePath}" "${cliPath}" watch --port ${port}`.replace(/"/g, '""');
    return `Set WshShell = CreateObject("WScript.Shell")\r\nWshShell.Run "${cmd}", 0, False\r\n`;
  }

  return `[Unit]
Description=Antigravity HUD Watch Daemon
After=default.target

[Service]
ExecStart="${nodePath}" "${cliPath}" watch --port ${port}
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`;
}

function cleanupLegacyAutostart(options = {}) {
  const platform = options.platform || process.platform;
  const homeDir = options.homeDir || os.homedir();
  const env = options.env || process.env;
  const dryRun = Boolean(options.dryRun);
  const removed = [];

  for (const legacyLabel of LEGACY_LABELS) {
    const legacyPath = getAutostartConfigPath(platform, homeDir, env, legacyLabel);
    if (!fs.existsSync(legacyPath)) continue;
    if (!dryRun && platform === 'darwin') {
      const uid = typeof process.getuid === 'function' ? process.getuid() : '';
      spawnSync('launchctl', ['bootout', `gui/${uid}`, legacyPath], { stdio: 'ignore' });
    } else if (!dryRun && platform === 'linux') {
      spawnSync('systemctl', ['--user', 'disable', '--now', `${labelToFileBase(legacyLabel)}.service`], { stdio: 'ignore' });
    }
    try {
      fs.unlinkSync(legacyPath);
      removed.push(legacyPath);
    } catch {
      // ignore
    }
  }
  return removed;
}

function enableAutostart(options = {}) {
  const platform = options.platform || process.platform;
  const homeDir = options.homeDir || os.homedir();
  const env = options.env || process.env;
  const dryRun = Boolean(options.dryRun);
  const configPath = getAutostartConfigPath(platform, homeDir, env);
  const content = buildAutostartFileContent({ ...options, platform, homeDir });

  const legacyRemoved = cleanupLegacyAutostart({ platform, homeDir, env, dryRun });

  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, content, 'utf8');

  let serviceLoaded = false;
  if (!dryRun && platform === 'darwin') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : '';
    spawnSync('launchctl', ['bootout', `gui/${uid}`, configPath], { stdio: 'ignore' });
    const res = spawnSync('launchctl', ['bootstrap', `gui/${uid}`, configPath], { stdio: 'ignore' });
    serviceLoaded = res.status === 0;
  } else if (!dryRun && platform === 'linux') {
    spawnSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
    const res = spawnSync('systemctl', ['--user', 'enable', '--now', 'antigravity-hud.service'], { stdio: 'ignore' });
    serviceLoaded = res.status === 0;
  }

  return { enabled: true, platform, configPath, serviceLoaded, legacyRemoved };
}

function disableAutostart(options = {}) {
  const platform = options.platform || process.platform;
  const homeDir = options.homeDir || os.homedir();
  const env = options.env || process.env;
  const dryRun = Boolean(options.dryRun);
  const configPath = getAutostartConfigPath(platform, homeDir, env);

  if (!dryRun && platform === 'darwin') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : '';
    spawnSync('launchctl', ['bootout', `gui/${uid}`, configPath], { stdio: 'ignore' });
  } else if (!dryRun && platform === 'linux') {
    spawnSync('systemctl', ['--user', 'disable', '--now', 'antigravity-hud.service'], { stdio: 'ignore' });
  }

  if (fs.existsSync(configPath)) {
    fs.unlinkSync(configPath);
  }
  const legacyRemoved = cleanupLegacyAutostart({ platform, homeDir, env, dryRun });
  return { enabled: false, platform, configPath, legacyRemoved };
}

function getAutostartStatus(options = {}) {
  const platform = options.platform || process.platform;
  const homeDir = options.homeDir || os.homedir();
  const env = options.env || process.env;
  const configPath = getAutostartConfigPath(platform, homeDir, env);
  return {
    enabled: fs.existsSync(configPath),
    platform,
    configPath
  };
}

module.exports = {
  LABEL,
  LEGACY_LABELS,
  getAutostartConfigPath,
  buildAutostartFileContent,
  cleanupLegacyAutostart,
  enableAutostart,
  disableAutostart,
  getAutostartStatus
};
