import React, { useCallback, useEffect, useState } from 'react';
import { Shield, Trash2, UserPlus } from 'lucide-react';
import { api } from '../lib/api';
import { ALL_PERMISSIONS, type AdminRecord, type AuditLogRecord, type Permission } from '../shared/types';

interface AdminsPanelProps {
  token: string;
}

export const AdminsPanel: React.FC<AdminsPanelProps> = ({ token }) => {
  const [admins, setAdmins] = useState<AdminRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [phone, setPhone] = useState('');
  const [pushName, setPushName] = useState('');
  const [selectedPerms, setSelectedPerms] = useState<Permission[]>([
    'VIEW_USERS',
    'VIEW_STATISTICS',
    'VIEW_BUG_REPORTS',
    'MANAGE_BUG_REPORTS',
  ]);
  const [editingAdmin, setEditingAdmin] = useState<AdminRecord | null>(null);
  const [editPerms, setEditPerms] = useState<Permission[]>([]);
  const [confirmRemovePhone, setConfirmRemovePhone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [admRes, logRes] = await Promise.all([api.listAdmins(token), api.listAuditLogs(token)]);
      setAdmins(admRes.admins);
      setAuditLogs(logRes.logs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data administrator.');
    }
  }, [token]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const togglePerm = (list: Permission[], setList: (v: Permission[]) => void, perm: Permission) => {
    if (list.includes(perm)) {
      setList(list.filter((p) => p !== perm));
    } else {
      setList([...list, perm]);
    }
  };

  const handleAddAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!phone.trim()) {
      setError('Nomor WhatsApp administrator wajib diisi.');
      return;
    }
    try {
      const res = await api.addAdmin(token, {
        phone: phone.trim(),
        pushName: pushName.trim() || undefined,
        permissions: selectedPerms,
      });
      setPhone('');
      setPushName('');
      setNotice(`Administrator ${res.admin.phone} berhasil ditambahkan.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menambahkan administrator.');
    }
  };

  const handleSavePermissions = async () => {
    if (!editingAdmin) return;
    setError(null);
    try {
      await api.updateAdminPermissions(token, editingAdmin.phone, editPerms);
      setEditingAdmin(null);
      setNotice(`Hak akses ${editingAdmin.phone} diperbarui.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan hak akses.');
    }
  };

  const handleRemoveAdmin = async (targetPhone: string) => {
    setError(null);
    try {
      await api.removeAdmin(token, targetPhone);
      setConfirmRemovePhone(null);
      setNotice(`Administrator ${targetPhone} telah dihapus.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus administrator.');
    }
  };

  return (
    <div className="space-y-6">
      {error && (
        <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">{error}</div>
      )}
      {notice && (
        <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-300">
          {notice}
        </div>
      )}

      {/* Add Unlimited Multi-Admin Form */}
      <section className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-6">
        <div className="pb-4 border-b border-slate-800/80">
          <h2 className="text-base font-semibold text-white">Tambah Administrator WhatsApp</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Tambahkan administrator dalam jumlah fleksibel tanpa batas tetap dan atur hak aksesnya secara granular.
          </p>
        </div>

        <form onSubmit={handleAddAdmin} className="mt-4 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label htmlFor="admin-phone" className="block text-xs font-medium text-slate-300 mb-1.5">
                Nomor WhatsApp Admin
              </label>
              <input
                id="admin-phone"
                type="text"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="6281234567890"
                className="w-full px-3.5 py-2.5 bg-[#070B14] border border-slate-700/80 rounded-lg text-sm font-mono text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label htmlFor="admin-name" className="block text-xs font-medium text-slate-300 mb-1.5">
                Label / Nama Admin (Opsional)
              </label>
              <input
                id="admin-name"
                type="text"
                value={pushName}
                onChange={(e) => setPushName(e.target.value)}
                placeholder="Admin Operasional"
                className="w-full px-3.5 py-2.5 bg-[#070B14] border border-slate-700/80 rounded-lg text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <div>
            <div className="text-xs font-medium text-slate-300 mb-2">Hak Akses Awal</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {ALL_PERMISSIONS.map((perm) => (
                <label
                  key={perm}
                  className="flex items-center gap-2 p-2 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-300 cursor-pointer hover:border-slate-700"
                >
                  <input
                    type="checkbox"
                    checked={selectedPerms.includes(perm)}
                    onChange={() => togglePerm(selectedPerms, setSelectedPerms, perm)}
                    className="rounded border-slate-600 text-emerald-500 focus:ring-emerald-500"
                  />
                  <span className="font-mono text-[11px]">{perm}</span>
                </label>
              ))}
            </div>
          </div>

          <button
            type="submit"
            className="px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white flex items-center gap-2 whitespace-nowrap"
          >
            <UserPlus className="w-4 h-4" />
            Tambah Administrator
          </button>
        </form>
      </section>

      {/* Admin Directory */}
      <section className="bg-[#0D1322] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-800/80 flex items-center justify-between">
          <h2 className="text-base font-semibold text-white">Daftar Owner & Administrator ({admins.length})</h2>
        </div>
        {admins.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">
            Belum ada administrator terdaftar. Atur OWNER_JID di environment variable atau tambahkan admin di atas.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#070B14]/70 text-slate-400 border-b border-slate-800/80">
                <tr>
                  <th className="py-3 px-4 font-medium">Peran</th>
                  <th className="py-3 px-4 font-medium">Nomor</th>
                  <th className="py-3 px-4 font-medium">Identitas WA</th>
                  <th className="py-3 px-4 font-medium">Nama</th>
                  <th className="py-3 px-4 font-medium">Hak Akses</th>
                  <th className="py-3 px-4 font-medium">Ditambahkan</th>
                  <th className="py-3 px-4 font-medium text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {admins.map((adm) => (
                  <tr key={adm.id} className="hover:bg-slate-800/30">
                    <td className="py-3 px-4 font-semibold">
                      <span className={adm.role === 'OWNER' ? 'text-emerald-400' : 'text-cyan-400'}>
                        {adm.role}
                      </span>
                    </td>
                    <td className="py-3 px-4 font-mono text-white tabular-nums">{adm.phone}</td>
                    <td className="py-3 px-4 font-mono text-[11px] text-slate-300">
                      {adm.pnJid ? 'PN' : '-'} / {adm.lidJid ? 'LID' : '-'}
                    </td>
                    <td className="py-3 px-4 text-slate-300">{adm.pushName || '-'}</td>
                    <td className="py-3 px-4 text-slate-400 font-mono">
                      {adm.role === 'OWNER' ? 'ALL PERMISSIONS' : `${adm.permissions.length} izin`}
                    </td>
                    <td className="py-3 px-4 text-slate-400 tabular-nums">
                      {new Date(adm.createdAt).toLocaleDateString('id-ID')} · {adm.createdBy}
                    </td>
                    <td className="py-3 px-4 text-right space-x-3">
                      {adm.role === 'OWNER' ? (
                        <span className="text-slate-500">Dilindungi</span>
                      ) : confirmRemovePhone === adm.phone ? (
                        <span className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleRemoveAdmin(adm.phone)}
                            className="text-rose-400 hover:text-rose-300 font-semibold"
                          >
                            Konfirmasi Hapus
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRemovePhone(null)}
                            className="text-slate-400 hover:text-white"
                          >
                            Batal
                          </button>
                        </span>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingAdmin(adm);
                              setEditPerms(adm.permissions);
                            }}
                            className="text-cyan-400 hover:text-cyan-300 font-medium"
                          >
                            Atur Izin
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRemovePhone(adm.phone)}
                            className="text-rose-400 hover:text-rose-300 font-medium inline-flex items-center gap-1"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Hapus
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Edit Permissions Modal */}
      {editingAdmin && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Edit izin ${editingAdmin.phone}`}
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-xl bg-[#0D1322] border border-slate-700 rounded-xl p-6 space-y-4">
            <div className="flex items-center gap-2 text-base font-semibold text-white">
              <Shield className="w-5 h-5 text-cyan-400" />
              Atur Hak Akses: {editingAdmin.phone}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {ALL_PERMISSIONS.map((perm) => (
                <label
                  key={perm}
                  className="flex items-center gap-2 p-2.5 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-200 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={editPerms.includes(perm)}
                    onChange={() => togglePerm(editPerms, setEditPerms, perm)}
                  />
                  <span className="font-mono text-[11px]">{perm}</span>
                </label>
              ))}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingAdmin(null)}
                className="px-4 py-2 rounded-lg border border-slate-700 text-xs text-slate-300"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleSavePermissions}
                className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white"
              >
                Simpan Perubahan
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Audit Logs */}
      <section className="bg-[#0D1322] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-800/80">
          <h2 className="text-base font-semibold text-white">Audit Log Tindakan Administrator</h2>
        </div>
        {auditLogs.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">Belum ada catatan audit log.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#070B14]/70 text-slate-400 border-b border-slate-800/80">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Waktu</th>
                  <th className="py-2.5 px-4 font-medium">Aktor</th>
                  <th className="py-2.5 px-4 font-medium">Aksi</th>
                  <th className="py-2.5 px-4 font-medium">Target</th>
                  <th className="py-2.5 px-4 font-medium">Hasil</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {auditLogs.slice(0, 30).map((log) => (
                  <tr key={log.id} className="hover:bg-slate-800/30">
                    <td className="py-2.5 px-4 font-mono text-slate-400 tabular-nums">
                      {new Date(log.createdAt).toLocaleString('id-ID')}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-200">{log.actorPhone}</td>
                    <td className="py-2.5 px-4 font-mono text-cyan-300">{log.action}</td>
                    <td className="py-2.5 px-4 text-slate-300">{log.target}</td>
                    <td className="py-2.5 px-4">
                      <span className={log.result === 'SUCCESS' ? 'text-emerald-400' : 'text-rose-400'}>
                        {log.result}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
