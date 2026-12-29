/**
 * One database document for tests. It understands the filters and updates the push code uses, so a
 * test checks what ends up saved, and a write that no longer matches is refused as MongoDB would.
 */
type Doc = Record<string, unknown>;

const isObject = (value: unknown): value is Doc => typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);

const read = (doc: Doc, path: string) => path.split(".").reduce<unknown>((value, key) => (isObject(value) ? value[key] : undefined), doc);

function write(doc: Doc, path: string, value: unknown) {
  const keys = path.split(".");
  const last = keys.pop()!;
  let target = doc;
  for (const key of keys) {
    if (!isObject(target[key])) {
      target[key] = {};
    }
    target = target[key] as Doc;
  }
  target[last] = value;
}

const same = (left: unknown, right: unknown) =>
  left instanceof Date && right instanceof Date ? left.getTime() === right.getTime() : (left ?? null) === (right ?? null);

function fits(value: unknown, condition: unknown): boolean {
  if (!isObject(condition)) {
    return same(value, condition);
  }
  return Object.entries(condition).every(([operator, expected]) => {
    switch (operator) {
      case "$in":
        return (expected as unknown[]).some((entry) => same(value, entry));
      case "$exists":
        return (value !== undefined) === expected;
      case "$lt":
        return value !== null && value !== undefined && (value as Date) < (expected as Date);
      case "$gte":
        return value !== null && value !== undefined && (value as Date) >= (expected as Date);
      case "$lte":
        return value !== null && value !== undefined && (value as Date) <= (expected as Date);
      case "$ne":
        return !same(value, expected);
      case "$nin":
        return !(expected as unknown[]).some((entry) => same(value, entry));
      default:
        throw new Error(`The test document does not know ${operator}`);
    }
  });
}

/** The one expression in use: `{ $ne: [{ $last: "$list.field" }, value] }`. */
function fitsLastEntry(doc: Doc, condition: Doc) {
  const [{ $last }, expected] = condition.$ne as [{ $last: string }, unknown];
  const keys = $last.slice(1).split(".");
  const field = keys.pop()!;
  const list = (read(doc, keys.join(".")) as Doc[] | undefined) ?? [];
  return !same(list.at(-1)?.[field], expected);
}

export function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([path, condition]) => {
    if (path === "$or") return (condition as Doc[]).some((entry) => matches(doc, entry));
    if (path === "$and") return (condition as Doc[]).every((entry) => matches(doc, entry));
    if (path === "$expr") return fitsLastEntry(doc, condition as Doc);
    return fits(read(doc, path), condition);
  });
}

export function applyUpdate(doc: Doc, update: Doc) {
  for (const [path, value] of Object.entries((update.$set ?? {}) as Doc)) {
    write(doc, path, structuredClone(value));
  }
  for (const [path, value] of Object.entries((update.$push ?? {}) as Doc)) {
    const { $each, $slice } = value as { $each?: unknown[]; $slice?: number };
    const added = [...((read(doc, path) as unknown[] | undefined) ?? []), ...structuredClone($each ?? [value])];
    write(doc, path, $slice ? added.slice($slice) : added);
  }
}

/** What the database hands out: a copy, so that changing it saves nothing. */
export const copyOf = <T extends Doc>(doc: T) => structuredClone(Object.fromEntries(Object.entries(doc).filter(([, value]) => typeof value !== "function"))) as T;
