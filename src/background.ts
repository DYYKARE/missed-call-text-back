export type Background = (task: () => Promise<unknown>) => void;

/** Asks the platform to keep the process alive until the job settles, such as `waitUntil` on Vercel. */
export type KeepAlive = (job: Promise<unknown>) => void;

export function createBackground(keepAlive?: KeepAlive): Background & { idle(): Promise<void> } {
  const running = new Set<Promise<unknown>>();
  const run: Background = (task) => {
    const job = Promise.resolve()
      .then(task)
      .catch((err: unknown) => console.error(`Background task failed: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => running.delete(job));
    running.add(job);
    if (!keepAlive) return;
    try {
      keepAlive(job);
    } catch (err) {
      console.error(`Could not keep the function alive for a background task: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  return Object.assign(run, {
    async idle() {
      while (running.size > 0) await Promise.allSettled([...running]);
    },
  });
}
