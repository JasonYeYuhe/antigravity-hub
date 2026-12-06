'use strict';

const http = require('http');

const DEFAULT_CDP_PORTS = [9222, 9223, 9224, 9229, 9333];

function fetchJson(url, timeoutMs = 1200) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        raw += chunk;
      });
      res.on('end', () => {
        try {
          resolve(JSON.parse(raw));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('CDP probe timeout'));
    });
    req.on('error', reject);
  });
}

function isAntigravityPageTarget(target) {
  if (!target || target.type !== 'page' || !target.webSocketDebuggerUrl) return false;
  const url = String(target.url || '');
  const title = String(target.title || '');
  if (url.startsWith('devtools://') || url.startsWith('data:') || url.startsWith('about:')) return false;
  if (title.toLowerCase().includes('antigravity') || url.includes('workbench') || url.includes('index.html')) {
    return true;
  }
  return Boolean(url);
}

/**
 * Probe local loopback ports for Electron/Chromium CDP endpoints.
 */
async function discoverCdpTargets(ports = DEFAULT_CDP_PORTS) {
  const results = [];
  await Promise.all(
    ports.map(async (port) => {
      try {
        const list = await fetchJson(`http://127.0.0.1:${port}/json/list`, 900);
        if (!Array.isArray(list)) return;
        for (const item of list) {
          if (isAntigravityPageTarget(item)) {
            results.push({
              port,
              id: item.id,
              title: item.title || '',
              url: item.url || '',
              webSocketDebuggerUrl: item.webSocketDebuggerUrl
            });
          }
        }
      } catch {
        // Port not listening or not CDP
      }
    })
  );
  return results;
}

/**
 * Evaluate a JavaScript expression in a CDP page target using Node's built-in WebSocket.
 */
async function evaluateInTarget(wsUrl, expression, timeoutMs = 4000) {
  if (typeof globalThis.WebSocket !== 'function') {
    throw new Error('Node.js >= 20/22 global WebSocket is required for CDP live injection');
  }
  return new Promise((resolve, reject) => {
    const ws = new globalThis.WebSocket(wsUrl);
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {}
      reject(new Error('CDP evaluate timeout'));
    }, timeoutMs);

    ws.addEventListener('open', () => {
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: {
            expression,
            returnByValue: true,
            awaitPromise: true
          }
        })
      );
    });

    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if (msg.id !== 1) return;
        clearTimeout(timer);
        try {
          ws.close();
        } catch {}
        if (msg.error) {
          return reject(new Error(msg.error.message || 'CDP error'));
        }
        if (msg.result && msg.result.exceptionDetails) {
          return reject(new Error(msg.result.exceptionDetails.text || 'CDP evaluation exception'));
        }
        resolve(msg.result && msg.result.result ? msg.result.result.value : undefined);
      } catch (err) {
        clearTimeout(timer);
        reject(err);
      }
    });

    ws.addEventListener('error', (err) => {
      clearTimeout(timer);
      reject(err instanceof Error ? err : new Error('CDP WebSocket error'));
    });
  });
}

module.exports = {
  DEFAULT_CDP_PORTS,
  discoverCdpTargets,
  evaluateInTarget,
  isAntigravityPageTarget
};
