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
