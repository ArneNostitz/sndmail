/** Run `work` over all items, a few at a time. A throw stops nothing. */
export async function inPool<T>(
  items: readonly T[],
  size: number,
  work: (item: T) => Promise<unknown>,
  onError: (item: T, err: unknown) => void,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++]!;
      try {
        await work(item);
      } catch (err) {
        onError(item, err);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
}
