// The words that differ between Mac and Windows.
export interface Wording {
  // The key that opens search, as the search button shows it.
  readonly searchKey: string;
  // The title of the project rail.
  readonly projects: string;
}

const MAC: Wording = { searchKey: '⌘K', projects: 'Projects on this Mac' };
const PC: Wording = { searchKey: 'Ctrl K', projects: 'Projects on this PC' };

// `platform` is navigator.userAgentData.platform.
export function wording(platform: string): Wording {
  return platform === 'macOS' ? MAC : PC;
}

// The system the window runs on. TypeScript's DOM types do not know userAgentData yet.
export function systemName(): string {
  return (navigator as Navigator & { readonly userAgentData?: { readonly platform: string } }).userAgentData?.platform ?? '';
}
