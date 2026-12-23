import { useEffect, useRef, useState } from "react";
import type { FeedbackRequest, FeedbackResponse } from "../../../shared/contracts";
import { FEEDBACK_MAX_COMMENT, FEEDBACK_TAGS, validateFeedback, type FeedbackTag } from "../../../shared/feedback";
import { BTN_GHOST, BTN_PRIMARY, GHOST_STYLE, PRIMARY_STYLE } from "../../components/ui";
import { useAuthApi } from "../../auth/context";
import { putFeedback } from "../../api/client";
import { useI18n } from "../../state/prefs";

const RATINGS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

export function FeedbackCard({
  slug,
  existing,
  onDismiss,
}: {
  slug: string;
  existing: FeedbackResponse | null;
  onDismiss(): void;
}) {
  const { t } = useI18n();
  const auth = useAuthApi();
  const touched = useRef(false);
  const [saved, setSaved] = useState<FeedbackResponse | null>(existing);
  const [editing, setEditing] = useState(existing === null);
  const [rating, setRatingState] = useState<number | null>(existing?.rating ?? null);
  const [tags, setTags] = useState<FeedbackTag[]>(existing?.tags ?? []);
  const [comment, setCommentState] = useState(existing?.comment ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!existing) return;
    setSaved((cur) => cur ?? existing);
    if (touched.current) return;
    setRatingState(existing.rating);
    setTags(existing.tags);
    setCommentState(existing.comment ?? "");
    setEditing(false);
  }, [existing]);

  const setRating = (n: number) => {
    touched.current = true;
    setRatingState(n);
  };
  const setComment = (v: string) => {
    touched.current = true;
    setCommentState(v);
  };

  const toggleTag = (id: FeedbackTag) => {
    touched.current = true;
    setTags((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  };

  const submit = async () => {
    const v = validateFeedback({ rating, tags, comment });
    if (!v.ok) return setError(true);
    setBusy(true);
    setError(false);
    try {
      const body: FeedbackRequest = v.value;
      const res = await putFeedback(slug, body);
      setSaved(res);
      setEditing(false);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const shell = "mt-6 rounded-2xl border p-5";

  if (!auth.isSignedIn) {
    return (
      <div data-testid="feedback-card" className={shell} style={GHOST_STYLE}>
        <p className="text-[15px]">{t("feedback.signIn")}</p>
        <div className="mt-4 flex gap-3">
          <button
            type="button"
            data-testid="feedback-signin"
            className={BTN_PRIMARY}
            style={PRIMARY_STYLE}
            onClick={() => auth.signIn()}
          >
            {t("feedback.signIn")}
          </button>
          <button
            type="button"
            data-testid="feedback-dismiss"
            className={BTN_GHOST}
            style={GHOST_STYLE}
            onClick={onDismiss}
          >
            {t("feedback.dismiss")}
          </button>
        </div>
      </div>
    );
  }

  if (!editing && saved) {
    return (
      <div data-testid="feedback-card" className={shell} style={GHOST_STYLE}>
        <p data-testid="feedback-saved" className="text-[15px]">
          {t("feedback.saved")} ({saved.rating}/10)
        </p>
        <div className="mt-4 flex gap-3">
          <button
            type="button"
            data-testid="feedback-edit"
            className={BTN_GHOST}
            style={GHOST_STYLE}
            onClick={() => setEditing(true)}
          >
            {t("feedback.edit")}
          </button>
          <button
            type="button"
            data-testid="feedback-dismiss"
            className={BTN_GHOST}
            style={GHOST_STYLE}
            onClick={onDismiss}
          >
            {t("feedback.dismiss")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div data-testid="feedback-card" className={shell} style={GHOST_STYLE}>
      <h2 className="text-[20px]" style={{ fontFamily: '"Instrument Serif", serif' }}>
        {t("feedback.title")}
      </h2>
      <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label={t("feedback.title")}>
        {RATINGS.map((n) => (
          <button
            key={n}
            type="button"
            data-testid={`feedback-rating-${n}`}
            aria-pressed={rating === n}
            className="h-9 w-9 rounded-full border font-mono text-[13px]"
            style={rating === n ? { ...PRIMARY_STYLE, borderColor: "transparent" } : GHOST_STYLE}
            onClick={() => setRating(n)}
          >
            {n}
          </button>
        ))}
      </div>
      <div className="mt-1 flex justify-between font-mono text-[11px] opacity-60">
        <span>{t("feedback.scale.low")}</span>
        <span>{t("feedback.scale.high")}</span>
      </div>
      <p className="mt-4 text-[13px] opacity-70">{t("feedback.tags.label")}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {FEEDBACK_TAGS.map((id) => (
          <button
            key={id}
            type="button"
            data-testid={`feedback-tag-${id}`}
            aria-pressed={tags.includes(id)}
            className="rounded-full border px-3 py-1 text-[13px]"
            style={tags.includes(id) ? { ...PRIMARY_STYLE, borderColor: "transparent" } : GHOST_STYLE}
            onClick={() => toggleTag(id)}
          >
            {t(`feedback.tag.${id}`)}
          </button>
        ))}
      </div>
      <textarea
        data-testid="feedback-comment"
        value={comment}
        maxLength={FEEDBACK_MAX_COMMENT}
        rows={3}
        placeholder={t("feedback.comment.placeholder")}
        aria-label={t("feedback.comment.placeholder")}
        onChange={(e) => setComment(e.target.value)}
        className="mt-4 w-full rounded-xl border bg-transparent px-4 py-3 text-[15px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ember)]"
        style={{ borderColor: GHOST_STYLE.borderColor }}
      />
      <span data-testid="feedback-counter" className="font-mono text-[11px] opacity-60">
        {comment.length}/{FEEDBACK_MAX_COMMENT}
      </span>
      {error && (
        <p role="alert" data-testid="feedback-error" className="mt-2 text-[14px]">
          {t("feedback.error")}
        </p>
      )}
      <div className="mt-4 flex gap-3">
        <button
          type="button"
          data-testid="feedback-submit"
          disabled={busy || rating === null}
          className={BTN_PRIMARY}
          style={PRIMARY_STYLE}
          onClick={() => void submit()}
        >
          {saved ? t("feedback.update") : t("feedback.submit")}
        </button>
        <button
          type="button"
          data-testid="feedback-dismiss"
          className={BTN_GHOST}
          style={GHOST_STYLE}
          onClick={onDismiss}
        >
          {t("feedback.dismiss")}
        </button>
      </div>
    </div>
  );
}
