/** Error codes Windows returns while another process holds a handle on the path. */
const TRANSIENT = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);
const RETRY_BUDGET_MS = 10_000;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export interface RetryOptions {
  platform?: NodeJS.Platform;
  sleep?: (ms: number) => void;
}

/**
 * Runs a synchronous file operation, retrying transient Windows errors with exponential
 * backoff (50 ms × 2^n, about 10 s in total), as graceful-fs does. Elsewhere it runs once.
 * The same as `retryFs` in src/lock.ts, which stays there until B-987 moves it here.
 */
export function retryFs<T>(fn: () => T, options: RetryOptions = {}): T {
  const { platform = process.platform, sleep = sleepSync } = options;
  let waited = 0;
  for (let attempt = 0; ; attempt++) {
    try {
      return fn();
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      const delay = 50 * 2 ** attempt;
      if (platform !== "win32" || typeof code !== "string" || !TRANSIENT.has(code) || waited + delay > RETRY_BUDGET_MS) throw error;
      sleep(delay);
      waited += delay;
    }
  }
}
