package main

import (
	"log"
	"net/http"
	"time"

	handler "github.com/AHMEDxHAGAG/Shelf/api"
)

func main() {
	server := &http.Server{
		Addr:              ":8080",
		Handler:           http.HandlerFunc(handler.Handler),
		ReadHeaderTimeout: 5 * time.Second,
	}
	log.Printf("Shelf API listening on %s", server.Addr)
	log.Fatal(server.ListenAndServe())
}
