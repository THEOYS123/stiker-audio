import React, { useEffect, useState } from 'react';
import { KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { api, type AuthStateInfo } from '../lib/api';

interface AuthGateProps {
  onAuthenticated: (token: string, username: string) => void;
}

export const AuthGate: React.FC<AuthGateProps> = ({ onAuthenticated }) => {
  const [authState, setAuthState] = useState<AuthStateInfo | null>(null);
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api
      .getAuthState()
      .then((info) => {
        if (!active) return;
        setAuthState(info);
        if (info.usernameHint) setUsername(info.usernameHint);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Gagal menghubungi server.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!authState) return;

    if (authState.mode === 'bootstrap') {
      if (password.length < 8) {
        setError('Password administrator minimal 8 karakter.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Konfirmasi password tidak cocok.');
        return;
      }
      setSubmitting(true);
      try {
        const res = await api.bootstrapAdmin(username, password);
        onAuthenticated(res.token, res.username);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Gagal membuat akun admin.');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.login(username, password);
      onAuthenticated(res.token, res.username);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login gagal.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#070B14] text-slate-100 flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-[#0D1322] border border-slate-800/90 rounded-xl p-8">
        <div className="mb-6">
          <div className="flex items-center gap-3 mb-3">
            <div className="w-10 h-10 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              {authState?.mode === 'bootstrap' ? <KeyRound className="w-5 h-5" /> : <Lock className="w-5 h-5" />}
            </div>
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-white">STICKER SOUND BOT</h1>
              <p className="text-xs text-slate-400">WhatsApp Sticker Engine & Admin Console</p>
            </div>
          </div>
          <p className="text-sm text-slate-300 leading-relaxed">
            {loading
              ? 'Memeriksa status autentikasi...'
              : authState?.mode === 'bootstrap'
                ? 'Setup awal: Buat username dan password administrator untuk mengamankan dashboard.'
                : 'Masuk dengan akun administrator untuk mengelola koneksi WhatsApp, pengguna, dan konfigurasi bot.'}
          </p>
        </div>

        {error && (
          <div role="alert" className="mb-5 p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-sm text-red-300">
            {error}
          </div>
        )}

        {!loading && authState && (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="auth-username" className="block text-xs font-medium text-slate-300 mb-1.5">
                Username Administrator
              </label>
              <input
                id="auth-username"
                type="text"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="username"
                className="w-full px-3.5 py-2.5 bg-[#070B14] border border-slate-700/80 rounded-lg text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-xs font-medium text-slate-300 mb-1.5">
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={authState.mode === 'bootstrap' ? 'new-password' : 'current-password'}
                placeholder={authState.mode === 'bootstrap' ? 'Minimal 8 karakter' : 'Masukkan password'}
                className="w-full px-3.5 py-2.5 bg-[#070B14] border border-slate-700/80 rounded-lg text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
              />
            </div>

            {authState.mode === 'bootstrap' && (
              <div>
                <label htmlFor="auth-confirm" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Konfirmasi Password
                </label>
                <input
                  id="auth-confirm"
                  type="password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  autoComplete="new-password"
                  placeholder="Ulangi password"
                  className="w-full px-3.5 py-2.5 bg-[#070B14] border border-slate-700/80 rounded-lg text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full mt-2 py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-sm font-semibold text-white transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
            >
              <ShieldCheck className="w-4 h-4" />
              {submitting
                ? 'Memproses...'
                : authState.mode === 'bootstrap'
                  ? 'Aktifkan Admin & Masuk'
                  : 'Masuk ke Dashboard'}
            </button>
          </form>
        )}

        <div className="mt-6 pt-4 border-t border-slate-800/80 text-xs text-slate-500">
          {authState?.envManaged
            ? 'Kredensial dikelola via DASHBOARD_PASSWORD di environment variable.'
            : 'Anda juga dapat mengatur DASHBOARD_PASSWORD di Railway Variables kapan saja.'}
        </div>
      </div>
    </div>
  );
};
