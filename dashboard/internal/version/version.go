// Package version holds the SSDiskDB release version of this binary.
package version

// Version is the SSDiskDB release this binary belongs to. Release builds set it with
// -ldflags "-X github.com/manojgowdain/ssdiskdb/dashboard/internal/version.Version=<version>".
// It matches the engine's crate version (engine/Cargo.toml) until then.
var Version = "1.0.0-dev"
