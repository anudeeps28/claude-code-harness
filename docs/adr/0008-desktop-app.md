# ADR-0008 — The desktop app: an Electron module with no logic of its own

- **Status:** accepted (2026-12-22): built story by story in Feature 6j2VQPRQQ8Xff9r2
- **Date:** 2026-12-22
- **Decided by:** Anudeep Sharma (Feature 6j2VQPRQQ8Xff9r2 plan gate)
- **Modules:** desktop, worker, scripts
- **Amends:** ADR-0007's "sends no CORS header"
- **Amended 2026-12-28 (Feature #6j2VQPRQQ8Xff9r2):** the app is no longer only a window to look through. It sends five kinds of request that change something (`POST .../finished`, `.../more`, `.../pause`, `.../park` and `.../resume`), one for each press of a button, and a Yes can start the next build. Why: the owner's decisions 9, 14 and 26 in `docs/ui-design/DECISIONS.md` (a Feature that another waits for is finished only on the person's Yes, given with a button; Pause, Park and Resume are the person's). What stays: the app never edits a project's files itself.

## Context

The worker ([ADR-0007](0007-local-worker-first-typescript-module.md)) already reads every registered project's
`tasks/` and serves the board, live updates and Feature detail on 127.0.0.1. A person needs a window on it, on
Mac and Windows, that can be left open and can tell them when a Feature needs them. A mobile app comes later, so
whatever talks to the worker should not be tied to the desktop shell.

## Decision

We will add `desktop/`, an Electron app (TypeScript, React, Vite, plain CSS from `tokens.css`), with these limits.
The Feature's later stories build the parts about the worker and notifications.

- **It holds no logic.** Everything it shows comes over HTTP from the worker's localhost API.
- **No preload script and no message channel** between the window and Electron. The window is sandboxed, is
  served from its own address `app://harness/`, and refuses new windows, navigation elsewhere and every
  permission.
- **The worker allows one origin, `app://harness`**, so the page can call it. Every other origin is still refused.
- **The app starts the worker when none answers, and stops only that one**, through its standard input, so a
  worker a person started is left alone and the app's own worker ends even when the app is ended by force. The
  packaged app carries the built worker and runs it with its own program as plain Node.
- **A port held by another program is left alone**: the app's worker takes a free one.
- **The app brings its worker back without end.** One that stops or stops answering is started again after 1, 5,
  15 and 30 s, then every 60 s; the count starts again after a minute of answers. A new one is started only after
  the old one has ended.
- **No second worker beside a known one.** While a worker the app did not start is too old or no longer answers,
  the app starts none and asks the person to stop it.
- **The worker proves itself first** (2026-12-25, story 6jG87R44CgwPcjR2). The app uses a worker only once it has
  proven that it holds the key in `<HARNESS_HOME>/token` ([ADR-0009](0009-worker-starts-and-owns-runs.md)), and never
  sends that key. While a program answers like the worker and cannot prove it, the app starts no worker beside it,
  says so, and asks the person to stop it or to choose another port.
- **The page is told why the worker is down.** Besides the worker's address and whether it is up, Electron puts a
  reason and the worker's last error line after the `#` of the page's address. Still no channel: the page only
  reads it, and shows it as text.
- **Only one app runs at a time**, and Electron refuses every request of the page that is not for the app itself
  or the worker's current address.
- **The app and the worker each keep a log** in `<HARNESS_HOME>/logs/`: `app.log` and `worker.log`, one writer
  per file, in the same line form so they can be read side by side, four files of 1 MB at most for each. It holds
  starts, stops, crashes, freezes, restarts and errors, never a reply of the worker, a file or the environment.
  Every text goes through a filter that leaves out keys, passwords, tokens, patches and the file text a JSON error
  quotes; nothing is sent anywhere, and a log that cannot be written stops neither program. Each module has its own
  copy of the filter and the writer, because neither may import the other.
- **The page's errors reach the log without a channel.** The page prints an error nobody caught to its own
  console with its own mark; Electron reads that console and keeps a marked line whole, and of any other console
  error only the file and line, because its text could quote a title or a plan. Electron also puts the log's place
  after the `#`, so the screen can name it.
- **Electron shows the notifications the worker announces.** A click tells the page only which card to show.
- **The worker client sits in a folder of its own** (`lib/worker-client/`) that uses nothing else of the module,
  so a later `mobile/` can take it.
- **The installer never copies it.**

## Consequences

- A person runs `npm --prefix desktop install` once before `npm test`, which now runs the desktop tests too.
- CI builds, packages and opens the app on macOS and Windows. The packaged app is not signed with a certificate
  (the Mac package is signed ad hoc).
- Two workers can still run at once in two rare cases: the app's worker sits on a free port because another
  program held the configured one, that program ends and a person then starts a worker there; or a worker that was
  already frozen holds the port when the app opens, and cannot be told from another program. Workers now
  start builds too ([ADR-0009](0009-worker-starts-and-owns-runs.md)): two on one home save their runs and the queue
  under a lock and leave each other's live runs alone. What is left of this is tracked in #6jFR2939GVWGq4M2.
- The TypeScript is not read by boundary checks 1, 5 and 6, so the map's **Depends on** column does not show that
  `desktop` depends on `worker`; the Interface and the map row say it.

## Trade-offs considered

| Alternative | Why rejected |
|---|---|
| Serve the screens from the worker and use a browser | no notifications with the page closed to a tab, and nothing starts or stops the worker for the person |
| A preload script with a message channel to Electron | a second way for data to reach the page, and more to lock down; the worker's API already carries everything |
| Load the page from `file://` | no origin of its own to allow, and file access would come with it |
| A component library | the design is its own, in `tokens.css` |
