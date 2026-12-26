// broker/cmd/broker/singleton_test.go
package main

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"
)

// fakeLocker implements singletonLocker for unit tests without a live Postgres.
type fakeLocker struct {
	locked  bool
	err     error
	pingErr error
	pings   atomic.Int32
	closed  atomic.Bool
}

func (f *fakeLocker) Ping(ctx context.Context) error {
	f.pings.Add(1)
	return f.pingErr
}

func (f *fakeLocker) Close(ctx context.Context) error {
	f.closed.Store(true)
	return ctx.Err()
}

func (f *fakeLocker) TryLock(ctx context.Context, key int64) (bool, error) {
	return f.locked, f.err
}

func TestAcquireSingletonLock(t *testing.T) {
	tests := []struct {
		name    string
		locker  *fakeLocker
		wantErr bool
	}{
		{
			name:    "TryLock returns (false, nil) — contention, error",
			locker:  &fakeLocker{locked: false, err: nil},
			wantErr: true,
		},
		{
			name:    "TryLock returns (true, nil) — acquired, no error",
			locker:  &fakeLocker{locked: true, err: nil},
			wantErr: false,
		},
		{
			name:    "TryLock returns an error — propagated",
			locker:  &fakeLocker{locked: false, err: errors.New("connection reset")},
			wantErr: true,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			err := acquireSingletonLock(context.Background(), tc.locker, singletonLockKey)
			if tc.wantErr && err == nil {
				t.Fatalf("expected error, got nil")
			}
			if !tc.wantErr && err != nil {
				t.Fatalf("expected no error, got: %v", err)
			}
		})
	}
}

func TestWatchSingletonLockExitsOnFailedPing(t *testing.T) {
	exited := make(chan error, 1)
	go watchSingletonLock(context.Background(), &fakeLocker{pingErr: errors.New("conn closed")},
		time.Millisecond, time.Second, func(err error) { exited <- err })
	select {
	case <-exited:
	case <-time.After(2 * time.Second):
		t.Fatal("exit not called after failed ping")
	}
}

// The lock is watched until release, and release stops the watch before it
// closes the connection, without calling exit.
func TestGuardSingletonLockRelease(t *testing.T) {
	l := &fakeLocker{}
	release := guardSingletonLock(l, time.Millisecond, time.Second, func(err error) {
		t.Errorf("exit called: %v", err)
	})
	for l.pings.Load() == 0 {
		time.Sleep(time.Millisecond)
	}
	if l.closed.Load() {
		t.Fatal("connection closed before release")
	}
	if err := release(); err != nil {
		t.Fatalf("release: %v", err)
	}
	if !l.closed.Load() {
		t.Fatal("release did not close the connection, so the lock is still held")
	}
	n := l.pings.Load()
	time.Sleep(10 * time.Millisecond)
	if l.pings.Load() != n {
		t.Fatal("lock still watched after release")
	}
}
