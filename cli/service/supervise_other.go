//go:build !windows

package service

import (
	"context"
	"fmt"
)

func Supervise(_ context.Context, _ string) error {
	return fmt.Errorf("the sign-in service supervisor is supported on Windows")
}
