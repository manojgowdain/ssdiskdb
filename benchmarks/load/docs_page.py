#!/usr/bin/env python3
"""Writes the numbers and charts of the website page content/architecture/benchmarks.md (ssdiskdb/website) from benchmarks/results-2.json.

  python benchmarks/load/docs_page.py          # write them
  python benchmarks/load/docs_page.py --check  # fail when the page is out of date

The text between the `<!-- results -->` markers is generated, and so are the charts in
static/images/benchmarks/ there. The rest of the page is written by hand.
"""
import json
import os
import statistics
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from versus import ENGINES, OPS, ROOT, summary  # noqa: E402

# A checkout of ssdiskdb/website
WEBSITE = Path(os.environ.get("SSDISKDB_WEBSITE") or ROOT.parent / "ssdiskdb-website").resolve()
PAGE = WEBSITE / "content/architecture/benchmarks.md"
CHARTS = WEBSITE / "static/images/benchmarks"
BEGIN, END = "<!-- results -->", "<!-- /results -->"
COLORS = {"node": "#c96b1c", "rust": "#257de0"}
NAMES = {"node": "0.5 (Node.js)", "rust": "1.0 (Rust)"}
CONNECTIONS = 64


def pick(entries, transport, clients):
    found = {e["operation"]: e for e in entries if e["transport"] == transport and e["clients"] == clients}
    return [found[op] for op in OPS if op in found]


def chart(entries, title):
    """Horizontal bars, one pair for each operation. A picture with its own white background, readable in both themes."""
    left, right, top, bar, band = 170, 70, 76, 12, 40
    width, height = 760, top + band * len(entries) + 34
    most = max(e[k]["ops"] for e in entries for k in ENGINES)
    step = next(s for s in (1000, 2000, 5000, 10000, 20000, 50000) if most / s <= 6)
    scale = (width - left - right) / most
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" role="img" aria-label="{title}" font-family="system-ui,sans-serif" font-size="13" fill="#191919">',
           f'<rect width="{width}" height="{height}" fill="#fff"/>', f'<text x="16" y="26" font-size="16" font-weight="600">{title}</text>']
    x = 16
    for kind in ENGINES:
        out.append(f'<rect x="{x}" y="42" width="12" height="12" rx="2" fill="{COLORS[kind]}"/><text x="{x + 18}" y="52.5" fill="#666">{NAMES[kind]}</text>')
        x += 130
    for value in range(0, int(most) + 1, step):
        at = left + value * scale
        out.append(f'<path d="M{at:.1f} {top - 6}V{height - 28}" stroke="#e4e4e4"/><text x="{at:.1f}" y="{height - 11}" text-anchor="middle" font-size="12" fill="#666">{value:,}</text>')
    for number, e in enumerate(entries):
        y = top + number * band
        out.append(f'<text x="{left - 10}" y="{y + bar + 5}" text-anchor="end">{OPS[e["operation"]]}</text>')
        for row, kind in enumerate(ENGINES):
            long, at = max(e[kind]["ops"] * scale, 4), y + row * (bar + 2)
            out.append(f'<path d="M{left} {at}h{long - 4:.1f}a4 4 0 0 1 4 4v{bar - 8}a4 4 0 0 1 -4 4H{left}z" fill="{COLORS[kind]}"/>')
            out.append(f'<text x="{left + long + 6:.1f}" y="{at + 10.5}" font-size="12">{e[kind]["ops"]:,.0f}</text>')
    return "\n".join(out + ["</svg>", ""])


def median(system, kind, name):
    return statistics.median(f[name] for f in system["facts"] if f["engine"] == kind)


