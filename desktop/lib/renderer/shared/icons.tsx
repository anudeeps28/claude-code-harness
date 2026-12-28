// The prototype's icons. They are decoration: the button around each one has the name.
import type { ReactNode } from 'react';

function Icon({ size, box, children }: { readonly size: number; readonly box: number; readonly children: ReactNode }) {
  return (
    <svg width={size} height={size} viewBox={`0 0 ${box} ${box}`} fill="none" aria-hidden="true">{children}</svg>
  );
}

const line = { stroke: 'currentColor', strokeLinecap: 'round' } as const;

export const Mark = () => (
  <Icon size={22} box={22}>
    <rect x="1.5" y="1.5" width="19" height="19" rx="5" stroke="currentColor" strokeWidth="1.5" />
    <path d="M7 7v8M15 7v8M7 11h8" {...line} strokeWidth="1.5" />
  </Icon>
);

export const SearchIcon = () => (
  <Icon size={14} box={16}>
    <circle cx="7" cy="7" r="5" stroke="currentColor" strokeWidth="1.5" />
    <path d="M11 11l3 3" {...line} strokeWidth="1.5" />
  </Icon>
);

export const PlusIcon = () => (
  <Icon size={12} box={16}><path d="M8 3v10M3 8h10" {...line} strokeWidth="1.7" /></Icon>
);

export const SunIcon = () => (
  <Icon size={16} box={16}>
    <circle cx="8" cy="8" r="3" stroke="currentColor" strokeWidth="1.5" />
    <path d="M8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3 3l1 1M12 12l1 1M3 13l1-1M12 4l1-1" {...line} strokeWidth="1.5" />
  </Icon>
);

export const MoonIcon = () => (
  <Icon size={16} box={16}>
    <path d="M13.5 9.5A6 6 0 016.5 2.5a6 6 0 107 7z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
  </Icon>
);

export const LinkIcon = () => (
  <Icon size={12} box={12}><path d="M2 6h7M6.5 3l3 3-3 3" {...line} strokeLinejoin="round" strokeWidth="1.5" /></Icon>
);

export const GearIcon = () => (
  <Icon size={14} box={16}>
    <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.4" />
    <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" {...line} strokeWidth="1.4" />
  </Icon>
);

// The run screen's own (prototype lines 523, 532, 558-559).
export function BackIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M10 3L5 8l5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function DigIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2 4h8M2 8h5M2 12h6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="11.5" cy="10.5" r="2.5" stroke="currentColor" strokeWidth="1.5" />
      <path d="M13.3 12.3L15 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function ChatIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  );
}

export function EyeIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="8" cy="8" r="2" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

// A row that opens (prototype line 599) and the composer's side chat (prototype line 672).
export function ChevronIcon() {
  return (
    <svg className="chev" width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <path d="M3.5 2l3 3-3 3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function SideChatIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M1.5 3.5h9v6h-5l-2.5 2v-2h-1.5z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M12.5 6.5h2v6h-1.5v2l-2.5-2h-3.5v-1" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}
