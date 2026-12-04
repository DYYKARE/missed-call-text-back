export type Background = (task: () => Promise<unknown>) => void;

export function createBackground(): Background & { idle(): Promise<void> } {
  const running = new Set<Promise<unknown>>();
  const run: Background = (task) => {
    const job = Promise.resolve()
      .then(task)
      .catch((err: unknown) => console.error(`Background task failed: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => running.delete(job));
    running.add(job);
  };
  return Object.assign(run, {
    async idle() {
      while (running.size > 0) await Promise.allSettled([...running]);
    },
  });
}
