import { useState } from "react";
import { Snippet } from "../components/Feedback";
import { useSession } from "../session";
import { snippetGroups } from "../snippets";

export function Connect() {
  const { session } = useSession();
  const groups = snippetGroups(window.location);
  const [chosen, setChosen] = useState(groups[0].id);
  const group = groups.find(({ id }) => id === chosen) ?? groups[0];
  return (
    <div className="overview">
      <section className="panel">
        <div className="panel-head"><h2>Before you start</h2></div>
        <p className="readable">
          An app that connects to this server needs a server ID and an API key. {session.remote
            ? "Ask whoever runs this server for them."
            : <>Create them under <a href="#/servers">Allowed servers</a>.</>}{" "}
          Then replace <code>&lt;api-key&gt;</code> and <code>&lt;server-id&gt;</code> in the code below. Each server ID has its own keys and can't see anyone else's. Redis libraries sign in with the same two.
        </p>
      </section>
      <div className="tabs" role="group" aria-label="Language">
        {groups.map(({ id, label }) => <button key={id} type="button" aria-pressed={id === group.id} onClick={() => setChosen(id)}>{label}</button>)}
      </div>
      <section className="stack" aria-label={group.label}>
        <p className="muted readable">{group.note}</p>
        {group.snippets.map((snippet) => <Snippet key={snippet.title} {...snippet} />)}
      </section>
    </div>
  );
}
