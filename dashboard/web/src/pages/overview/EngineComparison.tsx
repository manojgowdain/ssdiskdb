import { useState } from "react";
import benchmark from "../../benchmark.json";

const TRANSPORTS = { resp: "Redis protocol", grpc: "gRPC" } as const;
const whole = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 0 });
const ms = (value: number | undefined) => (value === undefined ? "—" : `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })} ms`);

/**
 * Benchmark 2, as published (benchmarks/results-2.json; benchmark.json is written by
 * benchmarks/load/versus.py), next to what this server does now.
 */
export function EngineComparison({ live }: { live?: { operationsPerSecond?: number; p99Ms?: number; residentBytes?: number } }) {
  const [name, setName] = useState(benchmark.systems[0].name);
  const [transport, setTransport] = useState<string>("resp");
  const [clients, setClients] = useState(64);
  const system = benchmark.systems.find((s) => s.name === name) ?? benchmark.systems[0];
  const connections = [...new Set(system.rows.map((row) => row.clients))];
  const rows = system.rows.filter((row) => row.transport === transport && row.clients === clients);

  return (
    <>
      <dl className="facts">
        <div><dt>This server now</dt><dd>{live?.operationsPerSecond === undefined ? "—" : `${whole(live.operationsPerSecond)} ops/s`}</dd></div>
        <div><dt>This server, P99 latency</dt><dd>{ms(live?.p99Ms)}</dd></div>
        <div><dt>This server, memory</dt><dd>{live?.residentBytes === undefined ? "—" : `${whole(live.residentBytes / 1048576)} MiB`}</dd></div>
        <div><dt>Benchmark memory, 0.5 → 1.0</dt><dd>{whole(system.facts.node.endRssMiB)} → {whole(system.facts.rust.endRssMiB)} MiB</dd></div>
      </dl>
      <div className="toolbar comparison-toolbar">
        <label>Measured on <select value={name} onChange={(e) => setName(e.target.value)}>
          {benchmark.systems.map((s) => <option key={s.name}>{s.name}</option>)}
        </select></label>
        <label>Protocol <select value={transport} onChange={(e) => setTransport(e.target.value)}>
          {Object.entries(TRANSPORTS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select></label>
        <label>Connections <select value={clients} onChange={(e) => setClients(Number(e.target.value))}>
          {connections.map((n) => <option key={n}>{n}</option>)}
        </select></label>
      </div>
      <div className="table-wrap">
        <table aria-label="Rust engine compared with 0.5">
          <thead><tr>
            <th>Operation</th><th className="number">0.5, ops/s</th><th className="number">1.0, ops/s</th>
            <th className="number">1.0 / 0.5</th><th className="number">0.5, P99</th><th className="number">1.0, P99</th>
          </tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.operation}>
                <td>{row.operation}</td>
                <td className="number">{whole(row.node.ops)}</td>
                <td className="number">{whole(row.rust.ops)}</td>
                <td className="number"><strong>{row.ratio.toFixed(2)}x</strong></td>
                <td className="number">{ms(row.node.p99Ms)}</td>
                <td className="number">{ms(row.rust.p99Ms)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small">
        The table is a published benchmark, not a measurement of this server: {system.cpu}, {system.date}, median of {system.runs} runs,
        the clients on the same computer. <a href="https://ssdiskdb.manojgowda.in/docs/architecture/benchmarks/" target="_blank" rel="noreferrer">How it was measured</a>
      </p>
    </>
  );
}
