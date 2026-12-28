// The steps of the story being built (prototype lines 610-615). Done, now and to do differ in shape, and say so.
import type { Todo } from '../../worker-client/index.js';

const WORDS = { done: 'done', now: 'now', todo: 'to do' } as const;

export function TodoList({ todo }: { readonly todo: Todo }) {
  return (
    <div className="todo">
      <h2 className="todo-title">To-do · {todo.title}</h2>
      <ul>
        {todo.items.map((item) => (
          <li key={item.label} className={`todo-item todo-${item.state}`}>
            <span className="todo-box" aria-hidden="true" />
            <span className="todo-label">{item.label}</span>
            <span className="sr-only">{WORDS[item.state]}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
