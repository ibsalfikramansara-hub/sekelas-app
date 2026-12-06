/**
 * API SEKELAS — handler HTTP tunggal (dipakai server-portable.js dan api/index.js di Vercel).
 * Autentikasi: sandi di-hash (scrypt), sesi memakai token HMAC. Semua hak akses diperiksa di server.
 */
const storage = require('./storage');
const auth = require('./auth');
const { buildSeed } = require('./seed');

const ARRAY_COLLECTIONS = ['users', 'students', 'kas', 'poin', 'tugas'];
const OBJECT_COLLECTIONS = ['jadwal', 'piket', 'attendance'];
const ALL_COLLECTIONS = [...ARRAY_COLLECTIONS, ...OBJECT_COLLECTIONS];
const ROLES = ['admin', 'wali_kelas', 'guru_mapel', 'siswa', 'orang_tua'];
const JABATAN = ['anggota', 'ketua_kelas', 'sekretaris', 'bendahara', 'seksi_kebersihan', 'seksi_keamanan'];
const MAX_BODY = 1.5 * 1024 * 1024;
const MAX_COLLECTION_BYTES = 1024 * 1024;

class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra || {};
  }
}

// ---------- util ----------
function clean(v, depth = 0) {
  if (depth > 8) throw new HttpError(400, 'Struktur data terlalu dalam.');
  if (typeof v === 'string') {
    return v.replace(/\u0000/g, '').slice(0, 2000).replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  if (Array.isArray(v)) return v.map((x) => clean(x, depth + 1));
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[clean(k, depth + 1)] = clean(v[k], depth + 1);
    }
    return out;
  }
  if (typeof v === 'number' && !Number.isFinite(v)) return 0;
  return v;
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'Data terlalu besar.'));
        req.destroy();
        return;
      }
      raw += c;
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(raw || '{}'));
      } catch (e) {
        reject(new HttpError(400, 'Payload bukan JSON yang valid.'));
      }
    });
    req.on('error', reject);
  });
}

const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s));

// ---------- keadaan & seeding ----------
async function ensureSeeded(loaded) {
  if (loaded.users.data) return loaded;
  const seed = buildSeed();
  for (const name of ALL_COLLECTIONS) {
    const r = await storage.save(name, loaded[name].rev, seed[name]);
    if (r.ok) loaded[name] = { rev: r.rev, data: seed[name] };
  }
  return storage.load(ALL_COLLECTIONS);
}

/** Beri sandi awal ke akun tanpa hash. Sandi berasal dari env; tidak pernah ada di kode. */
async function ensurePasswords(users, rev) {
  let changed = false;
  for (const u of users) {
    if (u.passwordHash) continue;
    let pw = null;
    if (u.role === 'admin' && process.env.ADMIN_PASSWORD) pw = process.env.ADMIN_PASSWORD;
    else if (process.env.SEED_PASSWORD) pw = process.env.SEED_PASSWORD;
    else if (!auth.isProd) pw = '123456'; // hanya untuk pengembangan lokal
    if (pw && pw.length >= 6) {
      u.passwordHash = auth.hashPassword(pw);
      changed = true;
    }
  }
  if (changed) {
    const r = await storage.save('users', rev, users);
    if (r.ok) return { users, rev: r.rev };
    const again = await storage.load(['users']);
    return { users: again.users.data, rev: again.users.rev };
  }
  return { users, rev };
}

async function loadAll() {
  let loaded = await storage.load(ALL_COLLECTIONS);
  loaded = await ensureSeeded(loaded);
  const fixed = await ensurePasswords(loaded.users.data, loaded.users.rev);
  loaded.users = { rev: fixed.rev, data: fixed.users };
  return loaded;
}

function publicUser(u) {
  return {
    id: u.id,
    username: u.username,
    fullName: u.fullName,
    email: u.email || '',
    role: u.role,
    jabatanPengurus: u.jabatanPengurus || 'anggota',
    nis: u.nis || null,
    nip: u.nip || null,
    parentOfName: u.parentOfName || null,
    isActive: u.isActive !== false,
  };
}

