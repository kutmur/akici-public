import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { MeResponse } from "../../shared/contracts";
import { useAuthApi } from "../auth/context";
import { getMe } from "../api/client";

interface MeValue {
  me: MeResponse | null;
  refresh(): Promise<void>;
}

const Ctx = createContext<MeValue | null>(null);

export function MeProvider({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn, userId } = useAuthApi();
  const [me, setMe] = useState<MeResponse | null>(null);

  const refresh = useCallback(async () => {
    if (!isLoaded) return;
    try {
      setMe(await getMe());
    } catch {}
  }, [isLoaded]);

  useEffect(() => {
    setMe(null);
    if (isLoaded && isSignedIn) void refresh();
  }, [isLoaded, isSignedIn, userId, refresh]);

  const value = useMemo(() => ({ me, refresh }), [me, refresh]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useMe(): MeValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("MeProvider missing");
  return v;
}
