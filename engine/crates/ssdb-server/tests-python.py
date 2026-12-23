"""Run the existing Python SDK integration suite against a disposable Rust server."""
import os
from pathlib import Path
import re
import signal
import shutil
import sqlite3
from contextlib import closing
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[3]
exe = root / "engine" / "target" / "debug" / ("ssdiskdb-server.exe" if os.name == "nt" else "ssdiskdb-server")
with tempfile.TemporaryDirectory(prefix="ssdb-rust-python-") as folder:
    config = Path(folder) / "ssdiskdb-config.sqlite"
    shutil.copyfile(root / "conformance/corpus/sqlite/v0.5-config.sqlite", config)
    with closing(sqlite3.connect(config)) as db:
        db.executemany("INSERT INTO servers VALUES (?, ?, 'allowed', 1)",
                       [(name, "python-sdk-test-key") for name in ("python-test", "python-other")])
        db.commit()
    process = subprocess.Popen(
        [str(exe), "--path", folder, "--host", "127.0.0.1", "--port", "0"],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0,
    )
    try:
        line = next(line for line in process.stdout if "SSDiskDB engine started" in line)
        port = re.search(r"127\.0\.0\.1:(\d+)", line).group(1)
        env = os.environ.copy()
        env["SSDISKDB_TEST_URL"] = f"ssdiskdb://python-sdk-test-key@127.0.0.1:{port}/python-test"
        env["PYTHONPATH"] = os.pathsep.join([str(root / "python-sdk/src"), str(root / "engine/target/python-test-deps"), env.get("PYTHONPATH", "")])
        result = subprocess.run([sys.executable, "-m", "pytest", str(root / "python-sdk/tests/test_integration.py"), "-q", "-p", "no:cacheprovider"], env=env)
        sys.exit(result.returncode)
    finally:
        if process.poll() is None:
            process.send_signal(signal.CTRL_BREAK_EVENT if os.name == "nt" else signal.SIGTERM)
            try:
                process.communicate(timeout=20)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()

