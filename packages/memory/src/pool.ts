/** Run `fn` over items with at most `concurrency` calls in flight. Order matches `items`. */
export async function mapPool<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  if (!items.length) return out;
  let next = 0;
  const workers = Math.max(1, Math.min(concurrency, items.length));
  async function worker(): Promise<void> {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      out[index] = await fn(items[index]!, index);
    }
  }
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return out;
}

export const CHUNK_ANALYSIS_CONCURRENCY = 4;
