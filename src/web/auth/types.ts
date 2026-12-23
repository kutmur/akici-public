export interface AuthApi {
  isLoaded: boolean;
  isSignedIn: boolean;
  userId: string | null;
  getToken(): Promise<string | null>;
  signIn(): void;
  signOut(): void | Promise<void>;
}
