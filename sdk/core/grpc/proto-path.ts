import fs from "node:fs";
import path from "node:path";

/**
 * Locates proto/ssdiskdb.proto: next to the compiled package (dist/<format>/core/grpc
 * is four levels below the package root), then in the working directory, then
 * in an installed copy of the package.
 */
export function protoFilePath(): string {
  const fromBuild = typeof __dirname === "string" ? path.resolve(__dirname, "../../../../proto/ssdiskdb.proto") : "";
  const candidates = [
    fromBuild,
    path.resolve(process.cwd(), "proto/ssdiskdb.proto"),
    path.resolve(process.cwd(), "sdk/proto/ssdiskdb.proto"),
    path.resolve(process.cwd(), "node_modules/@manojgowdain/ssdiskdb/proto/ssdiskdb.proto")
  ];
  const found = candidates.find((candidate) => candidate && fs.existsSync(candidate));
  if (!found) throw new Error("SSDiskDB protobuf schema is missing from this installation");
  return found;
}
