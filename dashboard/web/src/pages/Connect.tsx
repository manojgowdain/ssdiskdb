import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { api } from "../api";
import { CopyButton, Snippet } from "../components/Feedback";
import { Notice } from "../components/Notice";
import { errorText, useLoader, useSession } from "../session";
import {
  buildTarget, connectionStrings, KEY_PLACEHOLDER, snippetGroups,
  type ConnectionInfo, type ConnectionSettings, type Target
} from "../snippets";

const HTTPS_CHOICES: Array<{ value: ConnectionSettings["https"]; label: string; hint: string }> = [
  { value: "proxy", label: "A proxy in front", hint: "Cloudflare, NGINX, Caddy or a cloud load balancer answers HTTPS and forwards to this server's port." },
  { value: "server", label: "This server", hint: "SSDiskDB serves HTTPS itself with the certificate below, or --tls-key and --tls-cert." },
  { value: "none", label: "No HTTPS", hint: "Plain HTTP: only on this machine or a private network." }
];

/** One address to copy: a label, the value, and a copy button. */
function AddressRow({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="address-row">
      <dt>{label}</dt>
      <dd>
        <code className="address-value">{value}</code>
        <CopyButton text={value} name={`Copy ${label}`} compact />
      </dd>
      {hint && <dd className="muted small address-hint">{hint}</dd>}
    </div>
  );
}

