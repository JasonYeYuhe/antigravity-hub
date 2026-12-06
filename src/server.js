'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { collectSnapshot, parseTranscriptFile } = require('./collector');
const { getBrainDir } = require('./platform');

const UI_DIR = path.join(__dirname, 'ui');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml'
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function createDashboardServer(options = {}) {
  const host = options.host || '127.0.0.1';
  const port = Number(options.port ?? 3789);
  const brainDir = options.brainDir || getBrainDir();

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${host}:${port}`);
    const pathname = reqUrl.pathname;

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
      });
      return res.end();
    }

    if (pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, brainDir, pid: process.pid });
    }

    if (pathname === '/api/snapshot') {
      const snapshot = collectSnapshot({ brainDir });
      return sendJson(res, 200, snapshot);
    }

    if (pathname.startsWith('/api/session/')) {
      const id = decodeURIComponent(pathname.slice('/api/session/'.length)).replace(/[^a-zA-Z0-9_-]/g, '');
      const transcriptPath = path.join(brainDir, id, '.system_generated', 'logs', 'transcript.jsonl');
      if (!fs.existsSync(transcriptPath)) {
        return sendJson(res, 404, { error: 'Session not found' });
      }
      const session = parseTranscriptFile(transcriptPath, id);
      return sendJson(res, 200, session);
    }

    const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const safePath = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
    const fullPath = path.join(UI_DIR, safePath);

    if (!fullPath.startsWith(UI_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }

    const ext = path.extname(fullPath);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    fs.createReadStream(fullPath).pipe(res);
  });

  return {
    server,
    start() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          const addr = server.address();
          resolve({
            host,
            port: typeof addr === 'object' && addr ? addr.port : port,
            url: `http://${host}:${typeof addr === 'object' && addr ? addr.port : port}`
          });
        });
      });
    },
    stop() {
      return new Promise((resolve) => server.close(() => resolve()));
    }
  };
}

module.exports = {
  createDashboardServer
};
