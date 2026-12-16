/**
 * Run `tasks` with at most `limit` promises in flight at once (PERF-046:
 * startup fan-out must not burst requests / processes for large fleets).
 * Results keep input order; the first rejection rejects the whole call while
 * already-started tasks keep running.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  const pending = items.entries();
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const step = pending.next();
      if (step.done) return;
      const [index, item] = step.value;
      results[index] = await task(item, index);
    }
  });
  await Promise.all(workers);
  return results;
}
