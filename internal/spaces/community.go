package spaces

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/AHMEDxHAGAG/Shelf/internal/activity"
	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/books"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type Community struct {
	Curator      string             `json:"curator,omitempty"`
	SocialPaused bool               `json:"social_paused,omitempty"`
	Public       bool               `json:"public"`
	Slug         string             `json:"slug"`
	Description  string             `json:"description"`
	Language     string             `json:"language"`
	Category     string             `json:"category"`
	Defaults     policy.Permissions `json:"defaults"`
}

var nonSlug = regexp.MustCompile("[^a-z0-9]+")

func (c *Community) prepare(name string, id uuid.UUID, slug string) bool {
	c.Curator = strings.TrimSpace(c.Curator)
	if c.Curator != "" && !httpx.ValidText(c.Curator, 60) {
		return false
	}
	if slug == "" {
		base := strings.Trim(nonSlug.ReplaceAllString(strings.ToLower(name), "-"), "-")
		if base == "" {
			base = "space"
		}
		slug = strings.TrimRight(base[:min(len(base), 48)], "-") + "-" + id.String()[:13]
	}
	c.Slug = slug
	return httpx.ValidText(c.Language, 40) && httpx.ValidText(c.Category, 48) && (c.Description == "" || httpx.ValidText(c.Description, 320))
}

//go:embed open.json
var catalog []byte

