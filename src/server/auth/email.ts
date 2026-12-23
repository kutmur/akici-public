import { AuthUnavailableError, EmailDisposableError, EmailUnverifiedError } from "../../core/errors";
import type { UserRecord } from "../../core/ports/users";
import { isDisposableEmail } from "../abuse/disposable-domains";

export function assertEmailEligible(user: Pick<UserRecord, "email" | "emailVerified">): void {
  if (user.emailVerified === null) throw new AuthUnavailableError();
  if (user.emailVerified !== true) throw new EmailUnverifiedError();
  if (user.email === null) throw new EmailUnverifiedError();
  if (isDisposableEmail(user.email)) throw new EmailDisposableError();
}
