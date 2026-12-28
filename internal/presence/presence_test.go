package presence

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func TestPoseAndMessageBounds(t *testing.T) {
	x, z, yaw, seat := 6.15, 2.88, -1.5, 19
	pose := &Pose{X: &x, Z: &z, Yaw: &yaw, Zone: "desks", Seat: &seat, Carrying: true}
	raw, err := json.Marshal(pose)
	var received Pose
	if err != nil || json.Unmarshal(raw, &received) != nil || !received.Carrying {
		t.Fatal("carried book flag did not survive JSON round-trip")
	}
	if !pose.valid() || !(*Pose)(nil).valid() {
		t.Fatal("valid or legacy pose rejected")
	}
	seat = 20
	if pose.valid() {
		t.Fatal("nonexistent seat accepted")
	}
	seat, z, pose.Zone = 31, -3.3, "gallery"
	if !pose.valid() {
		t.Fatal("gallery seat rejected")
	}
	seat = 32
	if pose.valid() {
		t.Fatal("outside gallery seat accepted")
	}
	pose.Zone, z, seat = "lounge", 11.54, 35
	if !pose.valid() {
		t.Fatal("south lounge rejected")
	}
	for seat = 36; seat <= 38; seat++ {
		if !pose.valid() {
			t.Fatalf("sofa seat %d rejected", seat)
		}
	}
	seat = 39
	if pose.valid() {
		t.Fatal("out-of-range seat accepted")
	}
	pose.Zone = "desks"
	pose.Seat = nil
	z = -1
	if pose.valid() {
		t.Fatal("outside floor accepted")
	}
	z = 1
	pose.Zone = "private"
	if pose.valid() {
		t.Fatal("unknown zone accepted")
	}
	if !validMessage(strings.Repeat("ع", 160), "browsing") {
		t.Fatal("rejected 160 Unicode characters")
	}
	for _, s := range []string{"", "   ", "one\ntwo", strings.Repeat("ع", 161), "\x00"} {
		if validMessage(s, "browsing") {
			t.Error("invalid chat accepted")
		}
	}
	if validMessage("hello", "reading") {
		t.Fatal("chat during reading")
	}
}

func TestStairHeightRequiresUnseatedPlayerAtStairs(t *testing.T) {
	x, z, yaw, height := 13.34, -.2, .8, .4
	p := Pose{X: &x, Z: &z, Yaw: &yaw, Zone: "lounge", Stair: &height}
	if !p.valid() {
		t.Fatal("stair pose was rejected")
	}
	seat := 0
	p.Seat = &seat
	if p.valid() {
		t.Fatal("seated climber accepted")
	}
	p.Seat = nil
	height = 1.1
	if p.valid() {
		t.Fatal("invalid height accepted")
	}
	height = .8
	x = 2
	if p.valid() {
		t.Fatal("stair pose accepted off the stairs")
	}
}

func TestHandoffRequestValidation(t *testing.T) {
	x, z, yaw := 4.0, 2.0, 0.0
	bookID := uuid.New()
	otherBook := uuid.New()
	validID := "handoff_id_0000001"
	carrying := &Pose{X: &x, Z: &z, Yaw: &yaw, Zone: "desks", Carrying: true, BookID: &bookID}

	offer := &HandoffRequest{ID: validID, To: "bob", BookID: &bookID, Status: "offer"}
	if !offer.valid("alice", "browsing", carrying) {
		t.Fatal("valid offer rejected")
	}
	if offer.valid("bob", "browsing", carrying) {
		t.Fatal("self-handoff accepted")
	}
	if offer.valid("alice", "reading", carrying) {
		t.Fatal("offer during reading accepted")
	}
	if offer.valid("alice", "browsing", nil) {
		t.Fatal("offer without pose accepted")
	}
	if offer.valid("alice", "browsing", &Pose{X: &x, Z: &z, Yaw: &yaw, Zone: "desks", Carrying: false, BookID: &bookID}) {
		t.Fatal("offer without carrying flag accepted")
	}
	if offer.valid("alice", "browsing", &Pose{X: &x, Z: &z, Yaw: &yaw, Zone: "desks", Carrying: true, BookID: &otherBook}) {
		t.Fatal("offer with mismatched carried book accepted")
	}

	for _, bad := range []*HandoffRequest{
		{ID: "short", To: "bob", BookID: &bookID, Status: "offer"},
		{ID: validID, To: "", BookID: &bookID, Status: "offer"},
		{ID: validID, To: "   ", BookID: &bookID, Status: "offer"},
		{ID: validID, To: "bob\n", BookID: &bookID, Status: "offer"},
		{ID: validID, To: strings.Repeat("a", 161), BookID: &bookID, Status: "offer"},
		{ID: validID, To: "bob", BookID: nil, Status: "offer"},
		{ID: validID, To: "bob", BookID: &uuid.Nil, Status: "offer"},
		{ID: validID, To: "bob", BookID: &bookID, Status: "steal"},
	} {
		if bad.valid("alice", "browsing", carrying) {
			t.Errorf("invalid handoff accepted: %+v", bad)
		}
	}

	// Responses and cancels do not require carrying pose.
	for _, status := range []string{"accepted", "declined", "cancelled"} {
		req := &HandoffRequest{ID: validID, To: "alice", BookID: &bookID, Status: status}
		if !req.valid("bob", "browsing", nil) {
			t.Errorf("valid %s rejected", status)
		}
	}
}

func TestTypingValidationAndEntryPrivacy(t *testing.T) {
	tr, fa := true, false
	if !validTyping(nil, "browsing") || !validTyping(nil, "reading") {
		t.Fatal("nil typing should be accepted in all states")
	}
	if !validTyping(&fa, "browsing") || !validTyping(&fa, "reading") {
		t.Fatal("clearing typing should be accepted in all states")
	}
	if !validTyping(&tr, "browsing") {
		t.Fatal("typing while browsing rejected")
	}
	if validTyping(&tr, "reading") {
		t.Fatal("typing while reading accepted")
	}
	raw, err := json.Marshal(Entry{UserID: "u1", State: "browsing"})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "typing_until") {
		t.Fatalf("empty typing_until should be omitted: %s", raw)
	}
}

func TestVoicePoseValidation(t *testing.T) {
	x, z, yaw := 4.0, 5.0, 0.0
	p := Pose{X: &x, Z: &z, Yaw: &yaw, Zone: "desks", Mic: true}
	if p.valid() {
		t.Fatal("mic without voice session accepted")
	}
	p.Mic, p.Camera = false, true
	if p.valid() {
		t.Fatal("camera without voice session accepted")
	}
	p.Voice = "voice_channel_0001"
	if !p.valid() {
		t.Fatal("camera with muted microphone rejected")
	}
	p.Mic = true
	p.Voice = "short"
	if p.valid() {
		t.Fatal("invalid voice session ID accepted")
	}
	p.Voice = "voice_channel_0001"
	if !p.valid() {
		t.Fatal("valid voice+mic pose rejected")
	}
}
