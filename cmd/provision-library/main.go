// Administrative tool. Never import this command from the HTTP application.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"time"

	"github.com/jackc/pgx/v5"
)

func main() {
	apply := flag.Bool("apply", false, "commit the reviewed metadata and both owner grants")
	flag.Parse()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	url := os.Getenv("DATABASE_URL_DIRECT")
	reference := os.Getenv("SHELF_REFERENCE_SPACE")
	ahmed := os.Getenv("SHELF_AHMED_PROFILE")
	if url == "" || reference == "" || ahmed == "" {
		log.Fatal("set DATABASE_URL_DIRECT, SHELF_REFERENCE_SPACE and SHELF_AHMED_PROFILE")
	}
	conn, err := pgx.Connect(ctx, url)
	if err != nil {
		log.Fatal("cannot connect to the reviewed database")
	}
	defer conn.Close(ctx)
	tx, err := conn.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.Serializable})
	if err != nil {
		log.Fatal("cannot begin transaction")
	}
	defer tx.Rollback(ctx)
	var m string
	err = tx.QueryRow(ctx, `SELECT m.user_id FROM shelf.spaces s
 JOIN shelf.members m ON m.space_id=s.id AND m.user_id=s.owner_witness
 WHERE s.id=$1 AND m.is_owner AND m.left_at IS NULL FOR SHARE OF s,m`, reference).Scan(&m)
	if err != nil {
		log.Fatal("reference owner could not be confirmed")
	}
	data, err := os.ReadFile("public/midnight-shelf.json")
	if err != nil {
		log.Fatal("cannot read reviewed release catalog")
	}
	stmt, err := os.ReadFile("scripts/provision-library.sql")
	if err != nil {
		log.Fatal("cannot read provisioning SQL")
	}
	count, err := provision(ctx, tx, m, ahmed, data, string(stmt))
	if err != nil {
		log.Fatal("provisioning refused, check migration, identities and existing catalog")
	}
	if *apply {
		if err = tx.Commit(ctx); err != nil {
			log.Fatal("commit failed")
		}
	}
	fmt.Printf("midnight-shelf: %d editions, 2 equal owners, applied=%t\n", count, *apply)
}

func provision(ctx context.Context, tx pgx.Tx, first, second string, data []byte, stmt string) (int, error) {
	var editions []json.RawMessage
	if first == second || json.Unmarshal(data, &editions) != nil || len(editions) == 0 {
		return 0, errors.New("invalid manifest or owners")
	}
	var slug, visibility string
	var count int
	err := tx.QueryRow(ctx, stmt, first, second, string(data)).Scan(&slug, &visibility, &count)
	if err != nil {
		return 0, err
	}
	if slug != "midnight-shelf" || count != len(editions) {
		return 0, errors.New("unexpected collection")
	}
	return count, nil
}
