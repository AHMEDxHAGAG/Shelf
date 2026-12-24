package pdfs

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
)

type memoryCleanupStore struct {
	state           string
	storageKey      string
	expiresAt       time.Time
	liveAttachment  bool
	retiringAttach  bool
	inTx            bool
	sawTxDuringDel  bool
	now             time.Time
}

func (m *memoryCleanupStore) ClaimForCleanup(_ context.Context, attemptID uuid.UUID, grace time.Duration) (cleanupCandidate, error) {
	m.inTx = true
	defer func() { m.inTx = false }()

	if m.state != "pending" && m.state != "cleanup_needed" {
		return cleanupCandidate{Skip: true}, nil
	}
	if m.state == "pending" && m.now.Before(m.expiresAt) {
		return cleanupCandidate{Skip: true}, nil
	}
	if m.liveAttachment {
		m.state = "committed"
		return cleanupCandidate{Skip: true}, nil
	}
	if m.state == "pending" {
		m.state = "cleanup_needed"
	}
	return cleanupCandidate{
		ID:         attemptID,
		StorageKey: m.storageKey,
		PastGrace:  !m.now.Before(m.expiresAt.Add(grace)),
	}, nil
}

func (m *memoryCleanupStore) SettleCleaned(_ context.Context, _ uuid.UUID) (bool, error) {
	m.inTx = true
	defer func() { m.inTx = false }()

	if m.liveAttachment {
		return false, nil
	}
	m.retiringAttach = false
	if m.state != "cleanup_needed" {
		return false, nil
	}
	m.state = "cleaned"
	return true, nil
}

func TestCleanupRespectsGracePeriodAndRunsDeleteOutsideTx(t *testing.T) {
	attemptID := uuid.New()
	key := ObjectKey(uuid.New(), attemptID)
	expires := time.Date(2026, 12, 24, 10, 0, 0, 0, time.UTC)

	store := &memoryCleanupStore{
		state:      "pending",
		storageKey: key,
		expiresAt:  expires,
		now:        expires.Add(2 * time.Minute), // expired, but within 10m grace
	}
	deleteCalls := 0
	deleteKey := func(_ context.Context, gotKey string) error {
		if store.inTx {
			store.sawTxDuringDel = true
		}
		if gotKey != key {
			t.Fatalf("deleted wrong key %q, want %q", gotKey, key)
		}
		deleteCalls++
		return nil
	}

	// Sweep 1: expired but still inside grace period -> deletes object, keeps cleanup_needed.
	cleaned, err := cleanupAttempt(t.Context(), store, deleteKey, attemptID, CleanupGrace)
	if err != nil || cleaned {
		t.Fatalf("within grace: cleaned=%v err=%v, want false, nil", cleaned, err)
	}
	if store.state != "cleanup_needed" || deleteCalls != 1 || store.sawTxDuringDel {
		t.Fatalf("within grace state=%q calls=%d inTx=%v", store.state, deleteCalls, store.sawTxDuringDel)
	}

	// Sweep 2: after expires_at + CleanupGrace -> deletes again and settles to cleaned.
	store.now = expires.Add(CleanupGrace + time.Second)
	cleaned, err = cleanupAttempt(t.Context(), store, deleteKey, attemptID, CleanupGrace)
	if err != nil || !cleaned {
		t.Fatalf("after grace: cleaned=%v err=%v, want true, nil", cleaned, err)
	}
	if store.state != "cleaned" || deleteCalls != 2 || store.sawTxDuringDel {
		t.Fatalf("after grace state=%q calls=%d inTx=%v", store.state, deleteCalls, store.sawTxDuringDel)
	}
}

func TestCleanupRetriesFailedDeleteAndProtectsLiveAttachment(t *testing.T) {
	attemptID := uuid.New()
	key := ObjectKey(uuid.New(), attemptID)
	expires := time.Date(2026, 12, 24, 10, 0, 0, 0, time.UTC)

	t.Run("failed storage delete retains cleanup_needed and retiring attachment", func(t *testing.T) {
		store := &memoryCleanupStore{
			state:          "cleanup_needed",
			storageKey:     key,
			expiresAt:      expires,
			retiringAttach: true,
			now:            expires.Add(CleanupGrace + time.Minute),
		}
		cleaned, err := cleanupAttempt(t.Context(), store, func(context.Context, string) error {
			return errors.New("s3 outage")
		}, attemptID, CleanupGrace)
		if err == nil || cleaned {
			t.Fatalf("expected failure, got cleaned=%v err=%v", cleaned, err)
		}
		if store.state != "cleanup_needed" || !store.retiringAttach {
			t.Fatalf("failed delete lost state=%q retiring=%v", store.state, store.retiringAttach)
		}
	})

	t.Run("live attachment is never deleted", func(t *testing.T) {
		store := &memoryCleanupStore{
			state:          "pending",
			storageKey:     key,
			expiresAt:      expires,
			liveAttachment: true,
			now:            expires.Add(CleanupGrace + time.Minute),
		}
		called := false
		cleaned, err := cleanupAttempt(t.Context(), store, func(context.Context, string) error {
			called = true
			return nil
		}, attemptID, CleanupGrace)
		if err != nil || cleaned || called || store.state != "committed" {
			t.Fatalf("live attachment affected: cleaned=%v err=%v called=%v state=%q", cleaned, err, called, store.state)
		}
	})
}
