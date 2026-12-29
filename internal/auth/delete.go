package auth

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const deletedAccountName = "Deleted account"

type blockingSpace struct {
	ID   uuid.UUID `json:"id"`
	Name string    `json:"name"`
}

type lastOwnerDetails struct {
	Spaces []blockingSpace `json:"spaces"`
}

type memberSpaceRow struct {
	id           uuid.UUID
	active       bool
	isOwner      bool
	ownerWitness string
}

type savedEditionPDF struct {
	id                uuid.UUID
	spaceID           uuid.UUID
	bookID            uuid.UUID
	editionID         uuid.UUID
	attemptID         uuid.UUID
	storageKey        string
	storageETag       string
	sha256            string
	byteSize          int64
	pageCount         int
	originalFilename  string
	printedPageOffset int
	legalAttestedAt   time.Time
	createdAt         time.Time
	retiringAt        *time.Time
	attemptState      string
	attemptFinishedAt *time.Time
}

func deleteAccountHandler(database *db.DB, proxy *Proxy) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")

		sub := Subject(r.Context())
		if sub == "" {
			httpx.WriteError(w, r, httpx.Unauthenticated)
			return
		}
		if database == nil {
			httpx.WriteError(w, r, httpx.Temporary)
			return
		}

		hasCookie := hasSessionToken(r)
		if proxy != nil {
			if hasCookie {
				// Confirm the session cookie belongs to the same subject as the bearer JWT
				// before deleting anything or revoking upstream sessions.
				if _, err := proxy.sessionProfile(r); err != nil {
					var limited *rateLimitedError
					if errors.As(err, &limited) && limited.retryAfter != "" {
						w.Header().Set("Retry-After", limited.retryAfter)
					}
					httpx.WriteError(w, r, err)
					return
				}
			} else if r.Header.Get("Origin") != "" || strings.EqualFold(r.Header.Get("Sec-Fetch-Site"), "cross-site") {
				origin := proxy.Origin(r)
				if origin == "" || r.Header.Get("Origin") != "" && r.Header.Get("Origin") != origin ||
					strings.EqualFold(r.Header.Get("Sec-Fetch-Site"), "cross-site") {
					httpx.WriteError(w, r, httpx.Forbidden)
					return
				}
			}
		}

		if err := deleteAccountData(r.Context(), database, sub); err != nil {
			httpx.WriteError(w, r, policy.Missing(err))
			return
		}

		var upstreamCookies []*http.Cookie
		if proxy != nil && hasCookie {
			var err error
			upstreamCookies, err = proxy.revokeSessions(r)
			if err != nil {
				slog.Default().WarnContext(r.Context(), "Failed to revoke upstream auth sessions after account deletion",
					"error", err)
			}
		}
		clearAuthCookies(w, r, proxy, upstreamCookies)
		w.WriteHeader(http.StatusNoContent)
	}
}

