//go:build tools

// Package tools pins modules that only appear in the module graph through old
// go.mod files and are never built. Without an import, go mod tidy drops the
// requirement and the graph selects github.com/yuin/goldmark v1.4.13, which
// dependency scanners report as GO-2026-5320 (CVE-2026-5160).
package tools

import _ "github.com/yuin/goldmark" // keeps the v1.7.17 requirement through go mod tidy
