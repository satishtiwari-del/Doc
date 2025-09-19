const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { spawn, fork } = require('child_process');
const ExcelJS = require('exceljs');

const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;
const DOCS_DIR = path.join(__dirname, 'Documents');
const PUBLIC_DIR = path.join(__dirname, 'public');
const COLLABORA_PUBLIC_BASE = process.env.COLLABORA_URL || 'http://localhost:9980';
const WOPI_HOST_PUBLIC = process.env.WOPI_PUBLIC || 'http://host.docker.internal:3000';
const DOCUMENTS_DIR = path.join(__dirname, 'Documents');
const app = express();
app.use(cors());
app.use(express.json());
app.use('/public', express.static(PUBLIC_DIR));

// ------------------------
// In-memory log buffer for diagnostics
// ------------------------
const LOG_BUFFER = [];
const MAX_LOG_LINES = 2000;
const originalConsoleLog = console.log;
console.log = (...args) => {
  try {
    const line = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
    LOG_BUFFER.push(`${new Date().toISOString()} ${line}`);
    if (LOG_BUFFER.length > MAX_LOG_LINES) LOG_BUFFER.splice(0, LOG_BUFFER.length - MAX_LOG_LINES);
  } catch {}
  originalConsoleLog.apply(console, args);
};

// ------------------------
// Helpers
// ------------------------
function base64UrlEncode(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');

}


// ===== Excalidraw helpers & in-memory lock state =====
const inMemoryLocks = new Map(); // key: fullPath, value: { token, expiresAtMs }

function getFullPathFromFileId(fileId) {
  const name = fileNameFromId(fileId);
  return path.join(DOCUMENTS_DIR, path.basename(name));
}
function base64UrlDecode(str) {
  str = str.replace(/-/g, '+').replace(/_/g, '/');
  while (str.length % 4) str += '=';
  return Buffer.from(str, 'base64');
}
function ensureDir(p) {
  if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
}

// Token registry (in-memory) for demo/load test
// token -> { fileId, userId, userName, expiresAt }
const tokenStore = new Map();

function createToken({ fileId, userId, userName, ttlSec }) {
  const token = base64UrlEncode(crypto.randomBytes(32));
  const expiresAt = Date.now() + Math.max(60, Number(ttlSec || 3600)) * 1000;
  tokenStore.set(token, { fileId, userId, userName, expiresAt });
  return { token, expiresAt };
}

function validateToken(token, fileId) {
  const rec = tokenStore.get(token);
  if (!rec) return false;
  if (rec.fileId !== fileId) return false;
  if (Date.now() > rec.expiresAt) return false;
  return true;
}

function idFromFilename(filename) {
  return base64UrlEncode(Buffer.from(filename, 'utf8'));
}
function filenameFromId(id) {
  return base64UrlDecode(id).toString('utf8');
}

function buildLoolUrl({ fileId, filename, accessToken, ttlSec, mode }) {
  const wopiSrc = `${WOPI_HOST_PUBLIC}/api/wopi/files/${encodeURIComponent(fileId)}`;
  const qs = new URLSearchParams();
  qs.set('WOPISrc', wopiSrc);
  qs.set('title', filename);
  qs.set('lang', 'en');
  if (mode === 'view') qs.set('permission', 'view'); else qs.set('permission', 'edit');
  qs.set('access_token', accessToken);
  qs.set('access_token_ttl', String(ttlSec));
  // Newer CODE uses COOL UI at /browser/dist/cool.html
  return `${COLLABORA_PUBLIC_BASE}/browser/dist/cool.html?${qs.toString()}`;
}

// ------------------------
// Minimal WOPI Host endpoints
// ------------------------
// Documents management
app.get('/api/documents', (req, res) => {
  try {
    ensureDir(DOCS_DIR);
    const files = fs.readdirSync(DOCS_DIR).filter((f) => /\.xlsx$/i.test(f));
    const list = files.map((name) => ({ id: idFromFilename(name), name }));
    res.json({ files: list });
  } catch (e) {
    res.status(500).json({ error: String(e && e.message || e) });
  }
});

