// The Plan tab: the plan's Markdown with its tables and its version. Raw HTML in it is shown as text, and a link or a
// picture is only its words: nothing of a plan is loaded or goes anywhere.
import { memo } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { FeatureDetail } from '../../worker-client/index.js';
import { Warnings } from './Changes.js';
import './plan.css';

const AS_WORDS: Components = {
  a: ({ children }) => <span className="plan-link">{children}</span>,
  img: ({ alt }) => <span className="plan-picture">[picture: {alt}]</span>,
  table: ({ children }) => <div className="plan-table"><table>{children}</table></div>,
};

const PLUGINS = [remarkGfm];

const PlanText = memo(function PlanText({ text }: { readonly text: string }) {
  return (
    <div className="plan-text">
      <Markdown remarkPlugins={PLUGINS} components={AS_WORDS}>{text}</Markdown>
    </div>
  );
});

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
      <PlanText text={plan.text} />
    </>
  );
}
