/**
 * Merges `overrides` onto `base`, ignoring keys whose value is `undefined`.
 *
 * A plain object spread copies `undefined` values over the defaults, which silently
 * breaks forward/backward compatibility: a stored settings object that carries an
 * explicit `undefined` (IndexedDB preserves it, unlike JSON) would wipe out the default
 * instead of falling back to it.
 */
export function mergeDefined<T extends object>(base: T, overrides: Partial<T> | undefined): T {
  if (!overrides) return { ...base };
  const result = { ...base };
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) (result as Record<string, unknown>)[key] = value;
  }
  return result;
}

/** 保存する値として同じか (キーの順と、値が `undefined` のキーは無視する)。 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const [left, right] = [a as Record<string, unknown>, b as Record<string, unknown>];
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].every((key) => sameValue(left[key], right[key]));
}

/** `from` と `to` で値が違うキー。 */
export function changedKeys(from: object, to: object): string[] {
  const [before, after] = [from, to] as Record<string, unknown>[];
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => !sameValue(before[key], after[key]));
}

/** `base` から `next` への変更だけを `current` に当てる (変えていない項目は `current` のまま)。 */
export function rebase<T extends object>(base: T, next: T, current: T): T {
  const result = { ...current } as Record<string, unknown>;
  for (const key of changedKeys(base, next)) result[key] = (next as Record<string, unknown>)[key];
  return result as T;
}

/** `base` から `next` へ変えた項目のうち、`current` では元の値でも変えた値でもないものがあるか。 */
export function clashes<T extends object>(base: T, next: T, current: T): boolean {
  const [from, to, now] = [base, next, current] as Record<string, unknown>[];
  return changedKeys(from, to).some((key) => !sameValue(now[key], from[key]) && !sameValue(now[key], to[key]));
}
