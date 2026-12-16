const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export { sleep };

/** GET with a timeout and retries for temporary failures. Never used for placing orders. */
export async function getWithRetry(url: string, headers: Record<string, string>, tries = 3): Promise<Response> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    if (i) await sleep(1000 * 2 ** (i - 1));
    try {
      const res = await fetch(url, { headers, cache: "no-store", signal: AbortSignal.timeout(15_000) });
      if (res.status !== 429 && res.status < 500) return res;
      last = new Error(`${new URL(url).host} answered ${res.status}`);
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

/** Runs work on a list, a few items at a time. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}
