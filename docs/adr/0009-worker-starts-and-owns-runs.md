# ADR-0009 — The worker starts and owns Claude Code runs

- **Status:** accepted (2026-12-22): built in Feature 6j2VQQh68qrqGjfR
- **Date:** 2026-12-22
- **Decided by:** Anudeep Sharma (Feature 6j2VQQh68qrqGjfR plan gate)
- **Modules:** worker, implement, desktop
- **Refines:** [ADR-0007](0007-local-worker-first-typescript-module.md) (the worker) and [ADR-0006](0006-one-session-per-feature.md) (one session per Feature)

## Context

ADR-0007 made a worker that only reads: it makes no outbound call, edits no project file but a plan copy, and its
API has no token. Starting builds from the app means the worker starts programs that do edit files and use the
network. Those promises have to be restated.

## Decision

The worker starts and owns each Claude Code run.

- **A token on every route but `/api/health`:** 32 random bytes in `<home>/token`, mode 0600, created once.
  The token guards against other users of the machine and against web pages. It does not guard against programs the
  person runs as themselves, a run included: such a program can read the file, or approve a plan with the project's own scripts.
- **The person's own `claude`, unmodified,** through one adapter per tool (`lib/agents/`), which alone knows that
  tool's format. Never `--bare`, never with permissions bypassed: `--permission-mode auto --permission-prompts none`.
- **The network and the files.** The worker opens no outbound connection and its own code still writes only
  `plan.v<n>.md` in a project. The programs it starts reach the network with the person's logins and write what
  `/implement` writes.
- **Logins and keys.** It never reads, stores, logs or sends the Claude login. An API key is used only when the
  person chooses `"auth": "apiKeyEnv"`, and settings hold the variable's name, never the key.
- **Consent.** Runs start only in registered projects and for an approved plan. Adding a project answers with a
  note that its hooks and MCP servers run without Claude Code's trust question. `allowCommitPush` (on) and
  `acceptUnlistedCommands` (on) cover every project; turning the first off refuses a start, the second makes
  `/implement` stop at commands no allow rule covers.
- **One owner per run (ADR-0006).** A start is refused while the worker runs the Feature or a live terminal session
  holds its claim. When the live claim is the worker's own earlier session, that session is resumed.
- **No run without an owner.** A normal stop ends the runs. After a crash the next start ends only a leftover
  process whose command line carries a saved session id, and does not carry the interrupted run on; what waits in
  Up next starts as usual.
- **One more file may start programs:** `lib/spawn.ts` (`spawn` only, argument arrays), beside `lib/git.ts`.

**Amendment (2026-12-23, story 6j2VRfxPc5RRR6W2):** the worker's own code also appends
`tasks/features/<fid>/steps.jsonl`, and deletes step, proof and side-chat files past `historyDays`.

**Amendment (2026-12-23, story 6j2Vj97wM9MgP5PR):** on Resume the worker takes over a Feature's claim
(`feature-state.js claim --take-over`), only from a run it started itself and saw end, never from another session.
For a build that is paused, parked or stopped, this replaces "that session is resumed" under **One owner per run**:
Resume starts a new session with `/implement --resume <fid>`.

**Amendment (2026-12-23, story 6j2VjG4g28qV4rH2):** the worker also starts planning runs, before a Feature has an
approval, on the person's click. A planning run approves nothing: only the person's approval does, and the worker
gets no consent to commit or push for such a run. A run that follows a planning run the worker started and saw end
takes over its claim, as under the amendment above.

**Amendment (2026-12-25, story 6jG87R44CgwPcjR2):** the worker proves itself, and a client need not send the token.
`GET /api/health?challenge=<64 hex>` answers with the run's `session` and an HMAC-SHA256, keyed with the token,
over a label, the port the worker listens on, `session` and the challenge. Every other route takes the token or a
pass, an HMAC with a label of its own over the port and `session`, which ends with that run of the worker. The
desktop app sends only the pass, so a program of another account that sits on the port never gets the token. This
does not guard against programs the person runs as themselves, an administrator, a worker home that other accounts
can read, or made-up answers in the seconds before the app notices that its worker has ended.

## Consequences

- A client of the API must send the token, or a pass made from it (amendment of story 6jG87R44CgwPcjR2).
- A restart of the worker interrupts builds; the person resumes them.
- On Windows, reading a leftover's command line uses PowerShell and ending a tree uses `taskkill`.

## Trade-offs considered

| Alternative | Why rejected |
|---|---|
| Amend ADR-0007 in place | its 2026-12-15 limits would read as if they always allowed this |
| `bypassPermissions` | one bad command would run with no check but the hooks |
| Leave runs going without the worker | nobody could watch or end them, and a second one could start |
| The API key in `settings.json` | secrets live only in environment variables or the OS store |