async function authenticate(req, usersLoaded) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const payload = auth.verifyToken(token);
  if (!payload) throw new HttpError(401, 'Sesi tidak valid. Silakan login kembali.');
  const user = usersLoaded.find((u) => u.id === payload.sub);
  if (!user || user.isActive === false || (user.tokenVersion || 0) !== payload.tv) {
    throw new HttpError(401, 'Sesi tidak valid. Silakan login kembali.');
  }
  return user;
}

// ---------- hak akses ----------
const isStaff = (u) => u.role === 'admin' || u.role === 'wali_kelas';
const isPengurusSiswa = (u, list) => u.role === 'siswa' && list.includes(u.jabatanPengurus);

function canWrite(name, u) {
  switch (name) {
    case 'users': return u.role === 'admin';
    case 'students': return isStaff(u);
    case 'kas': return isStaff(u) || isPengurusSiswa(u, ['bendahara']);
    case 'poin': return isStaff(u) || (u.role === 'siswa' && u.jabatanPengurus !== 'anggota');
    case 'tugas': return isStaff(u) || u.role === 'guru_mapel';
    case 'jadwal': return isStaff(u);
    case 'piket': return isStaff(u) || isPengurusSiswa(u, ['ketua_kelas', 'sekretaris', 'seksi_kebersihan']);
    case 'attendance': return isStaff(u) || isPengurusSiswa(u, ['ketua_kelas', 'sekretaris']);
    default: return false;
  }
}

function childOf(actor, users) {
  if (actor.role !== 'orang_tua') return null;
  return (
    users.find((x) => x.role === 'siswa' && actor.nis && x.nis === actor.nis) ||
    users.find((x) => x.role === 'siswa' && actor.parentOfName && (x.fullName || '').toLowerCase() === actor.parentOfName.toLowerCase()) ||
    null
  );
}

function projectTugas(t, actor, users) {
  const base = {
    id: t.id, mapel: t.mapel, guru: t.guru, judul: t.judul,
    deskripsi: t.deskripsi, deadline: t.deadline, poinMaksimal: t.poinMaksimal || 100,
  };
  const subs = t.submissions || [];
  if (actor.role === 'admin' || actor.role === 'wali_kelas' || actor.role === 'guru_mapel') {
    return { ...base, submissions: subs };
  }
  let mine = null;
  if (actor.role === 'siswa') mine = subs.find((s) => s.username === actor.username);
  else if (actor.role === 'orang_tua') {
    const child = childOf(actor, users);
    if (child) mine = subs.find((s) => s.username === child.username);
  }
  return {
    ...base,
    status: mine ? (mine.nilai !== null && mine.nilai !== undefined ? 'dinilai' : 'terkumpul') : 'belum_kumpul',
    nilai: mine && mine.nilai !== undefined ? mine.nilai : null,
    catatanSiswa: mine ? `${mine.link || ''} — ${mine.catatan || ''}` : '',
    catatanGuru: mine ? mine.catatanGuru || '' : '',
    submittedBy: mine ? mine.student : '',
    submittedAt: mine ? mine.submittedAt : null,
  };
}

function viewFor(name, data, actor, users) {
  if (data === null || data === undefined) return ARRAY_COLLECTIONS.includes(name) ? [] : {};
  switch (name) {
    case 'users':
      if (actor.role === 'admin' || actor.role === 'wali_kelas') return data.map(publicUser);
      return data.map((u) => ({
        id: u.id, fullName: u.fullName, role: u.role,
        jabatanPengurus: u.jabatanPengurus || 'anggota', isActive: u.isActive !== false,
      }));
    case 'poin': {
      if (isStaff(actor) || actor.role === 'guru_mapel' || (actor.role === 'siswa' && actor.jabatanPengurus !== 'anggota')) return data;
      const ownName = actor.role === 'orang_tua'
        ? (childOf(actor, users) || {}).fullName || actor.parentOfName
        : actor.fullName;
      return data.filter((c) => ownName && String(c.siswa).toLowerCase() === String(ownName).toLowerCase());
    }
    case 'kas':
      return actor.role === 'guru_mapel' ? [] : data;
    case 'tugas':
      return data.map((t) => projectTugas(t, actor, users));
    default:
      return data;
  }
}

