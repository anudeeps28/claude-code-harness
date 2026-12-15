// Small things every part of the worker shares: the id pattern and BOM stripping.

// A project id, Feature id or story id: checked before any path is built from it.
export const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
