/**
 * Lapisan penyimpanan SEKELAS.
 * Prioritas backend:
 *   1. Upstash Redis (REST) — env UPSTASH_REDIS_REST_URL/_TOKEN atau KV_REST_API_URL/_TOKEN (Vercel Marketplace)
 *   2. Berkas JSON lokal (.data/db.json) — untuk pengembangan lokal
 *   3. Memori proses — fallback terakhir (TIDAK persisten di serverless)
 * Setiap koleksi disimpan sebagai { rev, data } dengan compare-and-set berdasarkan rev
 * agar dua perangkat tidak saling menimpa tanpa sadar.
 */
const fs = require('fs');
const path = require('path');

const PREFIX = 'sekelas:c:';
const redisUrl = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
const isServerless = Boolean(process.env.VERCEL);

const CAS_SCRIPT =
  "local c=redis.call('GET',KEYS[1]); local r=0; if c then r=cjson.decode(c).rev end; " +
  "if r ~= tonumber(ARGV[1]) then return 0 end; redis.call('SET',KEYS[1],ARGV[2]); return 1";

async function redisCmd(cmd) {
  const res = await fetch(redisUrl, {
    method: 'POST',
    headers: { Authorization: `Bearer ${redisToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) throw new Error(`Redis error: ${json.error || res.status}`);
  return json.result;
}

// ---- Backend file / memori ----
const DATA_FILE = process.env.SEKELAS_DATA_FILE || path.join(__dirname, '..', '.data', 'db.json');
let mem = null;

function readLocal() {
  if (mem) return mem;
  mem = {};
  if (!isServerless) {
    try {
      mem = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    } catch (e) {
      mem = {};
    }
  }
  return mem;
}

function writeLocal() {
  if (isServerless) return;
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(mem));
    fs.renameSync(tmp, DATA_FILE);
  } catch (e) {
    console.warn('Gagal menulis berkas data lokal:', e.message);
  }
}

function backendName() {
  if (redisUrl && redisToken) return 'redis';
  return isServerless ? 'memory' : 'file';
}

async function load(names) {
  const out = {};
  if (backendName() === 'redis') {
    const vals = await redisCmd(['MGET', ...names.map((n) => PREFIX + n)]);
    names.forEach((n, i) => {
      out[n] = vals[i] ? JSON.parse(vals[i]) : { rev: 0, data: null };
    });
  } else {
    const db = readLocal();
    names.forEach((n) => {
      out[n] = db[n] ? JSON.parse(JSON.stringify(db[n])) : { rev: 0, data: null };
    });
  }
  return out;
}

/** Simpan koleksi bila rev saat ini == expectedRev. Mengembalikan { ok, rev }. */
async function save(name, expectedRev, data) {
  const record = { rev: expectedRev + 1, data };
  if (backendName() === 'redis') {
    const ok = await redisCmd(['EVAL', CAS_SCRIPT, '1', PREFIX + name, String(expectedRev), JSON.stringify(record)]);
    return { ok: Number(ok) === 1, rev: record.rev };
  }
  const db = readLocal();
  const cur = db[name] ? db[name].rev : 0;
  if (cur !== expectedRev) return { ok: false, rev: cur };
  db[name] = record;
  writeLocal();
  return { ok: true, rev: record.rev };
}

module.exports = { load, save, backendName };
