// The Plan tab: the plan's Markdown with its tables and its version, drawn by shared/SafeMarkdown.
import type { FeatureDetail } from '../../worker-client/index.js';
import { SafeMarkdown } from '../shared/SafeMarkdown.js';
import { Warnings } from './Changes.js';
import './plan.css';

export function PlanTab({ detail: { plan, warnings } }: { readonly detail: FeatureDetail }) {
  if (plan.text === '') {
    return (
      <>
        <p className="run-note">There is no plan to show.</p>
        <Warnings warnings={warnings} />
      </>
    );
  }
  return (
    <>
      <span className="plan-version num">{plan.version > 0 ? `Plan v${plan.version}` : 'Plan'}</span>
      <SafeMarkdown className="plan-text" text={plan.text} />
    </>
  );
}
