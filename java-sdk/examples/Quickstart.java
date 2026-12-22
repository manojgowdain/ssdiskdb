import io.github.manojgowdain.ssdiskdb.SSDiskDB;
import io.github.manojgowdain.ssdiskdb.SetOptions;
import java.time.Duration;

/** Set SSDISKDB_URL to ssdiskdb://<api-key>@localhost:8972/<server-id> and run this with the client on the class path. */
public class Quickstart {
    public static void main(String[] args) {
        try (SSDiskDB db = SSDiskDB.connect(System.getenv("SSDISKDB_URL"))) {
            System.out.println("connected to SSDiskDB " + db.serverVersion().orElse("before 1.0"));
            db.set("example:greeting", "hello", SetOptions.create().ttl(Duration.ofMinutes(1)));
            System.out.println(db.get("example:greeting").orElseThrow() + ", expires in " + db.ttl("example:greeting").orElseThrow());
            System.out.println("visit number " + db.incr("example:visits"));
        }
    }
}
