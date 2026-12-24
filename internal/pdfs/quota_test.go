package pdfs

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
)

// ledgerQuotaModel mirrors the exact single-ledger SQL accounting used by
// pgStore.AdmitUpload, pgStore.CommitUpload, pgStore.RetirePDF, and cleanup.
type ledgerQuotaModel struct {
	mu          sync.Mutex
	maxSpace    int64
	maxUser     int64
	attempts    map[uuid.UUID]*ledgerAttemptRow
	attachments map[uuid.UUID]*ledgerAttachmentRow
}

type ledgerAttemptRow struct {
	id        uuid.UUID
	spaceID   uuid.UUID
	editionID uuid.UUID
	userID    string
	byteSize  int64
	state     string // pending, committed, cleanup_needed, cleaned
}

type ledgerAttachmentRow struct {
	id        uuid.UUID
	attemptID uuid.UUID
	spaceID   uuid.UUID
	editionID uuid.UUID
	byteSize  int64
	retiring  bool
}

func newLedgerQuotaModel(maxSpace, maxUser int64) *ledgerQuotaModel {
	return &ledgerQuotaModel{
		maxSpace:    maxSpace,
		maxUser:     maxUser,
		attempts:    make(map[uuid.UUID]*ledgerAttemptRow),
		attachments: make(map[uuid.UUID]*ledgerAttachmentRow),
	}
}

func (m *ledgerQuotaModel) reservedBytesLocked(spaceID uuid.UUID, userID string, excludeAttempt uuid.UUID) (spaceBytes, userBytes int64) {
	for _, a := range m.attempts {
		if a.id == excludeAttempt {
			continue
		}
		if a.state != "pending" && a.state != "committed" && a.state != "cleanup_needed" {
			continue
		}
		if a.spaceID == spaceID {
			spaceBytes += a.byteSize
		}
		if a.userID == userID {
			userBytes += a.byteSize
		}
	}
	return spaceBytes, userBytes
}

func (m *ledgerQuotaModel) admit(spaceID, editionID uuid.UUID, userID string, byteSize int64) (uuid.UUID, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	spaceBytes, userBytes := m.reservedBytesLocked(spaceID, userID, uuid.Nil)
	if spaceBytes+byteSize > m.maxSpace {
		return uuid.Nil, &admissionLimit{retryAfter: 60, message: "space quota"}
	}
	if userBytes+byteSize > m.maxUser {
		return uuid.Nil, &admissionLimit{retryAfter: 60, message: "user quota"}
	}
	id := uuid.New()
	m.attempts[id] = &ledgerAttemptRow{
		id: id, spaceID: spaceID, editionID: editionID, userID: userID, byteSize: byteSize, state: "pending",
	}
	return id, nil
}

func (m *ledgerQuotaModel) commit(attemptID uuid.UUID) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	a, ok := m.attempts[attemptID]
	if !ok || a.state != "pending" {
		return ErrInvalidObject
	}
	spaceBytes, userBytes := m.reservedBytesLocked(a.spaceID, a.userID, a.id)
	if spaceBytes+a.byteSize > m.maxSpace {
		return &admissionLimit{retryAfter: 60, message: "space quota"}
	}
	if userBytes+a.byteSize > m.maxUser {
		return &admissionLimit{retryAfter: 60, message: "user quota"}
	}
	// Retire any live attachment on the same edition (trigger sets its attempt to cleanup_needed).
	for _, att := range m.attachments {
		if att.spaceID == a.spaceID && att.editionID == a.editionID && !att.retiring {
			att.retiring = true
			if old := m.attempts[att.attemptID]; old != nil && old.state != "cleaned" {
				old.state = "cleanup_needed"
			}
		}
	}
	attID := uuid.New()
	m.attachments[attID] = &ledgerAttachmentRow{
		id: attID, attemptID: a.id, spaceID: a.spaceID, editionID: a.editionID, byteSize: a.byteSize,
	}
	a.state = "committed"
	return nil
}

func (m *ledgerQuotaModel) retireEdition(spaceID, editionID uuid.UUID) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, att := range m.attachments {
		if att.spaceID == spaceID && att.editionID == editionID && !att.retiring {
			att.retiring = true
			if old := m.attempts[att.attemptID]; old != nil && old.state != "cleaned" {
				old.state = "cleanup_needed"
			}
		}
	}
}

