import type { Logger } from "../../core/ports";
import type { AuthUser } from "../../core/ports/auth";
import type { UserRecord } from "../../core/ports/users";

export type AppEnv = { Variables: { user?: UserRecord; authUser?: AuthUser; requestId: string; log: Logger } };

export const FAKE_AUTH_FORMAT = "Authorization: Bearer fake:<userId>[:admin]  |  Cookie: __session=fake:<userId>";
export const FAKE_AUTH_PREFIX = "fake:";
export const FAKE_AUTH_ADMIN_SUFFIX = ":admin";
export const SESSION_COOKIE = "__session";
