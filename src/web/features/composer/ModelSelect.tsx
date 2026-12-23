import type { LlmModelsInfo } from "../../../shared/contracts";
import { speedHint } from "../../lib/model-speed";
import { useI18n } from "../../state/prefs";
import { Selector, type SelectorItem } from "./Selector";

interface Props {
  llm: LlmModelsInfo;
  value: string;
  showCappedNote?: boolean;
  onChange(id: string): void;
}

export function ModelSelect({ llm, value, showCappedNote = true, onChange }: Props) {
  const { t } = useI18n();
  const items: SelectorItem[] = llm.models.map((m) => ({
    id: m.id,
    label: m.label,
    hint: m.available ? speedHint(m, t) : undefined,
    logo: m.logo,
    group: m.lab,
    disabledReason: m.available ? undefined : t("model.gemini.capped"),
    testId: `model-option-${m.id}`,
  }));
  const capped = showCappedNote && llm.models.some((m) => m.provider === "gemini" && !m.available);
  const noteId = "model-select-note";
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1">
      <Selector
        items={items}
        value={value}
        ariaLabel={t("model.select.label")}
        triggerTestId="model-select"
        describedBy={capped ? noteId : undefined}
        placeholder={t("model.select.placeholder")}
        onChange={onChange}
      />
      {capped && (
        <span id={noteId} data-testid="model-capped-note" className="text-[12px] opacity-70">
          {t("model.gemini.capped")}
        </span>
      )}
    </span>
  );
}
