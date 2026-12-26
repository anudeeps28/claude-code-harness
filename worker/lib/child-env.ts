// The environment of every program the worker starts. None gets an API key this way: claude alone is given the one
// the person chose, by agents/claude.ts.
let named: ReadonlySet<string> = new Set(['ANTHROPIC_API_KEY']);

// The variable that "apiKeyEnv" names is kept from every program too. Windows reads variable names in any case.
export function keepFromChildren(name: string): void {
  named = new Set([...named, name.toUpperCase()]);
}

export function childEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(base).filter(([name]) => !named.has(name.toUpperCase())));
}
