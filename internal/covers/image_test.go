package covers

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"math/rand/v2"
	"net/http"
	"testing"

	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
)

func pngBytes(t *testing.T, picture image.Image) []byte {
	t.Helper()
	var body bytes.Buffer
	if err := png.Encode(&body, picture); err != nil {
		t.Fatal(err)
	}
	return body.Bytes()
}

func requireImageStatus(t *testing.T, err error, status int) {
	t.Helper()
	var apiError *httpx.Error
	if !errors.As(err, &apiError) || apiError.Status != status {
		t.Fatalf("image error = %v, wanted HTTP %d", err, status)
	}
}

func TestImageLimitAndFormats(t *testing.T) {
	pngInput := pngBytes(t, image.NewNRGBA(image.Rect(0, 0, 8, 8)))
	for name, dimensions := range map[string]image.Point{"side": {X: 4097, Y: 1}, "area": {X: 4000, Y: 3100}} {
		t.Run(name, func(t *testing.T) {
			input := bytes.Clone(pngInput)
			binary.BigEndian.PutUint32(input[16:20], uint32(dimensions.X))
			binary.BigEndian.PutUint32(input[20:24], uint32(dimensions.Y))
			binary.BigEndian.PutUint32(input[29:33], crc32.ChecksumIEEE(input[12:29]))
			_, err := processImage(bytes.NewReader(input), "image/png", maxUploadBytes)
			requireImageStatus(t, err, http.StatusUnprocessableEntity)
		})
	}
	_, err := processImage(bytes.NewReader(pngInput), "image/jpeg", maxUploadBytes)
	requireImageStatus(t, err, http.StatusUnsupportedMediaType)
	_, err = processImage(bytes.NewReader(pngInput[:len(pngInput)-4]), "image/png", maxUploadBytes)
	requireImageStatus(t, err, http.StatusUnprocessableEntity)
	_, err = processImage(bytes.NewReader([]byte{0xff, 0xd8, 0xff, 0x00}), "image/jpeg", maxUploadBytes)
	requireImageStatus(t, err, http.StatusUnprocessableEntity)
	_, err = processImage(bytes.NewReader(pngInput), "image/png", len(pngInput)-1)
	requireImageStatus(t, err, http.StatusRequestEntityTooLarge)

	// Insert an APNG animation-control chunk before the original IEND.
	var chunk [20]byte
	binary.BigEndian.PutUint32(chunk[:4], 8)
	copy(chunk[4:8], "acTL")
	binary.BigEndian.PutUint32(chunk[8:12], 2)
	binary.BigEndian.PutUint32(chunk[16:], crc32.ChecksumIEEE(chunk[4:16]))
	apng := append(bytes.Clone(pngInput[:len(pngInput)-12]), chunk[:]...)
	apng = append(apng, pngInput[len(pngInput)-12:]...)
	_, err = processImage(bytes.NewReader(apng), "image/png", maxUploadBytes)
	requireImageStatus(t, err, http.StatusUnsupportedMediaType)
}

func TestCoverRejectsConcatenatedJPEGFrames(t *testing.T) {
	var frame bytes.Buffer
	if err := jpeg.Encode(&frame, image.NewRGBA(image.Rect(0, 0, 4, 4)), nil); err != nil {
		t.Fatal(err)
	}
	stream := append(bytes.Clone(frame.Bytes()), frame.Bytes()...)
	_, err := processImage(bytes.NewReader(stream), "image/jpeg", maxUploadBytes)
	requireImageStatus(t, err, http.StatusUnsupportedMediaType)
}

func TestWebPStaticAndAnimated(t *testing.T) {
	for _, encoded := range []string{
		"UklGRh4AAABXRUJQVlA4TBEAAAAvAkAAEAfQjDpUpkaBiOh/AAA=",
		"UklGRlIAAABXRUJQVlA4WAoAAAAQAAAAAgAAAQAAQUxQSAcAAAAARkZGRkZGAFZQOCAkAAAAUAEAnQEqAwACAAFAJiUAToAoAAD++8Erkdv10THaS6XFoAAA",
	} {
		webp, err := base64.StdEncoding.DecodeString(encoded)
		if err != nil {
			t.Fatal(err)
		}
		result, err := processImage(bytes.NewReader(webp), "image/webp", maxUploadBytes)
		if err != nil || http.DetectContentType(result) != "image/jpeg" {
			t.Fatalf("static WebP could not be re-encoded: %v", err)
		}
	}
	animated, err := base64.StdEncoding.DecodeString("UklGRpQAAABXRUJQVlA4WAoAAAACAAAAAgAAAQAAQU5JTQYAAAAAAAAAAABBTk1GMAAAAAAAAAAAAAIAAAEAAAoAAAJWUDggGAAAADABAJ0BKgMAAgABQCYlpAADcAD+/TZoAEFOTUYwAAAAAAAAAAAAAgAAAQAACgAAAFZQOCAYAAAANAEAnQEqAwACAAAAJiWkAANwAP789AAA")
	if err != nil {
		t.Fatal(err)
	}
	_, err = processImage(bytes.NewReader(animated), "image/webp", maxUploadBytes)
	requireImageStatus(t, err, http.StatusUnsupportedMediaType)
}

func TestCoverReencodeDownscalesAndFlattens(t *testing.T) {
	transparent := image.NewNRGBA(image.Rect(0, 0, 1800, 200))
	transparent.SetNRGBA(0, 0, color.NRGBA{R: 255, A: 0})
	result, err := processImage(bytes.NewReader(pngBytes(t, transparent)), "image/png", maxUploadBytes)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := jpeg.Decode(bytes.NewReader(result))
	if err != nil {
		t.Fatal(err)
	}
	if size := decoded.Bounds().Size(); size.X != 1600 || size.Y != 177 {
		t.Fatalf("decoded cover size = %v", size)
	}
	if r, g, b, _ := decoded.At(0, 0).RGBA(); r != 65535 || g != 65535 || b != 65535 {
		t.Fatalf("transparent pixel was not flattened onto white: %d %d %d", r, g, b)
	}

	noisy := image.NewRGBA(image.Rect(0, 0, 1800, 1200))
	random := rand.New(rand.NewPCG(139, 421))
	for i := 0; i < len(noisy.Pix); i += 4 {
		v := random.Uint32()
		noisy.Pix[i], noisy.Pix[i+1], noisy.Pix[i+2], noisy.Pix[i+3] = byte(v), byte(v>>8), byte(v>>16), 255
	}
	var input bytes.Buffer
	if err := jpeg.Encode(&input, noisy, &jpeg.Options{Quality: 98}); err != nil {
		t.Fatal(err)
	}
	if input.Len() <= maxJPEGBytes {
		t.Fatalf("image fixture must begin over the JPEG output limit: %d bytes", input.Len())
	}
	_, tooLarge := processImage(bytes.NewReader(input.Bytes()), "image/jpeg", maxUploadBytes)
	requireImageStatus(t, tooLarge, http.StatusRequestEntityTooLarge)
	result, err = processImage(&input, "image/jpeg", maxDownloadBytes)
	if err != nil || len(result) >= maxJPEGBytes {
		t.Fatalf("large JPEG result = %d bytes, err=%v", len(result), err)
	}
}
