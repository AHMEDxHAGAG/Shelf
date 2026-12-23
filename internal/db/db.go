package db

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

const Timeout = 8 * time.Second

type DB struct {
	*pgxpool.Pool
}

type Queryer interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
	Query(context.Context, string, ...any) (pgx.Rows, error)
	QueryRow(context.Context, string, ...any) pgx.Row
}

func Open(ctx context.Context, databaseURL string) (*DB, error) {
	if databaseURL == "" {
		return nil, errors.New("DATABASE_URL is required")
	}
	config, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		return nil, errors.New("invalid DATABASE_URL")
	}
	config.MaxConns, config.MinConns, config.MinIdleConns = 4, 0, 0
	config.ConnConfig.ConnectTimeout = 5 * time.Second
	// The runtime URL may use a transaction-mode pooler.
	config.ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeExec
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return nil, err
	}
	return &DB{Pool: pool}, nil
}

func (d *DB) Transaction(ctx context.Context, opts pgx.TxOptions, fn func(context.Context, pgx.Tx) error) error {
	ctx, cancel := context.WithTimeout(ctx, Timeout)
	defer cancel()
	tx, err := d.BeginTx(ctx, opts)
	if err != nil {
		return err
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Second)
		defer cancel()
		_ = tx.Rollback(cleanup)
	}()
	if _, err := tx.Exec(ctx, "SET LOCAL statement_timeout = '5s'"); err != nil {
		return err
	}
	if err := fn(ctx, tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (d *DB) Snapshot(ctx context.Context, fn func(context.Context, pgx.Tx) error) error {
	return d.Transaction(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, fn)
}

func (d *DB) WithSpaceLock(ctx context.Context, spaceID uuid.UUID, fn func(context.Context, pgx.Tx, int64) error) error {
	return d.Transaction(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		revision, err := LockSpace(ctx, tx, spaceID)
		if err != nil {
			return err
		}
		return fn(ctx, tx, revision)
	})
}

func LockSpace(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID) (int64, error) {
	var revision int64
	err := tx.QueryRow(ctx, "SELECT revision FROM shelf.spaces WHERE id = $1 FOR UPDATE", spaceID).Scan(&revision)
	return revision, err
}

func BumpRevision(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID) error {
	_, err := tx.Exec(ctx, "UPDATE shelf.spaces SET revision = revision + 1 WHERE id = $1", spaceID)
	return err
}

// UUIDArray supplies pgx's registered array type in transaction pooler mode.
func UUIDArray(ids []uuid.UUID) []pgtype.UUID {
	if ids == nil {
		return nil
	}
	values := make([]pgtype.UUID, len(ids))
	for i, id := range ids {
		values[i] = pgtype.UUID{Bytes: id, Valid: true}
	}
	return values
}
