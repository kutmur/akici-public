import { assertApiBase } from "../web/api/client";
import { shouldBoot } from "./boot";
import { parseRoute } from "./format";

async function main() {
  const route = parseRoute(location.search);
  if (!shouldBoot(self.origin)) return;
  assertApiBase();
  const root = document.getElementById("app")!;
  if (route.kind === "home") {
    const { mountWeb } = await import("../web/main");
    mountWeb(root);
    return;
  }
  await import("@fontsource/instrument-serif/400.css");
  await import("@fontsource-variable/schibsted-grotesk/index.css");
  await import("@fontsource/martian-mono/400.css");
  await import("./page.css");
  await import("./stage.css");
  const { mountPlayer } = await import("./player-page");
  await mountPlayer(root, route);
}

main().catch((err) => {
  document.getElementById("app")!.textContent = "Bir sorun oluştu. Sayfayı yenileyin.";
  console.error(err);
});