func seed(ctx context.Context, tx pgx.Tx, id uuid.UUID, sub string, ids []string) error {
	if len(ids) == 0 {
		return nil
	}
	if len(ids) > 300 {
		return httpx.Invalid("open_books")
	}
	var count int
	err := tx.QueryRow(ctx, `WITH selected AS (
 SELECT * FROM jsonb_to_recordset($1::jsonb) AS e(id text,title text,author text,subject text,publisher text,license text,chapters text[],pages int)
 WHERE e.id=ANY($2::text[])
 ), added AS (
 INSERT INTO shelf.books(space_id,title,author,norm_title,norm_author,description,created_by,open_id,tags)
 SELECT $3,title,author,lower(title),lower(author),publisher||' · '||license,$4,id,ARRAY[subject] FROM selected
 ON CONFLICT DO NOTHING RETURNING id,open_id
 ), editions AS (
 INSERT INTO shelf.editions(space_id,book_id,label,toc_source,pages)
 SELECT $3,a.id,e.publisher,'manual',e.pages FROM added a JOIN selected e ON a.open_id=e.id
 RETURNING id,book_id
 ), chapters AS (
 INSERT INTO shelf.chapters(edition_id,title,position)
 SELECT ed.id,c.title,c.pos-1 FROM editions ed JOIN added a ON a.id=ed.book_id
 JOIN selected e ON e.id=a.open_id CROSS JOIN LATERAL unnest(e.chapters) WITH ORDINALITY c(title,pos)
 )
 SELECT count(*) FROM selected`, string(catalog), ids, id, sub).Scan(&count)
	if err != nil {
		return err
	}
	if count != len(ids) {
		return httpx.Invalid("open_books")
	}
	return nil
}
func (r routes) addOpen(w http.ResponseWriter, req *http.Request) {
	id, pathErr := httpx.PathUUID(req, "spaceId")
	if pathErr != nil {
		httpx.WriteError(w, req, pathErr)
		return
	}
	var in struct {
		Books       []string `json:"open_books"`
		PrivateOnly bool     `json:"private_only"`
	}
	if err := httpx.DecodeJSON(w, req, &in); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	err := r.database.WithSpaceLock(req.Context(), id, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		if _, err := policy.RequireRoute(ctx, tx, id, auth.Subject(ctx), req); err != nil {
			return err
		}
		var err error
		if in.PrivateOnly {
			if len(in.Books) != 1 {
				return httpx.Invalid("open_books")
			}
			var private bool
			if err = tx.QueryRow(ctx, "SELECT community->>'public' IS DISTINCT FROM 'true' FROM shelf.spaces WHERE id=$1", id).Scan(&private); err != nil {
				return err
			}
			if !private {
				return httpx.Forbidden
			}
		}
		if len(in.Books) == 1 && strings.HasPrefix(in.Books[0], "open-") {
			err = books.ForkMidnight(ctx, tx, id, auth.Subject(ctx), in.Books[0])
		} else {
			err = seed(ctx, tx, id, auth.Subject(ctx), in.Books)
		}
		if err != nil {
			return err
		}
		if in.PrivateOnly && !strings.HasPrefix(in.Books[0], "open-") {
			var exists bool
			if err = tx.QueryRow(ctx, "SELECT EXISTS(SELECT FROM shelf.books WHERE space_id=$1 AND open_id=$2 AND active)", id, in.Books[0]).Scan(&exists); err != nil {
				return err
			}
			if !exists {
				return &httpx.Error{Status: 409, Code: "duplicate_book", Message: "A matching title already exists."}
			}
		}
		return db.BumpRevision(ctx, tx, id)
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(204)
}

func RegisterPublic(mux *http.ServeMux, database *db.DB) {
	r := routes{database}
	mux.HandleFunc("GET /api/v1/discover", r.discover)
	mux.HandleFunc("GET /api/v1/discover/{slug}", r.discover)
}

type preview struct {
	ID        uuid.UUID `json:"id"`
	Name      string    `json:"name"`
	Community Community `json:"community"`
	Members   int       `json:"members"`
	Online    int       `json:"online"`
	Books     int       `json:"books"`
	Open      []string  `json:"open_books"`
}

func (r routes) discover(w http.ResponseWriter, req *http.Request) {
	ctx, cancel := context.WithTimeout(req.Context(), db.Timeout)
	defer cancel()
	q := req.URL.Query()
	slug := req.PathValue("slug")
	page, _ := strconv.Atoi(q.Get("page"))
	if page < 0 || page > 10000 || len(req.URL.RawQuery) > 1500 {
		httpx.WriteError(w, req, httpx.Malformed)
		return
	}
	order := map[string]string{"active": "online DESC,", "popular": "members DESC,", "newest": ""}[q.Get("sort")]
	// Public projections intentionally exclude uploaded book titles, files, user identities and room activity.
	rows, err := r.database.Query(ctx, `WITH directory AS (
 SELECT s.id,s.name,s.community,s.created_at,
 (SELECT count(*) FROM shelf.members m WHERE m.space_id=s.id AND left_at IS NULL) members,
 (SELECT count(distinct l.user_id) FROM shelf.presence_leases l JOIN shelf.members m USING(space_id,user_id)
 WHERE l.space_id=s.id AND l.expires_at>now() AND m.left_at IS NULL AND m.joined_at=l.membership_joined_at) online,
 (SELECT count(*) FROM shelf.books b WHERE b.space_id=s.id AND b.active) books
 FROM shelf.spaces s WHERE community->>'public'='true' AND s.archived_at IS NULL
 AND (SELECT public_spaces_enabled FROM shelf.platform_settings WHERE id)
 AND ($1='' OR community->>'slug'=$1)
 AND strpos(lower(concat_ws(' ',name,community->>'description',community->>'category')),lower($2))>0
 AND ($3='' OR community->>'language'=$3) AND ($4='' OR community->>'category'=$4))
 SELECT id,name,community,members,online,books,
 ARRAY(SELECT open_id FROM shelf.books b WHERE b.space_id=d.id AND b.active AND b.open_id IS NOT NULL ORDER BY b.created_at,b.id LIMIT CASE WHEN $1='' THEN 3 ELSE 300 END)
 FROM directory d WHERE NOT $5 OR (online<36 AND members<500)
 ORDER BY `+order+` created_at DESC,id LIMIT 24 OFFSET $6`, slug, q.Get("q"), q.Get("language"), q.Get("category"), q.Get("available") == "true", page*24)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (preview, error) {
		var p preview
		err := row.Scan(&p.ID, &p.Name, &p.Community, &p.Members, &p.Online, &p.Books, &p.Open)
		return p, err
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if slug != "" {
		if len(list) == 0 {
			httpx.WriteError(w, req, httpx.Unavailable)
			return
		}
		httpx.JSON(w, 200, list[0])
		return
	}
	httpx.JSON(w, 200, list)
}

func (r routes) join(w http.ResponseWriter, req *http.Request) {
	id, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var s Space
	err = r.database.WithSpaceLock(req.Context(), id, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		sub := auth.Subject(ctx)
		var ok bool
		if err := tx.QueryRow(ctx, "SELECT coalesce(community->>'public'='true',false) AND archived_at IS NULL AND (SELECT public_spaces_enabled FROM shelf.platform_settings WHERE id) FROM shelf.spaces WHERE id=$1", id).Scan(&ok); err != nil {
			return err
		}
		if !ok {
			return httpx.Unavailable
		}
		m, err := policy.Require(ctx, tx, id, sub, policy.Membership)
		if errors.Is(err, httpx.Unavailable) {
			if err = Admit(ctx, tx, id, sub); err != nil {
				return err
			}
			if err = db.BumpRevision(ctx, tx, id); err != nil {
				return err
			}
			if err = activity.Record(ctx, tx, activity.Event{SpaceID: id, ActorID: sub, Kind: activity.KindMemberJoined}); err != nil {
				return err
			}
			m, err = policy.Require(ctx, tx, id, sub, policy.Membership)
		}
		if err != nil {
			return err
		}
		s, err = Load(ctx, tx, id, m)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, 200, s)
}

func requirePublishing(ctx context.Context, tx pgx.Tx) error {
	var enabled bool
	if err := tx.QueryRow(ctx, "SELECT public_spaces_enabled FROM shelf.platform_settings WHERE id").Scan(&enabled); err != nil {
		return err
	}
	if !enabled {
		return &httpx.Error{Status: 403, Code: "public_spaces_disabled", Message: "Public spaces are currently paused."}
	}
	return nil
}

func (r routes) configure(w http.ResponseWriter, req *http.Request) {
	id, pathErr := httpx.PathUUID(req, "spaceId")
	if pathErr != nil {
		httpx.WriteError(w, req, pathErr)
		return
	}
	var in struct {
		Community Community `json:"community"`
		Confirm   bool      `json:"confirm_public"`
		Revision  string    `json:"revision"`
	}
	if err := httpx.DecodeJSON(w, req, &in); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var s Space
	err := r.database.WithSpaceLock(req.Context(), id, func(ctx context.Context, tx pgx.Tx, v int64) error {
		m, err := policy.RequireRoute(ctx, tx, id, auth.Subject(ctx), req)
		if err != nil {
			return err
		}
		if strconv.FormatInt(v, 10) != in.Revision {
			return httpx.Stale(v)
		}
		s, err = Load(ctx, tx, id, m)
		if err != nil {
			return err
		}
		slug := ""
		if s.Community != nil {
			slug = s.Community.Slug
		}
		in.Community.Defaults.VoiceBlocked = false
		if !in.Community.prepare(s.Name, id, slug) || (!in.Community.Public && s.Community == nil) {
			return httpx.Invalid("community")
		}
		if in.Community.Public {
			if err := requirePublishing(ctx, tx); err != nil {
				return err
			}
		}
		if in.Community.Public && (s.Community == nil || !s.Community.Public) && !in.Confirm {
			return httpx.Invalid("confirm_public")
		}
		if _, err = tx.Exec(ctx, "UPDATE shelf.spaces SET community=$2,revision=revision+1 WHERE id=$1", id, jsonParam(&in.Community)); err != nil {
			return err
		}
		if s.Community == nil || *s.Community != in.Community {
			if _, err = tx.Exec(ctx, "DELETE FROM shelf.presence_leases WHERE space_id=$1", id); err != nil {
				return err
			}
		}
		s, err = Load(ctx, tx, id, m)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	slog.InfoContext(req.Context(), "community policy saved", "space", id, "actor", auth.Subject(req.Context()), "public", in.Community.Public, "paused", in.Community.SocialPaused, "defaults", in.Community.Defaults)
	httpx.JSON(w, 200, s)
}

func (r routes) report(w http.ResponseWriter, req *http.Request) {
	id, pathErr := httpx.PathUUID(req, "spaceId")
	if pathErr != nil {
		httpx.WriteError(w, req, pathErr)
		return
	}
	var in struct {
		Target string `json:"target"`
		Reason string `json:"reason"`
	}
	if err := httpx.DecodeJSON(w, req, &in); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if !httpx.ValidText(in.Reason, 500) || len(in.Target) > 256 || in.Target == auth.Subject(req.Context()) {
		httpx.WriteError(w, req, httpx.Invalid("reason"))
		return
	}
	err := r.database.WithSpaceLock(req.Context(), id, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		sub := auth.Subject(ctx)
		if _, err := policy.RequireRoute(ctx, tx, id, sub, req); err != nil {
			return err
		}
		if in.Target != "" {
			if _, err := policy.Require(ctx, tx, id, in.Target, policy.Membership); err != nil {
				return err
			}
		}
		_, err := tx.Exec(ctx, `INSERT INTO shelf.community_reports(space_id,reporter,target,reason) VALUES($1,$2,$3,$4)
 ON CONFLICT(space_id,reporter,target) DO UPDATE SET reason=excluded.reason,created_at=now()`, id, sub, in.Target, strings.TrimSpace(in.Reason))
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(204)
}

type record struct {
	Target string `json:"target"`
	Name   string `json:"name"`
	Reason string `json:"reason"`
	Banned bool   `json:"banned"`
}

func (r routes) moderation(w http.ResponseWriter, req *http.Request) {
	id, pathErr := httpx.PathUUID(req, "spaceId")
	if pathErr != nil {
		httpx.WriteError(w, req, pathErr)
		return
	}
	ctx, cancel := context.WithTimeout(req.Context(), db.Timeout)
	defer cancel()
	if _, err := policy.RequireRoute(ctx, r.database, id, auth.Subject(ctx), req); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	rows, err := r.database.Query(ctx, `SELECT m.user_id,p.display_name,'',true FROM shelf.members m JOIN shelf.profiles p ON p.id=m.user_id WHERE m.space_id=$1 AND m.banned
 UNION ALL SELECT r.target,p.display_name,r.reason,false FROM shelf.community_reports r JOIN shelf.profiles p ON p.id=r.target WHERE r.space_id=$1`, id)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	records, err := pgx.CollectRows(rows, pgx.RowToStructByPos[record])
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, 200, records)
}
func (r routes) moderate(w http.ResponseWriter, req *http.Request) {
	id, pathErr := httpx.PathUUID(req, "spaceId")
	if pathErr != nil {
		httpx.WriteError(w, req, pathErr)
		return
	}
	var in struct {
		Target      string              `json:"target"`
		Action      string              `json:"action"`
		Permissions *policy.Permissions `json:"permissions"`
	}
	if err := httpx.DecodeJSON(w, req, &in); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	err := r.database.WithSpaceLock(req.Context(), id, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		if _, err := policy.RequireRoute(ctx, tx, id, auth.Subject(ctx), req); err != nil {
			return err
		}
		var allowed bool
		if err := tx.QueryRow(ctx, `SELECT NOT m.is_owner AND s.community IS NOT NULL FROM shelf.members m JOIN shelf.spaces s ON s.id=m.space_id WHERE space_id=$1 AND user_id=$2`, id, in.Target).Scan(&allowed); err != nil {
			return err
		}
		if !allowed {
			return httpx.Forbidden
		}
		var err error
		switch in.Action {
		case "ban":
			_, err = tx.Exec(ctx, `UPDATE shelf.members SET banned=true,left_at=now(),room_slot=NULL,permissions=NULL,can_add_books=false,can_edit_books=false,can_delete_books=false,can_invite=false,can_track_progress=false,version=version+1 WHERE space_id=$1 AND user_id=$2`, id, in.Target)
			if err == nil {
				err = revokeOutstanding(ctx, tx, id, in.Target)
			}
		case "unban":
			_, err = tx.Exec(ctx, "UPDATE shelf.members SET banned=false WHERE space_id=$1 AND user_id=$2", id, in.Target)
		case "permissions":
			if in.Permissions != nil {
				in.Permissions.VoiceBlocked = false
			}
			_, err = tx.Exec(ctx, "UPDATE shelf.members SET permissions=$3,version=version+1 WHERE space_id=$1 AND user_id=$2 AND left_at IS NULL", id, in.Target, jsonParam(in.Permissions))
		case "dismiss":
			_, err = tx.Exec(ctx, "DELETE FROM shelf.community_reports WHERE space_id=$1 AND target=$2", id, in.Target)
			return err
		default:
			return httpx.Invalid("action")
		}
		if err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "DELETE FROM shelf.presence_leases WHERE space_id=$1 AND user_id=$2", id, in.Target); err != nil {
			return err
		}
		return db.BumpRevision(ctx, tx, id)
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	slog.InfoContext(req.Context(), "community decision", "space", id, "actor", auth.Subject(req.Context()), "target", in.Target, "action", in.Action, "permissions", in.Permissions)
	w.WriteHeader(204)
}

// pgx in transaction-pooler mode requires JSON parameters in text format.
func jsonParam[T Community | policy.Permissions](value *T) *string {
	if value == nil {
		return nil
	}
	raw, _ := json.Marshal(value)
	text := string(raw)
	return &text
}