// ---------- validasi tulis ----------
function validateUsers(incoming, stored, actor) {
  if (!Array.isArray(incoming) || incoming.length > 300) throw new HttpError(400, 'Daftar pengguna tidak valid.');
  const byId = new Map(stored.map((u) => [u.id, u]));
  const seenNames = new Set();
  const seenIds = new Set();
  let nextId = Math.max(0, ...stored.map((u) => Number(u.id) || 0)) + 1;
  const out = incoming.map((raw) => {
    const prev = byId.get(raw.id);
    const username = str(raw.username, 32).toLowerCase();
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) throw new HttpError(400, `Username "${username}" tidak valid (3-32 karakter: huruf, angka, titik, strip, garis bawah).`);
    if (seenNames.has(username)) throw new HttpError(400, `Username "${username}" duplikat.`);
    seenNames.add(username);
    if (!ROLES.includes(raw.role)) throw new HttpError(400, `Role "${raw.role}" tidak valid.`);
    const jabatan = JABATAN.includes(raw.jabatanPengurus) ? raw.jabatanPengurus : 'anggota';
    const fullName = clean(str(raw.fullName, 100));
    if (fullName.length < 2) throw new HttpError(400, 'Nama lengkap wajib diisi.');
    let id = prev ? prev.id : Number(raw.id);
    if (!prev && (!Number.isSafeInteger(id) || id <= 0 || byId.has(id) || seenIds.has(id))) id = nextId++;
    seenIds.add(id);
    const user = {
      id,
      username,
      fullName,
      email: clean(str(raw.email, 120)),
      role: raw.role,
      jabatanPengurus: raw.role === 'siswa' ? jabatan : 'anggota',
      nip: raw.nip ? clean(str(String(raw.nip), 40)) : null,
      nis: raw.nis ? clean(str(String(raw.nis), 20)) : null,
      parentOfName: raw.parentOfName ? clean(str(raw.parentOfName, 100)) : null,
      isActive: raw.isActive !== false,
      createdAt: prev ? prev.createdAt : str(raw.createdAt, 10) || new Date().toISOString().slice(0, 10),
      passwordHash: prev ? prev.passwordHash : null,
      tokenVersion: prev ? prev.tokenVersion || 0 : 0,
    };
    const newPass = typeof raw.password === 'string' ? raw.password : '';
    if (newPass) {
      if (newPass.length < 6 || newPass.length > 100) throw new HttpError(400, 'Password minimal 6 karakter.');
      user.passwordHash = auth.hashPassword(newPass);
      user.tokenVersion += 1;
    } else if (!prev) {
      throw new HttpError(400, `Password awal untuk @${username} wajib diisi (minimal 6 karakter).`);
    }
    if (prev && (prev.role !== user.role || prev.isActive !== user.isActive)) user.tokenVersion += 1;
    return user;
  });
  const me = out.find((u) => u.id === actor.id);
  if (!me || me.role !== 'admin' || !me.isActive) throw new HttpError(400, 'Anda tidak dapat menghapus, menonaktifkan, atau menurunkan peran akun Anda sendiri.');
  return out;
}

