/**
 * Data awal SEKELAS, dimuat dari initial_data.json (tanpa sandi).
 * Sandi akun awal diatur lewat environment variable (lihat ensurePasswords di app.js).
 */
const fs = require('fs');
const path = require('path');

function loadSeedFile() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'initial_data.json'), 'utf8'));
  } catch (e) {
    console.warn('initial_data.json tidak dapat dimuat:', e.message);
    return {};
  }
}

function toSubmissions(t, users) {
  if (!t.submittedBy || t.status === 'belum_kumpul') return [];
  const owner = users.find((u) => (u.fullName || '').toLowerCase() === String(t.submittedBy).toLowerCase());
  const parts = String(t.catatanSiswa || '').split(' — ');
  return [
    {
      username: owner ? owner.username : String(t.submittedBy).toLowerCase().replace(/[^a-z0-9]+/g, '.'),
      student: t.submittedBy,
      link: parts[0] || '',
      catatan: parts.slice(1).join(' — '),
      submittedAt: t.submittedAt || '',
      nilai: t.nilai === undefined ? null : t.nilai,
      catatanGuru: t.catatanGuru || '',
    },
  ];
}

function buildSeed() {
  const d = loadSeedFile();
  const users = (d.users || []).map((u) => {
    const { password, ...rest } = u; // sandi polos tidak pernah dipakai
    return { ...rest, passwordHash: null, tokenVersion: 0 };
  });
  const tugas = (d.tugas || []).map((t) => ({
    id: t.id,
    mapel: t.mapel,
    guru: t.guru,
    judul: t.judul,
    deskripsi: t.deskripsi,
    deadline: t.deadline,
    poinMaksimal: t.poinMaksimal || 100,
    submissions: toSubmissions(t, users),
  }));
  return {
    users,
    students: d.students || [],
    kas: d.kas || [],
    poin: d.poin || [],
    tugas,
    jadwal: {},
    piket: {},
    attendance: {},
  };
}

module.exports = { buildSeed };
