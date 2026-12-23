// Package app exposes the HTTP handler to the Vercel Go entrypoint.
package app

import (
	"net/http"

	"github.com/AHMEDxHAGAG/Shelf/internal/app"
)

// NewHandler bridges Vercel's generated module to the internal application.
func NewHandler() http.Handler {
	return app.NewHandler()
}