function validateStudents(incoming) {
  if (!Array.isArray(incoming) || incoming.length > 120) throw new HttpError(400, 'Data siswa tidak valid.');
  const nisns = new Set();
  return incoming.map((s, i) => {
    const nisn = str(String(s.nisn ?? ''), 20);
    if (!/^\d{3,20}$/.test(nisn)) throw new HttpError(400, `NISN "${nisn}" tidak valid.`);
    if (nisns.has(nisn)) throw new HttpError(400, `NISN ${nisn} duplikat.`);
    nisns.add(nisn);
    const name = clean(str(s.name, 100));
    if (!name) throw new HttpError(400, 'Nama siswa wajib diisi.');
    return { no: i + 1, name, nisn, gender: s.gender === 'P' ? 'P' : 'L', jabatan: clean(str(s.jabatan, 40)) || 'Anggota' };
  });
}

function validateKas(incoming) {
  if (!Array.isArray(incoming) || incoming.length > 3000) throw new HttpError(400, 'Data kas tidak valid.');
  const TIPE = ['kas_masuk', 'kas_keluar', 'tabungan_masuk', 'tabungan_keluar'];
  const ids = new Set();
  return incoming.map((t) => {
    if (!TIPE.includes(t.tipe)) throw new HttpError(400, 'Tipe transaksi kas tidak valid.');
    const jumlah = Number(t.jumlah);
    if (!Number.isFinite(jumlah) || jumlah <= 0 || jumlah > 1e9) throw new HttpError(400, 'Jumlah transaksi harus lebih dari 0.');
    if (!isDate(t.tanggal)) throw new HttpError(400, 'Tanggal transaksi tidak valid.');
    let id = Number(t.id);
    if (!Number.isFinite(id) || ids.has(id)) throw new HttpError(400, 'ID transaksi tidak valid/duplikat.');
    ids.add(id);
    return {
      id, tanggal: t.tanggal, tipe: t.tipe,
      siswa: clean(str(t.siswa, 100)) || '-', jumlah: Math.round(jumlah),
      keterangan: clean(str(t.keterangan, 300)),
      statusApproval: t.statusApproval === 'pending' ? 'pending' : 'approved',
    };
  });
}

function validatePoin(incoming, stored, actor) {
  if (!Array.isArray(incoming) || incoming.length > 3000) throw new HttpError(400, 'Data poin tidak valid.');
  const ids = new Set();
  const out = incoming.map((c) => {
    const poin = Number(c.poin);
    if (!Number.isFinite(poin) || poin < 0 || poin > 1000) throw new HttpError(400, 'Nilai poin tidak valid.');
    let id = Number(c.id);
    if (!Number.isFinite(id) || ids.has(id)) throw new HttpError(400, 'ID catatan poin tidak valid/duplikat.');
    ids.add(id);
    return {
      id, tanggal: isDate(c.tanggal) ? c.tanggal : new Date().toISOString().slice(0, 10),
      siswa: clean(str(c.siswa, 100)), kategori: c.kategori === 'prestasi' ? 'prestasi' : 'pelanggaran',
      jenis: clean(str(c.jenis, 300)), poin, pelapor: clean(str(c.pelapor, 100)),
      status: ['selesai', 'ditindaklanjuti', 'baru'].includes(c.status) ? c.status : 'ditindaklanjuti',
      tindakan: clean(str(c.tindakan, 300)),
    };
  });
  if (!isStaff(actor)) {
    // Pengurus siswa hanya boleh MENAMBAH catatan; data lama tidak boleh diubah/dihapus.
    const before = new Map(stored.map((c) => [c.id, JSON.stringify(c)]));
    for (const [id, json] of before) {
      const now = out.find((c) => c.id === id);
      if (!now || JSON.stringify(now) !== json) throw new HttpError(403, 'Pengurus hanya boleh menambah catatan poin, bukan mengubah/menghapus.');
    }
  }
  return out;
}

