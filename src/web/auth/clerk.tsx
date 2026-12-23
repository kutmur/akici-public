import { ClerkProvider, useAuth, useClerk } from "@clerk/react";
import { ClerkOfflineError } from "@clerk/react/errors";
import { useCallback, useEffect, useMemo, type ReactNode } from "react";
import { AuthContextProvider } from "./context";
import type { AuthApi } from "./types";

function ClerkBridge({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  const clerk = useClerk();

  const getTokenFn = useCallback(async () => {
    if (!isSignedIn) return null;
    try {
      return (await getToken()) ?? null;
    } catch (e) {
      if (ClerkOfflineError.is(e)) return null;
      throw e;
    }
  }, [isSignedIn, getToken]);

  useEffect(() => {
    if (isSignedIn !== true) return;
    try {
      clerk.closeSignIn();
    } catch {}
  }, [isSignedIn, clerk]);
  const signIn = useCallback(() => clerk.openSignIn({}), [clerk]);
  const signOut = useCallback(() => clerk.signOut(), [clerk]);

  const value = useMemo<AuthApi>(
    () => ({
      isLoaded,
      isSignedIn: isSignedIn === true,
      userId: userId ?? null,
      getToken: getTokenFn,
      signIn,
      signOut,
    }),
    [isLoaded, isSignedIn, userId, getTokenFn, signIn, signOut],
  );
  return <AuthContextProvider value={value}>{children}</AuthContextProvider>;
}

export function ClerkAuthProvider({ publishableKey, children }: { publishableKey: string; children: ReactNode }) {
  return (
    <ClerkProvider publishableKey={publishableKey}>
      <ClerkBridge>{children}</ClerkBridge>
    </ClerkProvider>
  );
}
