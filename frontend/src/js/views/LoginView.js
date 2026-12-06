/**
 * Login View — autentikasi dilakukan SERVER (sandi di-hash, token bertanda tangan).
 * Klien tidak menyimpan daftar akun maupun sandi.
 */

import { api } from '../api.js';
import { loadState } from '../dataStore.js';
import { getDefaultDashboardForRole } from '../router.js';

export function renderLoginView(containerEl, storeRef, navigateFn) {
  const form = document.getElementById('login-form');
  if (!form) return { unmount: () => {} };

  const usernameInput = document.getElementById('login-username');
  const passwordInput = document.getElementById('login-password');
  const roleSelect = document.getElementById('login-role');

  const handleSubmit = async (e) => {
    e.preventDefault();

    const btn = form.querySelector('button[type="submit"]');
    const originalHtml = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = 'Memproses...';

    let authed = false;
    try {
      const identifier = usernameInput.value.trim();
      const password = passwordInput.value;
      if (!identifier || !password) throw new Error('Username dan password wajib diisi.');

      const res = await api.post('/auth/login', {
        username: identifier,
        password,
        role: roleSelect ? roleSelect.value : '',
      });
      const { token, user } = res.data;

      storeRef.setAuth(user, token);
      authed = true;
      passwordInput.value = '';
      await loadState();
      storeRef.success(`Selamat datang, ${user.fullName}!`);
      navigateFn(getDefaultDashboardForRole(user.role));
    } catch (err) {
      // Kesalahan dari server sudah ditampilkan oleh api.js
      if (err.name !== 'ApiError') storeRef.error(err.message || 'Gagal masuk akun.');
      if (authed) storeRef.clearAuth();
    } finally {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
  };

  if (form._submitHandler) form.removeEventListener('submit', form._submitHandler);
  form._submitHandler = handleSubmit;
  form.addEventListener('submit', handleSubmit);

  return {
    unmount: () => {
      if (form._submitHandler) {
        form.removeEventListener('submit', form._submitHandler);
        delete form._submitHandler;
      }
    },
  };
}
