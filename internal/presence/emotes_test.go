package presence

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func testPose(x, z float64, zone string) *Pose {
	yaw := 0.0
	return &Pose{X: &x, Z: &z, Yaw: &yaw, Zone: zone}
}

func TestEmoteValidationAndDistance(t *testing.T) {
	p := testPose(4.0, 4.0, "desks")

	for _, kind := range []string{"wave", "cheer", "shush"} {
		e := &EmoteInput{Kind: kind}
		if !e.valid("alice", "browsing", nil) {
			t.Fatalf("expected %s to be valid while browsing", kind)
		}
		if e.valid("alice", "reading", p) {
			t.Fatalf("expected %s to be rejected while reading", kind)
		}
		withTarget := &EmoteInput{Kind: kind, TargetUserID: "bob"}
		if withTarget.valid("alice", "browsing", p) {
			t.Fatalf("expected non-targeted %s with target to be rejected", kind)
		}
	}

	bonk := &EmoteInput{Kind: "bonk", TargetUserID: "bob"}
	if !bonk.valid("alice", "browsing", p) {
		t.Fatal("expected valid bonk to pass")
	}
	if bonk.valid("alice", "browsing", nil) {
		t.Fatal("expected bonk without pose to fail")
	}
	if bonk.valid("alice", "reading", p) {
		t.Fatal("expected bonk while reading to fail")
	}
	if bonk.valid("bob", "browsing", p) {
		t.Fatal("expected self-bonk to fail")
	}
	for _, badTarget := range []string{"", " ", " bob", "bob\n", strings.Repeat("x", 161)} {
		if (&EmoteInput{Kind: "bonk", TargetUserID: badTarget}).valid("alice", "browsing", p) {
			t.Fatalf("expected invalid bonk target %q to fail", badTarget)
		}
	}
	if (&EmoteInput{Kind: "punch"}).valid("alice", "browsing", p) {
		t.Fatal("expected unknown emote kind to fail")
	}

	stair := 0.5
	onStairs := testPose(13.34, 0.2, "lounge")
	onStairs.Stair = &stair
	if bonk.valid("alice", "browsing", onStairs) {
		t.Fatal("expected bonk while climbing stairs to fail")
	}

	if !canBonkTarget(testPose(4, 4, "desks"), testPose(4+MaxBonkDistanceMeters, 4, "stacks")) {
		t.Fatal("expected target at max ground distance to be reachable")
	}
	if canBonkTarget(testPose(4, 4, "desks"), testPose(4+MaxBonkDistanceMeters+0.01, 4, "desks")) {
		t.Fatal("expected target beyond max distance to be rejected")
	}
	if canBonkTarget(testPose(4, 0.1, "stacks"), testPose(4, -0.1, "gallery")) {
		t.Fatal("expected cross-floor bonk to be rejected")
	}
	if canBonkTarget(testPose(4, 4, "desks"), onStairs) {
		t.Fatal("expected bonking player on stairs to be rejected")
	}

	raw, err := marshalEmote(bonk)
	if err != nil || raw == nil {
		t.Fatalf("marshalEmote failed: %v", err)
	}
	var decoded EmoteEvent
	if err := json.Unmarshal([]byte(*raw), &decoded); err != nil {
		t.Fatalf("unmarshal EmoteEvent failed: %v", err)
	}
	if decoded.ID == "" || decoded.Kind != "bonk" || decoded.TargetUserID != "bob" {
		t.Fatalf("unexpected decoded emote: %+v", decoded)
	}
}

func TestFilterVisibleEmotesPreventsReplaysAndLeaks(t *testing.T) {
	now := time.Date(2026, 12, 27, 12, 0, 10, 0, time.UTC)
	freshUntil := now.Add(2 * time.Second)
	expiredUntil := now.Add(-1 * time.Millisecond)

	entries := []Entry{
		{
			UserID:     "alice",
			State:      "browsing",
			Emote:      &EmoteEvent{ID: "e1", Kind: "bonk", TargetUserID: "bob"},
			EmoteUntil: &freshUntil,
		},
		{
			UserID:     "bob",
			State:      "browsing",
			NoBonks:    true,
			Emote:      &EmoteEvent{ID: "e2", Kind: "wave"},
			EmoteUntil: &freshUntil,
		},
		{
			UserID:     "carol",
			State:      "browsing",
			Emote:      &EmoteEvent{ID: "e3", Kind: "cheer"},
			EmoteUntil: &expiredUntil,
		},
		{
			UserID:     "dave",
			State:      "browsing",
			Emote:      &EmoteEvent{ID: "e4", Kind: "bonk", TargetUserID: "departed"},
			EmoteUntil: &freshUntil,
		},
		{
			UserID:     "eve",
			State:      "browsing",
			Emote:      &EmoteEvent{ID: "e5", Kind: "bonk", TargetUserID: "reader"},
			EmoteUntil: &freshUntil,
		},
		{
			UserID: "reader",
			State:  "reading",
		},
	}

	filterVisibleEmotes(entries, now)

	if entries[0].Emote != nil || entries[0].EmoteUntil != nil {
		t.Fatal("bonk targeting opted-out user should be suppressed")
	}
	if entries[1].Emote == nil || entries[1].Emote.Kind != "wave" {
		t.Fatal("valid wave should remain visible")
	}
	if entries[2].Emote != nil {
		t.Fatal("expired emote should be stripped")
	}
	if entries[3].Emote != nil {
		t.Fatal("bonk targeting departed user should be stripped")
	}
	if entries[4].Emote != nil {
		t.Fatal("bonk targeting reading user should be stripped")
	}
}
