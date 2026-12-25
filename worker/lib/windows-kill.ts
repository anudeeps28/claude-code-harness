// Ending processes on Windows by id and start time: the PowerShell script that does it, and what it prints.
import { readCim } from './process-family.js';
import type { Proc } from './process-family.js';

// A process to end: its id, and when it started as the process table gives it.
export type Target = Pick<Proc, 'pid' | 'started'>;

export interface Killed {
  // The ids that were still those of the processes asked for, and were kept from any other process until `table` was read.
  readonly held: readonly number[];
  // The process table after the kill; null when it could not be read to its end.
  readonly table: readonly Proc[] | null;
}

// Has PowerShell print in UTF-8, for names with accents. Where that is refused, as in Constrained Language Mode, only an
// error is written and the script goes on: such a name then arrives with wrong letters.
export const IN_UTF8 = 'try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { [Console]::Error.WriteLine($_.Exception.Message) }';

// Every process: its id, its parent's, when it was created and the file name of its program, on one line.
export const CIM_TABLE = "Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object CreationDate | ForEach-Object { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, $_.CreationDate.ToFileTimeUtc(), ($_.Name -replace '\\s', ' ') }";

// The script's exit code in Constrained Language Mode. taskkill and a failed query give others.
const CONSTRAINED = 3;

// Windows gives an id to another process only once no handle to the one that had it is open. So the script opens one to
// each target first, compares the start times, and keeps the handles until it has read the table again: in between no
// id can change hands. taskkill gets no /T: it would end every process that names the id as its parent's, also those an
// earlier process with that id had started. `taskkill` is the full path of the program.
// Why an id is not held goes to stderr. A handle Windows refuses is asked for by its method, as PowerShell gives nothing
// for a property that fails, and no error. In Constrained Language Mode neither can be called, so nothing is ended then.
export function killScript(targets: readonly Target[], taskkill: string): string {
  // A start time is a multiple of 10 that a JS number holds to within 16; two processes with one id are further apart.
  const wanted = targets.map((t) => `${t.pid}=${BigInt(t.started)}`).join(';');
  return [
    // Only a code (`saidOf` words it): the one way to write to stderr there prints this whole script too.
    `if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { exit ${CONSTRAINED} }`,
    // Untrapped, an error is printed with the text of the script around it.
    'trap { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }',
    IN_UTF8,
    "function say($id, $why) { [Console]::Error.WriteLine(('process {0} is not held: {1}' -f $id, $why)) }",
    `$want = @{${wanted}}; $open = @{}`,
    "foreach ($id in @($want.Keys)) { try { $p = [Diagnostics.Process]::GetProcessById($id); if ($null -eq $p.get_Handle()) { throw 'Windows gave no handle to it' }; $open[$id] = $p } catch { say $id ($_.Exception.GetBaseException().Message) } }",
    "$held = @(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object { $_.CreationDate -and $open.ContainsKey([int]$_.ProcessId) -and [Math]::Abs($_.CreationDate.ToFileTimeUtc() - $want[[int]$_.ProcessId]) -lt 1000 } | ForEach-Object { [int]$_.ProcessId })",
    "foreach ($id in @($open.Keys)) { if ($held -notcontains $id) { say $id 'the process that has the id started at another time' } }",
    `$code = 0; if ($held.Count -gt 0) { $ids = @($held | ForEach-Object { '/pid'; [string]$_ }); & '${taskkill.replaceAll("'", "''")}' /F $ids | Out-Null; $code = $LASTEXITCODE }`,
    "$held | ForEach-Object { 'held {0}' -f $_ }",
    CIM_TABLE,
    // Only after the whole table: an error in it ends the script.
    "'done'",
    '$open.Values | ForEach-Object { $_.Dispose() }; exit $code',
  ].join('\n');
}

// What the script said, for a person.
export function saidOf({ code, stderr }: { readonly code: number; readonly stderr: string }): string {
  return code === CONSTRAINED ? 'PowerShell is in Constrained Language Mode, so no process was held or ended' : stderr;
}

export function readKilled(text: string): Killed {
  const held = [...text.matchAll(/^held (\d+)\s*$/gm)].map((found) => Number(found[1]));
  const table = readCim(text);
  // Without the last line it was cut off; one that holds nothing was not read, as the script itself is in it.
  const whole = /^done\s*$/m.test(text) && table.length > 0;
  return { held, table: whole ? table : null };
}
