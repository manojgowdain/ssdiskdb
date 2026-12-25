package main

import (
	"syscall"
	"time"
	"unsafe"
)

// Go's own clock moves in steps of about 0.5 ms on Windows, longer than many
// requests take.
var (
	counter   = syscall.NewLazyDLL("kernel32.dll").NewProc("QueryPerformanceCounter")
	frequency = func() (ticks int64) {
		syscall.NewLazyDLL("kernel32.dll").NewProc("QueryPerformanceFrequency").Call(uintptr(unsafe.Pointer(&ticks)))
		return ticks
	}()
)

func clock() time.Duration {
	var ticks int64
	counter.Call(uintptr(unsafe.Pointer(&ticks)))
	return time.Duration(float64(ticks) / float64(frequency) * 1e9)
}
