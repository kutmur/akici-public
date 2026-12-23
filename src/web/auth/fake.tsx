import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { AuthContextProvider } from "./context";
import type { AuthApi } from "./types";

const FAKE_USER_KEY = "akici.fakeUser";
const DEFAULT_FAKE_USER = "e2e-user";

function readFakeUser(): string | null {
  try {
    return localStorage.getItem(FAKE_USER_KEY);
  } catch {
    return null;
  }
}

function writeSessionCookie(id: string | null): void {
  try {
    document.cookie =
      id === null
        ? "__session=; path=/; max-age=0; SameSite=Lax"
        : `__session=fake:${encodeURIComponent(id)}; path=/; SameSite=Lax`;
  } catch {}
}

export function FakeAuthProvider({ children }: { children: ReactNode }) {
  const [userId, setUserId] = useState<string | null>(readFakeUser);

  useEffect(() => {
    if (userId !== null) writeSessionCookie(userId);
  }, [userId]);

  const getToken = useCallback(async () => (userId ? `fake:${userId}` : null), [userId]);
  const signIn = useCallback(() => {
    const id = readFakeUser() ?? DEFAULT_FAKE_USER;
    try {
      localStorage.setItem(FAKE_USER_KEY, id);
    } catch {}
    writeSessionCookie(id);
    setUserId(id);
  }, []);
  const signOut = useCallback(() => {
    try {
      localStorage.removeItem(FAKE_USER_KEY);
    } catch {}
    writeSessionCookie(null);
    setUserId(null);
  }, []);

  const value = useMemo<AuthApi>(
    () => ({ isLoaded: true, isSignedIn: userId !== null, userId, getToken, signIn, signOut }),
    [userId, getToken, signIn, signOut],
  );
  return <AuthContextProvider value={value}>{children}</AuthContextProvider>;
}
