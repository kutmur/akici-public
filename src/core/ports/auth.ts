export type AuthUser = { id: string; email: string | null; emailVerified?: boolean | null };

export interface Authenticator {
  verify(req: { authorization?: string; cookie?: string; method?: string }): Promise<AuthUser | null>;
}
