export function isAbortError(err: unknown): boolean {
  return typeof err === "object" && err !== null && "name" in err && (err as { name: unknown }).name === "AbortError";
}

export interface PreviewToken {
  current: number;
}

export function nextToken(token: PreviewToken): number {
  token.current += 1;
  return token.current;
}

export function runPreview(
  play: () => Promise<void>,
  token: PreviewToken,
  mine: number,
  onFail: () => void,
): Promise<void> {
  return play().catch((err: unknown) => {
    if (token.current !== mine || isAbortError(err)) return;
    onFail();
  });
}
