# ADR-0007 — The worker: the first TypeScript module and the first component that listens on a port

- **Status:** accepted (2026-12-15): built in Feature 6j2VQM8pQJWxJ7x2
- **Date:** 2026-12-15
- **Decided by:** Anudeep Sharma (Feature 6j2VQM8pQJWxJ7x2 plan gate)
- **Modules:** worker, scripts
- **Refined by:** [ADR-0009](0009-worker-starts-and-owns-runs.md): the worker now starts programs, its API needs a token, it appends step files and deletes old history, and it keeps `runs.json`, `queue.json` and a token in its home; since Feature #6j2VQPRQQ8Xff9r2 it also keeps `pull-requests.json` and `finished.json` there

## Context

Until now every module of the harness was Markdown or dependency-free Node.js run once and then gone: skills,
agents, hooks, the installer, the tracker scripts. A board of every project's Features, live updates and a
Feature detail view need a process that stays up, answers HTTP and watches `tasks/`. That is a different kind
of component: it holds a port open, and it is written in TypeScript so its request and file shapes are checked.

## Decision

We will add `worker/`, a local background worker, with these limits:

- **Its own toolchain.** `worker/` has its own `package.json`, `tsconfig.json` and a gitignored `dist/`. It is
  the first TypeScript module. Its only dependencies are dev-only (`typescript`, `@types/node`).
- **No runtime dependencies.** `node:` built-ins only.
- **It listens on 127.0.0.1 only**, guards every request's Host and Origin header (a foreign one is refused with
  `403`), sends no CORS header and makes no outbound network call.
  Amended by [ADR-0008](0008-desktop-app.md): the one origin `app://harness`, the desktop app's, is allowed and
  answered with a CORS header. The desktop app also starts the worker and stops it through its standard input
  (ADR-0008).
- **It writes almost nothing.** In a project it writes only a new `tasks/features/<fid>/plan.v<n>.md`, only after
  the plan gate was shown, only where git ignores the path, and never edits or deletes one afterwards. Its own
  state is `<home>/settings.json`, `<home>/projects.json` and its log under `<home>/logs/`. One writer per file still holds
  (ARCHITECTURE.md section 4).
- **It does not follow a symbolic link under a project's `tasks/`** when the link is `tasks/`, `tasks/features/`,
  `tasks/issues/`, a Feature or story folder, or a file it reads in one (including issue files): it is treated as
  missing, with a warning on the board, and a refused Feature folder is a 404 on the detail. Files are opened with
  `O_NOFOLLOW` where the platform has it; on Windows it is lstat then read. The folder is re-checked just before a plan
  copy is written, which narrows the window but does not close it. It runs git with argument arrays, with no shell
  and no textconv or fsmonitor command from the project's config.
- **The installer never copies it.**

## Consequences

- CI runs the worker's tests on Windows as well as Linux, so the code stays portable.
- A person runs `npm --prefix worker install` once before `npm test`, because the root `npm test` now also builds
  and runs the worker's tests.
- The TypeScript is not yet read by the boundary checks (checks 1, 5 and 6 read only `.js` files); tracker
  6j9XXQw4G64WWjgR registers that work.
- The API has no token: any process on the machine can call it. Tracker 6j9XjrmcqHw89v4R registers adding one.
- A client of the API must escape the raw plan text, patch, commit subjects and titles before showing them.

## Trade-offs considered

| Alternative | Why rejected |
|---|---|
| Keep the board in the terminal only (progress lines and `todo.md`) | no live view across projects, and nothing a person can leave open while Features run |
| Write the worker in dependency-free JavaScript like the other code modules | the request and file shapes are the point of the worker, and a type check catches their drift |
| Bind to every network address behind a token | the worker serves repo contents; loopback only is the smaller surface, and nothing needs a remote client |
