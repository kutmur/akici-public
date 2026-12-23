import { Toaster } from "sonner";
import { pickGate } from "./auth/gate";
import { useAuthApi } from "./auth/context";
import { Background } from "./components/Background";
import { BannedScreen } from "./components/BannedScreen";
import { Footer } from "./components/Footer";
import { Landing } from "./components/Landing";
import { TermsScreen } from "./components/TermsScreen";
import { TopBar } from "./components/TopBar";
import { Admin } from "./features/admin";
import { ExplainerPage } from "./features/explainer";
import { Gallery } from "./features/gallery";
import { Mine } from "./features/mine";
import { Composer } from "./features/composer";
import { Library } from "./features/library";
import { LegalPage } from "./legal/LegalPage";
import { useMe } from "./state/me";
import { matchPath, usePath } from "./state/nav";
import { useI18n, useTheme } from "./state/prefs";

function Screens() {
  const route = matchPath(usePath());

  if (route.kind === "legal") return <LegalPage page={route.page} />;
  if (route.kind === "gallery") return <Gallery />;
  if (route.kind === "explainer") return <ExplainerPage slug={route.slug} />;
  return <GatedScreens route={route.kind} />;
}

function GatedScreens({ route }: { route: "home" | "mine" | "admin" }) {
  const auth = useAuthApi();
  const { me } = useMe();
  const { t } = useI18n();
  const gate = pickGate({ authLoaded: auth.isLoaded, isSignedIn: auth.isSignedIn, me });
  switch (gate) {
    case "loading":
      return (
        <p data-testid="auth-loading" className="font-mono px-8 py-24 text-center text-[13px] opacity-60">
          {t("auth.loading")}
        </p>
      );
    case "landing":
      return (
        <>
          <Landing />
          <Library />
        </>
      );
    case "banned":
      return <BannedScreen />;
    case "terms":
      return <TermsScreen />;
    case "app":
      if (route === "mine") return <Mine />;
      if (route === "admin") return <Admin />;
      return (
        <>
          <Composer />
          <Library />
        </>
      );
  }
}

export function App() {
  const { theme } = useTheme();
  return (
    <div className="akici-app relative min-h-screen">
      <Background />
      <div className="relative z-10">
        <TopBar />
        <main>
          <Screens />
        </main>
        <Footer />
      </div>
      <Toaster theme={theme} position="bottom-right" />
    </div>
  );
}
