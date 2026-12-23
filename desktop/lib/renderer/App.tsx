import { Connection } from './connection/Connection.js';
import { useToldConnection } from './connection/useConnection.js';

// The H mark is the one in docs/ui-design/prototype/Prototype.dc.html.
export function App() {
  const connection = useToldConnection();
  return (
    <main className="shell">
      <div className="brand">
        <svg width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden="true">
          <rect x="1.5" y="1.5" width="19" height="19" rx="5" stroke="currentColor" strokeWidth="1.5" />
          <path d="M7 7v8M15 7v8M7 11h8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
        Harness
      </div>
      <Connection {...connection} />
    </main>
  );
}
