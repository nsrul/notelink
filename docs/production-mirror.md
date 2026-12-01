# The production mirror

`npm run start:prod-local` builds the project and then serves it the way Vercel
does: the generated `api/**/*.js` bundles behind the rewrites in `vercel.json`,
with `dist/` for everything else. A Jazz core starts beside them and the
bundles reach it over HTTP, so each bundle keeps its own backend exactly as a
deployed function does.

It exists to catch the things that only break once a request leaves the Vite
dev server: rewrite paths, the `__path` restoration in `server/vercel/`, the
esbuild bundles' imports, and the `VERCEL` branch of the auth options.

```sh
npm run start:prod-local                  # dev-shaped, http://127.0.0.1:8870
MIRROR_ENV=production npm run start:prod-local
```

The core is in memory: a restart starts with an empty account list.

## What it reproduces

| Production | Mirror |
| --- | --- |
| `vercel.json` rewrites, `__path` and all | yes — `server/mirror-routes.ts`, checked against `vercel.json` by a test |
| The generated `api/**/*.js` bundles | yes — loaded from disk, not the `server/` sources |
| Separate functions with their own `notesBackend` | yes — one bundle per function, one core between them |
| `VERCEL=1` auth options: host allowlist, https, proxy headers, secure cookies | yes in `MIRROR_ENV=production` |
| The `prod` flag from `/api/jazz-config` | yes in `MIRROR_ENV=production` |
| A core reached over HTTP | yes — `remote()` to a local core |
| Sign-up, sign-out, Jazz admission | yes — drive them with `npm run test:mirror` |

## What it does not reproduce

| Production | Mirror | Consequence |
| --- | --- | --- |
| Vercel Sandbox and its Drive (10 GiB production, 1 GiB preview) | in-memory core | Size limits, durability, and wake-up cost are untested |
| Serverless lifecycle: cold start, 30 s `maxDuration`, one process per request burst | long-lived process | Nothing here proves a function is under its time budget |
| Vercel's WebSocket handling | HTTP only | Browser clients fall back to the streaming transport, as they do when a socket is refused |
| TLS and the custom domain | plain http | Production cookies are `Secure`; sign in with `curl`-style requests, or put https in front |
| The 4.5 MB request body cap | no cap | Large attachment and DOCX uploads are not covered |

Anything in the second table is a known gap, not an implied guarantee.

## How the pieces fit

```
browser ──▶ mirror (:8870)
              ├── /api/jazz-config ──▶ api/jazz-config.js
              ├── /api/auth/*       ──▶ api/auth/[...all].js   ──┐
              ├── /jazz/*           ──▶ api/jazz/[...all].js   ──┤ remote() over http
              └── everything else   ──▶ dist/                    │
                                                                 ▼
                                                    startLocalJazzServer (:random, memory)
```

`server/auth.ts` uses `JAZZ_CORE_URL`, `JAZZ_CORE_APP_ID`, and
`JAZZ_CORE_SECRET` when they are set, and its own `vercel()` store otherwise.
Nothing in a deployment sets them.

## The test suites

| Suite | Starts | Reaches | Runs |
| --- | --- | --- | --- |
| `npm test` | nothing | pure functions and fakes | every push |
| `npm run test:integration` | a real host, a real core, in one process | `server/routes.ts` and the handlers it mounts | every push |
| `npm run test:mirror` | the built bundles and a real core, in a child process | the rewrite path a browser takes | every push, after a build |

The integration suite is the faster one: it proves the routes reach the
handlers. The mirror test is the honest one: it proves a deployed request
would too.
