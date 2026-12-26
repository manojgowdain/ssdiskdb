// Answers "ping" for every app: the Python and Go clients can publish and request, but not subscribe.
import { connect } from "@manojgowdain/ssdiskdb";
for (const app of ["node", "python", "go"]) {
  const db = await connect(`ssdiskdb://${process.env[app.toUpperCase() + "_KEY"]}@localhost:8972/${app}-app`);
  await db.subscribe("ping", (message, subject, replyTo) => { if (replyTo) void db.publish(replyTo, `pong ${message}`); });
}
console.log("ready");
