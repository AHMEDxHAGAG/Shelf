package providers

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

const (
	gateSpacing = 340 * time.Millisecond
	gateMaxWait = 2 * time.Second
)

func (c *Client) reserveOpenLibrary(ctx context.Context) (time.Time, error) {
	var start time.Time
	err := c.database.Transaction(ctx, pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `INSERT INTO shelf.provider_gate AS gate (provider, next_at)
			VALUES ('ol', clock_timestamp()+$1::interval)
			ON CONFLICT (provider) DO UPDATE SET next_at=greatest(clock_timestamp(), gate.next_at)+$1::interval
			WHERE gate.next_at <= clock_timestamp()+$2::interval
			RETURNING next_at-$1::interval`, gateSpacing, gateMaxWait).Scan(&start)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		delay, err := c.openLibraryPause(ctx)
		if err != nil {
			return time.Time{}, err
		}
		return time.Time{}, &upstreamError{retryAfter: max(delay, gateSpacing), rateLimited: true, transient: true}
	}
	return start, err
}

func (c *Client) waitForOpenLibrary(ctx context.Context) error {
	parentCtx := ctx
	ctx, cancel := context.WithTimeout(ctx, gateMaxWait+time.Second)
	defer cancel()
	mapTimeout := func(err error) error {
		if errors.Is(err, context.DeadlineExceeded) && parentCtx.Err() == nil {
			return &upstreamError{provider: openLibrary, reason: "gate_timeout", transient: true}
		}
		return err
	}
	start, err := c.reserveOpenLibrary(ctx)
	if err != nil {
		return mapTimeout(err)
	}
	var remaining float64
	if err := c.database.QueryRow(ctx, `SELECT extract(epoch FROM ($1::timestamptz-clock_timestamp()))::float8`, start).Scan(&remaining); err != nil {
		return mapTimeout(err)
	}
	if remaining > 0 {
		timer := time.NewTimer(time.Duration(remaining * float64(time.Second)))
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return mapTimeout(ctx.Err())
		case <-timer.C:
		}
	}

	// A response may announce a cooldown after another instance already reserved a slot.
	delay, err := c.openLibraryPause(ctx)
	if err != nil {
		return mapTimeout(err)
	}
	if delay > 0 {
		return &upstreamError{retryAfter: delay, rateLimited: true, transient: true}
	}
	return nil
}

func (c *Client) openLibraryPause(ctx context.Context) (time.Duration, error) {
	var seconds float64
	err := c.database.QueryRow(ctx, `SELECT coalesce((
		SELECT greatest(0,extract(epoch FROM (next_at-clock_timestamp())))
		FROM shelf.provider_gate WHERE provider='ol_retry_after'
	),0)::float8`).Scan(&seconds)
	return time.Duration(seconds * float64(time.Second)), err
}

func (c *Client) pauseOpenLibrary(ctx context.Context, delay time.Duration) error {
	return c.database.Transaction(ctx, pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO shelf.provider_gate AS gate (provider, next_at)
			VALUES ('ol',clock_timestamp()+$1::interval)
			ON CONFLICT (provider) DO UPDATE SET next_at=greatest(gate.next_at,EXCLUDED.next_at)`, delay)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO shelf.provider_gate AS gate (provider, next_at)
			VALUES ('ol_retry_after',clock_timestamp()+$1::interval)
			ON CONFLICT (provider) DO UPDATE SET next_at=greatest(gate.next_at,EXCLUDED.next_at)`, delay)
		return err
	})
}