def tables(system, slug):
    entries = summary(system)
    slower = [e for e in entries if e["ratio"] <= 1]
    tails = [e for e in entries if e["rust"]["p99Ms"] > e["node"]["p99Ms"]]
    where = lambda e: f"{OPS[e['operation']]}, {'gRPC' if e['transport'] == 'grpc' else 'Redis protocol'}, {e['clients']} connection{'s' if e['clients'] > 1 else ''}"  # noqa: E731
    lines = [f"### {system['name']} {{#{slug}}}", "",
             f"{system['cpu'].replace('(R)', '').replace('(TM)', '')}, {system['logicalCores']} logical cores, {system['ramGiB']} GiB of RAM, {system['date']}. "
             f"1.0 answered more requests a second in {len(entries) - len(slower)} of {len(entries)} measurements.", "",
             f"![Requests a second of SSDiskDB 0.5 and 1.0 on {system['name']}, Redis protocol, {CONNECTIONS} connections; the numbers are in the table below](/images/benchmarks/{slug}.svg)", ""]
    for transport, title in (("resp", "Redis protocol"), ("grpc", "gRPC")):
        many, one = pick(entries, transport, CONNECTIONS), {e["operation"]: e for e in pick(entries, transport, 1)}
        lines += [f"**{title}**, requests a second:", "",
                  "| Operation | 0.5, 1 connection | 1.0, 1 connection | Faster | 0.5, 64 connections | 1.0, 64 connections | Faster |",
                  "| --- | ---: | ---: | ---: | ---: | ---: | ---: |"]
        for e in many:
            o = one[e["operation"]]
            lines.append(f"| {OPS[e['operation']]} | {o['node']['ops']:,.0f} | {o['rust']['ops']:,.0f} | {o['ratio']:.2f}x | {e['node']['ops']:,.0f} | {e['rust']['ops']:,.0f} | {e['ratio']:.2f}x |")
        lines.append("")
    lines += ["| | 0.5 (Node.js) | 1.0 (Rust) |", "| --- | ---: | ---: |"]
    for name, label, unit in (("reopenMs", "Start with the full folder", "ms"), ("diskMiB", "Folder on disk", "MiB"),
                              ("emptyRssMiB", "Memory after the start", "MiB"), ("endRssMiB", "Memory at the end", "MiB")):
        lines.append(f"| {label} | {median(system, 'node', name):,.0f} {unit} | {median(system, 'rust', name):,.0f} {unit} |")
    lines.append("")
    if slower:
        lines += ["**Slower in 1.0:** " + "; ".join(f"{where(e)} ({e['ratio']:.2f}x)" for e in slower) + ".", ""]
    if tails:
        lines += [f"**Slowest 1% of requests.** In {len(tails)} of {len(entries)} measurements the slowest 1% took longer in 1.0:", "",
                  "| Measurement | 0.5, 99% within | 1.0, 99% within |", "| --- | ---: | ---: |"]
        lines += [f"| {where(e)} | {e['node']['p99Ms']:,.1f} ms | {e['rust']['p99Ms']:,.1f} ms |" for e in sorted(tails, key=lambda e: e["node"]["p99Ms"] / e["rust"]["p99Ms"])]
        lines.append("")
    return lines


def main():
    systems = json.loads((ROOT / "benchmarks/results-2.json").read_text(encoding="utf-8"))["systems"]
    files, lines = {}, []
    for system in systems:
        slug = system["name"].lower()
        lines += tables(system, slug)
        files[CHARTS / f"{slug}.svg"] = chart(pick(summary(system), "resp", CONNECTIONS), f"Requests a second on {system['name']}, Redis protocol, {CONNECTIONS} connections")
    page = PAGE.read_text(encoding="utf-8")
    before, rest = page.split(BEGIN)
    files[PAGE] = before + BEGIN + "\n\n" + "\n".join(lines) + "\n" + END + rest.split(END)[1]
    stale = [p for p, text in files.items() if not p.exists() or p.read_text(encoding="utf-8") != text]
    if "--check" in sys.argv:
        sys.exit("Out of date, run benchmarks/load/docs_page.py: " + ", ".join(str(p.relative_to(WEBSITE)) for p in stale) if stale else 0)
    CHARTS.mkdir(parents=True, exist_ok=True)
    for path in stale:
        path.write_text(files[path], encoding="utf-8", newline="\n")
        print("wrote", path.relative_to(WEBSITE))


if __name__ == "__main__":
    main()
