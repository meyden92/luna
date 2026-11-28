/** A file's tags, stored as one comma-separated string, as a list. */
export function parseTags(tags: string | null | undefined): string[] {
  return (tags ?? '')
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
}

/** Adds `tags` after the existing ones, keeping their order and dropping duplicates. */
export function mergeTags(existing: string | null | undefined, tags: string[]): string {
  const set = new Set(parseTags(existing));
  for (const tag of tags) set.add(tag);
  return Array.from(set).join(',');
}
