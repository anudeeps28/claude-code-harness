# How the worker talks to `claude`

The worker runs the person's own installed `claude`, unmodified, 2.1.302 or later. Only `lib/agents/claude.ts`
knows what is on this page. Checked against a real run of 2.1.347 on 2026-12-22 (the message line, a slash
command in it, resume, and the process's command line).

## The command

    claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages
      --forward-subagent-text --permission-mode auto --permission-prompts none
      --session-id <new id>      (or: --resume <id>)

Never `--bare`, never a permission bypass. The working folder is the project folder. Arguments are an array; no
shell is involved.

## Standard input

One message is one line of JSON, ended by a newline. `<text>` is the message, escaped as a JSON string:

    {"type":"user","message":{"role":"user","content":"<text>"},"parent_tool_use_id":null}

A build sends one message, `/implement --resume <fid>`. The program stays up while its input is open and exits
once it is closed, so the worker decides when the run is over.

## When the input is closed

A turn can end while background work goes on, and a new turn starts when that work reports. Closing the input does
not stop this at once: the program still waits for background agents, but for 10 minutes only
(`CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS`), and then stops them. Seen with 2.1.347 on 2026-12-22, with the limit set
to 5 seconds and the input closed at the first `result` line: "Background tasks still running 5s after the last
turn ... stopping them", and the agent's work was never done.

The line `system` / `background_tasks_changed` holds the whole list of live tasks in `tasks`, each with a
`task_type`. Each turn starts with a `system` / `init` line and ends with a `result` line. After a `result` line the
worker closes the input:

- at once when the list is empty;
- not while it holds a `local_agent` or `local_workflow` task;
- after 30 minutes when it holds only other tasks (a shell command, such as a server a run left up);
- after 1 minute when the list empties and no new turn starts.

## Lines read back

One JSON object per line. Lines and fields not listed here are ignored.

| Line | Becomes |
|---|---|
| `system` / `init` (first one) | `started` |
| `stream_event` with a `content_block_delta` of `text_delta` or `thinking_delta` | `text` or `thinking`, `partial: true` |
| `assistant`, content block `text` or `thinking` (not empty) | `text` or `thinking`, `partial: false` |
| `assistant`, content block `tool_use` | `tool-call` |
| `user`, content block `tool_result` | `tool-result` |
| `system` / `permission_denied` | `denied` |
| `system` / `background_tasks_changed` | no event; decides when the input is closed |
| `result` | `usage` (when the context window is known) and `turn-ended` |
| the program's exit | `ended` |

A sub-agent's line has a `parent_tool_use_id`; its `subagent_type` names the agent and `agent_id` its id. A line
without one is the orchestrator's. `usage.tokens` is the orchestrator's last message: input, cache writes, cache
reads and output together; `usage.window` is its model's `contextWindow` from the `result` line.

A `question` event does not come from `claude`: it is a new entry in the Feature's `questions.json` while the run
is on.

## The environment

The worker passes its own environment on to every program it starts, without `ANTHROPIC_API_KEY` and the
variable `apiKeyEnv` names. `claude` alone gets a key, as `ANTHROPIC_API_KEY`, only with
`"auth": "apiKeyEnv"`, from the variable `apiKeyEnv` names. It sets `SAFETY_ALLOW_GIT_COMMIT_PUSH=1`, and
`HARNESS_UNLISTED_COMMANDS_ACCEPTED=1` unless `acceptUnlistedCommands` is off.

## Ending a run

- **Mac and Linux:** `claude` leads its own process group. The worker sends the group SIGTERM, then SIGKILL after
  5 seconds. A program a tool started in a group of its own is left to `claude` to end on SIGTERM.
- **Windows:** `taskkill /T /F`. Killing the worker itself from outside gives it no chance to clean up.
- **After a crash:** at its next start the worker reads each saved process's command line (`/proc` on Linux, `ps`
  on a Mac, PowerShell on Windows) and ends it only when it holds the saved session id. One that cannot be read
  stays saved as running, and stderr says so.
- **Two workers on one home** (different ports): each saved run names its worker's process id, and a run whose
  worker is still there is neither ended nor started again. They take turns to write `runs.json` through
  `runs.json.lock`.

A `claude` that npm installed as a `.cmd` file on Windows is read, and the program it points to is run instead,
because a `.cmd` needs a shell. A `claudePath` ending in `.js` or `.mjs` is run with Node.

## Billing

As of 2026-12-22, Claude support article 15036540 says that `claude -p` still draws from the subscription limits.
The reported separate "Agent SDK credit" change is not in effect on that date.
