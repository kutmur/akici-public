# Contributing to akıcı

Thanks for helping. This page covers setup, the quality gate, the repo rules and the pull request flow. For how the
system fits together read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Setup

Requirements: Node.js 22 (`.nvmrc`), npm, and an installed Google Chrome for the Playwright e2e tests and the scene
check (the config uses `channel: "chrome"`). ffmpeg is bundled through `ffmpeg-static`.

```bash
git clone <repository-url>
cd akici
npm install
FAKE_VENDORS=1 npm run dev   # no keys needed: fake LLM, TTS, moderation and auth
```

Open http://localhost:5173/. With real keys copy `.env.example` to `.env` (git-ignored, never commit it) and see
[docs/CONFIGURATION.md](docs/CONFIGURATION.md). `npm run doctor` checks your environment read-only.

## The gate

Run these before opening a pull request. CI runs the same checks and also fails on skipped tests.

```bash
npm run typecheck
npm run lint
npm run format:check      # npm run format fixes formatting
npm run check:ascii       # non-ASCII is only allowed in the allowlisted files in scripts/check-ascii.ts
npm test                  # vitest, offline
npm run build             # typecheck, client build, server bundle
npm run test:e2e          # builds, then Playwright with FAKE_VENDORS=1
```

### Postgres-gated tests

Tests that need a real PostgreSQL run only when `TEST_DATABASE_URL` is set; otherwise only the PGlite variants run.
CI sets it against a Postgres 16 service. Locally:

```bash
docker run --rm -d -p 55432:5432 -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test -e POSTGRES_DB=akici_test postgres:16
npm run test:pg    # defaults TEST_DATABASE_URL to postgres://test:test@localhost:55432/akici_test
```

### End-to-end tests

`npm run test:e2e` builds the app and starts several fake-vendor servers (ports from `E2E_PORT_BASE`, default 5178). The
Playwright projects are `main`, `gallery`, `capped`, `dev`, and the mobile projects `mobile-iphone`, `mobile-pixel`,
`mobile-iphone-capped` and `mobile-pixel-capped` (iPhone 13 and Pixel 7 emulation). Run a subset with
`npx playwright test --project=mobile-iphone`. Set `E2E_DATABASE_URL` to run the main server on Postgres.
`npm run test:e2e:clerk` and `npm run test:live` are opt-in and need real keys.

## Repo rules

- No code comments anywhere. Tool directives such as `eslint-disable` are fine. Remove comments you find.
- No skipped tests: `.skip`, `.todo`, conditional skips and `test.fixme` count as failures. Fix or delete the test.
- Never weaken a test or a security gate to make a change pass.
- English for code, identifiers, log messages and docs.
- UI strings go through the dictionaries in `src/web/i18n` (`tr.ts` and `en.ts`; add every key to both). Do not hard-code
  user-facing text in components.
- Scenes never use literal colours: only `var(--token)` theme tokens (see [docs/SCENES.md](docs/SCENES.md)).
- `src/server` is Node-only and must not be imported by browser code; `src/core`, `src/markup` and `src/timeline`
  stay pure.
- Never commit secrets, `.env` files or personal data. Do not paste keys into issues or logs.
- Do not edit `LICENSE` or the legal texts in `src/web/legal` as part of unrelated work.

## Pull request flow

1. Branch from `main` (`feat/...`, `fix/...`, `docs/...`).
2. Keep the change focused; add or update tests next to it (`tests/` mirrors `src/`).
3. Use short imperative commit messages with a prefix such as `feat:`, `fix:`, `refactor:`, `docs:` or `test:`.
4. Run the gate locally, then open a pull request against `main` and fill in the template.
5. CI must be green. Address review comments with follow-up commits; maintainers merge.

## Reporting problems

Use the issue templates for bugs and feature requests. For vulnerabilities follow [SECURITY.md](SECURITY.md); do not open a
public issue. Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