function validateTugas(incoming, stored) {
  if (!Array.isArray(incoming) || incoming.length > 500) throw new HttpError(400, 'Data tugas tidak valid.');
  const byId = new Map(stored.map((t) => [t.id, t]));
  const ids = new Set();
  return incoming.map((t) => {
    const id = Number(t.id);
    if (!Number.isFinite(id) || ids.has(id)) throw new HttpError(400, 'ID tugas tidak valid/duplikat.');
    ids.add(id);
    const poinMaksimal = Math.min(100, Math.max(1, Number(t.poinMaksimal) || 100));
    const judul = clean(str(t.judul, 150));
    if (!judul) throw new HttpError(400, 'Judul tugas wajib diisi.');
    return {
      id, mapel: clean(str(t.mapel, 100)), guru: clean(str(t.guru, 100)), judul,
      deskripsi: clean(str(t.deskripsi, 1500)), deadline: str(t.deadline, 16), poinMaksimal,
      submissions: byId.has(id) ? byId.get(id).submissions || [] : [],
    };
  });
}

function validateAttendance(incoming, stored) {
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) throw new HttpError(400, 'Data presensi tidak valid.');
  const merged = { ...(stored || {}) };
  for (const date of Object.keys(incoming)) {
    if (!isDate(date)) throw new HttpError(400, 'Format tanggal presensi tidak valid.');
    const day = incoming[date];
    if (!day || typeof day !== 'object') throw new HttpError(400, 'Data presensi harian tidak valid.');
    const cleanDay = {};
    for (const nisn of Object.keys(day)) {
      if (!/^\d{3,20}$/.test(nisn) || !['H', 'S', 'I', 'A'].includes(day[nisn])) throw new HttpError(400, 'Status presensi tidak valid.');
      cleanDay[nisn] = day[nisn];
    }
    merged[date] = cleanDay;
  }
  if (Object.keys(merged).length > 800) throw new HttpError(400, 'Terlalu banyak data presensi.');
  return merged;
}

function validateGeneric(incoming) {
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) throw new HttpError(400, 'Data tidak valid.');
  return clean(incoming);
}

function validateWrite(name, incoming, stored, actor) {
  switch (name) {
    case 'users': return validateUsers(incoming, stored || [], actor);
    case 'students': return validateStudents(incoming);
    case 'kas': return validateKas(incoming);
    case 'poin': return validatePoin(incoming, stored || [], actor);
    case 'tugas': return validateTugas(incoming, stored || []);
    case 'attendance': return validateAttendance(incoming, stored);
    default: return validateGeneric(incoming);
  }
}

// ---------- rate limit login (best effort; per instance) ----------
const attempts = new Map();
function checkLock(key) {
  const a = attempts.get(key);
  if (a && a.until && a.until > Date.now()) throw new HttpError(429, 'Terlalu banyak percobaan gagal. Coba lagi dalam beberapa menit.');
}
function noteFail(key) {
  const a = attempts.get(key) || { n: 0, until: 0 };
  a.n += 1;
  if (a.n >= 5) { a.until = Date.now() + 5 * 60 * 1000; a.n = 0; }
  attempts.set(key, a);
  if (attempts.size > 5000) attempts.clear();
}

// Jabatan pengurus pada daftar siswa menjadi acuan jabatan akun siswa.
const STUDENT_TO_JABATAN = {
  Anggota: 'anggota', 'Ketua Kelas': 'ketua_kelas', Sekretaris: 'sekretaris',
  Bendahara: 'bendahara', 'Seksi Kebersihan': 'seksi_kebersihan', 'Seksi Keamanan': 'seksi_keamanan',
};
async function syncJabatanToUsers(students, usersCol) {
  const users = usersCol.data;
  let changed = false;
  for (const u of users) {
    if (u.role !== 'siswa') continue;
    const st = students.find((x) => (u.nis && x.nisn === u.nis) || x.name.toLowerCase() === String(u.fullName).toLowerCase());
    const jab = st && STUDENT_TO_JABATAN[st.jabatan];
    if (jab && jab !== u.jabatanPengurus) {
      u.jabatanPengurus = jab;
      changed = true;
    }
  }
  if (changed) await storage.save('users', usersCol.rev, users);
}

