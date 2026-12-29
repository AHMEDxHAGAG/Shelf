package admin

import (
	"reflect"
	"testing"
)

func TestParseBootstrapIDs(t *testing.T) {
	got := ParseBootstrapIDs("  user_a, user_b;\nuser_a\tuser_c , , bad\x00id  ")
	want := []string{"user_a", "user_b", "user_c"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("ParseBootstrapIDs = %#v, want %#v", got, want)
	}
	if empty := ParseBootstrapIDs("   ,,,  "); len(empty) != 0 {
		t.Fatalf("expected empty slice, got %#v", empty)
	}
}
