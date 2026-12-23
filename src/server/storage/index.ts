import type { StoragePort } from "../../core/ports/storage";
import type { Logger } from "../../core/ports";
import type { StorageConfig } from "../config";
import { LocalStorage } from "./local";
import { R2Storage } from "./r2";

export { LocalStorage, verifySignedPath, PRIVATE_URL_PREFIX } from "./local";
export { R2Storage } from "./r2";
export { StorageError, InvalidKeyError } from "./errors";

export interface CreateStorageOptions {
  signingSecret?: string;
  logger?: Logger;
}

export function createStorage(cfg: StorageConfig, opts: CreateStorageOptions = {}): StoragePort {
  if (cfg.driver === "local") {
    const secret = opts.signingSecret ?? (process.env.STORAGE_SIGNING_SECRET || undefined);
    return new LocalStorage({
      dir: cfg.dir,
      publicPrefix: cfg.publicPrefix,
      signingSecret: secret,
      logger: opts.logger,
    });
  }
  return new R2Storage(cfg);
}
