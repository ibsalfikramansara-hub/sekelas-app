/**
 * Suite tes otomatis SEKELAS — menjalankan server nyata (port acak, data sementara) dan menguji
 * autentikasi, RBAC per peran, integritas data, tugas per-siswa, serta kebocoran berkas.
 * Jalankan: node test_suite.mjs
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

let passed = 0, failed = 0;
const ok = (c, m) => { if (c) { passed++; console.log(`  ✔ ${m}`); } else { failed++; console.error(`  ✖ GAGAL: ${m}`); } };

const PORT = 3100 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${PORT}`;
const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sekelas-')), 'db.json');
const DEV_PASS = '123456'; // sandi pengembangan lokal yang di-seed server (bukan produksi)

const server = spawn(process.execPath, ['server-portable.js'], {
  env: { ...process.env, PORT: String(PORT), NO_BROWSER: '1', SEKELAS_DATA_FILE: dataFile, AUTH_SECRET: 'tes-rahasia-sekelas-1234567890', NODE_ENV: 'test' },
  stdio: 'ignore',
});

async function call(method, url, { token, body, raw } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) {}
  return { status: res.status, json, text };
}

async function login(username, password = DEV_PASS, role) {
  const r = await call('POST', '/api/auth/login', { body: { username, password, role } });
  return r.status === 200 ? { token: r.json.data.token, user: r.json.data.user } : null;
}

async function waitReady() {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(base + '/api/health')).ok) return; } catch (e) {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Server tidak siap');
}

try {
  await waitReady();

  console.log('\n🔐 Autentikasi');
  ok((await call('GET', '/api/health')).json.status === 'ok', '/api/health menjawab ok');
  ok((await call('POST', '/api/auth/login', { body: { username: 'admin', password: 'salah' } })).status === 401, 'login sandi salah → 401');
  ok((await call('POST', '/api/auth/login', { body: { username: 'tidak-ada', password: 'x12345' } })).status === 401, 'login user tak dikenal → 401');
  ok((await call('GET', '/api/state')).status === 401, '/api/state tanpa token → 401');
  ok((await call('GET', '/api/state', { token: 'abc.def' })).status === 401, 'token palsu → 401');
  ok((await call('GET', '/api/users')).status !== 200, '/api/users tidak lagi terbuka untuk publik');
  ok((await call('POST', '/api/users/sync', { body: { users: [] } })).status !== 200, '/api/users/sync tidak lagi terbuka untuk publik');
  const roles = { admin: 'admin', wali1: 'wali_kelas', guru1: 'guru_mapel', pengurus1: 'siswa', sekretaris1: 'siswa', bendahara1: 'siswa', siswa1: 'siswa', siswa2: 'siswa', ortu1: 'orang_tua' };
  const S = {};
  for (const [u, role] of Object.entries(roles)) {
    S[u] = await login(u);
    ok(S[u] && S[u].user.role === role, `login ${u} sebagai ${role}`);
  }
  ok(!JSON.stringify(S.admin.user).match(/password|hash/i), 'respons login tidak membawa sandi/hash');
  const mis = await call('POST', '/api/auth/login', { body: { username: 'siswa1', password: DEV_PASS, role: 'admin' } });
  ok(mis.status === 403, 'siswa tidak bisa login memilih role admin → 403');
  // token yang dimanipulasi
  const [b, sig] = S.siswa1.token.split('.');
  const forged = Buffer.from(JSON.stringify({ sub: 1, tv: 0, exp: 9999999999 })).toString('base64url') + '.' + sig;
  ok((await call('GET', '/api/state', { token: forged })).status === 401, 'token hasil rekayasa → 401');
  // brute force lock
  for (let i = 0; i < 6; i++) await call('POST', '/api/auth/login', { body: { username: 'ortu1', password: 'salah-salah' } });
  ok((await call('POST', '/api/auth/login', { body: { username: 'ortu1', password: 'salah-salah' } })).status === 429, 'percobaan gagal berulang dikunci → 429');

  console.log('\n🛡️ Kebocoran data');
  const adm = await call('GET', '/api/state', { token: S.admin.token });
  ok(adm.status === 200, 'admin dapat memuat state');
  ok(!adm.text.includes('passwordHash') && !/scrypt\$/.test(adm.text), 'state admin tidak memuat hash sandi');
  const sis = await call('GET', '/api/state', { token: S.siswa1.token });
  const sisUsers = sis.json.data.collections.users.data;
  ok(sisUsers.every((u) => !('email' in u) && !('nis' in u)), 'siswa hanya melihat profil minimal pengguna lain');
  const poinSiswa = sis.json.data.collections.poin.data;
  ok(poinSiswa.every((c) => c.siswa === 'AHMAD AJRIEL IRFAN'), 'siswa hanya melihat catatan poin miliknya');
  const ortu = await call('GET', '/api/state', { token: S.ortu1.token });
  ok(ortu.json.data.collections.poin.data.every((c) => c.siswa === 'AHMAD AJRIEL IRFAN'), 'orang tua hanya melihat poin anaknya');
  ok((await call('GET', '/initial_data.json')).status === 404, '/initial_data.json → 404');
  ok((await call('GET', '/.env')).status === 404, '/.env → 404');
  ok((await call('GET', '/server/app.js')).status === 404, '/server/app.js → 404');
  ok((await call('GET', '/%2e%2e/server-portable.js')).status === 404, 'path traversal → 404');
  ok((await call('GET', '/.data/db.json')).status === 404, '/.data/db.json → 404');
  const fe = ['dataStore.js', 'views/LoginView.js', 'views/UserView.js'].map((f) => fs.readFileSync(`frontend/src/js/${f}`, 'utf8')).join('\n');
  ok(!/password:\s*'[^']+'/.test(fe) && !fe.includes('123456'), 'kode frontend tidak memuat sandi polos');
  ok(!fs.readFileSync('initial_data.json', 'utf8').includes('"password"'), 'initial_data.json tanpa sandi');

  console.log('\n👮 Hak akses tulis (RBAC)');
  const put = (who, name, data, rev) => call('PUT', `/api/state/${name}`, { token: S[who].token, body: { rev, data } });
  const col = async (who, name) => (await call('GET', '/api/state', { token: S[who].token })).json.data.collections[name];
  let kas = await col('admin', 'kas');
  const newKas = { id: 999, tanggal: '2026-12-01', tipe: 'kas_masuk', siswa: 'HANNA AULIA', jumlah: 5000, keterangan: 'Tes', statusApproval: 'approved' };
  ok((await put('siswa1', 'kas', [...kas.data, newKas], kas.rev)).status === 403, 'siswa biasa tidak boleh menulis kas');
  ok((await put('ortu1', 'kas', [...kas.data, newKas], kas.rev)).status === 403, 'orang tua tidak boleh menulis kas');
  ok((await put('guru1', 'kas', [...kas.data, newKas], kas.rev)).status === 403, 'guru mapel tidak boleh menulis kas');
  ok((await put('bendahara1', 'kas', [...kas.data, { ...newKas, jumlah: -5 }], kas.rev)).status === 400, 'jumlah kas negatif ditolak');
  ok((await put('bendahara1', 'kas', [...kas.data, { ...newKas, tipe: 'hack' }], kas.rev)).status === 400, 'tipe kas tak dikenal ditolak');
  const okKas = await put('bendahara1', 'kas', [...kas.data, newKas], kas.rev);
  ok(okKas.status === 200, 'bendahara boleh menulis kas');
  ok((await put('bendahara1', 'kas', [...kas.data, newKas], kas.rev)).status === 409, 'revisi basi ditolak (409) — cegah timpa data');
  ok((await put('siswa1', 'users', [], 1)).status === 403, 'siswa tidak boleh menulis users');
  ok((await put('wali1', 'users', [], 1)).status === 403, 'wali kelas tidak boleh menulis users');
  ok((await put('siswa1', 'students', [], 1)).status === 403, 'siswa tidak boleh menulis data siswa');
  const att = await col('admin', 'attendance');
  ok((await put('siswa1', 'attendance', { '2026-12-01': { 3113134417: 'A' } }, att.rev)).status === 403, 'siswa biasa tidak boleh mengubah presensi');
  ok((await put('sekretaris1', 'attendance', { '2026-12-01': { 3113134417: 'S' } }, att.rev)).status === 200, 'sekretaris boleh mengubah presensi');
  ok((await put('sekretaris1', 'attendance', { '2026-12-01': { 3113134417: 'Z' } }, att.rev)).status === 400, 'kode presensi tak valid ditolak');
  ok((await col('siswa1', 'attendance')).data['2026-12-01']['3113134417'] === 'S', 'presensi tersimpan di server & terbaca siswa');

  console.log('\n⚠️ Poin: pengurus hanya menambah');
  let poin = await col('admin', 'poin');
  const pNew = { id: 777, tanggal: '2026-12-02', siswa: 'RONALD SANJAYA', kategori: 'pelanggaran', jenis: 'Tes', poin: 5, pelapor: 'Ketua', status: 'ditindaklanjuti', tindakan: '' };
  ok((await put('pengurus1', 'poin', [...poin.data, pNew], poin.rev)).status === 200, 'ketua kelas boleh menambah catatan poin');
  poin = await col('admin', 'poin');
  ok((await put('pengurus1', 'poin', poin.data.filter((c) => c.id !== 777 && c.id !== 1), poin.rev)).status === 403, 'ketua kelas tidak boleh menghapus catatan');
  ok((await put('siswa1', 'poin', [...poin.data], poin.rev)).status === 403, 'siswa anggota tidak boleh menulis poin');

  console.log('\n👤 Manajemen user (admin)');
  let users = await col('admin', 'users');
  const nu = { username: 'tamu1', fullName: 'Tamu Satu', email: 't@x.id', role: 'siswa', jabatanPengurus: 'anggota', isActive: true, password: 'rahasia1' };
  ok((await put('admin', 'users', [...users.data, { ...nu, username: 'siswa1' }], users.rev)).status === 400, 'username duplikat ditolak');
  ok((await put('admin', 'users', [...users.data, { ...nu, password: '' }], users.rev)).status === 400, 'akun baru tanpa sandi ditolak');
  ok((await put('admin', 'users', [...users.data, { ...nu, role: 'superuser' }], users.rev)).status === 400, 'role tak dikenal ditolak');
  const addU = await put('admin', 'users', [...users.data, nu], users.rev);
  ok(addU.status === 200, 'admin menambah akun baru');
  ok(!!(await login('tamu1', 'rahasia1')), 'akun baru dapat login dengan sandi yang ditetapkan');
  ok(!(await login('tamu1', '123456')), 'sandi lama/umum tidak berlaku untuk akun baru');
  users = await col('admin', 'users');
  const me = users.data.find((u) => u.username === 'admin');
  ok((await put('admin', 'users', users.data.map((u) => (u.id === me.id ? { ...u, isActive: false } : u)), users.rev)).status === 400, 'admin tidak boleh menonaktifkan dirinya');
  ok((await put('admin', 'users', users.data.filter((u) => u.id !== me.id), users.rev)).status === 400, 'admin tidak boleh menghapus dirinya');
  // reset sandi → token lama tidak berlaku
  const oldTok = (await login('tamu1', 'rahasia1')).token;
  users = await col('admin', 'users');
  const tamu = users.data.find((u) => u.username === 'tamu1');
  await put('admin', 'users', users.data.map((u) => (u.id === tamu.id ? { ...u, password: 'barubaru2' } : u)), users.rev);
  ok((await call('GET', '/api/state', { token: oldTok })).status === 401, 'reset sandi mencabut token lama');
  ok(!!(await login('tamu1', 'barubaru2')), 'login dengan sandi hasil reset');
  // nonaktifkan
  users = await col('admin', 'users');
  const tok2 = (await login('tamu1', 'barubaru2')).token;
  await put('admin', 'users', users.data.map((u) => (u.username === 'tamu1' ? { ...u, isActive: false } : u)), users.rev);
  ok((await call('GET', '/api/state', { token: tok2 })).status === 401, 'akun dinonaktifkan → token langsung tidak berlaku');
  ok((await call('POST', '/api/auth/login', { body: { username: 'tamu1', password: 'barubaru2' } })).status === 403, 'login akun nonaktif → 403');
  // ubah sandi sendiri
  const cp = await call('POST', '/api/auth/password', { token: S.siswa2.token, body: { oldPassword: 'salah', newPassword: 'sandibaru1' } });
  ok(cp.status === 403, 'ubah sandi dengan sandi lama salah ditolak');
  const cp2 = await call('POST', '/api/auth/password', { token: S.siswa2.token, body: { oldPassword: DEV_PASS, newPassword: 'sandibaru1' } });
  ok(cp2.status === 200 && !!(await login('siswa2', 'sandibaru1')), 'ubah sandi sendiri berhasil');
  ok((await call('GET', '/api/state', { token: S.siswa2.token })).status === 401, 'token lama dicabut setelah ganti sandi');
  S.siswa2.token = cp2.json.data.token;

  console.log('\n🧹 Sanitasi XSS');
  let tg = await col('admin', 'tugas');
  const xssTugas = tg.data.map((t, i) => (i === 0 ? { ...t, judul: '<img src=x onerror=alert(1)>' } : t));
  await put('guru1', 'tugas', xssTugas, tg.rev);
  tg = await col('admin', 'tugas');
  ok(!tg.data[0].judul.includes('<') && !tg.data[0].judul.includes('>'), 'tag HTML di-escape di server');

  console.log('\n📚 Tugas per siswa');
  const sub = (who, id, link = 'https://drive.google.com/x', catatan = 'selesai') => call('POST', `/api/tugas/${id}/submit`, { token: S[who].token, body: { link, catatan } });
  ok((await sub('guru1', 3)).status === 403, 'guru tidak bisa mengumpulkan tugas');
  ok((await sub('siswa1', 3, 'javascript:alert(1)')).status === 400, 'tautan non-http ditolak');
  ok((await sub('siswa1', 3)).status === 200, 'siswa1 mengumpulkan tugas 3');
  ok((await sub('siswa2', 3, 'https://github.com/a/b', 'punya siswa2')).status === 200, 'siswa2 juga dapat mengumpulkan tugas yang sama (tidak saling menimpa)');
  const g1 = await col('guru1', 'tugas');
  ok(g1.data.find((t) => t.id === 3).submissions.length === 2, 'guru melihat 2 pengumpulan terpisah');
  const v1 = (await col('siswa1', 'tugas')).data.find((t) => t.id === 3);
  const v2 = (await col('siswa2', 'tugas')).data.find((t) => t.id === 3);
  ok(v1.status === 'terkumpul' && v1.submittedBy === 'AHMAD AJRIEL IRFAN' && v2.submittedBy === 'BRIAN ARVIN YUDA ALBAIHAQI', 'tiap siswa hanya melihat pengumpulannya sendiri');
  const gr = (who, id, body) => call('POST', `/api/tugas/${id}/grade`, { token: S[who].token, body });
  ok((await gr('siswa1', 3, { username: 'siswa1', nilai: 100 })).status === 403, 'siswa tidak bisa memberi nilai');
  ok((await gr('guru1', 3, { username: 'siswa1', nilai: 150 })).status === 400, 'nilai di luar 0-100 ditolak');
  ok((await gr('guru1', 3, { username: 'siswa1', nilai: 88, catatanGuru: 'bagus' })).status === 200, 'guru memberi nilai siswa1');
  ok((await col('siswa1', 'tugas')).data.find((t) => t.id === 3).nilai === 88, 'siswa1 melihat nilainya');
  ok((await col('siswa2', 'tugas')).data.find((t) => t.id === 3).nilai === null, 'nilai siswa1 tidak mengubah status siswa2');
  ok((await sub('siswa1', 3)).status === 409, 'tugas yang sudah dinilai tidak bisa dikumpulkan ulang');
  ok((await col('ortu1', 'tugas')).data.find((t) => t.id === 3).nilai === 88, 'orang tua melihat nilai anaknya');

  console.log('\n🔁 Persistensi');
  const before = await col('admin', 'kas');
  server.kill();
  await new Promise((r) => setTimeout(r, 400));
  const s2 = spawn(process.execPath, ['server-portable.js'], { env: { ...process.env, PORT: String(PORT), NO_BROWSER: '1', SEKELAS_DATA_FILE: dataFile, AUTH_SECRET: 'tes-rahasia-sekelas-1234567890', NODE_ENV: 'test' }, stdio: 'ignore' });
  await waitReady();
  const re = await login('admin');
  const after = (await call('GET', '/api/state', { token: re.token })).json.data.collections.kas;
  ok(after.data.length === before.data.length && after.data.some((t) => t.id === 999), 'data kas bertahan setelah server restart');
  s2.kill();
} catch (e) {
  failed++;
  console.error('Kesalahan tak terduga:', e);
} finally {
  server.kill();
}

console.log(`\n=== Hasil: ${passed} lulus, ${failed} gagal ===`);
process.exit(failed ? 1 : 0);
