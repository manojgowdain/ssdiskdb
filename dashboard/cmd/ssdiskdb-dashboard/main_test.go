package main

import (
	"bytes"
	"testing"
)

func TestPrintsVersion(t *testing.T) {
	var out bytes.Buffer
	if err := run(&out); err != nil {
		t.Fatal(err)
	}
	if got, want := out.String(), "ssdiskdb-dashboard 1.0.0-dev\n"; got != want {
		t.Fatalf("output = %q, want %q", got, want)
	}
}
