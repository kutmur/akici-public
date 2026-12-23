import "@fontsource/instrument-serif/400.css";
import "@fontsource/instrument-serif/400-italic.css";
import "@fontsource-variable/schibsted-grotesk/index.css";
import "@fontsource/martian-mono/400.css";
import "@fontsource/martian-mono/500.css";
import "./styles/app.css";
import { StrictMode, useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { PublicConfigResponse } from "../shared/contracts";
import { App } from "./App";
import { ClerkAuthProvider } from "./auth/clerk";
import { ConfigProvider, fetchConfig } from "./auth/config";
import { FakeAuthProvider } from "./auth/fake";
import { ConfigError } from "./components/ConfigError";
import { clearLegacyByok } from "./lib/legacy-storage";
import { initObservability, reportReactError } from "./observability";
import { MeProvider } from "./state/me";
import { PrefsProvider } from "./state/prefs";

function AuthShell({ config, children }: { config: PublicConfigResponse; children: ReactNode }) {
  if (config.fakeAuth) return <FakeAuthProvider>{children}</FakeAuthProvider>;
  if (config.clerkPublishableKey) {
    return <ClerkAuthProvider publishableKey={config.clerkPublishableKey}>{children}</ClerkAuthProvider>;
  }
  return <ConfigError />;
}

function Bootstrap() {
  const [config, setConfig] = useState<PublicConfigResponse | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void fetchConfig().then((c) => {
      if (c) initObservability(c);
      if (live) setConfig(c);
    });
    return () => {
      live = false;
    };
  }, []);

  if (config === undefined) return null;
  if (config === null) return <ConfigError />;
  return (
    <ConfigProvider value={config}>
      <AuthShell config={config}>
        <MeProvider>
          <App />
        </MeProvider>
      </AuthShell>
    </ConfigProvider>
  );
}

export function mountWeb(root: HTMLElement): void {
  clearLegacyByok();
  createRoot(root, {
    onCaughtError: reportReactError,
    onUncaughtError: reportReactError,
    onRecoverableError: reportReactError,
  }).render(
    <StrictMode>
      <PrefsProvider>
        <Bootstrap />
      </PrefsProvider>
    </StrictMode>,
  );
}
