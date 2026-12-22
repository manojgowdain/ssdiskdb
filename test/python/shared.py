import os, sys, json
from pathlib import Path
import ssdiskdb
for l in (Path(__file__).resolve().parent.parent / ".env").read_text().splitlines():
    k, _, v = l.partition("="); os.environ.setdefault(k, v)
db = ssdiskdb.connect(f"ssdiskdb://{os.environ['SSDISKDB_API_KEY']}@127.0.0.1:8971/{os.environ['SSDISKDB_SERVER_ID']}", transport="http")
if sys.argv[1] == "write":
    db.set("e2e:shared:from-python", {"lang": "python", "n": 42}); print("python wrote")
else:
    for k in ["from-go", "from-python", "from-node", "from-redis"]:
        print(f"python read e2e:shared:{k} = {json.dumps(db.get('e2e:shared:' + k))}")
