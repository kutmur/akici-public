import { Play, Stop } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { VOICES, isVoiceId, voicePreviewUrl, type VoiceId } from "../../../shared/voices";
import { useCompactPicker } from "../../lib/compact-picker";
import { useI18n } from "../../state/prefs";
import { Selector, type SelectorItem } from "./Selector";
import { nextToken, runPreview, type PreviewToken } from "./preview-play";

const VOICE_GROUP = "VoxCPM2 \u00b7 OpenBMB";
const VOICE_LOGO = "openbmb";

interface Props {
  value: VoiceId;
  onChange(id: VoiceId): void;
}

export function VoiceSelect({ value, onChange }: Props) {
  const { t } = useI18n();
  const compact = useCompactPicker();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const token = useRef<PreviewToken>({ current: 0 });
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);

  const stop = () => {
    nextToken(token.current);
    const a = audioRef.current;
    if (a) {
      a.pause();
      a.removeAttribute("src");
      a.load();
    }
    setPlaying(false);
  };

  useEffect(() => {
    const a = new Audio();
    a.preload = "none";
    a.addEventListener("ended", () => setPlaying(false));
    a.addEventListener("error", () => {
      if (!a.getAttribute("src")) return;
      setPlaying(false);
      setFailed(true);
    });
    audioRef.current = a;
    return () => {
      a.pause();
      a.removeAttribute("src");
      audioRef.current = null;
    };
  }, []);

  const toggle = () => {
    const a = audioRef.current;
    if (!a) return;
    if (playing) {
      stop();
      return;
    }
    setFailed(false);
    a.src = voicePreviewUrl(value);
    setPlaying(true);
    const mine = nextToken(token.current);
    void runPreview(
      () => a.play(),
      token.current,
      mine,
      () => {
        setPlaying(false);
        setFailed(true);
      },
    );
  };

  const items: SelectorItem[] = VOICES.map((id) => ({
    id,
    label: t(`voice.${id}`),
    logo: VOICE_LOGO,
    group: VOICE_GROUP,
    groupLogo: VOICE_LOGO,
    testId: `voice-option-${id}`,
  }));

  return (
    <span className="inline-flex items-center gap-1.5">
      <Selector
        items={items}
        value={value}
        ariaLabel={t("voice.select.label")}
        triggerTestId="voice-select"
        onChange={(v) => {
          if (!isVoiceId(v)) return;
          stop();
          setFailed(false);
          onChange(v);
        }}
      />
      <span
        className={`glass-pill inline-flex items-center rounded-full px-1 ${compact ? "h-11" : "h-9"}`}
        style={{ color: "var(--bone)", border: "1px solid var(--pill-border, rgba(255,255,255,0.12))" }}
      >
        <button
          type="button"
          data-testid="voice-preview"
          aria-label={playing ? t("voice.preview.stop") : t("voice.preview.play")}
          title={playing ? t("voice.preview.stop") : t("voice.preview.play")}
          onClick={toggle}
          className={`inline-flex shrink-0 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-white ${compact ? "h-11 w-11" : "h-7 w-7"}`}
        >
          {playing ? <Stop size={14} weight="fill" aria-hidden /> : <Play size={14} weight="fill" aria-hidden />}
        </button>
      </span>
      {failed && (
        <span role="alert" data-testid="voice-preview-error" className="text-[12px]" style={{ color: "var(--ember)" }}>
          {t("voice.preview.error")}
        </span>
      )}
    </span>
  );
}
