export const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "a, b or c" (or "a, b and c" with `word = 'and'`). */
export const orList = (items: readonly string[], word = 'or') =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} ${word} ${items[items.length - 1]}`;
