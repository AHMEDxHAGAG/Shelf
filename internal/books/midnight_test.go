package books

import "testing"

func TestPackagedMidnightForks(t *testing.T) {
	all, err := packagedMidnight()
	if err != nil || len(all) != 800 {
		t.Fatalf("bundle: %d, %v", len(all), err)
	}
	for id, e := range all {
		if _, err := e.draft(); err != nil {
			t.Errorf("%s (%s): %#v", e.Title, id, err)
		}
		if midnightCover(id) == "" {
			t.Errorf("%s missing cover", id)
		}
	}
}
