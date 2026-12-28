// Session, Changes and Plan (prototype lines 565-570). The arrow keys move between them.
import { type KeyboardEvent, useRef } from 'react';
import { Button } from '../shared/Button.js';

export type TabName = 'session' | 'changes' | 'plan';

const TABS: readonly (readonly [TabName, string])[] = [['session', 'Session'], ['changes', 'Changes'], ['plan', 'Plan']];
const STEPS: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowLeft: -1 };

export const PANEL_ID = 'run-panel';
export const tabId = (tab: TabName): string => `run-tab-${tab}`;

export function Tabs({ tab, onTab }: { readonly tab: TabName; readonly onTab: (tab: TabName) => void }) {
  const list = useRef<HTMLDivElement>(null);
  const pick = (next: TabName) => {
    // The tabs stay in sight under the run bar while the page is read; another tab begins at its top.
    const bar = list.current;
    const under = bar === null ? 0 : parseFloat(getComputedStyle(bar).top) || 0;
    const above = (bar?.parentElement?.getBoundingClientRect().top ?? 0) - under;
    if (next !== tab && above < 0) window.scrollBy(0, above);
    onTab(next);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const step = STEPS[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const at = (TABS.findIndex(([name]) => name === tab) + step + TABS.length) % TABS.length;
    pick(TABS[at]![0]);
    list.current?.querySelectorAll('button')[at]?.focus();
  };
  return (
    <div ref={list} className="run-tabs" role="tablist" aria-label="Views" onKeyDown={onKeyDown}>
      {TABS.map(([name, label]) => (
        <Button
          key={name}
          id={tabId(name)}
          role="tab"
          aria-selected={name === tab}
          aria-controls={PANEL_ID}
          tabIndex={name === tab ? 0 : -1}
          onClick={() => pick(name)}
        >
          {label}
        </Button>
      ))}
    </div>
  );
}
