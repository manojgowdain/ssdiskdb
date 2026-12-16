// Command ssdiskdb is the SSDiskDB 1.0 CLI. It prints its version until it is ported
// (see project-phases/).
package main

import (
	"fmt"
	"io"
	"os"

	"github.com/manojgowdain/ssdiskdb/cli/internal/version"
)

func main() {
	if err := run(os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

// run writes the program's output to w.
func run(w io.Writer) error {
	_, err := fmt.Fprintf(w, "ssdiskdb %s\n", version.Version)
	return err
}
