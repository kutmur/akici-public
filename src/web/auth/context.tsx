import { createContext, useContext, useEffect, type ReactNode } from "react";
import { setTokenGetter } from "../api/client";
import type { AuthApi } from "./types";

const Ctx = createContext<AuthApi | null>(null);

export function AuthContextProvider({ value, children }: { value: AuthApi; children: ReactNode }) {
  const { getToken } = value;
  useEffect(() => {
    setTokenGetter(getToken);
    return () => setTokenGetter(undefined);
  }, [getToken]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuthApi(): AuthApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("Auth provider missing");
  return v;
}