app.post('/api/documents/upload', async (req, res) => {
  try {
    const filename = String(req.query.filename || 'New Microsoft Excel Worksheet.xlsx');
    ensureDir(DOCS_DIR);
    const filePath = path.join(DOCS_DIR, filename);
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Sheet1');
    await wb.xlsx.writeFile(filePath);
    const fileId = idFromFilename(filename);
    res.json({ id: fileId, name: filename, path: filePath });
  } catch (e) {
    res.status(500).json({ error: String(e && e.message || e) });
  }
});

app.get('/api/wopi/iframe-url', (req, res) => {
  try {
    const filename = String(req.query.filename || 'spreadsheet.xlsx');
    const mode = String(req.query.mode || 'edit');
    const userId = String(req.query.userId || 'user');
    const userName = String(req.query.userName || 'User');
    ensureDir(DOCS_DIR);
    const filePath = path.join(DOCS_DIR, filename);
    if (!fs.existsSync(filePath)) {
      // lazily create an empty xlsx file
      const wb = new ExcelJS.Workbook();
      wb.addWorksheet('Sheet1');
      wb.xlsx.writeFile(filePath).catch(() => {});
    }
    const fileId = idFromFilename(filename);
    const ttlSec = Number(req.query.ttlSec || 86400); // 24h
    const { token } = createToken({ fileId, userId, userName, ttlSec });
    const url = buildLoolUrl({ fileId, filename, accessToken: token, ttlSec, mode });
    res.json({ url, accessToken: token, accessTokenTtl: ttlSec, fileId, filename });
  } catch (e) {
    res.status(500).json({ error: String(e && e.message || e) });
  }
});

app.get('/api/wopi/refresh-token', (req, res) => {
  try {
    const filename = String(req.query.filename || 'spreadsheet.xlsx');
    const mode = String(req.query.mode || 'edit');
    const userId = String(req.query.userId || 'user');
    const userName = String(req.query.userName || 'User');
    const fileId = idFromFilename(filename);
    const ttlSec = Number(req.query.ttlSec || 86400);
    const { token } = createToken({ fileId, userId, userName, ttlSec });
    const url = buildLoolUrl({ fileId, filename, accessToken: token, ttlSec, mode });
    res.json({ url, accessToken: token, accessTokenTtl: ttlSec, fileId, filename });
  } catch (e) {
    res.status(500).json({ error: String(e && e.message || e) });
  }
});

// WOPI security: validate access_token on all WOPI file endpoints
function wopiAuth(req, res, next) {
  const token = req.query.access_token;
  const fileId = req.params.id;
  if (!token || !validateToken(String(token), String(fileId))) {
    return res.status(401).json({ error: 'invalid or expired token' });
  }
  next();
}

// CheckFileInfo
app.get('/api/wopi/files/:id', wopiAuth, (req, res) => {
  try {
    const id = String(req.params.id);
    const filename = filenameFromId(id);
    const filePath = path.join(DOCS_DIR, filename);
    const stat = fs.existsSync(filePath) ? fs.statSync(filePath) : { size: 0 };
    const info = {
      BaseFileName: filename,
      OwnerId: 'owner',
      Size: stat.size,
      Version: String(stat.mtimeMs || 1),
      SupportsUpdate: true,
      SupportsLocks: false,
      UserId: 'user',
      UserFriendlyName: 'User',
      UserCanWrite: true,
      IsAnonymousUser: false,
    };
    res.json(info);
  } catch (e) {
    res.status(500).json({ error: String(e && e.message || e) });
  }
});

// GetFile / contents
app.get('/api/wopi/files/:id/contents', wopiAuth, (req, res) => {
  try {
    const id = String(req.params.id);
    const filename = filenameFromId(id);
    const filePath = path.join(DOCS_DIR, filename);
    if (!fs.existsSync(filePath)) return res.status(404).end();
    res.setHeader('Content-Type', 'application/octet-stream');
    fs.createReadStream(filePath).pipe(res);
  } catch (e) {
    res.status(500).json({ error: String(e && e.message || e) });
  }
});

