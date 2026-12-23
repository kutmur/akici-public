import { InvalidKeyError } from "./errors";

export const MAX_KEY_LENGTH = 512;

const SAFE_KEY = /^[A-Za-z0-9._~+=@,:-]+(?:\/[A-Za-z0-9._~+=@,:-]+)*$/;

export function assertValidKey(key: string): void {
  if (key.length === 0 || key.length > MAX_KEY_LENGTH) throw new InvalidKeyError("Storage key length is invalid.");
  if (key.startsWith("/")) throw new InvalidKeyError("Storage key must not start with a slash.");
  if (key.includes("\\")) throw new InvalidKeyError("Storage key must not contain a backslash.");
  if (!SAFE_KEY.test(key)) throw new InvalidKeyError("Storage key contains unsupported characters.");
  for (const seg of key.split("/")) {
    if (seg === "." || seg === "..") throw new InvalidKeyError("Storage key must not contain dot segments.");
  }
}

export function assertValidPrefix(prefix: string): void {
  assertValidKey(prefix.endsWith("/") ? prefix.slice(0, -1) : prefix);
}
