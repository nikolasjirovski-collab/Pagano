import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { api } from '../api';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  async function applyPendingInvite() {
    const token = localStorage.getItem('flowtask_pending_invite');
    if (!token) return;
    try {
      await api.acceptProjectInvite({ token });
      localStorage.removeItem('flowtask_pending_invite');
    } catch {
      // keep token so user can retry after switching account if needed
    }
  }

  async function bootstrap() {
    try {
      const data = await api.me();
      setUser(data.user);
      await applyPendingInvite();
    } catch {
      try {
        const data = await api.refresh();
        setUser(data.user || null);
        await applyPendingInvite();
      } catch {
        setUser(null);
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    bootstrap();
  }, []);

  const value = useMemo(() => ({
    user,
    loading,
    async login(payload) {
      const data = await api.login(payload);
      setUser(data.user);
      await applyPendingInvite();
      return data;
    },
    async register(payload) {
      return await api.register(payload);
    },
    async logout() {
      try {
        await api.logout();
      } finally {
        setUser(null);
      }
    },
    async refreshUser() {
      const data = await api.me();
      setUser(data.user);
      return data.user;
    }
  }), [user, loading]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}
