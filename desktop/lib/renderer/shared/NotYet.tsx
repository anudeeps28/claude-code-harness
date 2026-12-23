// A control of a later version: it cannot be used, and says so to the mouse and to a screen reader.
import { type ButtonHTMLAttributes, useId } from 'react';
import { Button } from './Button.js';

export const NOT_YET = 'Not available yet';

export function NotYet(props: ButtonHTMLAttributes<HTMLButtonElement>) {
  const id = useId();
  return (
    <>
      <Button {...props} disabled title={NOT_YET} aria-describedby={id} />
      <span id={id} hidden>{NOT_YET}</span>
    </>
  );
}