// PutFile / contents (save)
app.post('/api/wopi/files/:id/contents', wopiAuth, (req, res) => {
  try {
    // For load-test simplicity, we ignore writes to disk.
    res.status(200).end();
  } catch (e) {
    res.status(500).json({ error: String(e && e.message || e) });
  }
});

// ------------------------
// Load test orchestration
// ------------------------
async function createExcelFileOnDisk(filename) {
  ensureDir(DOCS_DIR);
  const filePath = path.join(DOCS_DIR, filename);
  if (!fs.existsSync(filePath)) {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Sheet1');
    await wb.xlsx.writeFile(filePath);
  }
  return filePath;
}

function runRunnerMp(totalUsers) {
  return new Promise((resolve) => {
    // Ensure Playwright browsers are installed
    const install = spawn('npx', ['--yes', 'playwright', 'install', 'chromium'], { stdio: ['ignore', 'ignore', 'inherit'] });
    install.on('exit', () => {
    const workers = Math.max(1, Math.min(os.cpus().length, Math.ceil(totalUsers / 50)));
    const perWorker = Math.ceil(totalUsers / workers);
    const args = [
      path.join(__dirname, 'scripts', 'runner-mp.js'),
      '--total', String(totalUsers),
      '--workers', String(workers),
      '--perWorker', String(perWorker),
      '--pool', String(Math.min(6, workers)),
      '--contexts', '2',
      '--pages', '1',
      '--ramp', '200',
      '--ready', '240000',
      '--direct', '1'
    ];
      const child = fork(path.join(__dirname, 'scripts', 'runner-mp.js'), args.slice(1), { env: { ...process.env }, stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });
      let buf = '';
      let acc = [];
      child.on('message', (msg) => {
        try { if (msg && Array.isArray(msg.results)) acc.push(...msg.results); } catch {}
      });
      child.stdout.on('data', (d) => { buf += d.toString('utf8'); });
      child.on('exit', () => {
        try {
          const lastJsonStart = buf.lastIndexOf('{');
          const json = lastJsonStart >= 0 ? JSON.parse(buf.slice(lastJsonStart)) : { results: [] };
          if (Array.isArray(json.results) && json.results.length) resolve(json); else resolve({ results: acc });
        } catch {
          resolve({ results: acc });
        }
      });
    });
  });
}

app.get('/api/loadtest/run', async (req, res) => {
  try {
    const users = Number(req.query.users || 1000);
    // Dynamic per-user files; no shared filename needed
    delete process.env.WOPI_TEST_FILENAME;
    const results = await runRunnerMp(users);
    const all = Array.isArray(results.results) ? results.results : [];
    const failed = all.filter((r) => r && r.error).length;
    const succeeded = all.length - failed;
    res.json({ ok: failed === 0, users, succeeded, failed });
  } catch (e) {
    res.status(500).json({ error: String(e && e.message || e) });
  }
});

// Back-compat with scripts/api-load-runner.js
app.get('/run-loadtest', async (req, res) => {
  try {
    const resp = await fetch(`http://localhost:${PORT}/api/loadtest/run?users=${Number(req.query.users || 100)}`);
    const json = await resp.json();
    res.json(json);
  } catch (e) {
    res.status(500).json({ error: String(e && e.message || e) });
  }
});

// Simple host page to embed Collabora iframe from same origin (frame_ancestors allowlist)
app.get('/iframe-host', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>WOPI Iframe Host</title>
    <script src="/public/wopi-iframe-refresh.js"></script>
    <style>html,body{margin:0;padding:0;height:100%} #c{width:100%;height:100%;border:0}</style>
  </head>
  <body>
    <iframe id="c"></iframe>
    <script>window.addEventListener('unhandledrejection', e=>console.warn('rej',e));</script>
  </body>
</html>`);
});

// Diagnostics: fetch last server logs
app.get('/api/logs', (req, res) => {
  const last = LOG_BUFFER.slice(-200);
  res.json({ lines: last });
});

app.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});

