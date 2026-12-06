/**
 * Data Store SEKELAS — cache di memori yang disinkronkan dengan server.
 * Sumber kebenaran ada di server (Redis/berkas). Browser hanya menyimpan token sesi.
 * Semua getter bersifat sinkron (membaca cache); setiap save* mengirim koleksi ke server
 * dengan nomor revisi, dan memuat ulang data bila ditolak (izin / konflik).
 */

import { api } from './api.js';
import { store } from './store.js';

const NAMES = ['users', 'students', 'kas', 'poin', 'tugas', 'jadwal', 'piket', 'attendance'];
const ARRAYS = ['users', 'students', 'kas', 'poin', 'tugas'];

/** Escape karakter HTML (sama dengan server, idempoten) agar data baru aman dirender seketika. */
function sanitize(v, key) {
  if (typeof v === 'string') {
    return key === 'password' ? v : v.replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  if (Array.isArray(v)) return v.map((x) => sanitize(x));
  if (v && typeof v === 'object') {
    const out = {};
    Object.keys(v).forEach((k) => { out[k] = sanitize(v[k], k); });
    return out;
  }
  return v;
}

const cache = {};
const revs = {};
let writeChain = Promise.resolve();

function reset() {
  NAMES.forEach((n) => {
    cache[n] = ARRAYS.includes(n) ? [] : {};
    revs[n] = 0;
  });
}
reset();

export function clearDataStore() {
  reset();
}

function applyState(data) {
  NAMES.forEach((n) => {
    const col = data.collections && data.collections[n];
    if (col) {
      cache[n] = col.data ?? (ARRAYS.includes(n) ? [] : {});
      revs[n] = col.rev;
    }
  });
  if (data.me && store.user) {
    // Peran/jabatan selalu mengikuti data server (mis. baru diubah Admin)
    Object.assign(store.user, data.me);
    localStorage.setItem('sekelas_user', JSON.stringify(store.user));
  }
}

/** Muat seluruh data dari server. Mengembalikan true bila ada revisi yang berubah. */
export async function loadState({ silent = false } = {}) {
  const before = JSON.stringify(revs);
  const res = await api.get('/state', { silent });
  applyState(res.data);
  return JSON.stringify(revs) !== before;
}

function announceChange() {
  window.dispatchEvent(new CustomEvent('sekelas:state-changed'));
}

function persist(name) {
  const snapshot = JSON.parse(JSON.stringify(cache[name]));
  const rev = revs[name];
  writeChain = writeChain.then(async () => {
    try {
      const res = await api.put(`/state/${name}`, { rev: revs[name] ?? rev, data: snapshot });
      revs[name] = res.data.rev;
      cache[name] = res.data.data;
      if (name === 'users' || name === 'students') await loadState({ silent: true }).catch(() => {});
    } catch (err) {
      // Ditolak (izin/konflik/validasi): kembalikan tampilan ke data server yang sah.
      try {
        await loadState({ silent: true });
      } catch (e) {}
      announceChange();
    }
  });
  return writeChain;
}

/** Tunggu seluruh penyimpanan yang tertunda selesai. */
export function flushWrites() {
  return writeChain;
}

// ---- Accessor ----
export const getUsersDb = () => cache.users;
export const saveUsersDb = (list) => { cache.users = sanitize(list); return persist('users'); };

export const getStudentsDb = () => cache.students;
export const saveStudentsDb = (list) => { cache.students = sanitize(list); return persist('students'); };

export const getKasDb = () => cache.kas;
export const saveKasDb = (list) => { cache.kas = sanitize(list); return persist('kas'); };

export const getPoinDb = () => cache.poin;
export const savePoinDb = (list) => { cache.poin = sanitize(list); return persist('poin'); };

export const getTugasDb = () => cache.tugas;
export const saveTugasDb = (list) => { cache.tugas = sanitize(list); return persist('tugas'); };

export const getJadwalDb = () => cache.jadwal;
export const saveJadwalDb = (obj) => { cache.jadwal = sanitize(obj); return persist('jadwal'); };

export const getPiketDb = () => cache.piket;
export const savePiketDb = (obj) => { cache.piket = sanitize(obj); return persist('piket'); };

export const getAttendanceDb = () => cache.attendance;
export const saveAttendanceDb = (obj) => { cache.attendance = sanitize(obj); return persist('attendance'); };

/** Dipakai setelah submit/nilai tugas: server mengembalikan daftar tugas terbaru. */
export function setTugasFromServer(rev, list) {
  revs.tugas = rev;
  cache.tugas = list;
}
