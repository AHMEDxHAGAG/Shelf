package portfolio

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"image/png"
	"net/http"

	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// A card deliberately has no profile photo, raw timestamps, review text,
// storage URLs or private identifiers. Never render from an owner response.
type recap struct {
	Handle, Current, Stats, Row string
	Titles                      []string
}

func (r routes) readRecap(ctx context.Context, handle, row string) (recap, error) {
	var card recap
	if !isValidHandle(handle) || (row != "" && row != "featured" && row != "finished" && row != "reading") {
		return card, errNotFound
	}
	if r.database == nil {
		return card, httpx.Temporary
	}
	err := r.database.Snapshot(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var user string
		var profile profileRow
		var shareTime bool
		err := tx.QueryRow(ctx, `SELECT id,show_currently_reading,show_stats,share_study_time
 FROM shelf.profiles WHERE handle=$1 AND portfolio_public AND suspended_at IS NULL`, handle).Scan(&user, &profile.ShowCurrentlyReading, &profile.ShowStats, &shareTime)
		if errors.Is(err, pgx.ErrNoRows) {
			return errNotFound
		}
		if err != nil {
			return err
		}
		prefs, err := loadPortfolioPrefs(ctx, tx, user, false)
		if err != nil {
			return err
		}
		tracked, err := loadTrackedBooks(ctx, tx, user)
		if err != nil {
			return err
		}
		// The normal portfolio also allows invite-only spaces. Social cards
		// are stricter. Filter before deduplication and counting.
		rows, err := tx.Query(ctx, `SELECT s.id FROM shelf.spaces s JOIN shelf.members m ON m.space_id=s.id
 WHERE m.user_id=$1 AND m.left_at IS NULL AND NOT m.banned
 AND s.community->>'public'='true' AND s.archived_at IS NULL
 AND (SELECT public_spaces_enabled FROM shelf.platform_settings WHERE id)`, user)
		if err != nil {
			return err
		}
		spaces, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
		if err != nil {
			return err
		}
		visible := make(map[uuid.UUID]bool)
		var spaceIDs, bookIDs []uuid.UUID
		for _, id := range spaces {
			if !prefs.hiddenSpaces[id] {
				visible[id] = true
				spaceIDs = append(spaceIDs, id)
			}
		}
		for _, b := range tracked {
			if !visible[b.SpaceID] {
				prefs.hiddenSpaces[b.SpaceID] = true
				continue
			}
			if !prefs.hiddenBooks[b.BookID] && (b.Status == "finished" || (b.Status == "reading" && profile.ShowCurrentlyReading)) {
				bookIDs = append(bookIDs, b.BookID)
			}
		}
		public := buildPortfolioWithPrefs(profile, tracked, prefs, false)
		card.Handle = handle
		if profile.ShowStats {
			card.Stats = fmt.Sprintf("%d books finished", public.Stats.BooksFinished)
			if public.Stats.BooksFinished == 1 {
				card.Stats = "1 book finished"
			}
			if shareTime {
				var seconds int64
				if err := tx.QueryRow(ctx, `SELECT coalesce(sum(accumulated_seconds),0)::bigint FROM shelf.completed_study
 WHERE user_id=$1 AND space_id=ANY($2::uuid[]) AND (book_id IS NULL OR book_id=ANY($3::uuid[]))`, user, db.UUIDArray(spaceIDs), db.UUIDArray(bookIDs)).Scan(&seconds); err != nil {
					return err
				}
				if seconds > 0 {
					card.Stats += fmt.Sprintf("   /   %.1f h studied", float64(seconds)/3600)
				}
			}
		}
		if len(public.CurrentlyReading) > 0 {
			card.Current = public.CurrentlyReading[0].Title
		}
		books := public.FinishedBooks
		switch row {
		case "finished":
			card.Row = "FINISHED"
		case "reading":
			card.Row = "NOW READING"
			books = public.CurrentlyReading
		default:
			card.Row = "MY BOOKSHELF"
			books = append(books, public.CurrentlyReading...)
		}
		for _, b := range books[:min(12, len(books))] {
			card.Titles = append(card.Titles, b.Title)
		}
		return nil
	})
	return card, err
}

var previewHTML = template.Must(template.New("preview").Parse(`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>@{{.}} on Shelf</title>
<meta property="og:title" content="@{{.}} on Shelf">
<meta property="og:type" content="profile">
<meta property="og:url" content="https://readonshelf.vercel.app/u/{{.}}">
<meta property="og:description" content="Explore @{{.}}’s public bookshelf.">
<meta property="og:image" content="https://readonshelf.vercel.app/api/v1/portfolios/{{.}}/recap.png">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta property="og:image:alt" content="@{{.}}’s public bookshelf">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="https://readonshelf.vercel.app/api/v1/portfolios/{{.}}/recap.png">
</head><body><a href="/u/{{.}}">Visit @{{.}} on Shelf</a></body></html>`))

func (r routes) recapPreview(w http.ResponseWriter, req *http.Request) {
	handle := req.PathValue("handle")
	if !isValidHandle(handle) {
		httpx.WriteError(w, req, errNotFound)
		return
	}
	if r.database == nil {
		httpx.WriteError(w, req, httpx.Temporary)
		return
	}
	var public bool
	if err := r.database.QueryRow(req.Context(), `SELECT EXISTS(SELECT 1 FROM shelf.profiles WHERE handle=$1 AND portfolio_public AND suspended_at IS NULL)`, handle).Scan(&public); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if !public {
		httpx.WriteError(w, req, errNotFound)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_ = previewHTML.Execute(w, handle)
}

// Bound peak memory for concurrent 2400 × 3000 exports.
var renderSlots = make(chan struct{}, 3)

func (r routes) recapPNG(w http.ResponseWriter, req *http.Request) {
	q := req.URL.Query()
	format := q.Get("format")
	if format != "" && format != "og" && format != "portrait" && format != "landscape" {
		httpx.WriteError(w, req, errNotFound)
		return
	}
	card, err := r.readRecap(req.Context(), req.PathValue("handle"), q.Get("row"))
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	// Always check current privacy, even for cached cards.
	data, _ := json.Marshal(card)
	etag := fmt.Sprintf(`W/"recap1-%s-%x"`, format, sha256.Sum256(data))
	w.Header().Set("Cache-Control", "public, no-cache, must-revalidate")
	w.Header().Set("ETag", etag)
	w.Header().Set("Content-Type", "image/png")
	if req.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	if req.Method == http.MethodHead {
		return
	}
	select {
	case renderSlots <- struct{}{}:
		defer func() { <-renderSlots }()
	case <-req.Context().Done():
		return
	}
	encoder := png.Encoder{CompressionLevel: png.BestSpeed}
	_ = encoder.Encode(w, card.render(format))
}
