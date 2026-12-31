/** Lists of hostd come in pages. */

/** Every page of a list. */
export async function all<T extends { id: string }>(
  read: (from: { after?: string }) => Promise<{ items: T[]; more: boolean } | undefined>,
): Promise<T[]> {
  const items: T[] = [];
  for (;;) {
    const after = items.at(-1)?.id;
    const page = await read(after === undefined ? {} : { after });
    items.push(...(page?.items ?? []));
    if (!page?.more || page.items.length === 0) return items;
  }
}
