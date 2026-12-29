package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/AHMEDxHAGAG/Shelf/internal/admin"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
)

func main() {
	rawIDs := flag.String("ids", os.Getenv(admin.BootstrapEnvVar), "comma-separated verified profiles.id values to grant super_admin")
	note := flag.String("note", "Bootstrap super_admin", "audit note stored with the grant")
	dryRun := flag.Bool("dry-run", false, "preview changes without modifying the database")
	list := flag.Bool("list", false, "list current platform admins and exit")
	flag.Parse()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if err := run(ctx, *rawIDs, *note, *dryRun, *list); err != nil {
		log.Fatal(err)
	}
}

func run(ctx context.Context, rawIDs, note string, dryRun, list bool) error {
	dsn := strings.TrimSpace(os.Getenv("DATABASE_URL_DIRECT"))
	if dsn == "" {
		dsn = strings.TrimSpace(os.Getenv("DATABASE_URL"))
	}
	if dsn == "" {
		return errors.New("set DATABASE_URL_DIRECT or DATABASE_URL")
	}
	database, err := db.Open(ctx, dsn)
	if err != nil {
		return err
	}
	defer database.Close()

	if list {
		admins, err := admin.ListAdmins(ctx, database)
		if err != nil {
			return err
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(admins)
	}

	ids := admin.ParseBootstrapIDs(rawIDs)
	if len(ids) == 0 {
		return fmt.Errorf("no valid user IDs provided (use --ids or %s)", admin.BootstrapEnvVar)
	}

	result, err := admin.Bootstrap(ctx, database, ids, note, dryRun)
	if err != nil {
		return err
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	return enc.Encode(struct {
		DryRun bool                  `json:"dry_run"`
		Result admin.BootstrapResult `json:"result"`
	}{DryRun: dryRun, Result: result})
}
