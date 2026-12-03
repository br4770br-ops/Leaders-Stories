import { lazy, type ComponentType } from 'react';

const RELOAD_GUARD_KEY = 'leaders_chunk_reload_at';
const RELOAD_COOLDOWN_MS = 15_000;

export function isChunkLoadFailure(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  return /failed to fetch dynamically imported module|importing a module script failed|loading chunk [\w-]+ failed|chunkloaderror|error loading dynamically imported module/i.test(
    msg
  );
}

/**
 * Retries transient Vite/network chunk load failures twice and performs a
 * loop-guarded single page reload when a new deployment invalidates old chunk hashes.
 */
export function lazyWithRetry<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>
) {
  return lazy(async () => {
    let lastError: unknown;
    const delays = [0, 250, 650];

    for (let i = 0; i < delays.length; i += 1) {
      if (delays[i] > 0) {
        await new Promise((resolve) => setTimeout(resolve, delays[i]));
      }
      try {
        const mod = await importer();
        try {
          window.sessionStorage.removeItem(RELOAD_GUARD_KEY);
        } catch {
          // ignore storage restrictions
        }
        return mod;
      } catch (err) {
        lastError = err;
        if (!isChunkLoadFailure(err)) {
          throw err;
        }
      }
    }

    if (typeof window !== 'undefined' && isChunkLoadFailure(lastError)) {
      try {
        const lastReloadRaw = window.sessionStorage.getItem(RELOAD_GUARD_KEY);
        const lastReloadAt = lastReloadRaw ? Number(lastReloadRaw) : 0;
        if (!lastReloadAt || Date.now() - lastReloadAt > RELOAD_COOLDOWN_MS) {
          window.sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
          window.location.reload();
          return await new Promise<never>(() => {});
        }
      } catch {
        // fall through to ErrorBoundary
      }
    }

    throw lastError;
  });
}
