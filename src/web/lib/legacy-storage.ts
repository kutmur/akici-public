export const LEGACY_BYOK_KEY = "akici.byok";

interface Removable {
  removeItem(key: string): void;
}

function pick(read: () => Removable | undefined): Removable | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

export function clearLegacyByok(
  local: Removable | undefined = pick(() => globalThis.localStorage),
  session: Removable | undefined = pick(() => globalThis.sessionStorage),
): void {
  for (const store of [local, session]) {
    try {
      store?.removeItem(LEGACY_BYOK_KEY);
    } catch {
      continue;
    }
  }
}
