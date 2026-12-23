# ADR-0008 — The desktop app: an Electron module with no logic of its own

- **Status:** accepted (2026-12-22): built story by story in Feature 6j2VQPRQQ8Xff9r2
- **Date:** 2026-12-22
- **Decided by:** Anudeep Sharma (Feature 6j2VQPRQQ8Xff9r2 plan gate)
- **Modules:** desktop, worker, scripts
- **Amends:** ADR-0007's "sends no CORS header"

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
  worker a person started is left alone and the app's own worker ends even when the app is ended by force.
- **Electron shows the notifications the worker announces.** A click tells the page only which card to show.
- **The worker client sits in a folder of its own** (`lib/worker-client/`) that uses nothing else of the module,
  so a later `mobile/` can take it.
- **The installer never copies it.**

## Consequences

- A person runs `npm --prefix desktop install` once before `npm test`, which now runs the desktop tests too.
- CI builds, packages and opens the app on macOS and Windows. The packaged app is unsigned.
- The TypeScript is not read by boundary checks 1, 5 and 6, so the map's **Depends on** column does not show that
  `desktop` depends on `worker`; the Interface and the map row say it.

## Trade-offs considered

| Alternative | Why rejected |
|---|---|
| Serve the screens from the worker and use a browser | no notifications with the page closed to a tab, and nothing starts or stops the worker for the person |
| A preload script with a message channel to Electron | a second way for data to reach the page, and more to lock down; the worker's API already carries everything |
| Load the page from `file://` | no origin of its own to allow, and file access would come with it |
| A component library | the design is its own, in `tokens.css` |
