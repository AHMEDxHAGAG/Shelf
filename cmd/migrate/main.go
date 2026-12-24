package main

import (
	"context"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"os"
	"os/signal"
	"slices"
	"strings"
	"syscall"

	"github.com/AHMEDxHAGAG/Shelf/db"
	"github.com/jackc/pgx/v5"
)

func main() {
	direction := flag.String("dir", "up", "migration direction: up applies pending versions, down rolls back all applied versions")
	version := flag.String("version", "", "change only this version, preserving migration order")
	flag.Parse()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := migrate(ctx, *direction, *version); err != nil {
		log.Fatal(err)
	}
}

func migrate(ctx context.Context, direction, target string) error {
	if direction != "up" && direction != "down" {
		return fmt.Errorf("invalid migration direction %q, use up or down", direction)
	}
	databaseURL := os.Getenv("DATABASE_URL_DIRECT")
	usedFallback := false
	if databaseURL == "" {
		databaseURL = os.Getenv("DATABASE_URL")
		usedFallback = true
	}
	if databaseURL == "" {
		return fmt.Errorf("set DATABASE_URL_DIRECT or DATABASE_URL")
	}
	config, err := pgx.ParseConfig(databaseURL)
	if err != nil {
		return fmt.Errorf("invalid PostgreSQL connection URL")
	}
	if usedFallback {
		config.DefaultQueryExecMode = pgx.QueryExecModeExec
	}
	conn, err := pgx.ConnectConfig(ctx, config)
	if err != nil {
		return fmt.Errorf("connect to PostgreSQL failed")
	}
	defer conn.Close(context.Background())

	tx, err := conn.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return fmt.Errorf("begin migration transaction: %w", err)
	}
	defer tx.Rollback(context.Background())
	versions, err := applyMigrations(ctx, tx, direction, target)
	if err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit migrations: %w", err)
	}
	log.Printf("migrate %s: %d version(s) changed", direction, len(versions))
	for _, version := range versions {
		log.Print(version)
	}
	return nil
}

func applyMigrations(ctx context.Context, tx pgx.Tx, direction, target string) ([]string, error) {
	// Hold the lock through DDL and version recording, including initial setup.
	if _, err := tx.Exec(ctx, "SELECT pg_catalog.pg_advisory_xact_lock(7368656, 1)"); err != nil {
		return nil, fmt.Errorf("lock Shelf migrations: %w", err)
	}
	if _, err := tx.Exec(ctx, `
		CREATE TABLE IF NOT EXISTS public.shelf_schema_migrations (
			version text PRIMARY KEY,
			applied_at timestamptz NOT NULL DEFAULT now()
		)
	`); err != nil {
		return nil, fmt.Errorf("ensure migration history table: %w", err)
	}

	rows, err := tx.Query(ctx, "SELECT version FROM public.shelf_schema_migrations")
	if err != nil {
		return nil, fmt.Errorf("read migration history: %w", err)
	}
	history, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, fmt.Errorf("read migration history: %w", err)
	}
	applied := make(map[string]bool, len(history))
	for _, version := range history {
		applied[version] = true
	}

	// Glob returns versioned filenames in lexical order.
	files, err := fs.Glob(db.Migrations, "migrations/*.up.sql")
	if err != nil {
		return nil, fmt.Errorf("list embedded migrations: %w", err)
	}
	for _, version := range history {
		if _, err := fs.Stat(db.Migrations, "migrations/"+version+".up.sql"); err != nil {
			return nil, fmt.Errorf("no embedded migration for applied version %q", version)
		}
	}
	if target != "" {
		targetFile := "migrations/" + target + ".up.sql"
		index := slices.Index(files, targetFile)
		if index < 0 {
			return nil, fmt.Errorf("unknown migration version %q", target)
		}
		for i, file := range files {
			version := strings.TrimSuffix(strings.TrimPrefix(file, "migrations/"), ".up.sql")
			if direction == "up" && i < index && !applied[version] {
				return nil, fmt.Errorf("apply earlier migration %q first", version)
			}
			if direction == "down" && i > index && applied[version] {
				return nil, fmt.Errorf("roll back later migration %q first", version)
			}
		}
		files = files[index : index+1]
	}
	if direction == "down" {
		slices.Reverse(files)
	}

	var changed []string
	for _, file := range files {
		version := strings.TrimSuffix(strings.TrimPrefix(file, "migrations/"), ".up.sql")
		if applied[version] == (direction == "up") {
			continue
		}
		script, err := db.Migrations.ReadFile("migrations/" + version + "." + direction + ".sql")
		if err != nil {
			return nil, fmt.Errorf("read %s %s: %w", direction, version, err)
		}
		if _, err := tx.Exec(ctx, string(script)); err != nil {
			return nil, fmt.Errorf("apply %s %s: %w", direction, version, err)
		}

		record := "INSERT INTO public.shelf_schema_migrations (version) VALUES ($1)"
		if direction == "down" {
			record = "DELETE FROM public.shelf_schema_migrations WHERE version = $1"
		}
		if _, err := tx.Exec(ctx, record, version); err != nil {
			return nil, fmt.Errorf("record %s %s: %w", direction, version, err)
		}
		changed = append(changed, version)
	}
	return changed, nil
}
