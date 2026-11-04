/** Filename filter with literal text and '*' wildcards, never raw regex input. */
export function matchesFileName(name: string, query: string): boolean {
  const filter = query.trim().toLowerCase();
  if (!filter) return true;
  if (!filter.includes('*')) return name.toLowerCase().includes(filter);
  const escaped = filter.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${escaped}$`, 'i').test(name);
}
