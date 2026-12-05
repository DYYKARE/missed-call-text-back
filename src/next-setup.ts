import 'server-only';
import { StartupError } from './bootstrap';
import { getRuntime } from './runtime';

/** The plain explanation when the app cannot start, such as a missing setting or database. Pages show it instead of an error page. */
export async function startupProblem(): Promise<string | undefined> {
  try {
    await getRuntime();
    return undefined;
  } catch (err) {
    if (err instanceof StartupError) return err.message;
    throw err;
  }
}
