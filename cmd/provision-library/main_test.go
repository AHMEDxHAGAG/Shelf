package main

import (
	"context"
	"os"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestIsolatedPublicLibrary(t *testing.T) {
	url := os.Getenv("SHELF_LIBRARY_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("requires disposable migrated database")
	}
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	tx, err := conn.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `INSERT INTO shelf.profiles(id,display_name)
 VALUES ('fixture-m','Mostafa Mahmoud'),('fixture-a','Ahmed Hagag'),('fixture-g','Visitor')`); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile("../../public/midnight-shelf.json")
	if err != nil {
		t.Fatal(err)
	}
	stmt, err := os.ReadFile("../../scripts/provision-library.sql")
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		count, err := provision(ctx, tx, "fixture-m", "fixture-a", data, string(stmt))
		if err != nil || count < 200 {
			t.Fatalf("provision %d: %v", count, err)
		}
	}
	for _, bad := range []string{"fixture-m", "fixture-g"} {
		if _, err = provision(ctx, tx, "fixture-m", bad, data, string(stmt)); err == nil {
			t.Fatal("invalid pair accepted")
		}
	}
	var initial string
	var owners, members int
	if err = tx.QueryRow(ctx, `SELECT visibility,(SELECT count(*) FROM shelf.public_library_owners),
 (SELECT count(*) FROM shelf.members WHERE user_id LIKE 'fixture-%') FROM shelf.public_libraries`).Scan(&initial, &owners, &members); err != nil || initial != "public" || owners != 2 || members != 0 {
		t.Fatalf("invalid grant state: %v", err)
	}
	for _, test := range []struct {
		id, visibility string
		allowed        bool
	}{
		{"fixture-m", "public", true}, {"fixture-g", "private", false}, {"fixture-a", "private", true},
	} {
		var changed bool
		err = tx.QueryRow(ctx, "SELECT shelf.set_library_visibility('midnight-shelf',$1,$2)", test.id, test.visibility).Scan(&changed)
		if err != nil || changed != test.allowed {
			t.Fatalf("grant check failed: %v", err)
		}
	}
}
