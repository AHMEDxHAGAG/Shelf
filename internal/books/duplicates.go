package books

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"slices"

	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type candidate struct {
	Book     Card             `json:"book"`
	Editions []EditionSummary `json:"editions"`
}

type match struct {
	id            uuid.UUID
	workID        *string
	work, isbn    bool
	edition, name bool
}

func (m match) by() string {
	switch {
	case m.work:
		return "ol_work_id"
	case m.isbn:
		return "isbn13"
	case m.edition:
		return "ol_edition_id"
	default:
		return "title_author"
	}
}

type conflictDetails struct {
	MatchedBy  string      `json:"matched_by,omitempty"`
	Candidates []candidate `json:"candidates"`
	Actions    *[]string   `json:"actions,omitempty"`
	Digest     string      `json:"digest,omitempty"`
}

func matchingBooks(ctx context.Context, q db.Queryer, spaceID uuid.UUID, draft bookDraft, active bool) ([]match, error) {
	rows, err := q.Query(ctx, `
		SELECT id, ol_work_id, work_match, isbn_match, edition_match, name_match FROM (
			SELECT b.id, b.ol_work_id, coalesce(b.ol_work_id = $2, false) AS work_match,
				EXISTS (SELECT 1 FROM shelf.editions e WHERE e.space_id = b.space_id
					AND e.book_id = b.id AND e.isbn13 = $3) AS isbn_match,
				EXISTS (SELECT 1 FROM shelf.editions e WHERE e.space_id = b.space_id
					AND e.book_id = b.id AND e.ol_edition_id = $4) AS edition_match,
				b.norm_title = $5 AND b.norm_author = $6 AS name_match
			FROM shelf.books b WHERE b.space_id = $1 AND b.active = $7
		) matches WHERE work_match OR isbn_match OR edition_match OR name_match ORDER BY id`,
		spaceID, draft.OLWorkID.value, draft.Edition.ISBN.value, draft.Edition.OLEditionID.value,
		draft.normTitle, draft.normAuthor, active)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (match, error) {
		var m match
		err := row.Scan(&m.id, &m.workID, &m.work, &m.isbn, &m.edition, &m.name)
		return m, err
	})
}

func loadCandidates(ctx context.Context, q db.Queryer, spaceID uuid.UUID, matches []match, active bool) ([]candidate, error) {
	items := make([]candidate, 0, len(matches))
	for _, hit := range matches {
		book, err := loadBook(ctx, q, spaceID, hit.id, active)
		if err != nil {
			return nil, err
		}
		items = append(items, candidate{Book: book.Card, Editions: book.Editions})
	}
	return items, nil
}

func freshnessDigest(spaceID uuid.UUID, draft bookDraft, items []candidate, matchKind string) string {
	parts := []string{spaceID.String(), draft.normTitle, draft.normAuthor, matchKind}
	for _, id := range []*string{draft.OLWorkID.value, draft.Edition.ISBN.value, draft.Edition.OLEditionID.value} {
		if id == nil {
			parts = append(parts, "")
		} else {
			parts = append(parts, *id)
		}
	}
	for _, item := range items {
		parts = append(parts, item.Book.ID.String(), item.Book.Version)
	}
	encoded, _ := json.Marshal(parts)
	sum := sha256.Sum256(encoded)
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func checkMatches(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID, member policy.Member, draft bookDraft) (bool, error) {
	hits, err := matchingBooks(ctx, tx, spaceID, draft, true)
	if err != nil {
		return false, err
	}
	var strong []match
	for _, hit := range hits {
		if hit.work || hit.isbn || hit.edition {
			strong = append(strong, hit)
		}
	}
	actions := []string{}
	if member.Flags.Track {
		actions = append(actions, "track_existing")
	}
	if len(strong) > 0 {
		// The wire contract reports at most two candidates for conflicting identifiers.
		items, err := loadCandidates(ctx, tx, spaceID, strong[:min(2, len(strong))], true)
		if err != nil {
			return false, err
		}
		hit := strong[0]
		workConflict := draft.OLWorkID.value != nil && hit.workID != nil && *draft.OLWorkID.value != *hit.workID
		if len(strong) > 1 || workConflict {
			return false, &httpx.Error{Status: 409, Code: "identity_conflict", Message: "The supplied identifiers conflict.",
				Details: conflictDetails{Candidates: items}}
		}
		actions = append(actions, "add_edition")
		return false, &httpx.Error{Status: 409, Code: "duplicate_book", Message: "This book is already on the shelf.",
			Details: conflictDetails{MatchedBy: hit.by(), Candidates: items, Actions: &actions}}
	}
	if len(hits) > 0 {
		items, err := loadCandidates(ctx, tx, spaceID, hits, true)
		if err != nil {
			return false, err
		}
		digest := freshnessDigest(spaceID, draft, items, "title_author")
		if draft.Decision != nil && draft.Decision.Distinct && draft.Decision.Digest == digest {
			return true, nil
		}
		actions = append(actions, "confirm_distinct")
		return false, &httpx.Error{Status: 409, Code: "possible_duplicate", Message: "A book with this title and author is already on the shelf.",
			Details: conflictDetails{MatchedBy: "title_author", Candidates: items, Actions: &actions, Digest: digest}}
	}
	if !member.Flags.Trash {
		return false, nil
	}
	hits, err = matchingBooks(ctx, tx, spaceID, draft, false)
	if err != nil || len(hits) == 0 {
		return false, err
	}
	items, err := loadCandidates(ctx, tx, spaceID, hits, false)
	if err != nil {
		return false, err
	}
	matchKinds := []string{"ol_work_id", "isbn13", "ol_edition_id", "title_author"}
	best := len(matchKinds) - 1
	for _, hit := range hits {
		best = min(best, slices.Index(matchKinds, hit.by()))
	}
	kind := matchKinds[best]
	digest := freshnessDigest(spaceID, draft, items, "deleted:"+kind)
	if draft.Decision != nil && draft.Decision.NewAfterDelete && draft.Decision.Digest == digest {
		return false, nil
	}
	actions = []string{"restore", "create_new_after_delete"}
	return false, &httpx.Error{Status: 409, Code: "deleted_match", Message: "A matching book is in the trash.",
		Details: conflictDetails{MatchedBy: kind, Candidates: items, Actions: &actions, Digest: digest}}
}
