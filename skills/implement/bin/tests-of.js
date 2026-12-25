// tests-of.js — which existing test files belong to a module (module-lines.js `tests`). Pure: it is given
// the repo's file list, with "/" separators, and reads nothing itself.

const CODE = /\.(js|jsx|mjs|cjs|ts|tsx|mts|cts|py|go|rs|rb|java|kt|cs|fs|vb|php|swift|scala|ex|exs|erl|hs|lua|dart|clj|c|cc|cpp|m|r|zig|elm|sh|ps1|bats|vue|svelte)$/i;
const TEST_NAME = /(\.(test|spec)\.[^./]+|_(test|spec)\.[^./]+|(^|\/)test_[^/]*\.py|Tests\.[^./]+|Test\.(cs|java|kt|php|swift|scala))$/;
const TEST_DIR = /(^|\/)(__tests__|tests?)\//;
// A test project folder such as `Billing.Tests` or `billing-tests`; group 1 is the module it is named after.
const TEST_PROJECT = /^(.+?)[._-](?:unit|integration|e2e)?[._-]?tests?$/i;
const NOT_A_TEST = /(^|\/)(fixtures|__fixtures__|__snapshots__|__mocks__|golden|testdata)\/|(^|\/)(conftest|__init__)\.py$/;

const bare = (name) => name.replace(/`/g, '').trim().replace(/^\//, '').toLowerCase();

// `**Module tests:**` as `Module tests:`; a `*` of the command (a glob) stays.
const plainLabel = (line) => line.replace(/`/g, '').replace(/\*\*\s*(Module tests)\s*:?\s*\*\*\s*:?/, '$1:');

const testProjectsOf = (file) => file.split('/').slice(0, -1)
  .map((segment) => (segment.match(TEST_PROJECT) || [])[1])
  .filter(Boolean)
  .map((name) => name.toLowerCase());

const isTestFile = (file) => CODE.test(file) && !NOT_A_TEST.test(file)
  && (TEST_NAME.test(file) || TEST_DIR.test(file) || testProjectsOf(file).length > 0);

// The module names a test file outside every module folder is named after: `tests/<name>/`,
// `tests/unit/<name>/`, `tests/test_<name>.py`, `tests/<name>_test.go`, `<Name>.Tests/`.
function namedAfter(file) {
  const inTop = file.match(/^(?:tests?|spec)\/(?:(?:unit|integration|e2e)\/)?([^/]+)(\/?)/i);
  const names = testProjectsOf(file);
  if (!inTop) return names;
  const own = inTop[2] ? inTop[1] : inTop[1].replace(/^test_|([._](test|spec))?\.[^.]+$|Tests?(?=\.)/g, '');
  return [...names, own.toLowerCase()];
}

// The names a module goes by: its own, and its folder's.
const namesOf = (module) => [bare(module.name), module.folder.split('/').pop().toLowerCase()];

function testFilesOf(module, files) {
  const names = namesOf(module);
  return files.filter((f) => isTestFile(f)
    && (f.startsWith(`${module.folder}/`) || namedAfter(f).some((n) => names.includes(n))));
}

// The `Module tests: <module> → <path or command>` lines of a notes file, as { module, run }.
function noteLines(notes) {
  return String(notes).replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/)
    .map((line) => plainLabel(line).match(/^\s*(?:[-*]\s+)?Module tests:\s*(.+?)\s*(?:→|->)\s*(.+?)\s*$/))
    .filter(Boolean)
    .map((m) => ({ module: bare(m[1]), run: m[2] }));
}

// Lines `<module>: <test file or command>` for every module, and `all: <why>` for one with no tests (helpers
// in a test folder alone are none). A `Module tests:` line in the notes wins over the files.
function testsOf(modules, files, notes) {
  const noted = noteLines(notes);
  return modules.flatMap((module) => {
    const own = noted.filter((n) => n.module === bare(module.name)).map((n) => n.run);
    const inFolder = own.length ? [] : testFilesOf(module, files);
    const found = own.length ? own : inFolder.some((f) => TEST_NAME.test(f)) ? inFolder : [];
    return found.length
      ? found.map((run) => `${module.name}: ${run}`)
      : [`all: no tests found for module ${module.name}`];
  });
}

module.exports = { testsOf, isTestFile, namedAfter, namesOf };
