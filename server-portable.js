/**
 * SEKELAS Portable Server — tanpa dependensi, cukup `node server-portable.js`.
 * Menyajikan frontend dan API yang sama persis dengan versi Vercel (server/app.js).
 * Data lokal disimpan di .data/db.json (diabaikan git).
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const { handle } = require('./server/app');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const FRONTEND_DIR = path.resolve(__dirname, 'frontend');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function notFound(res) {
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('404 Not Found');
}

const server = http.createServer((req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch (e) {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  if (pathname === '/api' || pathname.startsWith('/api/')) {
    handle(req, res);
    return;
  }

  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  let filePath = path.resolve(FRONTEND_DIR, rel);
  if (filePath !== FRONTEND_DIR && !filePath.startsWith(FRONTEND_DIR + path.sep)) {
    notFound(res);
    return;
  }

  if (rel.split('/').some((seg) => seg.startsWith('.'))) {
    notFound(res); // berkas tersembunyi (.env, .git, .data) tidak pernah disajikan
    return;
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    if (!path.extname(rel)) {
      filePath = path.join(FRONTEND_DIR, 'index.html'); // fallback SPA
    } else {
      notFound(res);
      return;
    }
  }

  const contentType = MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('500 Internal Server Error');
      return;
    }
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(content);
  });
});

server.listen(PORT, HOST, () => {
  const url = `http://localhost:${PORT}`;
  console.log('====================================================');
  console.log('  SEKELAS — Aplikasi Kelas Digital X.E-4 Aktif!     ');
  console.log(`  Alamat Web : ${url}`);
  console.log('  Mode lokal : akun awal memakai sandi pengembangan; di produksi atur ADMIN_PASSWORD / SEED_PASSWORD.');
  console.log('====================================================');

  if (process.env.NO_BROWSER !== '1') {
    const startCmd = process.platform === 'win32' ? `start "" "${url}"` : `xdg-open "${url}"`;
    exec(startCmd, () => {});
  }
});
