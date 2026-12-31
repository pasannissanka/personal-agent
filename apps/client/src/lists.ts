/** Lists of hostd come in pages. */

/** Every page of a list. `keyOf` gives what the next page starts after. */
export async function all<T extends { id: string }>(
  read: (from: { after?: string }) => Promise<{ items: T[]; more: boolean } | undefined>,
  keyOf = (item: T) => item.id,
): Promise<T[]> {
  const items: T[] = [];
  for (;;) {
    const last = items.at(-1);
    const page = await read(last === undefined ? {} : { after: keyOf(last) });
    items.push(...(page?.items ?? []));
    if (!page?.more || page.items.length === 0) return items;
  }
}
