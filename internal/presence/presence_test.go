package presence

import (
	"strings"
	"testing"
)

func TestPoseAndMessageBounds(t *testing.T) {
	x, z, yaw, seat := 6.15, 2.88, -1.5, 19
	pose := &Pose{X: &x, Z: &z, Yaw: &yaw, Zone: "desks", Seat: &seat}
	if !pose.valid() || !(*Pose)(nil).valid() {
		t.Fatal("valid or legacy pose rejected")
	}
	seat = 20
	if pose.valid() {
		t.Fatal("nonexistent seat accepted")
	}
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
