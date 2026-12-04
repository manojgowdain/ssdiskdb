import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, type PubSubMessage } from "../api";
import { Notice } from "../components/Notice";
import { canWrite, errorText, useLoader, useSession } from "../session";

/** Messages kept on screen; older ones drop off the end. */
const KEEP = 200;
const CHANNELS_REFRESH_MS = 5_000;

type StreamState = "connecting" | "live" | "reconnecting" | "closed" | "paused";

const STATE_TEXT: Record<StreamState, string> = {
  connecting: "Connecting…",
  live: "Live",
  reconnecting: "Reconnecting…",
  closed: "Disconnected",
  paused: "Paused"
};

function clock(at: number): string {
  return new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function PubSub() {
  const { session } = useSession();
  if (session.remote) {
    return (
      <Notice kind="info">
        Pub/Sub runs inside the server process: messages go only to listeners in the same process. It is
        unavailable over a remote connection. Open the dashboard of the server itself to watch its messages.
      </Notice>
    );
  }
  return <LivePubSub writable={canWrite(session.role)} />;
}

function LivePubSub({ writable }: { writable: boolean }) {
  const [draft, setDraft] = useState("*");
  const [pattern, setPattern] = useState("*");
  const [paused, setPaused] = useState(false);
  const [state, setState] = useState<StreamState>("connecting");
  const [messages, setMessages] = useState<Array<PubSubMessage & { id: number }>>([]);
  const nextId = useRef(0);
  const channels = useLoader(() => api.pubsubChannels(), []);

  useEffect(() => {
    const timer = window.setInterval(channels.reload, CHANNELS_REFRESH_MS);
    return () => window.clearInterval(timer);
  });

  useEffect(() => {
    if (paused) {
      setState("paused");
      return;
    }
    setState("connecting");
    const stream = new EventSource(api.pubsubEventsUrl(pattern));
    stream.onopen = () => setState("live");
    stream.onerror = () => setState(stream.readyState === EventSource.CLOSED ? "closed" : "reconnecting");
    stream.onmessage = (event) => {
      const message = JSON.parse(event.data) as PubSubMessage;
      setState("live");
      setMessages((current) => [{ ...message, id: nextId.current++ }, ...current].slice(0, KEEP));
    };
    return () => stream.close();
  }, [pattern, paused]);

  const watch = (event: FormEvent) => {
    event.preventDefault();
    setPattern(draft.trim() || "*");
  };

  return (
    <div className="pubsub">
      <p className="muted small pubsub-intro">
        Messages published on this server appear here as they happen: from the Publish form, the RESP listener's
        PUBLISH command, or application code in the same process. Remote HTTP and gRPC clients can't publish.
      </p>

      <form className="toolbar" onSubmit={watch} role="search">
        <label className="inline-label">Pattern
          <input value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={256} placeholder="*" />
        </label>
        <button type="submit">Watch</button>
        <button type="button" className="ghost" onClick={() => setPaused(!paused)}>{paused ? "Resume" : "Pause"}</button>
        <button type="button" className="ghost" onClick={() => setMessages([])} disabled={messages.length === 0}>Clear</button>
        <span className="spacer" />
        <span className="live small">
          <span className={state === "live" ? "live-dot" : "live-dot paused"} aria-hidden="true" />
          {STATE_TEXT[state]} <span className="muted">· {messages.length} message{messages.length === 1 ? "" : "s"}</span>
        </span>
      </form>

      <div className="pubsub-grid">
        <section className="panel">
          <div className="panel-head">
            <h2>Messages</h2>
            <span className="muted small">Watching <code>{pattern}</code>; newest first, last {KEEP} kept</span>
          </div>
          <div className="table-wrap pubsub-feed">
            <table aria-label="Messages">
              <thead><tr><th>Time</th><th>Channel</th><th>Message</th></tr></thead>
              <tbody>
                {messages.map((item) => (
                  <tr key={item.id}>
                    <td className="muted nowrap">{clock(item.at)}</td>
                    <td className="mono nowrap">{item.channel}</td>
                    <td className="mono pubsub-message" title={item.message}>{item.message}</td>
                  </tr>
                ))}
                {messages.length === 0 && (
                  <tr><td colSpan={3} className="muted">Waiting for messages on channels matching <code>{pattern}</code>…</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <div className="pubsub-side">
          {writable && <Publish />}
          <section className="panel">
            <div className="panel-head"><h2>Channels</h2></div>
            <Notice kind="error">{channels.error}</Notice>
            {channels.data && channels.data.length > 0 && (
              <ul className="channel-list" aria-label="Channels">
                {channels.data.map((item) => (
                  <li key={item.channel}>
                    <span className="mono">{item.channel}</span>
                    <span className="muted small">{item.subscribers} subscriber{item.subscribers === 1 ? "" : "s"}</span>
                  </li>
                ))}
              </ul>
            )}
            {channels.data && channels.data.length === 0 && <p className="muted small">No channel has a subscriber right now.</p>}
            <p className="muted small panel-note">Channels with at least one subscriber. Pattern subscriptions, like this page's, aren't listed.</p>
          </section>
        </div>
      </div>
    </div>
  );
}

function Publish() {
  const [channel, setChannel] = useState("");
  const [message, setMessage] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSending(true);
    setResult(null);
    setError(null);
    try {
      const { receivers } = await api.publish(channel, message);
      setResult(`Published to ${channel}: ${receivers} listener${receivers === 1 ? "" : "s"} received it.`);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="panel">
      <div className="panel-head"><h2>Publish</h2></div>
      <form className="stack" onSubmit={submit}>
        <label>Channel<input value={channel} onChange={(event) => setChannel(event.target.value)} maxLength={256} required /></label>
        <label>Message<textarea value={message} onChange={(event) => setMessage(event.target.value)} rows={3} /></label>
        <div className="toolbar">
          <button type="submit" disabled={sending || !channel}>Publish</button>
        </div>
        <Notice kind="success">{result}</Notice>
        <Notice kind="error">{error}</Notice>
        <p className="muted small">The count includes pattern listeners, such as a dashboard watching this channel.</p>
      </form>
    </section>
  );
}
