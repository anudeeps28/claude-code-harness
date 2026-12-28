// The environment of every program the worker starts. None gets an API key this way: claude alone is given the one
// the person chose, by agents/claude.ts.
let named: ReadonlySet<string> = new Set(['ANTHROPIC_API_KEY']);

// The variable that "apiKeyEnv" names is kept from every program too. Windows reads variable names in any case.
export function keepFromChildren(name: string): void {
  named = new Set([...named, name.toUpperCase()]);
}

// Inside the desktop app the worker's own program is the app's, which this makes act as Node. No other program gets it.
const PLAIN_NODE = 'ELECTRON_RUN_AS_NODE';

export function childEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(base).filter(([name]) => !named.has(name.toUpperCase()) && name.toUpperCase() !== PLAIN_NODE));
}

// For a Node script started with the worker's own program: without the setting, inside the app, it opens a second app.
export function nodeEnv(env: NodeJS.ProcessEnv = childEnv()): NodeJS.ProcessEnv {
  return process.versions['electron'] === undefined ? env : { ...env, [PLAIN_NODE]: '1' };
}
