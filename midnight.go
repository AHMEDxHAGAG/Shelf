// Package shelf exposes the same bundled catalog the web app uses on an
// installation without a provisioned Midnight Shelf.
package shelf

import _ "embed"

//go:embed public/midnight-shelf.json
var MidnightShelf []byte
