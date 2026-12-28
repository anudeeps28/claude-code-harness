// At a glance: what is known of the run, and what happens after its PR (prototype lines 743-755). A value that is
// not known is left out.
import type { FeatureDetail } from '../../worker-client/index.js';
import { timeOf, useToday } from '../focus/time.js';

function factsOf({ branch, stories, tests, contextUsed, started }: FeatureDetail, today: Date): readonly (readonly [string, string])[] {
  const committed = stories.filter((s) => s.status === 'committed').length;
  const facts: readonly (readonly [string, string | null])[] = [
    ['Branch', branch === '' ? null : branch],
    ['Stories', stories.length === 0 ? null : `${committed} of ${stories.length} committed`],
    ['Tests', tests === null ? null : `${tests.passed} of ${tests.total} passed`],
    ['Context', contextUsed === null ? null : `${contextUsed.percent}%`],
    ['Started', Number.isNaN(Date.parse(started)) ? null : timeOf(started, today)],
  ];
  return facts.flatMap(([name, value]) => (value === null ? [] : [[name, value] as const]));
}

export function Glance({ detail }: { readonly detail: FeatureDetail }) {
  const today = useToday();
  return (
    <aside className="glance" aria-label="At a glance">
      <div className="run-stick">
        <h2>At a glance</h2>
        <dl className="num">
          {factsOf(detail, today).map(([name, value]) => (
            <div key={name} className="glance-fact">
              <dt>{name}</dt>
              <dd title={value}>{value}</dd>
            </div>
          ))}
        </dl>
        <div className="glance-rule" />
        <h2>After the PR</h2>
        <p>
          The run stops at the PR. Once everything is merged, the feature moves to Merged, and a day later to Completed.
          If another feature waits for this one, you are asked whether it is finished before it can complete.
        </p>
      </div>
    </aside>
  );
}
