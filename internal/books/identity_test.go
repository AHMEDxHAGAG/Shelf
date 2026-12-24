package books

import "testing"

// @tier durable
func TestIdentityNormalization(t *testing.T) {
	for _, test := range []struct{ input, want string }{
		{"  Ｓtraße—Guide…\u00a0", "strasse guide"},
		{"A_É-Reader\u2003THE 2nd", "a é reader the 2nd"},
		{"E\u0301tude / #1", "étude 1"},
		{"日本語、読書。", "日本語 読書"},
		{"—\t…", ""},
	} {
		if got := identityKey(test.input); got != test.want {
			t.Errorf("identityKey(%q) = %q, want %q", test.input, got, test.want)
		}
	}
}

// @tier durable
func TestCanonicalISBN(t *testing.T) {
	for _, test := range []struct{ input, want string }{
		{"0-306-40615-2", "9780306406157"},
		{"978 0 306 40615 7", "9780306406157"},
		{"0-8044-2957-x", "9780804429573"},
		{"979-10-90636-07-1", "9791090636071"},
		{"0306406153", ""},
		{"9780306406158", ""},
		{" 0306406152", ""},
		{"9780306406157\t", ""},
		{"4006381333931", ""},
	} {
		got := test.input
		ok := canonicalISBN(&got)
		if ok != (test.want != "") || ok && got != test.want {
			t.Errorf("canonicalISBN(%q) = %q, %t, want %q", test.input, got, ok, test.want)
		}
	}
}

// @tier durable
func TestCanonicalOpenLibraryIDs(t *testing.T) {
	for _, test := range []struct {
		input, prefix, want string
		isWork              bool
	}{
		{"/works/ol123w", "/works/", "OL123W", true},
		{"oL456M", "/books/", "OL456M", false},
		{"OL4M", "/works/", "", true},
		{"/works/OL12W/", "/works/", "", true},
		{"/works/OL4M", "/books/", "", false},
		{"https://openlibrary.org/books/OL4M", "/books/", "", false},
	} {
		pattern := editionPattern
		if test.isWork {
			pattern = workPattern
		}
		got := test.input
		ok := canonicalOL(&got, test.prefix, pattern)
		if ok != (test.want != "") || ok && got != test.want {
			t.Errorf("canonicalOL(%q) = %q, %t, want %q", test.input, got, ok, test.want)
		}
	}
}

// @tier durable
func TestUpdateTrashIdentity(t *testing.T) {
	strPtr := func(s string) *string { return &s }

	base := identity{
		Title:         "dune",
		Author:        "frank herbert",
		Work:          strPtr("OL893415W"),
		ISBNs:         []string{"9780441172719"},
		Editions:      []string{"OL7353617M"},
		TargetVersion: 7,
	}

	t.Run("clearing ol_work_id skips trash check on unchanged edition identifiers", func(t *testing.T) {
		cleared := base
		cleared.Work = nil
		got, check := updateTrashIdentity(cleared, false, true)
		if check {
			t.Fatalf("expected checkTrash=false when clearing ol_work_id, got %+v", got)
		}
		if got.Work != nil || len(got.ISBNs) != 0 || len(got.Editions) != 0 || got.Title != "" || got.Author != "" {
			t.Fatalf("expected empty trash identity, got %+v", got)
		}
	})

	t.Run("editing title/author excludes unchanged work and edition identifiers", func(t *testing.T) {
		got, check := updateTrashIdentity(base, true, false)
		if !check {
			t.Fatal("expected checkTrash=true when title/author changed")
		}
		if got.Title != "dune" || got.Author != "frank herbert" {
			t.Fatalf("expected changed title/author, got %+v", got)
		}
		if got.Work != nil || len(got.ISBNs) != 0 || len(got.Editions) != 0 {
			t.Fatalf("unchanged identifiers leaked into trash check: %+v", got)
		}
		if got.TargetVersion != 7 {
			t.Fatalf("expected TargetVersion=7, got %d", got.TargetVersion)
		}
	})

	t.Run("changing ol_work_id checks only the new work ID", func(t *testing.T) {
		got, check := updateTrashIdentity(base, false, true)
		if !check {
			t.Fatal("expected checkTrash=true when ol_work_id was set")
		}
		if got.Work == nil || *got.Work != "OL893415W" {
			t.Fatalf("expected new ol_work_id, got %+v", got)
		}
		if got.Title != "" || got.Author != "" || len(got.ISBNs) != 0 || len(got.Editions) != 0 {
			t.Fatalf("unchanged fields leaked into trash check: %+v", got)
		}
	})

	t.Run("changing both title/author and ol_work_id still omits unchanged editions", func(t *testing.T) {
		got, check := updateTrashIdentity(base, true, true)
		if !check {
			t.Fatal("expected checkTrash=true")
		}
		if got.Title != "dune" || got.Author != "frank herbert" || got.Work == nil || *got.Work != "OL893415W" {
			t.Fatalf("unexpected trash identity: %+v", got)
		}
		if len(got.ISBNs) != 0 || len(got.Editions) != 0 {
			t.Fatalf("unchanged edition identifiers leaked into trash check: %+v", got)
		}
	})

	t.Run("unchanged identity skips trash check", func(t *testing.T) {
		if _, check := updateTrashIdentity(base, false, false); check {
			t.Fatal("expected checkTrash=false when neither pair nor work changed")
		}
	})
}

// @tier durable
func TestSameID(t *testing.T) {
	a, b, c := "OL1W", "OL1W", "OL2W"
	if !sameID(nil, nil) {
		t.Fatal("expected nil == nil")
	}
	if sameID(&a, nil) || sameID(nil, &a) {
		t.Fatal("expected nil != non-nil")
	}
	if !sameID(&a, &b) {
		t.Fatal("expected equal values to match")
	}
	if sameID(&a, &c) {
		t.Fatal("expected different values not to match")
	}
}
