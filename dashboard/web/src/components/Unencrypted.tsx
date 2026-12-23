import { Notice } from "./Notice";

/** True when what is typed on this page crosses a network unencrypted. */
export function unencrypted({ protocol, hostname }: { protocol: string; hostname: string }): boolean {
  return protocol === "http:" && !/^(localhost|127(\.\d+){3}|\[::1\])$|\.localhost$/.test(hostname);
}

export function Unencrypted() {
  if (!unencrypted(window.location)) return null;
  return <Notice kind="error">This page is not encrypted: others on this network could read your password. Start the dashboard with <code>--tls-self-signed</code> and open it with <code>https://</code>.</Notice>;
}
