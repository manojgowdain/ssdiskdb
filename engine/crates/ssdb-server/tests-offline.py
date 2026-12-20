"""Offline CLI checks on copies of the frozen 0.5 corpus."""
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import tempfile

root=Path(__file__).resolve().parents[3]
exe=root/"engine/target/debug"/("ssdiskdb-server.exe" if os.name=="nt" else "ssdiskdb-server")
corpus=root/"conformance/corpus"
backups=corpus/"backups"
node=os.environ.get("SSDB_TEST_NODE20","node")
helpers=runpy.run_path(str(Path(__file__).with_name("tests-resp-transports.py")),run_name="helpers")
def command(*args,success=True,env=None):
    r=subprocess.run([str(exe),*map(str,args)],capture_output=True,text=True,env=env)
    assert (r.returncode==0)==success,(args,r.stdout,r.stderr)
    return r
def dump(folder):
    text=subprocess.check_output([node,str(corpus/"dump-corpus.cjs"),str(folder)],text=True)
    return dict(line.split("\t") for line in text.splitlines())
def data(rows):
    return {k:v for k,v in rows.items() if not bytes.fromhex(k).startswith(b"config:")}
reference=dict(line.split("\t") for line in (corpus/"v0.5-full.dump").read_text().splitlines())
expected=data(reference)
# The source contains stale rate-limit TTL rows. Backups exclude indexes and
# restore regenerates only the entries matching the primary record's expiry.
for raw_key in list(expected):
    key=bytes.fromhex(raw_key)
    if key.startswith(b"ttl/"):
        _,at,primary=key.split(b"/",2)
        record=bytes.fromhex(reference.get(primary.hex(),""))
        if not record.startswith(b"\x01") or len(record)<9 or int(at)!=int.from_bytes(record[1:9],"big"):
            del expected[raw_key]

with tempfile.TemporaryDirectory(prefix="ssdb-offline-") as directory:
    folder=Path(directory)
    damaged=folder/"damaged"
    shutil.copytree(corpus/"v0.5-full",damaged)
    # Damage only the copied LevelDB metadata. The original corpus is never opened.
    for entry in damaged.iterdir():
        if entry.name=="CURRENT" or entry.name.startswith("MANIFEST-"):
            entry.unlink()
    command("repair","--path",damaged)
    assert dump(damaged)==reference,"Repair did not reproduce the original raw data"
    print("Repaired damaged corpus: raw LevelDB dump matches byte for byte.")
    restored=folder/"restored"
    result=command("restore","--path",restored,backups/"v0.5-full.plain.ssdbak")
    assert json.loads(result.stdout)["restored"]>0
    assert data(dump(restored))==expected,"Restore did not reproduce data and derived indexes"
    print("Plain corpus restored, data and live derived index bytes match; stale TTL rows omitted.")
    encrypted=folder/"encrypted"
    env=dict(os.environ,SSDISKDB_BACKUP_PASSPHRASE="ssdiskdb-corpus-passphrase-v1")
    command("restore","--path",encrypted,backups/"v0.5-full.encrypted.ssdbak",env=env)
    assert data(dump(encrypted))==expected
    invalid=folder/"invalid"
    command("restore","--path",invalid,backups/"v0.5-full.encrypted.ssdbak",env=dict(env,SSDISKDB_BACKUP_PASSPHRASE="wrong"),success=False)
    assert not invalid.exists()
    with helpers["server"](restored) as (ports,token):
        rejected=command("repair","--path",restored,success=False)
        assert "must be stopped" in rejected.stderr
        command("restore","--path",restored,backups/"v0.5-full.plain.ssdbak",success=False)
        health=helpers["rpc"](ports,token,"Health")
        assert json.loads(health["json"])["status"]=="ok"
    assert data(dump(restored))==expected
    print("Encrypted restore and wrong-passphrase validation passed; active folder repair/restore refused.")
