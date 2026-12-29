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

type identity struct {
	Title, Author   string
	Work            *string
	ISBNs, Editions []string
	excludedEdition uuid.UUID
	TargetVersion   int64
}

func (id *identity) addEdition(isbn, olID *string) {
	if isbn != nil {
		id.ISBNs = append(id.ISBNs, *isbn)
	}
	if olID != nil {
		id.Editions = append(id.Editions, *olID)
	}
}

func (b bookDraft) identity() identity {
	id := identity{Title: b.normTitle, Author: b.normAuthor, Work: b.OLWorkID.value}
	id.addEdition(b.Edition.ISBN.value, b.Edition.OLEditionID.value)
	return id
}

type candidate struct {
	Book     Card             `json:"book"`
	Editions []EditionSummary `json:"editions"`
}

type match struct {
	id                  uuid.UUID
	workID              *string
	work, isbn, edition bool
}

var matchKinds = [...]string{"ol_work_id", "isbn13", "ol_edition_id", "title_author"}

func (m match) rank() int {
	switch {
	case m.work:
		return 0
	case m.isbn:
		return 1
	case m.edition:
		return 2
	default:
		return 3
	}
}

type conflictDetails struct {
	MatchedBy  string      `json:"matched_by,omitempty"`
	Candidates []candidate `json:"candidates"`
	Actions    *[]string   `json:"actions,omitempty"`
	Digest     string      `json:"digest,omitempty"`
}

func matchingBooks(ctx context.Context, q db.Queryer, spaceID, excludedBook uuid.UUID, id identity, active bool) ([]match, error) {
	rows, err := q.Query(ctx, `
		SELECT id, ol_work_id, work_match, isbn_match, edition_match FROM (
			SELECT b.id, b.ol_work_id, coalesce(b.ol_work_id = $2, false) AS work_match,
				EXISTS (SELECT 1 FROM shelf.editions e WHERE (e.space_id,e.book_id)=(b.space_id,b.id)
					AND e.id<>$9 AND e.isbn13=ANY($3::text[])) AS isbn_match,
				EXISTS (SELECT 1 FROM shelf.editions e WHERE (e.space_id,e.book_id)=(b.space_id,b.id)
					AND e.id<>$9 AND e.ol_edition_id=ANY($4::text[])) AS edition_match,
				b.norm_title = $5 AND b.norm_author = $6 AS name_match
			FROM shelf.books b WHERE b.space_id = $1 AND b.active = $7 AND b.id<>$8
		) matches WHERE work_match OR isbn_match OR edition_match OR name_match ORDER BY id`,
		spaceID, id.Work, id.ISBNs, id.Editions, id.Title, id.Author, active, excludedBook, id.excludedEdition)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (match, error) {
		var m match
		err := row.Scan(&m.id, &m.workID, &m.work, &m.isbn, &m.edition)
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

func digest(parts ...any) string {
	encoded, _ := json.Marshal(parts)
	sum := sha256.Sum256(encoded)
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func freshnessDigest(spaceID, target uuid.UUID, id identity, items []candidate, kind string) string {
	versions := make([][2]string, len(items))
	for i, item := range items {
		versions[i] = [2]string{item.Book.ID.String(), item.Book.Version}
	}
	// Candidates are read in ID order. Sort the incoming IDs so the digest
	// reflects identity regardless of the order its edition rows were read.
	id.ISBNs, id.Editions = slices.Clone(id.ISBNs), slices.Clone(id.Editions)
	slices.Sort(id.ISBNs)
	slices.Sort(id.Editions)
	return digest(kind, spaceID, target, id, versions)
}

func duplicateActions(member policy.Member) []string {
	actions := []string{}
	if member.Flags.Track {
		actions = append(actions, "track_existing")
	}
	if member.Flags.Add || member.Flags.Edit {
		actions = append(actions, "add_edition")
	}
	return actions
}

func strongConflict(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID, member policy.Member,
	work *string, strong []match, restoring bool) error {
	slices.SortStableFunc(strong, func(a, b match) int { return a.rank() - b.rank() })
	kind := matchKinds[strong[0].rank()]
	disagree := len(strong) > 1 || work != nil && strong[0].workID != nil && *work != *strong[0].workID
	report := strong
	if disagree && !restoring {
		report = report[:min(2, len(report))]
	}
	items, err := loadCandidates(ctx, tx, spaceID, report, true)
	if err != nil {
		return err
	}
	details := conflictDetails{MatchedBy: kind, Candidates: items}
	if disagree && !restoring {
		return &httpx.Error{Status: 409, Code: "identity_conflict", Message: "The supplied identifiers conflict.",
			Details: conflictDetails{Candidates: items}}
	}
	actions := duplicateActions(member)
	details.Actions = &actions
	if restoring {
		return &httpx.Error{Status: 409, Code: "restore_conflict", Message: "An active book conflicts with this restoration.", Details: details}
	}
	return &httpx.Error{Status: 409, Code: "duplicate_book", Message: "This book is already on the shelf.", Details: details}
}

func checkMatches(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID, member policy.Member, id identity,
	excludedBook uuid.UUID, choice *decision, checkTrash, restoring bool) (bool, error) {
	hits, err := matchingBooks(ctx, tx, spaceID, excludedBook, id, true)
	if err != nil {
		return false, err
	}
	var strong []match
	for _, hit := range hits {
		if hit.rank() < 3 {
			strong = append(strong, hit)
		}
	}
	if len(strong) > 0 {
		return false, strongConflict(ctx, tx, spaceID, member, id.Work, strong, restoring)
	}
	if len(hits) > 0 {
		items, err := loadCandidates(ctx, tx, spaceID, hits, true)
		if err != nil {
			return false, err
		}
		kind := "title_author"
		digestKind := kind
		if restoring {
			digestKind = "restore:" + kind
		}
		hash := freshnessDigest(spaceID, excludedBook, id, items, digestKind)
		if choice != nil && choice.Distinct && choice.Digest == hash {
			return true, nil
		}
		actions := []string{}
		if member.Flags.Track {
			actions = append(actions, "track_existing")
		}
		actions = append(actions, "confirm_distinct")
		return false, &httpx.Error{Status: 409, Code: "possible_duplicate", Message: "A book with this title and author is already on the shelf.",
			Details: conflictDetails{MatchedBy: kind, Candidates: items, Actions: &actions, Digest: hash}}
	}
	if !checkTrash {
		return false, nil
	}
	return false, checkTrashMatches(ctx, tx, spaceID, member, id, excludedBook, choice)
}

func checkTrashMatches(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID, member policy.Member, id identity,
	excludedBook uuid.UUID, choice *decision) error {
	if !member.CanDeleteBooks() {
		return nil
	}
	hits, err := matchingBooks(ctx, tx, spaceID, excludedBook, id, false)
	if err != nil || len(hits) == 0 {
		return err
	}
	items, err := loadCandidates(ctx, tx, spaceID, hits, false)
	if err != nil {
		return err
	}
	best := 3
	for _, hit := range hits {
		best = min(best, hit.rank())
	}
	kind := matchKinds[best]
	hash := freshnessDigest(spaceID, excludedBook, id, items, "deleted:"+kind)
	if choice != nil && choice.NewAfterDelete && choice.Digest == hash {
		return nil
	}
	actions := []string{"restore", "create_new_after_delete"}
	return &httpx.Error{Status: 409, Code: "deleted_match", Message: "A matching book is in the trash.",
		Details: conflictDetails{MatchedBy: kind, Candidates: items, Actions: &actions, Digest: hash}}
}
