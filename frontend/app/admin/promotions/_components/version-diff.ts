/** Flattens a snapshot to `path → JSON` so two versions can be compared field by field. */
function flatten(value: unknown, prefix = '', out: Record<string, string> = {}): Record<string, string> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  } else if (Array.isArray(value) && value.some(v => v && typeof v === 'object')) {
    value.forEach((v, i) => flatten(v, `${prefix}[${i}]`, out));
  } else if (value !== undefined) {
    out[prefix] = JSON.stringify(value);
  }
  return out;
}

/** Bookkeeping fields every save changes; a diff of them says nothing about the offer. */
const IGNORED = new Set(['_id', 'promotionId', 'createdBy', 'updatedBy', 'version', 'createdAt', 'updatedAt', 'usedCount']);

export interface FieldChange {
  path: string;
  before?: string;
  after?: string;
}

/** The fields that differ between two snapshots, by path, in path order. */
export function diffSnapshots(before: Record<string, unknown> | undefined, after: Record<string, unknown>): FieldChange[] {
  const a = flatten(before ?? {});
  const b = flatten(after);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter(k => !IGNORED.has(k.split(/[.[]/)[0]) && a[k] !== b[k])
    .sort()
    .map(path => ({ path, before: a[path], after: b[path] }));
}
