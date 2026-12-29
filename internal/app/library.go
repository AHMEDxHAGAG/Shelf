package app

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"regexp"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/jackc/pgx/v5"
)

// Only metadata is public. No route here accepts a private space or file ID,
// fetches an arbitrary URL on the server, or trusts a caller-supplied owner.
func libraryCatalog(database *db.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		user := auth.Subject(ctx)
		// Only an unprovisioned installation may use the packaged catalog.
		// A paused directory or private catalog must not fall back to the seed.
		var enabled bool
		if err := database.QueryRow(ctx, `SELECT public_spaces_enabled AND NOT EXISTS(
			SELECT FROM shelf.public_libraries WHERE slug='midnight-shelf' AND visibility <> 'public')
			FROM shelf.platform_settings WHERE id`).Scan(&enabled); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		if !enabled {
			httpx.WriteError(w, r, httpx.Forbidden)
			return
		}
		var version int64
		var name string
		var catalog json.RawMessage
		var owner bool
		err := database.QueryRow(ctx, `SELECT name, version,catalog,$1 IN (owner_a,owner_b)
 FROM shelf.public_libraries WHERE slug='midnight-shelf' AND visibility='public'`, user).Scan(&name, &version, &catalog, &owner)
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.JSON(w, 200, nil)
			return
		}
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		if r.Method == "PUT" {
			if !owner {
				httpx.WriteError(w, r, httpx.Forbidden)
				return
			}
			var input struct {
				Name    string
				Version int64
				Catalog json.RawMessage
			}
			if err := httpx.DecodeJSONLimit(w, r, &input, 8<<20); err != nil {
				httpx.WriteError(w, r, err)
				return
			}
			if !httpx.ValidText(input.Name, 80) || !validLibrary(input.Catalog) {
				httpx.WriteError(w, r, httpx.Invalid("catalog"))
				return
			}
			name, catalog = input.Name, input.Catalog
			err = database.QueryRow(ctx, `UPDATE shelf.public_libraries SET catalog=$1,name=$2,version=version+1
 WHERE slug='midnight-shelf' AND visibility='public' AND $3 IN(owner_a,owner_b) AND version=$4 RETURNING version`, string(catalog), name, user, input.Version).Scan(&version)
			if errors.Is(err, pgx.ErrNoRows) {
				err = httpx.Stale(version)
			}
			if err != nil {
				httpx.WriteError(w, r, err)
				return
			}
		}
		httpx.JSON(w, 200, map[string]any{"name": name, "version": version, "owner": owner, "catalog": catalog})
	}
}

var coverPath = regexp.MustCompile(`^(?:/(?:sicp-cover|cover-[a-z0-9-]+)\.jpg|/api/v1/public/library/cover/[a-z0-9][a-z0-9-]{0,120})$`)

func validLibrary(data []byte) bool {
	var entries []struct {
		Title, Author, License, Subject, SourceUrl, StreamUrl, CoverUrl, Format string
		Chapters                                                                []struct {
			Title string
			Page  *int
		}
	}
	if json.Unmarshal(data, &entries) != nil || len(entries) == 0 {
		return false
	}
	seen := map[string]bool{}
	for _, e := range entries {
		if seen[e.StreamUrl] || e.Title == "" || e.Author == "" || e.Subject == "" || e.License == "" || (e.Format != "pdf" && e.Format != "xhtml" && e.Format != "epub") {
			return false
		}
		seen[e.StreamUrl] = true
		for index, raw := range []string{e.SourceUrl, e.StreamUrl, e.CoverUrl} {
			if index == 2 && coverPath.MatchString(raw) {
				continue
			}
			u, err := url.Parse(raw)
			if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil {
				return false
			}
		}
		for _, c := range e.Chapters {
			if c.Title == "" || (c.Page != nil && *c.Page < 1) {
				return false
			}
		}
	}
	return true
}

var readingResource = regexp.MustCompile(`^(study|[a-z0-9-]{1,90}-(progress|marks|position|board))$`)

func libraryReading(database *db.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		user, key := auth.Subject(ctx), r.PathValue("resource")
		if user == "" || !readingResource.MatchString(key) {
			httpx.WriteError(w, r, httpx.Forbidden)
			return
		}
		var record struct {
			Version int64           `json:"version"`
			Data    json.RawMessage `json:"data"`
		}
		var err error
		if r.Method == "GET" {
			err = database.QueryRow(ctx, `SELECT version,data FROM shelf.library_reading WHERE user_id=$1 AND resource=$2`, user, key).Scan(&record.Version, &record.Data)
			if errors.Is(err, pgx.ErrNoRows) {
				err = nil
			}
		} else {
			if err = httpx.DecodeJSONLimit(w, r, &record, 4<<20); err != nil {
				httpx.WriteError(w, r, err)
				return
			}
			if len(record.Data) == 0 || record.Data[0] != '{' {
				httpx.WriteError(w, r, httpx.Invalid("data"))
				return
			}
			if record.Version == 0 {
				err = database.QueryRow(ctx, `INSERT INTO shelf.library_reading(user_id,resource,data) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING version`, user, key, string(record.Data)).Scan(&record.Version)
			} else {
				err = database.QueryRow(ctx, `UPDATE shelf.library_reading SET version=version+1,data=$3 WHERE user_id=$1 AND resource=$2 AND version=$4 RETURNING version`, user, key, string(record.Data), record.Version).Scan(&record.Version)
			}
			if errors.Is(err, pgx.ErrNoRows) {
				err = httpx.Stale(record.Version)
			}
		}
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		httpx.JSON(w, 200, record)
	}
}
