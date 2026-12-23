package handler

import (
	"net/http"

	"github.com/AHMEDxHAGAG/Shelf/app"
)

var handler = app.NewHandler()

func Handler(w http.ResponseWriter, r *http.Request) {
	handler.ServeHTTP(w, r)
}
