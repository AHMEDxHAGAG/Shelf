// Package public exposes the same bundled catalog the web app uses on an
// installation without a provisioned Midnight Shelf.
package public

import _ "embed"

//go:embed midnight-shelf.json
var MidnightShelf []byte
