import { createContext, useCallback, useContext, useEffect, useState, type DependencyList } from "react";
import { ApiError, type Role, type Session } from "./api";

export interface SessionState {
  session: Session;
  /** Re-reads the session, e.g. after a 401 or a sign-out. */
  refresh: () => void;
}

export const SessionContext = createContext<SessionState | null>(null);

export function useSession(): SessionState {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession must be used inside SessionContext");
  return value;
}

export function canWrite(role?: Role): boolean {
  return role === "admin" || role === "senior";
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Loads data for a page; a 401 (expired session) sends the user back to sign-in. */
export function useLoader<T>(load: () => Promise<T>, deps: DependencyList) {
  const { refresh } = useSession();
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [generation, setGeneration] = useState(0);
  const run = useCallback(load, deps);

  useEffect(() => {
    let current = true;
    setLoading(true);
    run().then(
      (result) => { if (current) { setData(result); setError(null); } },
      (failure) => {
        if (!current) return;
        if (failure instanceof ApiError && failure.status === 401) refresh();
        setError(errorText(failure));
      }
    ).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [run, generation, refresh]);

  return { data, error, loading, reload: () => setGeneration((value) => value + 1), setData };
}
