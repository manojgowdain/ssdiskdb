import { useState, type FormEvent } from "react";
import { api, type Subaccount } from "../api";
import { EmptyState } from "../components/Feedback";
import { ConfirmDialog } from "../components/Modal";
import { Notice } from "../components/Notice";
import { errorText, useLoader } from "../session";

export function Accounts() {
  const { data: accounts, error, reload } = useLoader(() => api.subaccounts(), []);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<Subaccount["role"]>("junior");
  const [adminPassword, setAdminPassword] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Subaccount | null>(null);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    setFailure(null);
    try {
      await api.createSubaccount(username.trim(), password, role, adminPassword);
      setMessage(`Created ${role} account ${username.trim()}.`);
      setUsername(""); setPassword(""); setAdminPassword("");
      reload();
    } catch (problem) {
      setFailure(errorText(problem));
    }
  };

  return (
    <section className="stack">
      <p className="muted"><strong>Senior</strong> accounts can change data and allowed servers. <strong>Junior</strong> accounts are read-only.</p>
      <form className="grid-form" onSubmit={create}>
        <label>Username<input value={username} onChange={(event) => setUsername(event.target.value)} required autoComplete="off" /></label>
        <label>Password<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={8} autoComplete="new-password" /></label>
        <label>Role
          <select value={role} onChange={(event) => setRole(event.target.value as Subaccount["role"])}>
            <option value="junior">junior (read-only)</option>
            <option value="senior">senior</option>
          </select>
        </label>
        <label>Your admin password<input type="password" value={adminPassword} onChange={(event) => setAdminPassword(event.target.value)} required autoComplete="current-password" /></label>
        <button type="submit">Create account</button>
      </form>
      <Notice kind="success">{message}</Notice>
      <Notice kind="error">{failure ?? error}</Notice>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Username</th><th>Role</th><th>Created</th><th aria-label="Actions" /></tr></thead>
          <tbody>
            {(accounts ?? []).map((account) => (
              <tr key={account.username}>
                <td>{account.username}</td>
                <td><span className={`badge role-${account.role}`}>{account.role}</span></td>
                <td className="muted">{new Date(account.createdAt).toLocaleString()}</td>
                <td className="actions"><button type="button" className="ghost danger" onClick={() => setRemoving(account)}>Remove</button></td>
              </tr>
            ))}
            {accounts && accounts.length === 0 && <tr><td colSpan={4}><EmptyState icon="accounts" title="Only you can sign in">Create an account above for each person on your team.</EmptyState></td></tr>}
          </tbody>
        </table>
      </div>
      {removing && (
        <ConfirmDialog title="Remove account" confirmLabel="Remove" danger passwordLabel="Your admin password" onClose={() => setRemoving(null)}
          message={<p>Remove <strong>{removing.username}</strong>? They can no longer sign in.</p>}
          onConfirm={async (adminPasswordValue) => { await api.deleteSubaccount(removing.username, adminPasswordValue); setMessage(`Removed ${removing.username}.`); reload(); }} />
      )}
    </section>
  );
}
