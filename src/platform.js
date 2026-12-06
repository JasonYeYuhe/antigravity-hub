'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

/**
 * Resolve the Antigravity data directory across macOS, Windows, and Linux.
 * Supports ANTIGRAVITY_DATA_DIR override for testing or custom installations.
 */
function getAppDataDir(env = process.env, homeDir = os.homedir()) {
  if (env.ANTIGRAVITY_DATA_DIR && env.ANTIGRAVITY_DATA_DIR.trim()) {
    return path.resolve(env.ANTIGRAVITY_DATA_DIR.trim());
  }
  return path.join(homeDir, '.gemini', 'antigravity');
}

function getBrainDir(env = process.env, homeDir = os.homedir()) {
  return path.join(getAppDataDir(env, homeDir), 'brain');
}

function getClientSupportDir(platform = process.platform, env = process.env, homeDir = os.homedir()) {
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', 'Antigravity');
  }
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, 'Antigravity');
  }
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
  return path.join(xdgConfig, 'Antigravity');
}

/**
 * Return candidate Antigravity client executable / bundle paths for the current OS.
 */
function getClientInstallCandidates(platform = process.platform, env = process.env, homeDir = os.homedir()) {
  if (platform === 'darwin') {
    return [
      '/Applications/Antigravity.app',
      '/Applications/Antigravity IDE.app',
      path.join(homeDir, 'Applications', 'Antigravity.app'),
      path.join(homeDir, 'Applications', 'Antigravity IDE.app')
    ];
  }
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local');
    const programFiles = env.ProgramFiles || 'C:\\Program Files';
    return [
      path.join(localAppData, 'Programs', 'Antigravity', 'Antigravity.exe'),
      path.join(programFiles, 'Antigravity', 'Antigravity.exe'),
      path.join(localAppData, 'Programs', 'antigravity-ide', 'Antigravity IDE.exe')
    ];
  }
  return [
    '/opt/Antigravity/antigravity',
    '/usr/bin/antigravity',
    '/usr/local/bin/antigravity',
    path.join(homeDir, '.local', 'share', 'Antigravity', 'antigravity')
  ];
}

function detectInstalledClients(platform = process.platform, env = process.env, homeDir = os.homedir()) {
  return getClientInstallCandidates(platform, env, homeDir).filter((p) => {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  });
}

function buildLaunchSpec(appPath, debugPort = 9222, platform = process.platform) {
  const portArg = `--remote-debugging-port=${Number(debugPort) || 9222}`;
  if (platform === 'darwin') {
    return {
      command: 'open',
      args: ['-a', appPath, '--args', portArg]
    };
  }
  return {
    command: appPath,
    args: [portArg]
  };
}

function launchAntigravityWithCdp(options = {}) {
  const platform = options.platform || process.platform;
  const debugPort = Number(options.debugPort ?? 9222);
  const clients = options.appPath ? [options.appPath] : detectInstalledClients(platform);
  if (clients.length === 0) {
    return { launched: false, error: 'No installed Antigravity client found.' };
  }
  const spec = buildLaunchSpec(clients[0], debugPort, platform);
  if (options.dryRun) {
    return { launched: true, dryRun: true, appPath: clients[0], debugPort, spec };
  }
  const child = spawn(spec.command, spec.args, { detached: true, stdio: 'ignore' });
  child.unref();
  return { launched: true, appPath: clients[0], debugPort, spec };
}

function openUrlInBrowser(url, platform = process.platform) {
  if (platform === 'darwin') {
    spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    return;
  }
  if (platform === 'win32') {
    spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    return;
  }
  spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
}

module.exports = {
  getAppDataDir,
  getBrainDir,
  getClientSupportDir,
  getClientInstallCandidates,
  detectInstalledClients,
  buildLaunchSpec,
  launchAntigravityWithCdp,
  openUrlInBrowser
};
