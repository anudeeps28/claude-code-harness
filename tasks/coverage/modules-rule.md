# Coverage — rules/modules.md
Source: rules/modules.md
Status: complete

Features: F1 #6j2mgjjmfhmrjh62 · F2 #6j2mgjrhw5VCqMMR · F3 #6j2mgjwMgrvf3fwR (Todoist, project claude-code-harness).
Also planned from `_local/module-principles-todo.md` (not rule lines): README rules table → F1 story 1; installer/updater path checks for renames → F2 story 4; walk.js leak → F1 story 6 + F2 story 1.

| Id | Requirement | Mapped to | Audit |
|---|---|---|---|
| L13 | A module does a lot of work behind a small surface. Code outside it uses only that surface and never | F1 story 2 (#6j2mgm8WpCqR6rgR) | Built |
| L14 | reaches inside. In this harness the modules are: | F1 story 2 (#6j2mgm8WpCqR6rgR) | Built |
| L18 | \| Code module \| `hooks`, `trackers`, `code-platform`, `install`, `scripts` \| What it exports, plus the arguments and output of each script that other modules call \| | F1 story 6 (#6j2mgmV6rw7fJp52) | Built |
| L19 | \| Skill \| each `skills/<name>/` \| Its frontmatter and usage line, plus the files it reads and writes under `tasks/` \| | F1 story 4 (#6j2mgmFRCfPR3H2R) | Built |
| L20 | \| Agent \| each `agents/<name>.md` \| Its frontmatter, what its brief must contain, and its report (the `STATUS:` line and what follows) \| | F1 story 2 (#6j2mgm8WpCqR6rgR) | Built |
| L22 | Two folders are not modules: | F2 story 2 (#6j2mgmqmpx9pJVq2) | Built |
| L24 | - **`rules/`** holds the contracts *between* modules (for example `rules/phase-markers.md`, | F2 story 2 (#6j2mgmqmpx9pJVq2) | Built |
| L25 | `rules/agent-handoff.md`). A module may depend on any rule. | F2 story 2 (#6j2mgmqmpx9pJVq2) | Built |
| L26 | - **`templates/`** is data that the installer ships. | F2 story 4 (#6j2mgp3qGcrM58q2) | Built |
| L28 | Anything in a module that its interface does not name is private: other modules must not call it, | F2 story 2 (#6j2mgmqmpx9pJVq2) | Built |
| L29 | import it, or point at it. That includes a skill's `bin/` scripts and the section headings inside a | F2 story 2 (#6j2mgmqmpx9pJVq2) | Built |
| L30 | `SKILL.md`, unless the module lists them as part of its interface. | F2 story 2 (#6j2mgmqmpx9pJVq2) | Built |
| L37 | skills/<name>/ | F2 story 4 (#6j2mgp3qGcrM58q2) | Built |
| L38 | SKILL.md        frontmatter, then ## Interface, then the body | F2 story 4 (#6j2mgp3qGcrM58q2) | Built |
| L39 | bin/            scripts (optional) | F2 story 4 (#6j2mgp3qGcrM58q2) | Built |
| L40 | reference/      extra docs the skill loads (optional) | F2 story 4 (#6j2mgp3qGcrM58q2) | Built |
| L41 | templates/      files the skill copies or fills in (optional) | F2 story 4 (#6j2mgp3qGcrM58q2) | Built |
| L42 | __tests__/      (optional) | F2 story 4 (#6j2mgp3qGcrM58q2) | Built |
| L44 | agents/<name>.md  frontmatter (with owner:), then ## Interface, then the body | F2 story 4 (#6j2mgp3qGcrM58q2) | Built |
| L46 | <code module>/ | F2 story 4 (#6j2mgp3qGcrM58q2) | Built |
| L47 | README.md       the interface | F2 story 4 (#6j2mgp3qGcrM58q2) | Built |
| L48 | lib/            private | F2 story 4 (#6j2mgp3qGcrM58q2) | Built |
| L49 | __tests__/ | F2 story 4 (#6j2mgp3qGcrM58q2) | Built |
| L52 | Nothing else sits at the top of a module's folder. The boundary check enforces this shape. | F2 story 4 (#6j2mgp3qGcrM58q2) | Built |
| L53 | **Known exception:** `skills/frontend-design/` is a bundle of sub-skills, not one skill, and is | F2 story 4 (#6j2mgp3qGcrM58q2) | Built |
| L54 | exempt until it is reshaped. | F2 story 4 (#6j2mgp3qGcrM58q2) | Built |
| L60 | Each module's interface is written in **one** place, and other modules read that instead of the | F1 story 2 (#6j2mgm8WpCqR6rgR) | Built |
| L61 | module's insides: | F1 story 2 (#6j2mgm8WpCqR6rgR) | Built |
| L63 | - **Skills and agents** — an `## Interface` block at the top of the module's own file (`SKILL.md`, or | F1 story 2 (#6j2mgm8WpCqR6rgR) | Built |
| L64 | the agent's `.md`), right after the frontmatter. It lists: | F1 story 2 (#6j2mgm8WpCqR6rgR) | Built |
| L65 | - **Inputs** — arguments, and the files it reads; | F1 story 2 (#6j2mgm8WpCqR6rgR) | Built |
| L66 | - **Outputs** — the files it writes, and its report format; | F1 story 2 (#6j2mgm8WpCqR6rgR) | Built |
| L67 | - **Callable parts** — anything others may call directly (for example a `bin/` script); | F1 story 2 (#6j2mgm8WpCqR6rgR) | Built |
| L68 | - **Never breaks** — the promises the module always keeps (for example "never pushes to main"). | F1 story 2 (#6j2mgm8WpCqR6rgR) | Built |
| L69 | - **Code modules** — the module's `README.md`, with the same four parts. | F1 story 6 (#6j2mgmV6rw7fJp52) | Built |
| L71 | A **Never breaks** promise that came from a decision cites its ADR, for example "one commit per story | F1 story 7 (#6j2mgmXcV4mmxHw2) | Built |
| L72 | (ADR-0005)", so the reason is one step away before anyone changes it. Every ADR in `docs/adr/` carries | F1 story 7 (#6j2mgmXcV4mmxHw2) | Built |
| L73 | a `Modules:` line naming the modules it affects. | F1 story 7 (#6j2mgmXcV4mmxHw2) | Built |
| L75 | This block *is* the module's doc. Its purpose is the frontmatter `description:` (or the README's | F1 story 2 (#6j2mgm8WpCqR6rgR) | Built |
| L76 | first line), and its dependencies are in the architecture map; no separate per-module doc is kept. | Out of scope — docs/chief-operator-architecture.md is a design write-up in docs/, not a per-module doc (owner-approved 2026-12-13) | Partly |
| L78 | Everything below the `## Interface` block is private. Other files may point at the block, never at a | F2 story 2 (#6j2mgmqmpx9pJVq2) | Built |
| L79 | heading below it. When the interface changes, the block changes in the same commit. | F3 story 6 (#6j2mgpx7844x8HgR) | Built |
| L85 | A module's tests check its interface, so its insides can be rewritten freely and a test fails only | Out of scope — superseded: a module's own tests may test its insides; only other modules' tests are held to the interface (rules/modules.md updated, owner-approved 2026-12-13) | Partly |
| L86 | when something other modules rely on breaks. | Out of scope — superseded: a module's own tests may test its insides; only other modules' tests are held to the interface (rules/modules.md updated, owner-approved 2026-12-13) | Partly |
| L88 | - **A test belongs to one module.** It may read that module's own files, other modules' `## Interface` | F2 story 6 (#6j2mgp8CJ6mRHW32) | Built |
| L89 | blocks, and `rules/`. Nothing else. | F2 story 6 (#6j2mgp8CJ6mRHW32) | Built |
| L90 | - **Code modules** are tested through their exports and their scripts' arguments and output. | Out of scope — superseded: a module's own tests may test its insides; only other modules' tests are held to the interface (rules/modules.md updated, owner-approved 2026-12-13) | Partly |
| L91 | - **Checks on an agent's own text** live in `agents/__tests__/`, so they break only when that agent is | F2 story 6 (#6j2mgp8CJ6mRHW32) | Built |
| L92 | edited. | F2 story 6 (#6j2mgp8CJ6mRHW32) | Built |
| L93 | - **A promise between modules** (for example "every review agent's report starts with a `STATUS:` | F2 story 7 (#6j2mgpH6529FcgJ2) | Built |
| L94 | line") is checked against the Interface blocks, because that is where the promise is written. | F2 story 7 (#6j2mgpH6529FcgJ2) | Built |
| L100 | Claude Code needs every agent in one flat `agents/` folder, so an agent's file cannot sit inside the | F1 story 1 (#6j2mgm3H4GgP27MR) | Built |
| L101 | skill it belongs to. Ownership is written down instead: | F1 story 1 (#6j2mgm3H4GgP27MR) | Built |
| L103 | - Each agent's frontmatter carries `owner:` — the skill it belongs to (`owner: implement`), or | F1 story 1 (#6j2mgm3H4GgP27MR) | Built |
| L104 | `owner: shared` when more than one skill uses it, or `owner: person` when no skill uses it and a | F1 story 1 (#6j2mgm3H4GgP27MR) | Built |
| L105 | person launches it directly (`claude --agent <name>`). | F1 story 1 (#6j2mgm3H4GgP27MR) | Built |
| L106 | - A skill may use its own agents and shared agents. It never uses another skill's private agent; if it | F2 story 3 (#6j2mgmxrJ49XcV6R) | Built |
| L107 | needs one, that agent becomes `shared` first. | F2 story 3 (#6j2mgmxrJ49XcV6R) | Built |
| L108 | - The architecture map lists each skill with the agents it owns. | F1 story 8 (#6j2mgmhCv2X2wpW2) | Built |
| L114 | `CONTEXT.md` at the repo root opens with `## Architecture map`: one table row per skill, shared agent | F1 story 8 (#6j2mgmhCv2X2wpW2) | Built |
| L115 | and code module, with its kind, what it owns, its private agents, what it depends on, and a link to | F1 story 8 (#6j2mgmhCv2X2wpW2) | Built |
| L116 | its Interface. Private agents are listed under their skill, not as rows of their own. An agent reads | F3 story 4 (#6j2mgpcgg2P3hMMR) | Built |
| L117 | the map before working on any module. | F3 story 4 (#6j2mgpcgg2P3hMMR) | Built |
| L119 | The boundary check works out the real dependencies from imports and file pointers, and fails when | F2 story 5 (#6j2mgp5G2xvFP6Q2) | Built |
| L120 | the map's **Depends on** column does not match them. | F2 story 5 (#6j2mgp5G2xvFP6Q2) | Built |
| L126 | Before any code is written, every story in a plan carries four lines, written after reading the | F3 story 1 (#6j2mgpMp6mV4vcRR) | Built |
| L127 | architecture map and the Interface blocks of the modules involved: | F3 story 1 (#6j2mgpMp6mV4vcRR) | Built |
| L130 | **Modules touched:** <modules> | F3 story 1 (#6j2mgpMp6mV4vcRR) | Built |
| L131 | **Interface changes:** <module — what changes>   or "none" | F3 story 1 (#6j2mgpMp6mV4vcRR) | Built |
| L132 | **New dependencies:** <module → module; new packages>   or "none" | F3 story 1 (#6j2mgpMp6mV4vcRR) | Built |
| L133 | **Never-breaks at risk:** <promise (ADR) — why it must change>   or "none" | F3 story 1 (#6j2mgpMp6mV4vcRR) | Built |
| L136 | "none" is written out; a blank line is rejected. Anything other than "none" is shown at the plan gate | F3 story 1 (#6j2mgpMp6mV4vcRR) | Built |
| L137 | as its own item. A build that touches a module the plan does not list is flagged. | F3 story 5 (#6j2mgppXMMv3Rqv2) | Built |
| L141 | When **Interface changes** is not "none": | F3 story 2 (#6j2mgpPg5jc5MmF2) | Built |
| L143 | 1. The plan shows the exact before → after of that module's `## Interface` block — the contract text | F3 story 2 (#6j2mgpPg5jc5MmF2) | Built |
| L144 | itself, not a summary — and the person approves it at the plan gate. There is no second gate. | F3 story 2 (#6j2mgpPg5jc5MmF2) | Built |
| L145 | 2. An interface change is always something to ask, so the plan gate never approves itself over one, | F3 story 2 (#6j2mgpPg5jc5MmF2) | Built |
| L146 | `--autonomous` included. | F3 story 2 (#6j2mgpPg5jc5MmF2) | Built |
| L147 | 3. The approved Interface edit is written first in the story, before its tests and code, and the code | F3 story 3 (#6j2mgpW6QCh94fc2) | Built |
| L148 | must match it. A builder that finds the approved interface cannot work stops and asks; it never | F3 story 3 (#6j2mgpW6QCh94fc2) | Built |
| L149 | changes the contract on its own (a **scope change** pause, `rules/autonomous-mode.md`). | F3 story 3 (#6j2mgpW6QCh94fc2) | Built |
| L153 | Every build agent already starts fresh for each job. Its brief also carries: | F3 story 4 (#6j2mgpcgg2P3hMMR) | Built |
| L155 | 1. the path of `CONTEXT.md` (the architecture map); | F3 story 4 (#6j2mgpcgg2P3hMMR) | Built |
| L156 | 2. the `## Interface` block of every module the story touches, and of every module those depend on or | F3 story 4 (#6j2mgpcgg2P3hMMR) | Built |
| L157 | are used by. | F3 story 4 (#6j2mgpcgg2P3hMMR) | Built |
| L159 | It reads and edits the insides of the touched modules only, and uses every other module through its | F3 story 4 (#6j2mgpcgg2P3hMMR) | Built |
| L160 | Interface. When it needs another module's insides, it says so in its report | F3 story 4 (#6j2mgpcgg2P3hMMR) | Built |
| L161 | (`STATUS: DONE_WITH_CONCERNS`, naming the module and what was missing): that Interface is incomplete. | F3 story 4 (#6j2mgpcgg2P3hMMR) | Built |
| L162 | A story that touches more than three modules is flagged at the plan gate as one that probably should be | F3 story 1 (#6j2mgpMp6mV4vcRR) | Built |
| L163 | split. | F3 story 1 (#6j2mgpMp6mV4vcRR) | Built |
| L169 | Before the PR opens, the pre-PR step checks whether the change left the architecture map or an | F3 story 6 (#6j2mgpx7844x8HgR) | Built |
| L170 | Interface block out of date — a new module with no row, a job that moved between modules, an output | F3 story 6 (#6j2mgpx7844x8HgR) | Built |
| L171 | nobody listed, a builder's report that it needed another module's insides — and fixes it in the same | F3 story 6 (#6j2mgpx7844x8HgR) | Built |
| L172 | PR (or registers a tracker item when the fix is out of scope, `rules/deferrals.md`). The review's | F3 story 7 (#6j2mgq2Xhc8824MR) | Built |
| L173 | "what did this change make false?" check searches Interface blocks as well. The **Depends on** column | F3 story 7 (#6j2mgq2Xhc8824MR) | Built |
| L174 | is kept right by the boundary check. | F2 story 5 (#6j2mgp5G2xvFP6Q2) | Built |
| L180 | > An agent can change one module safely by reading only that module plus the interfaces of the | F3 story 7 (#6j2mgq2Xhc8824MR) | Built |
| L181 | > modules it uses and the modules that use it. | F3 story 7 (#6j2mgq2Xhc8824MR) | Built |
| L183 | This is the definition of a good boundary. If a safe change needs a search of the whole repo, the | F3 story 7 (#6j2mgq2Xhc8824MR) | Built |
| L184 | boundary is the problem, not the agent. A review of a harness change asks: **does this change still | F3 story 7 (#6j2mgq2Xhc8824MR) | Built |
| L185 | pass the locality test?** | F3 story 7 (#6j2mgq2Xhc8824MR) | Built |
| L187 | A rule written in a doc does not stop a boundary from being crossed. Where the harness can check a | F2 story 1 (#6j2mgmmR5QPhFc52) | Built |
| L188 | boundary automatically, it does. | F2 story 1 (#6j2mgmmR5QPhFc52) | Built |
| L194 | `boundaries.test.js` runs inside `npm test`, so CI fails a PR that crosses a boundary. It checks: | F2 story 1 (#6j2mgmmR5QPhFc52) | Built |
| L196 | 1. **Code imports** — a JS file imports from another module only what that module's README lists. | F2 story 1 (#6j2mgmmR5QPhFc52) | Built |
| L197 | 2. **File pointers** — a skill, agent or rule names another module's main file (`SKILL.md`, the agent's | F2 story 2 (#6j2mgmqmpx9pJVq2) | Built |
| L198 | `.md`, the `README.md`); a deeper file only when that module's Interface lists it. | F2 story 2 (#6j2mgmqmpx9pJVq2) | Built |
| L199 | 3. **Agent owners** — a skill uses only its own agents and `shared` ones. | F2 story 3 (#6j2mgmxrJ49XcV6R) | Built |
| L200 | 4. **Interface blocks and shape** — every skill and agent has an Interface block, and every module has | F2 story 4 (#6j2mgp3qGcrM58q2) | Built |
| L201 | the standard shape. | F2 story 4 (#6j2mgp3qGcrM58q2) | Built |
| L202 | 5. **Tests** — a test file reads only what *Tests check the interface* allows. | F2 story 6 (#6j2mgp8CJ6mRHW32) | Built |
| L203 | 6. **The map** — the `CONTEXT.md` architecture map's **Depends on** column matches the real | F2 story 5 (#6j2mgp5G2xvFP6Q2) | Built |
| L204 | dependencies. | F2 story 5 (#6j2mgp5G2xvFP6Q2) | Built |
| L205 | 7. **Decisions** — every ADR cited in an Interface block exists and is not superseded, and every ADR | F1 story 7 (#6j2mgmXcV4mmxHw2) | Built |
| L206 | has a `Modules:` line. | F1 story 7 (#6j2mgmXcV4mmxHw2) | Built |
| L208 | A pointer to a heading written as a path followed by a quoted heading must name `"Interface"`. Free | F2 story 2 (#6j2mgmqmpx9pJVq2) | Built |
| L209 | wording can slip past the check; the architect reviewer remains the backstop for what it cannot see. | F2 story 2 (#6j2mgmqmpx9pJVq2) | Built |
| L215 | > Use another module only through its interface (`rules/modules.md`); never import, call or point at | F2 story 2 (#6j2mgmqmpx9pJVq2) | Built |
| L216 | > anything inside it that its interface does not name. | F2 story 2 (#6j2mgmqmpx9pJVq2) | Built |
