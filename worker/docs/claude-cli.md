# How the worker talks to `claude`

The worker runs the person's own installed `claude`, unmodified, 2.1.302 or later. Only `lib/agents/claude.ts`
knows what is on this page, except where the program is found, which `lib/agents/claude-program.ts` knows.
Checked against a real run of 2.1.347 on 2026-12-22 (the message line, a slash
command in it, resume, and the process's command line). The lines about session state, retries and the usage limit
were added on 2026-12-23; see "What was seen" below.

## The command

    claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages
      --forward-subagent-text --permission-mode auto --permission-prompts none
      --session-id <new id>      (or: --resume <id>)

Never `--bare`, never a permission bypass. The working folder is the project folder. Arguments are an array; no
shell is involved.

## Standard input

One message is one line of JSON, ended by a newline. `<text>` is the message, escaped as a JSON string:

    {"type":"user","message":{"role":"user","content":"<text>"},"parent_tool_use_id":null}

A build sends one message, `/implement --resume <fid>`. A planning run sends `/implement <fid>`, or
`/implement --resume <fid>` when planning had begun; the worker ends it at its plan gate, when its turn is over or 60
seconds after `gate-shown: yes`, and it has no consent to commit or push (`SAFETY_ALLOW_GIT_COMMIT_PUSH` is not set
for it, whatever `allowCommitPush` says). The program stays up while its input is open and exits
once it is closed, so the worker decides when the run is over. It asks for this when the Feature's files hold an
open question, a plan gate, a stuck story, a PR or a finish; of a planning run only the plan gate counts, and it also
ends once the person has answered its last open question. A run whose turn ended with none of those keeps its input
open and waits for the person.

## When the input is closed

A turn can end while background work goes on, and a new turn starts when that work reports. Closing the input does
not stop this at once: the program still waits for background agents, but for 10 minutes only
(`CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS`), and then stops them. Seen with 2.1.347 on 2026-12-22, with the limit set
to 5 seconds and the input closed at the first `result` line: "Background tasks still running 5s after the last
turn ... stopping them", and the agent's work was never done.

The line `system` / `background_tasks_changed` holds the whole list of live tasks in `tasks`, each with a
`task_id` and a `task_type`. A sub-agent's `task_id` is the `agent_id` of its lines. Each turn starts with a `system` / `init` line and ends with a `result` line. After a `result` line the
worker, once it wants the run to end, closes the input:

- at once when the list is empty;
- not while it holds a `local_agent` or `local_workflow` task;
- after 30 minutes when it holds only other tasks (a shell command, such as a server a run left up), or after 1 minute
  once the PR is open or the work is finished;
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
| `system` / `background_tasks_changed` | no event; decides when the input is closed and when the run waits, and which sub-agents are live |
| `system` / `task_updated`, `system` / `task_notification` | no event; a task's end: `patch.status` or `status`, with its `task_id` |
| `system` / `session_state_changed` | no event; `state` is `running`, `idle` or `requires_action` |
| `system` / `api_retry` | no event; a retry is under way for at least `retry_delay_ms` |
| `rate_limit_event` | no event; `rate_limit_info.status` `rejected` is the usage limit |
| `result` | `usage` (when the context window is known) and `turn-ended` |
| the program's exit | `ended` |

A sub-agent's line has a `parent_tool_use_id`; its `subagent_type` names the agent and `agent_id` its id. A line
without one is the orchestrator's. `usage.tokens` is the orchestrator's last message: input, cache writes, cache
reads and output together; `usage.window` is its model's `contextWindow` from the `result` line.

Of the live stream's `event: run` events only the `turn-ended` text and the `ended` reason are masked; its `event: step`
records are masked as in `steps.jsonl`. Live text, partial or whole, thinking, tool calls and tool results are sent as
they are.

## Waiting, retries and the usage limit

A turn is over, and the run waits, when its `result` line has come and the state is `idle` (in either order; a state
may be repeated), with no `local_agent` or `local_workflow` task listed. A shell command is listed as `local_bash`;
only that type excuses a quiet run from being stuck.

An `Agent` call runs its sub-agent beside the orchestrator, also without `run_in_background`. Seen with 2.1.347 on
2026-12-23, in this order: the `Agent` `tool_use`; `background_tasks_changed` with the sub-agent's task;
`system` / `task_started` with its `task_id`, the call's `tool_use_id` and `is_backgrounded: true`; at once a
`tool_result` for the call ("Async agent launched successfully..."); a `result`, with no `idle` after it; the
sub-agent's own lines, with `parent_tool_use_id` and `agent_id`, a shell command of its own as a `local_bash` task
with `parent_task_id`; then `task_updated` and `task_notification` with `status: completed` and a list without the
task; a last `result`, then `idle`.

So a sub-agent is gone once its listed task has left the list, or `task_updated` or `task_notification` has told its
end. The result of its `Agent` call ends it only when it was never listed. A command a gone sub-agent left unanswered
excuses nothing.

When only other tasks are left after a turn, the run counts as waiting after the same 30 minutes as above, or
1 minute after the list has emptied. A program that has never told its state is not taken for waiting: its input is
closed at the end of its turn.

A `rate_limit_event` with status `allowed` comes with every normal turn and changes nothing. With `rejected`,
`resetsAt` is when the limit resets, in Unix seconds, and may be missing. A turn the limit ended has a `result` with
`subtype` `success`, `is_error` true and `api_error_status` 429. `api_retry` carries `retry_delay_ms` and `error`
(`rate_limit` among them).

The context used is the orchestrator's latest `assistant` message: `input_tokens`, `cache_creation_input_tokens` and
`cache_read_input_tokens`, over its model's `contextWindow` from a `result` line.

### What was seen

Added on 2026-12-23. Seen in a real run of 2.1.347: `session_state_changed`, `rate_limit_event` with `allowed`,
`result`, and the sub-agent and task lines above. From Claude Code's official documentation only, not seen in a run: `rejected` and its `resetsAt`, the
`result` of a turn the limit ended, and `api_retry`.

A `question` event does not come from `claude`: it is a new entry in the Feature's `questions.json` while the run
is on.

## The environment

The worker passes its own environment on to every program it starts, without `ANTHROPIC_API_KEY` and the
variable `apiKeyEnv` names. `claude` alone gets a key, as `ANTHROPIC_API_KEY`, only with
`"auth": "apiKeyEnv"`, from the variable `apiKeyEnv` names. For a build it sets `SAFETY_ALLOW_GIT_COMMIT_PUSH=1`,
and for every run `HARNESS_UNLISTED_COMMANDS_ACCEPTED=1` unless `acceptUnlistedCommands` is off. It also sets
`CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1` for every run: without it the program never says that it is idle. None of
these is inherited from the worker's own environment.

## Ending a run

- **Mac and Linux:** `claude` leads its own process group. The worker sends the group and every process traced to it
  in the process table SIGTERM, then SIGKILL after 5 seconds. A program a tool started in a group of its own is found
  there and signalled too.
- **Windows:** `taskkill /F`, naming each process of the tree, inside a PowerShell script that first keeps each id from
  being given to another process and checks its start time. There is no `/T`: it would also end what an earlier process
  with the same id had started. A process whose parent ended between two looks at the process table (about 10 seconds
  apart) may be the run's or another program's: when that shows, it and what it started are left on, and the card and
  stderr name them (program name and process id, never the command line; the card names five at most). `runs.json`
  keeps them as `leftOn` until the Feature starts again, or a worker finds them gone at its start. That is no failure:
  the run is settled. Killing the worker itself from outside gives it no chance to clean up.
- **After a crash:** at its next start the worker reads each saved process's command line (`/proc` on Linux, `ps`
  on a Mac, PowerShell on Windows) and ends it only when it holds the saved session id. A process that started after
  the run was saved is not the run's. Nor is one whose command line cannot be read and that belongs to another user
  (Mac and Linux), or that is there after a restart of the computer (Mac and Linux, which name each start of the
  computer; on Windows a changed clock would look the same). Such a process is left on, and the run is settled like one
  whose program has gone. For any other that cannot be read, for one that holds the session id but belongs to another
  user, and when the program has gone but processes of its group are still there, whoever they belong to (Mac and
  Linux), the run stays saved as running, nothing is ended, and stderr says so. On Windows, when the program has gone,
  what still names it as its parent, and what that started, is left on and named in the same way, unless the computer
  has started since.
- **Two workers on one home** (different ports): each saved run names its worker's process id, and a run whose
  worker is still there is neither ended nor started again. They take turns to write `runs.json` through
  `runs.json.lock`.

A `claude` that npm installed as a `.cmd` file on Windows is read, and the program it points to is run instead,
because a `.cmd` needs a shell. A `claudePath` ending in `.js`, `.cjs` or `.mjs` is run with Node.

## Billing

As of 2026-12-22, Claude support article 15036540 says that `claude -p` still draws from the subscription limits.
The reported separate "Agent SDK credit" change is not in effect on that date.
