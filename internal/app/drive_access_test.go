package app

import "testing"

func TestOfflineDriveStatusRequiresOwner(t *testing.T) {
	t.Setenv("DRIVE_TOKEN_KEY", "")
	p := setupPhase4(t)
	p.profiles("owner", "reader", "outsider")
	_, path := p.createSpace("owner")
	p.joinReader(path, "owner", "reader")
	p.expect("GET", path+"/drive", "outsider", 404, "")
	p.expect("GET", path+"/drive", "reader", 403, "")
	p.expect("GET", path+"/drive", "owner", 503, "")
}
