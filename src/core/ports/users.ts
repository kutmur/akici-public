import type { AuditEntryInput } from "./audit";
import type { AuthUser } from "./auth";

export type UserRole = "user" | "admin";

export type UserRecord = {
  id: string;
  email: string | null;
  role: UserRole;

  bannedAt: string | null;
  acceptedTermsVersion: string | null;
  acceptedTermsAt: string | null;
  createdAt: string;
  emailVerified?: boolean | null;
};

export interface UserStore {
  upsertFromAuth(u: AuthUser): Promise<UserRecord>;
  get(id: string): Promise<UserRecord | null>;
  acceptTerms(userId: string, version: string): Promise<void>;
  setBanned(userId: string, banned: boolean): Promise<void>;
  setRole(userId: string, role: UserRole): Promise<void>;
  setBannedAudited(userId: string, banned: boolean, entry: AuditEntryInput): Promise<void>;
}
