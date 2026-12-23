# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub security advisories: open the repository's **Security** tab and
choose **Report a vulnerability**. Do not open a public issue or pull request for a security problem.

Include what you found, how to reproduce it, the affected version or commit, and the impact you expect. Never include
real user data or credentials in a report.

You can expect an acknowledgement, a fix or mitigation plan, and credit in the advisory if you want it. We ask for
reasonable time to fix a problem before it is disclosed.

## Supported versions

Only the latest commit on `main` is supported.

## Scope

In scope: the Hono server, the web app, the player, the scene sandbox (`sandbox="allow-scripts"` iframe and the
`/scene-frame` content security policy), authentication and access control, moderation and visibility of generated
artifacts, and the deployment scripts.

Out of scope: vulnerabilities in third-party services (Clerk, Cloudflare, Heroku, EVREN, Google), findings that need a
compromised administrator account or a modified server, volumetric denial of service, and automated scanner output
without a demonstrated impact.

## Handling secrets

Secrets live only in environment variables (see [docs/CONFIGURATION.md](docs/CONFIGURATION.md)); `.env` files are
git-ignored. If you find a committed secret, report it privately as above so it can be rotated.
