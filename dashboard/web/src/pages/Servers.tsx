import { useState, type FormEvent } from "react";
import { api, type AllowedServer } from "../api";
import { buildTarget, connectionStrings } from "../snippets";
import { copyText, EmptyState } from "../components/Feedback";
import { ConfirmDialog } from "../components/Modal";
import { Notice } from "../components/Notice";
import { canWrite, errorText, useLoader, useSession } from "../session";

const ADDRESS = /^[A-Za-z0-9._-]{1,128}$/;

/** A key the engine only shows masked ("••••" and its last characters): it stores a hash of it. */
const masked = (key: string) => key.startsWith("•");

export function Servers() {
  const { session } = useSession();
  const admin = session.role === "admin";
  const writable = canWrite(session.role);
  const { data: servers, error, reload } = useLoader(() => api.servers(), []);
  // The public address (domain, HTTPS, gRPC port) for the Copy URI buttons; without it they use this page's address.
  const { data: connection } = useLoader(() => (admin ? api.connection().catch(() => null) : Promise.resolve(null)), [admin]);
  const [address, setAddress] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [removing, setRemoving] = useState<AllowedServer | null>(null);
  const [reissuing, setReissuing] = useState<AllowedServer | null>(null);
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  // A key just created or reissued: shown once, because the engine keeps only its hash.
  const [fresh, setFresh] = useState<{ address: string; apiKey: string } | null>(null);
  const keyOf = (server: AllowedServer) => (fresh?.address === server.address ? fresh.apiKey : server.apiKey);

  const act = async (action: () => Promise<unknown>, done: string) => {
    setFailure(null);
    try { await action(); setMessage(done); reload(); } catch (problem) { setFailure(errorText(problem)); }
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    const id = address.trim();
    if (!ADDRESS.test(id)) return setFailure("Use 1–128 letters, digits, dots, dashes or underscores (a server ID or an IP address).");
    if (apiKey && apiKey.length < 8) return setFailure("A custom API key needs at least 8 characters. Leave it empty to generate one.");
    await act(async () => {
      const reply = await api.addServer(id, apiKey || undefined);
      setFresh(typeof reply === "object" && reply?.apiKey ? { address: id, apiKey: reply.apiKey } : null);
    }, `Allowed ${id}.`);
    setAddress("");
    setApiKey("");
  };

  return (
    <section className="stack">
      <p className="muted">Remote applications connect with an API key and only see their own namespace (<code>client:&lt;server-id&gt;:</code>).</p>
      {writable && (
        <form className="toolbar" onSubmit={add}>
          <input aria-label="Server ID or IP address" placeholder="Server ID or IP address" value={address} onChange={(event) => setAddress(event.target.value)} required />
          <input aria-label="API key (optional)" placeholder="API key (optional, generated if empty)" value={apiKey} onChange={(event) => setApiKey(event.target.value)} />
          <button type="submit">Allow server</button>
        </form>
      )}
      <Notice kind="success">{message}</Notice>
      {fresh && !masked(fresh.apiKey) && (
        <Notice kind="info">
          API key for <code>{fresh.address}</code>: <code>{fresh.apiKey}</code>.{" "}
          Copy it now: only a hash of it is stored, so it is not shown again (a new key can be issued at any time).
        </Notice>
      )}
      <Notice kind="error">{failure ?? error}</Notice>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Server</th><th>Status</th><th>API key</th><th>Last heartbeat</th><th aria-label="Actions" /></tr></thead>
          <tbody>
            {(servers ?? []).map((server) => (
              <tr key={server.address}>
                <td className="mono">{server.address}</td>
                <td><span className={`badge status-${server.status.toLowerCase()}`}>{server.status}</span></td>
                <td className="mono">
                  {admin && revealed.has(server.address) ? keyOf(server) : "••••••••"}
                  {admin && (
                    <button type="button" className="ghost small" onClick={() => setRevealed((current) => {
                      const next = new Set(current);
                      if (next.has(server.address)) next.delete(server.address); else next.add(server.address);
                      return next;
                    })}>{revealed.has(server.address) ? "Hide" : "Show"}</button>
                  )}
                </td>
                <td className="muted">{server.lastHeartbeat === "Never" ? "Never" : new Date(server.lastHeartbeat).toLocaleString()}</td>
                <td className="actions">
                  {admin && connectionStrings(buildTarget(window.location, connection, { serverId: server.address, apiKey: masked(keyOf(server)) ? undefined : keyOf(server) }))
                    .filter((entry) => entry.id !== "redis")
                    .map((entry) => (
                      <button key={entry.id} type="button" className="ghost" title={`${entry.clients}. ${entry.note}`} onClick={async () => {
                        const ok = await copyText(entry.value);
                        setMessage(ok ? `Copied the ${entry.transport} connection URI for ${server.address}. Your app needs only one; see Connect for every option.` : null);
                        setFailure(ok ? null : "The browser blocked clipboard access.");
                      }}>Copy {entry.id === "grpc" ? "gRPC" : entry.transport} URI</button>
                    ))}
                  {writable && <button type="button" className="ghost" onClick={() => act(() => api.toggleServer(server.address), server.blocked ? `Unblocked ${server.address}.` : `Blocked ${server.address}.`)}>{server.blocked ? "Unblock" : "Block"}</button>}
                  {admin && <button type="button" className="ghost" onClick={() => setReissuing(server)}>New key</button>}
                  {writable && <button type="button" className="ghost danger" onClick={() => setRemoving(server)}>Remove</button>}
                </td>
              </tr>
            ))}
            {servers && servers.length === 0 && <tr><td colSpan={5}><EmptyState icon="servers" title="No servers are allowed yet">{writable ? "Give your app a name above, such as web-1, to create its API key." : "An admin or senior account can add one."}</EmptyState></td></tr>}
          </tbody>
        </table>
      </div>
      {removing && (
        <ConfirmDialog title="Remove server" confirmLabel="Remove" danger onClose={() => setRemoving(null)}
          message={<p>Remove <code>{removing.address}</code>? Its API key stops working immediately. Its data stays in the database.</p>}
          onConfirm={async () => { await api.removeServer(removing.address); setMessage(`Removed ${removing.address}.`); reload(); }} />
      )}
      {reissuing && (
        <ConfirmDialog title="Issue a new API key" confirmLabel="Issue new key" onClose={() => setReissuing(null)}
          message={<p>The current key for <code>{reissuing.address}</code> stops working. Update the application with the new key.</p>}
          onConfirm={async () => { const { apiKey: renewed } = await api.reissueKey(reissuing.address); setFresh({ address: reissuing.address, apiKey: renewed }); setRevealed((current) => new Set(current).add(reissuing.address)); setMessage(`Issued a new key for ${reissuing.address}.`); reload(); }} />
      )}
    </section>
  );
}
