import { createRuntime, type Runtime } from './bootstrap';

const globalStore = globalThis as typeof globalThis & { __missedCallRuntime?: Promise<Runtime> };

export function getRuntime(): Promise<Runtime> {
  globalStore.__missedCallRuntime ??= createRuntime().catch((err) => {
    globalStore.__missedCallRuntime = undefined;
    throw err;
  });
  return globalStore.__missedCallRuntime;
}
