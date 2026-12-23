import { useState, type FormEvent } from "react";
import { api } from "../api";
import { Brand } from "../components/Brand";
import { Notice } from "../components/Notice";
import { Unencrypted } from "../components/Unencrypted";
import { errorText } from "../session";

type Mode = "account" | "uri";

export function Login({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<Mode>("account");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [uri, setUri] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === "account") await api.login(username.trim(), password);
      else await api.loginWithUri(uri.trim());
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
        <h1>Sign in</h1>
        <Unencrypted />
        <div className="segmented" role="tablist" aria-label="Sign-in method">
          <button type="button" role="tab" aria-selected={mode === "account"} onClick={() => setMode("account")}>Account</button>
          <button type="button" role="tab" aria-selected={mode === "uri"} onClick={() => setMode("uri")}>Connection URI</button>
        </div>
        {mode === "account" ? (
          <>
            <label>Username<input value={username} onChange={(event) => setUsername(event.target.value)} required autoComplete="username" /></label>
            <label>Password<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} required autoComplete="current-password" /></label>
          </>
        ) : (
          <>
            <label>Connection URI<input value={uri} onChange={(event) => setUri(event.target.value)} required placeholder="ssdiskdb+https://<api-key>@host:443/<server-id>, ssdiskdb://… or ssdiskdb+grpc://…" spellCheck={false} autoComplete="off" /></label>
            <p className="muted small">Browse a remote server's data as one of its allowed servers. You only see that server's namespace.</p>
          </>
        )}
        <Notice kind="error">{error}</Notice>
        <button type="submit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
    </main>
  );
}
