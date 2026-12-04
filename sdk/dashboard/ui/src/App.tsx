import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type Session } from "./api";
import { SessionContext, errorText } from "./session";
import { Setup } from "./screens/Setup";
import { Login } from "./screens/Login";
import { Shell } from "./screens/Shell";
import { Brand } from "./components/Brand";

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    api.session().then(
      (value) => { setSession(value); setError(null); },
      (failure) => setError(errorText(failure))
    );
  }, []);

  useEffect(refresh, [refresh]);
  const context = useMemo(() => (session ? { session, refresh } : null), [session, refresh]);

  if (error) {
    return (
      <main className="centered">
        <section className="card narrow">
          <Brand />
          <h1>Cannot reach SSDiskDB</h1>
          <p className="notice error" role="alert">{error}</p>
          <button type="button" onClick={refresh}>Try again</button>
        </section>
      </main>
    );
  }
  if (!session || !context) return <main className="centered" role="status">Loading…</main>;
  if (session.setupRequired) return <Setup onDone={refresh} />;
  if (!session.authenticated) return <Login onDone={refresh} />;
  return (
    <SessionContext.Provider value={context}>
      <Shell />
    </SessionContext.Provider>
  );
}
