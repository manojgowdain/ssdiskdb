import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api";
import { Brand } from "../components/Brand";
import { Unencrypted } from "../components/Unencrypted";
import { Notice } from "../components/Notice";
import { errorText } from "../session";

/** First run: no admin account exists yet. */
export function Setup({ onDone }: { onDone: () => void }) {
  const [token, setToken] = useState(() => new URLSearchParams(window.location.search).get("token") ?? "");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Keep the one-time token out of the address bar and browser history.
  useEffect(() => {
    if (window.location.search.includes("token=")) window.history.replaceState(null, "", "/");
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (password !== confirm) return setError("The passwords do not match.");
    setBusy(true);
    setError(null);
    try {
      await api.setup(token.trim(), username.trim(), password);
      onDone();
    } catch (failure) {
      setError(errorText(failure));
      setBusy(false);
    }
  };

  return (
    <main className="centered">
      <form className="card narrow stack" onSubmit={submit}>
        <Brand />
        <h1>Create the admin account</h1>
        <Unencrypted />
        <p className="muted">This database has no admin account yet. Create one here with the setup link printed by <code>ssdiskdb start</code>, or from a terminal:</p>
        <pre className="snippet">ssdiskdb credentials --username &lt;name&gt; --password &lt;password&gt;</pre>
        <label>Setup token<input value={token} onChange={(event) => setToken(event.target.value)} required autoComplete="off" spellCheck={false} /></label>
        <label>Username<input value={username} onChange={(event) => setUsername(event.target.value)} required autoComplete="username" /></label>
        <label>Password<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={8} autoComplete="new-password" /></label>
        <label>Confirm password<input type="password" value={confirm} onChange={(event) => setConfirm(event.target.value)} required minLength={8} autoComplete="new-password" /></label>
        <Notice kind="error">{error}</Notice>
        <button type="submit" disabled={busy}>{busy ? "Creating…" : "Create admin account"}</button>
      </form>
    </main>
  );
}
