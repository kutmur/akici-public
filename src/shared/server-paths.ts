export const DEV_API_PORT = 8787;

export const SERVER_PATH_PREFIXES = [
  "/api",
  "/files",
  "/voice",
  "/healthz",
  "/scene-frame",
  "/robots.txt",
  "/sitemap.xml",
] as const;

export function isServerPath(pathname: string): boolean {
  return SERVER_PATH_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
