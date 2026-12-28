// Focus's headline (DESIGN.md §4.2): how many things need you, in words up to ten.
const WORDS = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'] as const;

export function headline(count: number): string {
  if (count === 0) return 'All clear. Everything is moving.';
  const things = count === 1 ? 'thing needs' : 'things need';
  return `${WORDS[count - 1] ?? count} ${things} you. The rest is moving.`;
}
