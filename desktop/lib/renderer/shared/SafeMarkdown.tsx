// Markdown that a plan or an agent wrote, the one way it is drawn. Raw HTML in it is shown as text, and a link or a
// picture is only its words: nothing of it is loaded or goes anywhere.
import { memo } from 'react';
import Markdown, { type Components, type Options } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import './markdown.css';

const AS_WORDS: Components = {
  a: ({ children }) => <span className="md-link">{children}</span>,
  img: ({ alt }) => <span className="md-picture">[picture: {alt}]</span>,
  table: ({ children }) => <div className="md-table"><table>{children}</table></div>,
};

interface Node {
  readonly type: string;
  readonly value?: string;
  readonly children?: readonly Node[];
}

// The tree with each line break inside a text made a break of its own. Code is not text here, so it stays as it is.
function broken(node: Node): Node {
  if (node.children === undefined) return node;
  const children = node.children.flatMap((child): Node[] => (child.type !== 'text'
    ? [broken(child)]
    : (child.value ?? '').split(/\r\n|\r|\n/).flatMap((value, at) => (
      at === 0 ? [{ ...child, value }] : [{ type: 'break' }, { ...child, value }]
    ))));
  return { ...node, children };
}

const keepBreaks = () => broken;

// One "~" is a tilde ("~5 and ~10"), two strike through.
const PLUGINS: Options['remarkPlugins'] = [[remarkGfm, { singleTilde: false }]];
const WITH_BREAKS: Options['remarkPlugins'] = [...PLUGINS, keepBreaks];

export interface SafeMarkdownProps {
  readonly text: string;
  readonly className: string;
  // Every line break of the text is drawn, in a list item or a heading too.
  readonly keepLines?: boolean;
}

// Kept from one drawing to the next, so the same text is read once.
export const SafeMarkdown = memo(function SafeMarkdown({ text, className, keepLines = false }: SafeMarkdownProps) {
  return (
    <div className={`md ${className}`}>
      <Markdown remarkPlugins={keepLines ? WITH_BREAKS : PLUGINS} components={AS_WORDS}>{text}</Markdown>
    </div>
  );
});
