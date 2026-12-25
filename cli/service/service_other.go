//go:build !linux && !darwin && !windows

package service

import (
	"context"
	"fmt"
	"io"
)

func engineConfigPath() string { return "" }

func Run(_ context.Context, _ io.Writer, action, _ string) error {
	return fmt.Errorf("service %s is unsupported on this platform", action)
}
