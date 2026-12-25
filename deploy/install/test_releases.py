"""Turns the archives in <folder>/download/v*/ into a release server's folder for the installer
tests, and prints the newest release: checksums, 'latest', and v9.9.9 with a wrong checksum.

  python deploy/install/test_releases.py releases
"""
import hashlib
from pathlib import Path
import sys

folder = Path(sys.argv[1])
newer = ""
for release in sorted((folder / "download").glob("v*")):
    sums = "".join(f"{hashlib.sha256(file.read_bytes()).hexdigest()}  {file.name}\n" for file in sorted(release.glob("ssdiskdb-*")))
    if release.name == "v9.9.9":
        sums = "".join("00000000" + line[8:] for line in sums.splitlines(keepends=True))
    elif not release.name.endswith("-older"):
        newer = release.name[1:]
        (folder / "latest/download").mkdir(parents=True, exist_ok=True)
        (folder / "latest/download/SHA256SUMS").write_bytes(sums.encode())
    (release / "SHA256SUMS").write_bytes(sums.encode())
print(newer)
