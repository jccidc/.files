/** Compile once per query. Literal segments avoid exponential wildcard regex backtracking. */
export function createFileNameMatcher(query: string): (name: string) => boolean {
  const filter = query.trim().toLowerCase();
  if (!filter) return () => true;
  if (!filter.includes('*')) return name => name.toLowerCase().includes(filter);
  const segments = filter.split('*').filter(Boolean);
  const prefix = filter.startsWith('*') ? '' : segments.shift() || '';
  const suffix = filter.endsWith('*') ? '' : segments.pop() || '';
  return name => {
    const value = name.toLowerCase();
    if (!value.startsWith(prefix) || !value.endsWith(suffix)) return false;
    let cursor = prefix.length;
    const end = value.length - suffix.length;
    if (cursor > end) return false;
    for (const segment of segments) {
      const next = value.indexOf(segment, cursor);
      if (next < 0 || next + segment.length > end) return false;
      cursor = next + segment.length;
    }
    return true;
  };
}

export function matchesFileName(name: string, query: string): boolean {
  return createFileNameMatcher(query)(name);
}
