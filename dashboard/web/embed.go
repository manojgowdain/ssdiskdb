// Package web embeds the built React dashboard UI from dist/ for the Go server.
package web

import "embed"

// Assets contains the built dashboard files under dist/.
// Run `npm --prefix dashboard/web run build` (or `npm --prefix legacy/node-0.x run build:dashboard`)
// before building ssdiskdb-dashboard.
//
//go:embed all:dist
var Assets embed.FS