function Addresses({ target }: { target: Target }) {
  const strings = connectionStrings(target);
  return (
    <>
      <p className="muted small">
        Each connection string below reaches the same keys with the same server ID and API key, over a different transport.
        Your app needs <strong>only one</strong>: pick the one your network lets through. HTTPS works almost everywhere, even
        behind Cloudflare; gRPC and Redis need their own ports open.
      </p>
      <dl className="addresses">
        <AddressRow label="Engine address (for apps)" value={target.httpBase} hint={`Applications connect to the engine here (HTTP API: ${target.httpBase}/v1).`} />
        {target.dashboardUrl && (
          <AddressRow label="Dashboard address (for operators)" value={target.dashboardUrl} hint="Where you open this web dashboard. Do not point application SDKs at the dashboard port." />
        )}
        {strings.map((entry) => (
          <AddressRow key={entry.id} label={`SSDiskDB URL · ${entry.transport}`} value={entry.value} hint={`${entry.clients}. ${entry.note}`} />
        ))}
        {!target.redis && <div className="address-row"><dt>SSDiskDB URL · Redis protocol (RESP)</dt><dd className="muted">The Redis port is off. See the Redis libraries tab to open it.</dd></div>}
        <AddressRow label="HTTP API base" value={`${target.httpBase}/v1`} hint={`For curl and any HTTP library. Sign in as ${target.serverId} with the API key (Basic auth, or Authorization: Bearer <api-key> with X-Server-Id).`} />
        {target.grpc && <AddressRow label="gRPC address" value={target.grpc.target} hint={`For gRPC stubs in any language, generated from proto/ssdiskdb.proto. ${target.grpc.tls ? "Over TLS." : "Without TLS."}`} />}
      </dl>
      <details className="muted small">
        <summary>Which one should I use?</summary>
        <ul>
          <li><strong>{target.secure ? "HTTPS" : "HTTP"}</strong> (<code>{target.secure ? "ssdiskdb+https://" : "ssdiskdb://"}</code>): the default. Every client (Node.js, Python, Go, CLI) speaks it, and proxies, load balancers and firewalls let it through.</li>
          <li><strong>gRPC</strong> (<code>ssdiskdb+grpc://</code>): Node.js only, or gRPC stubs in other languages. Use it when the gRPC port is reachable and you want long-lived HTTP/2 connections and server streaming.</li>
          <li><strong>Redis protocol</strong> (<code>redis://</code> or <code>rediss://</code>): for code that already uses a Redis library. It also carries Pub/Sub, which HTTP and gRPC don't.</li>
          <li>Python and Go accept only <code>ssdiskdb://</code> and <code>ssdiskdb+https://</code>. Always write the port, such as <code>:443</code>: without one, they use 8971.</li>
        </ul>
      </details>
    </>
  );
}

function PublicAddress({ info, onSaved }: { info: ConnectionInfo; onSaved: (info: ConnectionInfo) => void }) {
  const group = useId();
  const [draft, setDraft] = useState<ConnectionSettings>(info.settings);
  const [message, setMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setDraft(info.settings), [info.settings]);
  const set = (change: Partial<ConnectionSettings>) => setDraft((current) => ({ ...current, ...change }));
  const number = (value: string) => (value.trim() ? Number(value) : undefined);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setFailure(null);
    setMessage(null);
    try {
      onSaved(await api.saveConnection(draft));
      setMessage("Saved. Every address and code sample on this page now uses it.");
    } catch (problem) {
      setFailure(errorText(problem));
    } finally {
      setBusy(false);
    }
  };

  const disabled = !info.canEdit;
  return (
    <section className="panel" aria-labelledby={`${group}-title`}>
      <div className="panel-head">
        <h2 id={`${group}-title`}>Public address</h2>
        <span className="muted small">{info.canEdit ? "The address apps outside this machine use." : "Only the administrator can change this."}</span>
      </div>
      <form className="stack" onSubmit={save}>
        <div className="grid-form">
          <label>Domain or IP address
            <input
              placeholder={window.location.hostname}
              value={draft.domain ?? ""}
              onChange={(event) => set({ domain: event.target.value || undefined })}
              disabled={disabled}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <label>Public port
            <input
              inputMode="numeric"
              placeholder={draft.https === "proxy" ? "443" : String(info.listeners.dashboard?.port ?? 8971)}
              value={draft.publicPort ?? ""}
              onChange={(event) => set({ publicPort: number(event.target.value) })}
              disabled={disabled}
            />
          </label>
        </div>
        <fieldset className="choices">
          <legend>Who serves HTTPS?</legend>
          <div className="choice-row">
            {HTTPS_CHOICES.map((choice) => (
              <label key={choice.value} className="choice">
                <input type="radio" name={`${group}-https`} checked={draft.https === choice.value} onChange={() => set({ https: choice.value })} disabled={disabled} />
                <span>{choice.label}</span>
              </label>
            ))}
          </div>
          <p className="muted small hint">{HTTPS_CHOICES.find((choice) => choice.value === draft.https)?.hint}</p>
        </fieldset>
        <details>
          <summary>Redis and gRPC addresses</summary>
          <p className="muted small">Leave empty to use the domain above with the real ports. Set them when Redis or gRPC go through a different host or a TCP proxy.</p>
          <div className="grid-form">
            <label>Redis host
              <input value={draft.redisHost ?? ""} placeholder={draft.domain || "localhost"} onChange={(event) => set({ redisHost: event.target.value || undefined })} disabled={disabled} spellCheck={false} />
            </label>
            <label>Redis port
              <input inputMode="numeric" value={draft.redisPort ?? ""} placeholder={String(info.listeners.resp?.port ?? 6379)} onChange={(event) => set({ redisPort: number(event.target.value) })} disabled={disabled} />
            </label>
            <label>gRPC host
              <input value={draft.grpcHost ?? ""} placeholder={draft.domain || window.location.hostname} onChange={(event) => set({ grpcHost: event.target.value || undefined })} disabled={disabled} spellCheck={false} />
            </label>
          </div>
        </details>
        {info.canEdit && <div className="toolbar"><button type="submit" disabled={busy}>{busy ? "Saving…" : "Save address"}</button></div>}
        <Notice kind="success">{message}</Notice>
        <Notice kind="error">{failure}</Notice>
      </form>
      <details className="panel-note">
        <summary>How to put SSDiskDB on your own domain</summary>
        <ol className="readable small">
          <li>Point a DNS record (A or AAAA, or a CNAME) for your domain, for example <code>db.example.com</code>, at this server's public IP address.</li>
          <li>Choose who serves HTTPS. Behind a proxy, forward <code>https://db.example.com</code> to <code>http://127.0.0.1:{info.listeners.dashboard?.port ?? 8971}</code>; with Cloudflare, set SSL to <em>Full</em>. Without one, upload a certificate below and open port {info.listeners.dashboard?.port ?? 8971} in the firewall.</li>
          <li>Start the server so it accepts outside connections: <code>ssdiskdb service install --host 0.0.0.0</code>, or <code>--host 0.0.0.0</code> on <code>ssdiskdb start</code>. Skip this step behind a proxy on the same machine.</li>
          <li>Enter the domain here and save. Every address and code sample on this page follows.</li>
        </ol>
      </details>
    </section>
  );
}

function readPem(file: File | undefined): Promise<string> {
  if (!file) return Promise.reject(new Error("Choose both files"));
  if (file.size > 60 * 1024) return Promise.reject(new Error(`${file.name} is too large for a PEM file`));
  return file.text();
}

function Certificate({ info, onChanged }: { info: ConnectionInfo; onChanged: (info: ConnectionInfo) => void }) {
  const group = useId();
  const [certFile, setCertFile] = useState<File>();
  const [keyFile, setKeyFile] = useState<File>();
  const [message, setMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const { tls } = info;
  const uploaded = tls.uploaded;

  const run = async (action: () => Promise<ConnectionInfo>, done: (result: ConnectionInfo) => string) => {
    setBusy(true);
    setFailure(null);
    setMessage(null);
    try {
      const result = await action();
      onChanged(result);
      setMessage(done(result));
      setCertFile(undefined);
      setKeyFile(undefined);
      setFormKey((value) => value + 1);
    } catch (problem) {
      setFailure(errorText(problem));
    } finally {
      setBusy(false);
    }
  };

  const upload = (event: FormEvent) => {
    event.preventDefault();
    void run(
      async () => api.uploadCertificate(await readPem(certFile), await readPem(keyFile)),
      (result) => result.applied === "now"
        ? "Uploaded. HTTPS uses the new certificate now; gRPC switches at the next restart."
        : "Uploaded. Restart SSDiskDB to serve HTTPS with it: ssdiskdb service restart."
    );
  };

  return (
    <section className="panel" aria-labelledby={`${group}-title`}>
      <div className="panel-head">
        <h2 id={`${group}-title`}>HTTPS certificate</h2>
        <span className={`badge ${tls.active ? "" : "warn"}`}>{tls.active ? (tls.source === "flags" ? "HTTPS on (--tls-cert)" : "HTTPS on") : "HTTPS off"}</span>
      </div>
      <p className="muted readable">
        Upload a PEM certificate and its private key, for example from Let's Encrypt (<code>fullchain.pem</code> and <code>privkey.pem</code>)
        or a Cloudflare origin certificate. They are kept in the database folder and used every time SSDiskDB starts, for the dashboard,
        the HTTP API and gRPC. You don't need one when a proxy in front serves HTTPS.
      </p>
      {uploaded && (
        <dl className="facts panel-note">
          <div><dt>Names</dt><dd className="mono">{uploaded.names.join(", ") || uploaded.subject}</dd></div>
          <div><dt>Issued by</dt><dd>{uploaded.selfSigned ? "Itself (self-signed)" : uploaded.issuer.replace(/^.*CN=/, "")}</dd></div>
          <div><dt>Valid until</dt><dd className={uploaded.expired ? "danger-text" : undefined}>{new Date(uploaded.validTo).toLocaleDateString()}{uploaded.expired ? " (expired)" : ""}</dd></div>
        </dl>
      )}
      {tls.coversDomain === false && <Notice kind="error">This certificate doesn't cover {info.settings.domain}. Browsers and clients will refuse it for that domain.</Notice>}
      {uploaded?.selfSigned && <Notice kind="info">A self-signed certificate encrypts the connection, but every client must be told to trust it (Python: ssl_context; Go: WithTLSConfig; Node: grpcTls with the CA).</Notice>}
      {tls.restartNeeded && <Notice kind="info">Restart SSDiskDB to apply this: <code>ssdiskdb service restart</code>, or stop and run <code>ssdiskdb start</code> again.</Notice>}
      {tls.source === "flags" && uploaded && <Notice kind="info">This server was started with --tls-key and --tls-cert, which win over the uploaded certificate.</Notice>}
      {info.canEdit && (
        <form key={formKey} className="stack panel-note" onSubmit={upload}>
          <div className="grid-form">
            <label>Certificate (.pem, .crt)
              <input type="file" accept=".pem,.crt,.cer,application/x-pem-file" onChange={(event) => setCertFile(event.target.files?.[0])} />
            </label>
            <label>Private key (.pem, .key)
              <input type="file" accept=".pem,.key,application/x-pem-file" onChange={(event) => setKeyFile(event.target.files?.[0])} />
            </label>
          </div>
          <div className="toolbar">
            <button type="submit" disabled={busy || !certFile || !keyFile}>{busy ? "Checking…" : uploaded ? "Replace certificate" : "Upload certificate"}</button>
            {uploaded && (
              <button type="button" className="ghost danger" disabled={busy} onClick={() => run(() => api.removeCertificate(), () => "Removed. HTTPS stops at the next restart.")}>
                Remove
              </button>
            )}
          </div>
          <p className="muted small">The key is checked against the certificate before anything is saved. Upload it over HTTPS or from the server's own machine.</p>
        </form>
      )}
      <Notice kind="success">{message}</Notice>
      <Notice kind="error">{failure}</Notice>
    </section>
  );
}

export function Connect() {
  const { session } = useSession();
  const local = !session.remote;
  const { data: loaded, error } = useLoader(() => (local ? api.connection() : Promise.resolve(null)), [local]);
  const { data: servers } = useLoader(() => (local ? api.servers() : Promise.resolve([])), [local]);
  const [info, setInfo] = useState<ConnectionInfo | null>(null);
  useEffect(() => { if (loaded) setInfo(loaded); }, [loaded]);
  const [serverId, setServerId] = useState<string>("");
  const [fillKey, setFillKey] = useState(false); // keys stay off the screen until asked for
  useEffect(() => {
    if (!serverId && servers && servers.length > 0) setServerId(servers[0].address);
  }, [servers, serverId]);

  const chosen = servers?.find((server) => server.address === serverId);
  const keyVisible = Boolean(chosen && !chosen.apiKey.startsWith("•"));
  const target = useMemo(
    () => buildTarget(window.location, info, { serverId: chosen?.address, apiKey: keyVisible && fillKey ? chosen!.apiKey : undefined }),
    [info, chosen, keyVisible, fillKey]
  );
  const groups = snippetGroups(target);
  const [tab, setTab] = useState(groups[0].id);
  const group = groups.find(({ id }) => id === tab) ?? groups[0];

  return (
    <div className="overview">
      <section className="panel">
        <div className="panel-head">
          <h2>Your connection</h2>
          {local && servers && servers.length > 0 && (
            <div className="toolbar">
              <label className="inline-label">Server ID
                <select value={serverId} onChange={(event) => setServerId(event.target.value)}>
                  {servers.map((server) => <option key={server.address} value={server.address}>{server.address}</option>)}
                </select>
              </label>
              {keyVisible && (
                <label className="inline-label">
                  <input type="checkbox" checked={fillKey} onChange={(event) => setFillKey(event.target.checked)} /> Fill in the API key
                </label>
              )}
            </div>
          )}
        </div>
        {local && servers && servers.length === 0 && (
          <Notice kind="info">No app is registered yet. Add one under <a href="#/servers">Allowed servers</a> (or run <code>ssdiskdb server add my-app</code>), then come back: its real address appears here.</Notice>
        )}
        {!local && <p className="muted readable">You are signed in to a remote namespace. Ask whoever runs that server for its server ID and API key.</p>}
        {local && chosen && !keyVisible && <p className="muted readable">Only the administrator can see API keys; replace <code>{KEY_PLACEHOLDER}</code> with the key you were given.</p>}
        {keyVisible && fillKey && <p className="muted small">These addresses contain the API key for <strong>{chosen!.address}</strong>. Treat them like a password: keep them in environment variables, not in Git.</p>}
        <Addresses target={target} />
        <Notice kind="error">{error}</Notice>
      </section>

      <div className="tabs" role="group" aria-label="Language">
        {groups.map(({ id, label }) => <button key={id} type="button" aria-pressed={id === group.id} onClick={() => setTab(id)}>{label}</button>)}
      </div>
      <section className="stack" aria-label={group.label}>
        <p className="muted readable">{group.note}</p>
        {group.snippets.map((snippet) => <Snippet key={snippet.title} {...snippet} />)}
      </section>

      {local && info && <PublicAddress info={info} onSaved={setInfo} />}
      {local && info && <Certificate info={info} onChanged={setInfo} />}
    </div>
  );
}