// ---------- rute ----------
async function route(req, res, pathname) {
  const method = req.method;

  if (pathname === '/api/health' || pathname === '/api') {
    return send(res, 200, {
      status: 'ok',
      service: 'sekelas-api',
      storage: storage.backendName(),
      persistent: storage.backendName() !== 'memory',
      authConfigured: auth.authConfigured(),
      time: new Date().toISOString(),
    });
  }

  if (!auth.authConfigured()) {
    throw new HttpError(503, 'Server belum dikonfigurasi (AUTH_SECRET belum diisi).');
  }

  if (pathname === '/api/auth/login' && method === 'POST') {
    const body = await readBody(req);
    const identifier = str(body.username, 120).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    if (!identifier || !password) throw new HttpError(400, 'Username dan password wajib diisi.');
    const ip = String((req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '')).split(',')[0].trim();
    const key = `${ip}|${identifier}`;
    checkLock(key);
    const all = await loadAll();
    const users = all.users.data;
    const found = users.find((u) =>
      u.username.toLowerCase() === identifier ||
      (u.email && u.email.toLowerCase() === identifier) ||
      (u.nis && u.nis === identifier) ||
      (u.nip && u.nip.toLowerCase() === identifier));
    const ok = auth.verifyPassword(password, found && found.passwordHash ? found.passwordHash : 'scrypt$AAAA$AAAA');
    if (!found || !found.passwordHash || !ok) {
      noteFail(key);
      throw new HttpError(401, 'Username atau password salah.');
    }
    if (found.isActive === false) throw new HttpError(403, 'Akun sedang dinonaktifkan oleh Administrator.');
    const wanted = str(body.role, 30);
    if (wanted && wanted !== found.role && found.role !== 'admin') {
      throw new HttpError(403, 'Akses ditolak: peran yang dipilih tidak sesuai dengan akun Anda.');
    }
    attempts.delete(key);
    return send(res, 200, { success: true, message: 'Login berhasil', data: { token: auth.signToken(found), user: publicUser(found) } });
  }

  // ---- semua rute di bawah wajib login ----
  const all = await loadAll();
  const actor = await authenticate(req, all.users.data);
  const users = all.users.data;

  if (pathname === '/api/auth/me' && method === 'GET') {
    return send(res, 200, { success: true, data: { user: publicUser(actor) } });
  }

  if (pathname === '/api/auth/password' && method === 'POST') {
    const body = await readBody(req);
    const next = typeof body.newPassword === 'string' ? body.newPassword : '';
    if (!auth.verifyPassword(String(body.oldPassword || ''), actor.passwordHash)) throw new HttpError(403, 'Password lama salah.');
    if (next.length < 6 || next.length > 100) throw new HttpError(400, 'Password baru minimal 6 karakter.');
    const idx = users.findIndex((u) => u.id === actor.id);
    users[idx] = { ...actor, passwordHash: auth.hashPassword(next), tokenVersion: (actor.tokenVersion || 0) + 1 };
    const r = await storage.save('users', all.users.rev, users);
    if (!r.ok) throw new HttpError(409, 'Data berubah, silakan coba lagi.');
    return send(res, 200, { success: true, message: 'Password berhasil diubah.', data: { token: auth.signToken(users[idx]) } });
  }

  if (pathname === '/api/state' && method === 'GET') {
    const collections = {};
    for (const name of ALL_COLLECTIONS) {
      collections[name] = { rev: all[name].rev, data: viewFor(name, all[name].data, actor, users) };
    }
    return send(res, 200, { success: true, data: { me: publicUser(actor), collections } });
  }

  let m = pathname.match(/^\/api\/state\/([a-z]+)$/);
  if (m && method === 'PUT') {
    const name = m[1];
    if (!ALL_COLLECTIONS.includes(name)) throw new HttpError(404, 'Koleksi tidak ditemukan.');
    if (!canWrite(name, actor)) throw new HttpError(403, 'Anda tidak memiliki izin mengubah data ini.');
    const body = await readBody(req);
    const rev = Number(body.rev);
    if (!Number.isInteger(rev)) throw new HttpError(400, 'Revisi data wajib disertakan.');
    if (rev !== all[name].rev && !(name === 'attendance')) {
      throw new HttpError(409, 'Data telah diubah dari perangkat lain. Data dimuat ulang.', { currentRev: all[name].rev });
    }
    const next = validateWrite(name, body.data, all[name].data, actor);
    if (JSON.stringify(next).length > MAX_COLLECTION_BYTES) throw new HttpError(413, 'Data terlalu besar.');
    const r = await storage.save(name, all[name].rev, next);
    if (!r.ok) throw new HttpError(409, 'Data telah diubah dari perangkat lain. Data dimuat ulang.');
    all[name] = { rev: r.rev, data: next };
    if (name === 'students') await syncJabatanToUsers(next, all.users);
    const usersNow = name === 'users' ? next : users;
    return send(res, 200, { success: true, data: { rev: r.rev, data: viewFor(name, next, actor, usersNow) } });
  }

  m = pathname.match(/^\/api\/tugas\/(\d+)\/(submit|grade)$/);
  if (m && method === 'POST') {
    const id = Number(m[1]);
    const body = await readBody(req);
    const list = all.tugas.data || [];
    const t = list.find((x) => x.id === id);
    if (!t) throw new HttpError(404, 'Tugas tidak ditemukan.');
    t.submissions = t.submissions || [];

    if (m[2] === 'submit') {
      if (actor.role !== 'siswa') throw new HttpError(403, 'Hanya siswa yang dapat mengumpulkan tugas.');
      const link = str(body.link, 500);
      const catatan = clean(str(body.catatan, 1000));
      if (!/^https?:\/\/\S+$/i.test(link)) throw new HttpError(400, 'Tautan harus diawali http:// atau https://');
      if (!catatan) throw new HttpError(400, 'Catatan untuk guru wajib diisi.');
      const existing = t.submissions.find((s) => s.username === actor.username);
      if (existing && existing.nilai !== null && existing.nilai !== undefined) {
        throw new HttpError(409, 'Tugas sudah dinilai, tidak dapat dikumpulkan ulang.');
      }
      const sub = {
        username: actor.username, student: actor.fullName, link: clean(link), catatan,
        submittedAt: new Date().toISOString().slice(0, 16).replace('T', ' '), nilai: null, catatanGuru: '',
      };
      if (existing) Object.assign(existing, sub);
      else t.submissions.push(sub);
    } else {
      if (!(isStaff(actor) || actor.role === 'guru_mapel')) throw new HttpError(403, 'Anda tidak memiliki izin memberi nilai.');
      const sub = t.submissions.find((s) => s.username === str(body.username, 40));
      if (!sub) throw new HttpError(404, 'Pengumpulan siswa tidak ditemukan.');
      const nilai = Number(body.nilai);
      if (!Number.isFinite(nilai) || nilai < 0 || nilai > 100) throw new HttpError(400, 'Nilai harus berada pada rentang 0 hingga 100.');
      sub.nilai = nilai;
      sub.catatanGuru = clean(str(body.catatanGuru, 500));
    }
    const r = await storage.save('tugas', all.tugas.rev, list);
    if (!r.ok) throw new HttpError(409, 'Data berubah dari perangkat lain, silakan ulangi.');
    return send(res, 200, { success: true, message: 'Tersimpan.', data: { rev: r.rev, data: list.map((x) => projectTugas(x, actor, users)) } });
  }

  throw new HttpError(404, 'Endpoint tidak ditemukan.');
}

async function handle(req, res) {
  try {
    const url = new URL(req.url, 'http://localhost');
    const pathname = decodeURIComponent(url.pathname).replace(/\/+$/, '') || '/';
    await route(req, res, pathname);
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, { success: false, message: e.message, ...e.extra });
    console.error('API error:', e);
    return send(res, 500, { success: false, message: 'Terjadi kesalahan pada server.' });
  }
}

module.exports = { handle };