func deleteAccountData(ctx context.Context, database *db.DB, sub string) error {
	return database.Transaction(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		// Lock the profile row first so concurrent space creations or invite accepts
		// cannot insert new memberships referencing this profile while we delete it.
		var profileID string
		if err := tx.QueryRow(ctx, "SELECT id FROM shelf.profiles WHERE id = $1 FOR UPDATE", sub).Scan(&profileID); err != nil {
			return err
		}

		// Lock every space where the user has a membership row in ascending ID order
		// to avoid deadlocks with space-scoped mutations.
		rows, err := tx.Query(ctx, `SELECT s.id, (m.left_at IS NULL), m.is_owner, s.owner_witness
			FROM shelf.spaces s
			JOIN shelf.members m ON m.space_id = s.id
			WHERE m.user_id = $1
			ORDER BY s.id
			FOR UPDATE OF s`, sub)
		if err != nil {
			return err
		}
		memberSpaces, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (memberSpaceRow, error) {
			var entry memberSpaceRow
			err := row.Scan(&entry.id, &entry.active, &entry.isOwner, &entry.ownerWitness)
			return entry, err
		})
		if err != nil {
			return err
		}

		blockingRows, err := tx.Query(ctx, `SELECT s.id, s.name
			FROM shelf.spaces s
			JOIN shelf.members m ON m.space_id = s.id
			WHERE m.user_id = $1
			  AND m.is_owner = true
			  AND m.left_at IS NULL
			  AND NOT EXISTS (
			    SELECT 1 FROM shelf.members other
			    WHERE other.space_id = s.id
			      AND other.user_id <> $1
			      AND other.is_owner = true
			      AND other.left_at IS NULL
			  )
			ORDER BY s.created_at, s.id`, sub)
		if err != nil {
			return err
		}
		blocking, err := pgx.CollectRows(blockingRows, func(row pgx.CollectableRow) (blockingSpace, error) {
			var item blockingSpace
			err := row.Scan(&item.ID, &item.Name)
			return item, err
		})
		if err != nil {
			return err
		}
		if len(blocking) > 0 {
			return &httpx.Error{
				Status:  http.StatusConflict,
				Code:    "last_owner",
				Message: "Transfer ownership or delete the spaces you solely own before deleting your account.",
				Details: lastOwnerDetails{Spaces: blocking},
			}
		}

		// Repoint owner_witness on any co-owned space where the departing user is the witness.
		for _, entry := range memberSpaces {
			if !entry.active || !entry.isOwner || entry.ownerWitness != sub {
				continue
			}
			var successor string
			if err := tx.QueryRow(ctx, `SELECT user_id FROM shelf.members
				WHERE space_id = $1 AND user_id <> $2 AND left_at IS NULL AND is_owner
				ORDER BY joined_at, user_id
				LIMIT 1`, entry.id, sub).Scan(&successor); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE shelf.spaces SET owner_witness = $3
				WHERE id = $1 AND owner_witness = $2`, entry.id, sub, successor); err != nil {
				return err
			}
		}

		// Purge personal reading state and annotations across all spaces.
		if _, err := tx.Exec(ctx, "DELETE FROM shelf.pdf_annotations WHERE user_id = $1", sub); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "DELETE FROM shelf.chapter_checks WHERE user_id = $1", sub); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "DELETE FROM shelf.tracking WHERE user_id = $1", sub); err != nil {
			return err
		}

		// Revoke any outstanding invites created by this user.
		if _, err := tx.Exec(ctx, `UPDATE shelf.invites SET revoked_at = now()
			WHERE creator = $1 AND revoked_at IS NULL AND expires_at > clock_timestamp() AND uses < max_uses`, sub); err != nil {
			return err
		}

		// Identify spaces containing historical attribution FKs referencing this member.
		refRows, err := tx.Query(ctx, `SELECT DISTINCT space_id FROM (
			SELECT space_id FROM shelf.invites WHERE creator = $1
			UNION
			SELECT space_id FROM shelf.covers WHERE uploader = $1
			UNION
			SELECT space_id FROM shelf.books WHERE created_by = $1 OR deleted_by = $1
			UNION
			SELECT space_id FROM shelf.edition_pdfs WHERE uploaded_by = $1
		) refs
		ORDER BY space_id`, sub)
		if err != nil {
			return err
		}
		refSpaces, err := pgx.CollectRows(refRows, func(row pgx.CollectableRow) (uuid.UUID, error) {
			var id uuid.UUID
			err := row.Scan(&id)
			return id, err
		})
		if err != nil {
			return err
		}

		// Use a fresh synthetic ID per deletion so deleted accounts cannot be
		// re-linked across deletions, spaces, or future sign-ins.
		anonID := "deleted:" + uuid.NewString()
		if len(refSpaces) > 0 {
			if _, err := tx.Exec(ctx, `INSERT INTO shelf.profiles
				(id, display_name, avatar_url, handle, bio, portfolio_public, custom_display_name, avatar_id, avatar_image)
				VALUES ($1, $2, NULL, NULL, NULL, false, false, NULL, NULL)`, anonID, deletedAccountName); err != nil {
				return err
			}
			for _, spaceID := range refSpaces {
				if _, err := tx.Exec(ctx, `INSERT INTO shelf.members
					(space_id, user_id, is_owner, role, can_moderate, can_add_books, can_edit_books,
					 can_delete_books, can_invite, can_track_progress, left_at, version)
					VALUES ($1, $2, false, 'guest', false, false, false, false, false, false, now(), 1)`, spaceID, anonID); err != nil {
					return err
				}
				for _, stmt := range []string{
					"UPDATE shelf.invites SET creator = $2 WHERE space_id = $1 AND creator = $3",
					"UPDATE shelf.covers SET uploader = $2 WHERE space_id = $1 AND uploader = $3",
					"UPDATE shelf.books SET created_by = $2 WHERE space_id = $1 AND created_by = $3",
					"UPDATE shelf.books SET deleted_by = $2 WHERE space_id = $1 AND deleted_by = $3",
				} {
					if _, err := tx.Exec(ctx, stmt, spaceID, anonID, sub); err != nil {
						return err
					}
				}
				if err := anonymizeEditionPDFs(ctx, tx, spaceID, sub, anonID); err != nil {
					return err
				}
			}
		}

		// Anonymize non-FK upload attempt ledgers while keeping cleanup records intact.
		if _, err := tx.Exec(ctx, "UPDATE shelf.cover_attempts SET subject = $2 WHERE subject = $1", sub, anonID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "UPDATE shelf.pdf_upload_attempts SET uploaded_by = $2 WHERE uploaded_by = $1", sub, anonID); err != nil {
			return err
		}

		// Bump space revisions for spaces where the user held an active membership so
		// surviving members' cached snapshots refresh immediately.
		for _, entry := range memberSpaces {
			if !entry.active {
				continue
			}
			if err := db.BumpRevision(ctx, tx, entry.id); err != nil {
				return err
			}
		}

		if _, err := tx.Exec(ctx, "DELETE FROM shelf.members WHERE user_id = $1", sub); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "DELETE FROM shelf.profiles WHERE id = $1", sub); err != nil {
			return err
		}
		return nil
	})
}

// anonymizeEditionPDFs repoints uploaded_by on edition_pdfs and their matching
// pdf_upload_attempts rows within the active transaction without weakening the
// composite FK or losing the attempt's cleanup ledger state.
func anonymizeEditionPDFs(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID, sub, anonID string) error {
	rows, err := tx.Query(ctx, `SELECT
		ep.id, ep.space_id, ep.book_id, ep.edition_id, ep.attempt_id,
		ep.storage_key, ep.storage_etag, ep.sha256, ep.byte_size, ep.page_count,
		ep.original_filename, ep.printed_page_offset, ep.legal_attested_at,
		ep.created_at, ep.retiring_at, a.state, a.finished_at
		FROM shelf.edition_pdfs ep
		JOIN shelf.pdf_upload_attempts a ON a.id = ep.attempt_id
		WHERE ep.space_id = $1 AND ep.uploaded_by = $2
		ORDER BY ep.id`, spaceID, sub)
	if err != nil {
		return err
	}
	saved, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (savedEditionPDF, error) {
		var p savedEditionPDF
		err := row.Scan(
			&p.id, &p.spaceID, &p.bookID, &p.editionID, &p.attemptID,
			&p.storageKey, &p.storageETag, &p.sha256, &p.byteSize, &p.pageCount,
			&p.originalFilename, &p.printedPageOffset, &p.legalAttestedAt,
			&p.createdAt, &p.retiringAt, &p.attemptState, &p.attemptFinishedAt,
		)
		return p, err
	})
	if err != nil || len(saved) == 0 {
		return err
	}

	type savedPDFAnnotation struct {
		pdfID     uuid.UUID
		spaceID   uuid.UUID
		userID    string
		version   int64
		bookmarks string
		pages     string
		updatedAt time.Time
	}

	for _, p := range saved {
		annRows, err := tx.Query(ctx, `SELECT pdf_id, space_id, user_id, version, bookmarks::text, pages::text, updated_at
			FROM shelf.pdf_annotations
			WHERE pdf_id = $1 AND user_id <> $2
			ORDER BY user_id`, p.id, sub)
		if err != nil {
			return err
		}
		savedAnns, err := pgx.CollectRows(annRows, func(row pgx.CollectableRow) (savedPDFAnnotation, error) {
			var a savedPDFAnnotation
			err := row.Scan(&a.pdfID, &a.spaceID, &a.userID, &a.version, &a.bookmarks, &a.pages, &a.updatedAt)
			return a, err
		})
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "DELETE FROM shelf.edition_pdfs WHERE id = $1", p.id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE shelf.pdf_upload_attempts
			SET uploaded_by = $2, state = $3, finished_at = $4
			WHERE id = $1`, p.attemptID, anonID, p.attemptState, p.attemptFinishedAt); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO shelf.edition_pdfs
			(id, space_id, book_id, edition_id, attempt_id, storage_key, storage_etag, sha256,
			 byte_size, page_count, original_filename, printed_page_offset, uploaded_by,
			 legal_attested_at, created_at, retiring_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
			p.id, p.spaceID, p.bookID, p.editionID, p.attemptID, p.storageKey, p.storageETag, p.sha256,
			p.byteSize, p.pageCount, p.originalFilename, p.printedPageOffset, anonID,
			p.legalAttestedAt, p.createdAt, p.retiringAt); err != nil {
			return err
		}
		for _, a := range savedAnns {
			if _, err := tx.Exec(ctx, `INSERT INTO shelf.pdf_annotations
				(pdf_id, space_id, user_id, version, bookmarks, pages, updated_at)
				VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)`,
				a.pdfID, a.spaceID, a.userID, a.version, a.bookmarks, a.pages, a.updatedAt); err != nil {
				return err
			}
		}
	}
	return nil
}

