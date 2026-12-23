import { Markdown } from "./markdown";
import type { LegalPageId } from "../state/nav";
import { LEGAL_PAGES } from "./pages";

export function LegalPage({ page }: { page: LegalPageId }) {
  return (
    <article
      data-testid="legal-page"
      data-page={page}
      className="mx-auto w-full max-w-[760px] px-4 py-12"
      style={{ color: "var(--bone)" }}
    >
      <Markdown source={LEGAL_PAGES[page]} />
    </article>
  );
}