func (m *ledgerQuotaModel) cleanAttempt(attemptID uuid.UUID) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for id, att := range m.attachments {
		if att.attemptID == attemptID && att.retiring {
			delete(m.attachments, id)
		}
	}
	if a := m.attempts[attemptID]; a != nil && a.state == "cleanup_needed" {
		a.state = "cleaned"
	}
}

func TestSingleLedgerQuotaNoDoubleCountOnRetiringAndReplacement(t *testing.T) {
	spaceID, editionID := uuid.New(), uuid.New()
	const fileSize int64 = 40 << 20
	// Quota fits exactly two 40 MiB physical objects (80 MiB).
	model := newLedgerQuotaModel(80<<20, 160<<20)

	// 1. Admit and commit first 40 MiB PDF -> 40 MiB reserved.
	a1, err := model.admit(spaceID, editionID, "u1", fileSize)
	if err != nil {
		t.Fatalf("admit 1: %v", err)
	}
	if err := model.commit(a1); err != nil {
		t.Fatalf("commit 1: %v", err)
	}

	// 2. Retire PDF 1 (attachment row still exists with retiring=true, attempt=cleanup_needed).
	// Must count as 40 MiB ONCE, NOT 80 MiB!
	model.retireEdition(spaceID, editionID)
	sb, ub := model.reservedBytesLocked(spaceID, "u1", uuid.Nil)
	if sb != fileSize || ub != fileSize {
		t.Fatalf("retiring object double-counted: space=%d user=%d, want %d", sb, ub, fileSize)
	}

	// 3. Admit and commit replacement 40 MiB PDF while PDF 1 is still retiring -> 80 MiB total (fits!).
	a2, err := model.admit(spaceID, editionID, "u1", fileSize)
	if err != nil {
		t.Fatalf("admit 2 while PDF 1 retiring should succeed: %v", err)
	}
	if err := model.commit(a2); err != nil {
		t.Fatalf("commit 2: %v", err)
	}

	// 4. Attempting a 3rd 40 MiB upload before PDF 1 is cleaned MUST be rejected (would be 120 MiB > 80 MiB).
	if _, err := model.admit(spaceID, editionID, "u1", fileSize); err == nil {
		t.Fatal("admit 3 exceeded physical space quota while retiring object still occupies storage")
	}

	// 5. Once maintenance cleans PDF 1, quota drops to 40 MiB and a new replacement fits.
	model.cleanAttempt(a1)
	sb, _ = model.reservedBytesLocked(spaceID, "u1", uuid.Nil)
	if sb != fileSize {
		t.Fatalf("after cleanup space bytes = %d, want %d", sb, fileSize)
	}
	a3, err := model.admit(spaceID, editionID, "u1", fileSize)
	if err != nil {
		t.Fatalf("admit 3 after cleanup failed: %v", err)
	}
	if err := model.commit(a3); err != nil {
		t.Fatalf("commit 3 failed: %v", err)
	}
	// PDF 2 was retired by commit 3 and still occupies physical storage -> total is 80 MiB.
	sb, _ = model.reservedBytesLocked(spaceID, "u1", uuid.Nil)
	if sb != 2*fileSize {
		t.Fatalf("after replacement space bytes = %d, want %d", sb, 2*fileSize)
	}
}

func TestConcurrentAdmissionRespectsPhysicalQuota(t *testing.T) {
	spaceID, editionID := uuid.New(), uuid.New()
	model := newLedgerQuotaModel(100<<20, 100<<20)

	var wg sync.WaitGroup
	var mu sync.Mutex
	admitted := 0
	for range 6 {
		wg.Go(func() {
			id, err := model.admit(spaceID, editionID, "u1", 40<<20)
			if err == nil {
				_ = model.commit(id)
				mu.Lock()
				admitted++
				mu.Unlock()
			}
		})
	}
	wg.Wait()
	if admitted != 2 {
		t.Fatalf("concurrent admissions = %d, want 2 (2 * 40 MiB <= 100 MiB)", admitted)
	}
	// Ensure context timeout isn't unused if extended later.
	_ = context.Background()
	_ = time.Second
}
