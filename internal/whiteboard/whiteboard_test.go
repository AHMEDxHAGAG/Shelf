package whiteboard

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestValidElementID(t *testing.T) {
	for _, id := range []string{"abc-123", "text_1", "el:42"} {
		if !validElementID(id) {
			t.Fatalf("expected valid ID %q", id)
		}
	}
	for _, id := range []string{"", "   ", "bad\nid", "bad\x00id", strings.Repeat("a", maxElementIDRunes+1)} {
		if validElementID(id) {
			t.Fatalf("expected invalid ID %q", id)
		}
	}
}

func TestNormalizeElementDataOverridesMetadata(t *testing.T) {
	ver := int32(5)
	nonce := int64(42)
	deleted := true
	raw, ok := normalizeElementData(ElementInput{
		ID:           "real-id",
		Version:      &ver,
		VersionNonce: &nonce,
		IsDeleted:    &deleted,
		Data:         json.RawMessage(`{"id":"spoof","version":999,"versionNonce":1,"isDeleted":false,"type":"text","text":"hello"}`),
	})
	if !ok {
		t.Fatal("expected valid element data")
	}
	var got map[string]any
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	if got["id"] != "real-id" || got["isDeleted"] != true || got["version"] != float64(5) || got["versionNonce"] != float64(42) || got["text"] != "hello" {
		t.Fatalf("unexpected normalized payload: %+v", got)
	}
}

func TestIsNewerVersion(t *testing.T) {
	if !isNewerVersion(2, 99, false, 1, 1, false) {
		t.Fatal("higher version must win")
	}
	if isNewerVersion(1, 1, false, 2, 99, false) {
		t.Fatal("lower version must lose")
	}
	if !isNewerVersion(2, 99, true, 2, 1, false) {
		t.Fatal("deletion must win same-version tie")
	}
	if isNewerVersion(2, 1, false, 2, 99, true) {
		t.Fatal("non-deletion must not resurrect same-version tombstone")
	}
	if !isNewerVersion(2, 10, false, 2, 20, false) {
		t.Fatal("lower nonce must win same-version non-delete tie")
	}
}
