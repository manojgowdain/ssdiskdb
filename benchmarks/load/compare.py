"""Compare two measured load matrices using their observed run-to-run ranges."""
import argparse
import json
from pathlib import Path
from statistics import median


def groups(data):
    result = {}
    for row in data["rows"]:
        key = tuple(row[name] for name in ("durability", "transport", "clients", "operation"))
        result.setdefault(key, []).append(row)
    return result


def compare(before, after):
    if (before["hardware"], before["logicalCores"], before["duration"], before["schema"]) != (after["hardware"], after["logicalCores"], after["duration"], after["schema"]):
        raise ValueError("Hardware, measurement duration and configuration schema must match")
    old, new = groups(before), groups(after)
    lines = ["| Durability | Transport | Clients | Operation | Baseline req/s | Candidate req/s | Ratio | Disjoint ranges | Baseline p99 ms | Candidate p99 ms |",
             "|---|---|---:|---|---:|---:|---:|---|---:|---:|"]
    gains = losses = overlap = 0
    for key in sorted(old.keys() & new.keys()):
        a = [row["opsPerSecond"] for row in old[key]]
        b = [row["opsPerSecond"] for row in new[key]]
        if len(a) != before["repetitions"] or len(b) != after["repetitions"]:
            raise ValueError(f"Incomplete repetitions for {key}")
        if min(b) > max(a):
            direction = "gain"
            gains += 1
        elif max(b) < min(a):
            direction = "loss"
            losses += 1
        else:
            direction = "overlap"
            overlap += 1
        p99_old = median(row["p99Ms"] for row in old[key])
        p99_new = median(row["p99Ms"] for row in new[key])
        lines.append(f"| {' | '.join(map(str, key))} | {median(a):.0f} | {median(b):.0f} | {median(b)/median(a):.2f}x | {direction} | {p99_old:.2f} | {p99_new:.2f} |")
    if not gains + losses + overlap:
        raise ValueError("No matching benchmark rows")
    lines += ["", f"Disjoint throughput ranges: {gains} gains, {losses} losses, {overlap} overlapping. Overlap means an effect cannot be separated from run-to-run spread by this comparison.", ""]
    return "\n".join(lines)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("baseline", type=Path)
    parser.add_argument("candidate", type=Path)
    args = parser.parse_args()
    print(compare(json.loads(args.baseline.read_text(encoding="utf-8")), json.loads(args.candidate.read_text(encoding="utf-8"))))
