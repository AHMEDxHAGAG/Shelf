package app

import (
	"encoding/json"
	"testing"

	"github.com/AHMEDxHAGAG/Shelf/internal/presence"
)

func TestClosedPresenceRejectsLateHeartbeat(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "friend")
	_, path := p.createSpace("owner")
	p.joinReader(path, "owner", "friend")
	for i, tab := range []string{"friend_tab_0000001", "friend_tab_0000002"} {
		endpoint := path + "/presence/" + tab
		if i == 0 {
			p.expect("PUT", endpoint, "friend", 200, `{"state":"reading","seq":5}`)
		}
		p.expect("DELETE", endpoint, "friend", 204, "")
		for _, body := range []string{`{"state":"reading","seq":2}`, `{"state":"reading","seq":6}`} {
			p.expect("PUT", endpoint, "friend", 200, body)
			rec := p.expect("GET", path+"/presence", "owner", 200, "")
			var snap presence.Snapshot
			if err := json.Unmarshal(rec.Body.Bytes(), &snap); err != nil {
				t.Fatal(err)
			}
			if len(snap.Members) != 0 {
				t.Fatalf("closed tab restored: %s", rec.Body.String())
			}
		}
	}
	p.expect("PUT", path+"/presence/friend_tab_0000003", "friend", 200, `{"state":"browsing","seq":1}`)
}
