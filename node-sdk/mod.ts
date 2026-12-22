export * from "./src/index.ts";
// `export *` skips the default export; npm users write `import SSDiskDB from ...`, so JSR must too.
export { default } from "./src/index.ts";
