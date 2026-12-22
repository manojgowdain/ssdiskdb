export * from "./core/index.ts";
// `export *` skips the default export; npm users write `import SSDiskDB from ...`, so JSR must too.
export { default } from "./core/index.ts";