func (p *Proxy) revokeSessions(r *http.Request) ([]*http.Cookie, error) {
	origin := p.Origin(r)
	if origin == "" {
		return nil, httpx.Forbidden
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), upstreamTimeout)
	defer cancel()

	// Prefer revoke-sessions (Better Auth / Neon Auth) to invalidate all active
	// sessions across devices; fall back to sign-out when not supported upstream.
	cookies, status, err := p.postAuthAction(ctx, r, origin, "revoke-sessions")
	if err == nil && (status == http.StatusNotFound || status == http.StatusMethodNotAllowed) {
		cookies, status, err = p.postAuthAction(ctx, r, origin, "sign-out")
	}
	if err != nil {
		return nil, err
	}
	if status < 200 || status >= 300 {
		return nil, httpx.ProviderFailure
	}
	return cookies, nil
}

func (p *Proxy) postAuthAction(ctx context.Context, r *http.Request, origin, action string) ([]*http.Cookie, int, error) {
	endpoint := p.base.JoinPath(action)
	body := []byte("{}")
	upstream, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint.String(), bytes.NewReader(body))
	if err != nil {
		return nil, 0, err
	}
	copyCookies(upstream.Header, r)
	upstream.Header.Set("Origin", origin)
	upstream.Header.Set(middlewareHeader, "true")
	upstream.Header.Set("Accept", "application/json")
	upstream.Header.Set("Content-Type", "application/json")
	upstream.ContentLength = int64(len(body))
	res, err := p.client.Do(upstream)
	if err != nil {
		return nil, 0, err
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4<<10))
		_ = res.Body.Close()
	}()
	return res.Cookies(), res.StatusCode, nil
}

func clearAuthCookies(w http.ResponseWriter, r *http.Request, proxy *Proxy, upstream []*http.Cookie) {
	origin := ""
	if proxy != nil {
		origin = proxy.Origin(r)
	}
	seen := make(map[string]struct{})
	expire := func(name string) {
		if !isAuthCookie(name) {
			return
		}
		if _, exists := seen[name]; exists {
			return
		}
		seen[name] = struct{}{}
		secure := strings.HasPrefix(name, "__Secure-") || strings.HasPrefix(name, "__Host-") || strings.HasPrefix(origin, "https://")
		cookie := &http.Cookie{
			Name:     name,
			Value:    "",
			Path:     "/",
			MaxAge:   -1,
			Expires:  time.Unix(0, 0).UTC(),
			HttpOnly: true,
			Secure:   secure,
			SameSite: http.SameSiteLaxMode,
		}
		w.Header().Add("Set-Cookie", cookie.String())
	}
	for _, cookie := range upstream {
		expire(cookie.Name)
	}
	for _, cookie := range r.Cookies() {
		expire(cookie.Name)
	}
}
