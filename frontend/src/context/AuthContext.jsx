import { createContext, useState, useContext, useEffect, useCallback, useRef } from 'react';
import {
  loginApi,
  registerApi,
  googleAuthApi,
  logoutApi,
  refreshSessionApi,
  setAccessToken,
  clearAccessToken,
  registerSessionInvalidatedHandler,
} from '../services/api';

const AuthContext = createContext();

// Silently rotate the short-lived access token + HttpOnly refresh cookie every 12 minutes
const SILENT_REFRESH_INTERVAL_MS = 12 * 60 * 1000;

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const refreshTimerRef = useRef(null);

  const applySession = useCallback((data) => {
    if (!data?.access_token) {
      clearAccessToken();
      setToken(null);
      setUser(null);
      return;
    }
    setAccessToken(data.access_token);
    setToken(data.access_token);
    setUser({
      email: data.email || '',
      name: data.full_name || 'User',
      auth_provider: data.auth_provider || 'email',
    });
  }, []);

  const logout = useCallback(async () => {
    await logoutApi();
    setToken(null);
    setUser(null);
  }, []);

  // Register handler so api.js can clear React state if a refresh fails mid-session
  useEffect(() => {
    registerSessionInvalidatedHandler(() => {
      setToken(null);
      setUser(null);
    });
  }, []);

  // Bootstrap session on page load/reload via HttpOnly refresh cookie
  useEffect(() => {
    let active = true;
    (async () => {
      const data = await refreshSessionApi();
      if (active) {
        applySession(data);
        setAuthLoading(false);
      }
    })();
    return () => { active = false; };
  }, [applySession]);

  // Proactive silent JWT & cookie rotation while signed in (no 7-minute forced logout)
  useEffect(() => {
    if (!token) {
      if (refreshTimerRef.current) clearInterval(refreshTimerRef.current);
      return;
    }
    refreshTimerRef.current = setInterval(async () => {
      const data = await refreshSessionApi();
      if (data?.access_token) {
        applySession(data);
      }
    }, SILENT_REFRESH_INTERVAL_MS);

    return () => {
      if (refreshTimerRef.current) clearInterval(refreshTimerRef.current);
    };
  }, [token, applySession]);

  const login = async (email, password, name = null) => {
    const data = await loginApi(email, password);
    applySession({
      ...data,
      full_name: name || data.full_name || 'User',
      email: data.email || email,
      auth_provider: data.auth_provider || 'email',
    });
  };

  const register = async (name, email, password) => {
    await registerApi(name, email, password);
    await login(email, password, name);
  };

  const googleLogin = async (credential) => {
    const data = await googleAuthApi(credential);
    applySession({
      ...data,
      auth_provider: 'google',
    });
  };

  return (
    <AuthContext.Provider value={{ user, token, authLoading, login, logout, register, googleLogin }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
