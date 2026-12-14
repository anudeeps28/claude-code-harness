# App Modules — Harness Rule

This file is the **single source of truth** for how an app the harness builds is split into modules:
what one module is, where the list of modules is written, and the check that keeps them apart.
`rules/modules.md` is the same idea for the harness's own code; this file is for the apps it builds.

**Location:** `rules/app-modules.md` (installed alongside `.claude/skills/`; the `.claude/` copy is a
symlink to this file).
**Referenced by:** `skills/architect/SKILL.md`, `skills/implement/SKILL.md`,
`agents/implement-planner-agent.md`.

---

## Why

An AI agent gets a change right far more often when the change stays in one place: success falls
from about half on a small one-file fix to under one in ten once a change spreads over three or more
files. And an agent skips a rule written in a doc, but it cannot skip a check that fails the build.
So an app is split into a few modules, and a check in its tests keeps them apart.

---

## What one module is

- **One module is one business area**: billing, orders, search. It is a top-level folder, for example
  `src/billing/`.
- **An app has a handful of modules**, not dozens. When in doubt, fewer and bigger.
- **Layers are not modules.** The screens, the logic and the data code of billing all live inside
  `src/billing/`. A `controllers/` folder or a `services/` folder that spans the whole app is not a
  module.
- **One `shared` module sits at the bottom** for code every module needs: logging, date helpers,
  shared UI pieces. Any module may use it. It never uses a business module and holds no business
  logic.
- **The app's entry file** (the one that starts it, such as `src/main.ts` or `src/cli.ts`) sits outside
  every module and only wires modules together through each one's way in. It holds no business logic.
- **Only the module that owns some data reads or writes it**: its tables, its files. Every other
  module asks through that module's way in. No two modules share a table.

## One way in

Each module has one way in, and the rest of the app uses nothing else. It is whatever the app's
language already treats as a module's front door:

| Language | The way in |
|---|---|
| JavaScript / TypeScript | the module folder's `index.ts` (or `index.js`) |
| Python | the package's `__init__.py` |
| Go | the package's exported names, with private code under `internal/` |
| .NET (C#) | the `public` types of the module's project; everything else is `internal` |
| Java | the module's top-level package; private code in sub-packages |
| Rust | the crate's `pub` items; private code is `pub(crate)` |

Tests follow the same rule: a module's tests may use other modules only through their way in.

---

## Where the list of modules is written

**The map** — the `## Architecture map` table at the top of the app's `CONTEXT.md`. One row per
module:

| Module | Owns | May depend on | Way in |
|---|---|---|---|
| billing | invoices, payments | orders, shared | `src/billing/index.ts` |
| orders | orders, carts | shared | `src/orders/index.ts` |
| shared | logging, date helpers, UI pieces | — | `src/shared/index.ts` |

**May depend on** is the list of modules this one is allowed to use. It is the map, and it is also the
rule the check enforces: billing using search, above, fails.

**Each module folder has a short `README.md`** with an `## Interface` block in four parts — what it
takes in, what it gives back, what others may call (its way in), and what it never breaks — the same
four parts as `rules/modules.md`. The map gives one line per module; the README gives the detail.
Nothing is written in both.

```markdown
# billing

Invoices and payments.

## Interface

**Inputs:** <the calls, events or requests it accepts, and the data it reads>
**Outputs:** <what it gives back, the events it raises, the data it writes>
**Callable parts:** <its way in, e.g. `src/billing/index.ts`, and what that file exports>
**Never breaks:** <promises it always keeps, e.g. "only billing writes the invoices table"; cite the ADR when one decided it>
```

Everything in the folder other than its way in is private.

**Who decides the list.** The harness proposes it, and a person approves it once, before anything is
built: `/architect` for a new app, or by reading the code of an existing one. It is never changed
without the same approval: adding, removing or merging a module, or adding a **May depend on** entry,
is an interface change (`rules/modules.md`, "Interface first").

---

## The check

A check in the app's tests reads which file imports which and fails when:

- a module uses a module not in its **May depend on** cell (`shared` is always allowed);
- a module reaches past another module's way in, into its insides;
- `shared` uses a business module.

**It is an allow-list built from the map, never a list of forbidden modules.** Each module may import
its own files, the way in of each module in its **May depend on** cell, and `shared`'s way in; every
other import fails. Code in a folder of a module the map does not list fails too. A forbid-list only
names the modules that exist today, so a module added later would be unprotected until someone
remembered to add it (a live run built exactly that).

**It runs inside the app's normal test command**, so it runs on the developer's machine, in every
`/implement` story and in CI before a PR can merge. It is never a separate command someone has to
remember.

**Every failure says how to fix it**: the file, the rule it broke and the fix. For example:
`src/billing/pay.ts imports src/orders/db.ts: use src/orders/index.ts instead`. An agent fixes that at
once; a bare "rule violated" makes it guess.

**The tool is chosen by the app's language.** Use the existing tool; never write a checker by hand
when one is listed:

| Language | Tool |
|---|---|
| JavaScript / TypeScript | dependency-cruiser |
| Python | import-linter |
| .NET (C#) | ArchUnitNET |
| Java | ArchUnit |
| Go | the language itself (`internal/` folders), plus a test for **May depend on** |
| Rust | the language itself (`pub(crate)`, one crate per module), plus a test for **May depend on** |

For a language not in the table, the plan names the tool it will use, and the person approves it at
the plan gate.

---

## An app that already breaks the rules

**The starting list.** When the check is added to an existing app, the breaks it finds on that day
are written down as a starting list, using the tool's own baseline file where it has one. Those pass;
any new break fails. The list may only get shorter.

**One master task.** The run creates one tracker item, "Clear the module check's starting list", with
one sub-task per break, through the project's tracker adapter (`create-issue.sh`, then
`create-sub-issue.sh`, in any tracker mode, local markdown files included). People take them on later;
each fix removes its line from the starting list.

**An app split by layer.** When an existing app keeps one `controllers/` and one `services/` folder for
everything, the harness proposes the move, which files go to which business-area folder, as
ordinary stories the person approves. It never moves files on its own.

---

## A new app

**The first story of a new app sets up the shape**, before any feature is built:

1. the business-area folders from the approved map, each with its way in and its `README.md`;
2. the `shared` module;
3. the map in `CONTEXT.md`;
4. the check, wired into the test command, passing on the empty skeleton.

Every later story builds inside that shape.

---

## One-line pattern for skills

> In an app, one module is one business area with one way in; the map in `CONTEXT.md` lists each
> module and what it may depend on, and a check in the app's tests fails any break, with a message
> that says how to fix it (`rules/app-modules.md`).
