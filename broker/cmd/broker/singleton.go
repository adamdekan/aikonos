// broker/cmd/broker/singleton.go
// Enforces the one-broker-per-deployment invariant: a session-level Postgres
// advisory lock, acquired on a dedicated held-open connection, refuses a
// second instance from starting. See docs/00-aikonos-architecture.md §10.
package main

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// singletonLockKey is the fixed advisory-lock key used by every broker
// instance. Arbitrary but stable — changing it breaks the invariant across
// a rolling deploy.
const singletonLockKey int64 = 78412093

// singletonLocker abstracts pg_try_advisory_lock so the fail-fast decision
// in acquireSingletonLock is unit-testable without a live Postgres.
type singletonLocker interface {
	TryLock(ctx context.Context, key int64) (bool, error)
	Ping(ctx context.Context) error
	Close(ctx context.Context) error
}

const (
	singletonPingInterval = 5 * time.Second
	singletonPingTimeout  = 3 * time.Second
	singletonCloseTimeout = 3 * time.Second
)

// watchSingletonLock pings the lock connection until ctx ends. A dead
// connection means Postgres already released the lock and a second broker may
// start, so it calls exit (the supervisor restarts us and re-acquires).
func watchSingletonLock(ctx context.Context, l singletonLocker, interval, timeout time.Duration, exit func(error)) {
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			pctx, cancel := context.WithTimeout(ctx, timeout)
			err := l.Ping(pctx)
			cancel()
			if err != nil && ctx.Err() == nil {
				exit(err)
				return
			}
		}
	}
}

// guardSingletonLock watches the lock until the returned release is called, and
// not just until the shutdown signal: while the broker drains, it still writes
// the audit chain, so a second broker must not start and a lost lock must still
// end the process. release stops the watch first (cancelling a ping closes the
// connection under it), then closes the connection, which frees the lock.
func guardSingletonLock(l singletonLocker, interval, timeout time.Duration, exit func(error)) (release func() error) {
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		watchSingletonLock(ctx, l, interval, timeout, exit)
	}()
	return func() error {
		cancel()
		<-done
		cctx, ccancel := context.WithTimeout(context.Background(), singletonCloseTimeout)
		defer ccancel()
		return l.Close(cctx)
	}
}

// acquireSingletonLock returns a non-nil error when the lock is held by
// another instance (TryLock returns false, nil) or when TryLock itself
// errors. A nil return means the lock was acquired.
func acquireSingletonLock(ctx context.Context, l singletonLocker, key int64) error {
	ok, err := l.TryLock(ctx, key)
	if err != nil {
		return fmt.Errorf("singleton lock acquisition failed: %w", err)
	}
	if !ok {
		return fmt.Errorf(
			"another broker instance holds the singleton lock — one broker per deployment; see docs/00-aikonos-architecture.md",
		)
	}
	return nil
}

// pgSingletonLocker backs singletonLocker with a dedicated pool connection
// held open for the process lifetime — a session-level advisory lock is
// released when its connection closes, so the connection must never be
// returned to the pool. Close takes it out of the pool instead.
type pgSingletonLocker struct {
	conn *pgxpool.Conn
}

func (l *pgSingletonLocker) TryLock(ctx context.Context, key int64) (bool, error) {
	var locked bool
	if err := l.conn.QueryRow(ctx, "SELECT pg_try_advisory_lock($1)", key).Scan(&locked); err != nil {
		return false, err
	}
	return locked, nil
}

func (l *pgSingletonLocker) Ping(ctx context.Context) error {
	return l.conn.Ping(ctx)
}

// Close frees the lock by closing its connection. Hijack takes the connection
// out of the pool, whose Close would otherwise wait for it forever.
func (l *pgSingletonLocker) Close(ctx context.Context) error {
	return l.conn.Hijack().Close(ctx)
}
