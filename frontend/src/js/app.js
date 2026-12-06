/**
 * Bootstrap Aplikasi SPA — SEKELAS Class App
 * Memuat data dari server (bila sudah login), lalu menjalankan router.
 */

import { loadState, clearDataStore } from './dataStore.js';
import { initRouter, navigate } from './router.js';
import { initToast } from './components/Toast.js';
import { initLoading } from './components/Loading.js';
import { store } from './store.js';
import { api } from './api.js';

const SYNC_INTERVAL_MS = 45000;

function userIsBusy() {
  const modalOpen = document.querySelector('#page-content .fixed.inset-0:not(.hidden)');
  const el = document.activeElement;
  const typing = el && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) && el.closest('#page-content');
  return Boolean(modalOpen || typing);
}

async function refreshIfChanged() {
  if (!store.isAuthenticated || document.hidden || userIsBusy()) return;
  try {
    const changed = await loadState({ silent: true });
    if (changed) window.dispatchEvent(new CustomEvent('sekelas:state-changed'));
  } catch (e) {
    // Gagal sinkron (offline / sesi habis) diabaikan; api.js menangani 401.
  }
}

function openChangePasswordDialog() {
  if (document.getElementById('dlg-change-password')) return;
  const wrap = document.createElement('div');
  wrap.id = 'dlg-change-password';
  wrap.className = 'fixed inset-0 z-[90] bg-slate-900/50 flex items-center justify-center p-4';
  wrap.innerHTML = `
    <form class="bg-white rounded-3xl max-w-sm w-full p-6 shadow-2xl space-y-3">
      <h3 class="text-base font-extrabold text-slate-900">🔑 Ubah Sandi</h3>
      <input id="cp-old" type="password" required autocomplete="current-password" placeholder="Sandi lama" class="w-full px-4 py-2.5 rounded-2xl bg-slate-100 text-sm outline-none" />
      <input id="cp-new" type="password" required minlength="6" autocomplete="new-password" placeholder="Sandi baru (min. 6 karakter)" class="w-full px-4 py-2.5 rounded-2xl bg-slate-100 text-sm outline-none" />
      <input id="cp-new2" type="password" required minlength="6" autocomplete="new-password" placeholder="Ulangi sandi baru" class="w-full px-4 py-2.5 rounded-2xl bg-slate-100 text-sm outline-none" />
      <div class="flex gap-2 pt-2">
        <button type="button" id="cp-cancel" class="flex-1 py-2.5 rounded-2xl bg-slate-100 text-slate-600 text-xs font-bold">Batal</button>
        <button type="submit" class="flex-1 py-2.5 rounded-2xl bg-emerald-600 text-white text-xs font-extrabold">Simpan</button>
      </div>
    </form>`;
  document.body.appendChild(wrap);
  const close = () => wrap.remove();
  wrap.querySelector('#cp-cancel').addEventListener('click', close);
  wrap.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const oldPassword = wrap.querySelector('#cp-old').value;
    const newPassword = wrap.querySelector('#cp-new').value;
    if (newPassword !== wrap.querySelector('#cp-new2').value) {
      store.error('Konfirmasi sandi baru tidak sama.');
      return;
    }
    try {
      const res = await api.post('/auth/password', { oldPassword, newPassword });
      store.setAuth(store.user, res.data.token);
      store.success('Sandi berhasil diubah.');
      close();
    } catch (err) {
      // pesan sudah ditampilkan oleh api.js
    }
  });
}

async function startApp() {
  initToast();
  initLoading();

  if (store.isAuthenticated) {
    try {
      await loadState();
    } catch (e) {
      // 401 sudah membersihkan sesi; kegagalan jaringan ditampilkan oleh api.js
    }
  }

  initRouter();

  const btnLogout = document.getElementById('btn-logout');
  if (btnLogout) {
    btnLogout.addEventListener('click', () => {
      store.clearAuth();
      clearDataStore();
      store.info('Anda telah keluar dari aplikasi.');
      navigate('#login');
    });
  }

  document.getElementById('btn-change-password')?.addEventListener('click', openChangePasswordDialog);

  const btnMobile = document.getElementById('btn-mobile-menu');
  const sidebar = document.getElementById('sidebar');
  if (btnMobile && sidebar) {
    btnMobile.addEventListener('click', (e) => {
      e.stopPropagation();
      sidebar.classList.toggle('hidden');
      sidebar.classList.toggle('fixed');
      sidebar.classList.toggle('inset-y-0');
      sidebar.classList.toggle('left-0');
    });

    document.addEventListener('click', (e) => {
      if (window.innerWidth < 1024 && !sidebar.contains(e.target) && !btnMobile.contains(e.target)) {
        sidebar.classList.add('hidden');
        sidebar.classList.remove('fixed', 'inset-y-0', 'left-0');
      }
    });
  }

  // Sinkronisasi lintas perangkat: saat tab aktif kembali dan berkala
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshIfChanged();
  });
  setInterval(refreshIfChanged, SYNC_INTERVAL_MS);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startApp);
} else {
  startApp();
}

window.navigateApp = (path) => {
  navigate(path);
};
