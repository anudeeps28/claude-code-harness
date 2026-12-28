// The checks of an answer's shape that every reader of the worker's answers uses.
type Unknown = Readonly<Record<string, unknown>>;

export const object = (value: unknown): Unknown => (value !== null && typeof value === 'object' ? value as Unknown : {});

export const texts = (value: unknown, ...fields: readonly string[]): boolean =>
  fields.every((field) => typeof object(value)[field] === 'string');

export const numbers = (value: unknown, ...fields: readonly string[]): boolean =>
  fields.every((field) => typeof object(value)[field] === 'number');

export const listOf = (value: unknown, is: (each: unknown) => boolean): boolean => Array.isArray(value) && value.every(is);
