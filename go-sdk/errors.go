package ssdiskdb

import (
	"errors"
	"fmt"
)

var (
	// ErrNotFound means that the key, field, member or path does not exist.
	ErrNotFound = errors.New("ssdiskdb: not found")

	// ErrAuthentication means that the server refused the API key or server ID.
	ErrAuthentication = errors.New("ssdiskdb: authentication failed")

	// ErrInvalidConfig means that the connection URL or an option is not valid.
	ErrInvalidConfig = errors.New("ssdiskdb: invalid configuration")
)

// OperationError is an operation that the server refused or failed.
type OperationError struct {
	// Action is the server's name of the operation, such as "rename".
	Action string
	// Status is the HTTP status: 400 for a mistake in the request, 500 for
	// everything else, such as a server in read-only mode.
	Status int
	// Message is the server's explanation.
	Message string
}

func (e *OperationError) Error() string {
	return fmt.Sprintf("ssdiskdb: %s: %s (status %d)", e.Action, e.Message, e.Status)
}

// ConnectionError means that the server could not be reached, or that the
// connection failed, timed out or was cancelled during a request. It wraps the
// cause, so errors.Is(err, context.DeadlineExceeded) works.
type ConnectionError struct {
	// OutcomeUnknown is true when a write was (or may have been) sent but no
	// answer arrived: the server may or may not have applied it. The client
	// never repeats such a write; decide in your code whether that is safe.
	OutcomeUnknown bool
	Err            error
}

func (e *ConnectionError) Error() string {
	if e.OutcomeUnknown {
		return fmt.Sprintf("ssdiskdb: connection failed, the write may or may not have been applied: %v", e.Err)
	}
	return fmt.Sprintf("ssdiskdb: connection failed: %v", e.Err)
}

// Unwrap returns the cause.
func (e *ConnectionError) Unwrap() error { return e.Err }
