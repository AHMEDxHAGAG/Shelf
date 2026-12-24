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

func insertJPEGSegment(t *testing.T, base []byte, marker byte, payload []byte) []byte {
	t.Helper()
	if len(base) < 2 || base[0] != 0xff || base[1] != 0xd8 {
		t.Fatal("invalid base JPEG")
	}
	segLen := len(payload) + 2
	out := make([]byte, 0, len(base)+4+len(payload))
	out = append(out, base[:2]...)
	out = append(out, 0xff, marker, byte(segLen>>8), byte(segLen))
	out = append(out, payload...)
	out = append(out, base[2:]...)
	return out
}

func makeMPFPayload(order binary.ByteOrder, numImages uint32, includeEntry bool, entryType uint32) []byte {
	var buf bytes.Buffer
	buf.WriteString("MPF\x00")
	if order == binary.LittleEndian {
		buf.Write([]byte{'I', 'I', 0x2a, 0x00})
	} else {
		buf.Write([]byte{'M', 'M', 0x00, 0x2a})
	}
	_ = binary.Write(&buf, order, uint32(8))
	numEntries := uint16(1)
	if includeEntry {
		numEntries = 2
	}
	_ = binary.Write(&buf, order, numEntries)
	// Tag 0xB001: NumberOfImages (LONG, count 1)
	_ = binary.Write(&buf, order, uint16(0xb001))
	_ = binary.Write(&buf, order, uint16(4))
	_ = binary.Write(&buf, order, uint32(1))
	_ = binary.Write(&buf, order, numImages)
	if includeEntry {
		entryOffset := uint32(8 + 2 + int(numEntries)*12)
		_ = binary.Write(&buf, order, uint16(0xb002))
		_ = binary.Write(&buf, order, uint16(7))
		_ = binary.Write(&buf, order, uint32(16*numImages))
		_ = binary.Write(&buf, order, entryOffset)
		for range numImages {
			_ = binary.Write(&buf, order, entryType)
			_ = binary.Write(&buf, order, uint32(0))
			_ = binary.Write(&buf, order, uint32(0))
			_ = binary.Write(&buf, order, uint16(0))
			_ = binary.Write(&buf, order, uint16(0))
		}
	}
	return buf.Bytes()
}

func makeEXIFOrientationPayload(order binary.ByteOrder, orientation uint16) []byte {
	var buf bytes.Buffer
	buf.WriteString("Exif\x00\x00")
	if order == binary.LittleEndian {
		buf.Write([]byte{'I', 'I', 0x2a, 0x00})
	} else {
		buf.Write([]byte{'M', 'M', 0x00, 0x2a})
	}
	_ = binary.Write(&buf, order, uint32(8))
	_ = binary.Write(&buf, order, uint16(1))
	_ = binary.Write(&buf, order, uint16(0x0112))
	_ = binary.Write(&buf, order, uint16(3))
	_ = binary.Write(&buf, order, uint32(1))
	_ = binary.Write(&buf, order, orientation)
	_ = binary.Write(&buf, order, uint16(0))
	return buf.Bytes()
}

func TestJPEGTrailingPaddingAndSingleImageMPF(t *testing.T) {
	var frame bytes.Buffer
	if err := jpeg.Encode(&frame, image.NewRGBA(image.Rect(0, 0, 4, 4)), nil); err != nil {
		t.Fatal(err)
	}
	base := frame.Bytes()

	// Trailing zero and whitespace padding after EOI should be tolerated.
	padded := append(bytes.Clone(base), 0x00, 0x00, ' ', '\t', '\r', '\n', 0x00)
	if _, err := processImage(bytes.NewReader(padded), "image/jpeg", maxUploadBytes); err != nil {
		t.Fatalf("padded JPEG rejected: %v", err)
	}
	// Non-padding trailing payload after EOI should still be rejected.
	trailingGarbage := append(bytes.Clone(base), 0x00, 0x42)
	_, err := processImage(bytes.NewReader(trailingGarbage), "image/jpeg", maxUploadBytes)
	requireImageStatus(t, err, http.StatusUnsupportedMediaType)

	// Single-image MPF (little-endian and big-endian, primary and gain-map types) should be tolerated.
	for _, tc := range []struct {
		name    string
		payload []byte
	}{
		{"single-LE-primary", makeMPFPayload(binary.LittleEndian, 1, true, 0x030000)},
		{"single-BE-gainmap", makeMPFPayload(binary.BigEndian, 1, true, 0x000000)},
		{"single-LE-no-entry", makeMPFPayload(binary.LittleEndian, 1, false, 0)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			withMPF := insertJPEGSegment(t, base, 0xe2, tc.payload)
			if _, err := processImage(bytes.NewReader(withMPF), "image/jpeg", maxUploadBytes); err != nil {
				t.Fatalf("%s rejected: %v", tc.name, err)
			}
		})
	}

	// Multi-image, zero-image, multi-frame, and malformed MPF must be rejected.
	for _, tc := range []struct {
		name    string
		payload []byte
	}{
		{"two-images", makeMPFPayload(binary.LittleEndian, 2, true, 0x030000)},
		{"zero-images", makeMPFPayload(binary.LittleEndian, 0, false, 0)},
		{"multiframe-panorama", makeMPFPayload(binary.BigEndian, 1, true, 0x020001)},
		{"truncated", []byte("MPF\x00II\x2a\x00")},
		{"bad-endian", []byte("MPF\x00XX\x2a\x00\x08\x00\x00\x00\x00\x00")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			withMPF := insertJPEGSegment(t, base, 0xe2, tc.payload)
			_, err := processImage(bytes.NewReader(withMPF), "image/jpeg", maxUploadBytes)
			requireImageStatus(t, err, http.StatusUnsupportedMediaType)
		})
	}
}

func TestJPEGEXIFOrientationApplied(t *testing.T) {
	// Create a 16x8 image with four distinct colored corners (8x4 quadrants so JPEG blocks stay clean).
	src := image.NewRGBA(image.Rect(0, 0, 16, 8))
	red := color.RGBA{R: 255, G: 0, B: 0, A: 255}
	green := color.RGBA{R: 0, G: 255, B: 0, A: 255}
	blue := color.RGBA{R: 0, G: 0, B: 255, A: 255}
	yellow := color.RGBA{R: 255, G: 255, B: 0, A: 255}
	for y := range 8 {
		for x := range 16 {
			switch {
			case x < 8 && y < 4:
				src.Set(x, y, red)
			case x >= 8 && y < 4:
				src.Set(x, y, green)
			case x < 8 && y >= 4:
				src.Set(x, y, blue)
			default:
				src.Set(x, y, yellow)
			}
		}
	}
	var baseBuf bytes.Buffer
	if err := jpeg.Encode(&baseBuf, src, &jpeg.Options{Quality: 95}); err != nil {
		t.Fatal(err)
	}
	base := baseBuf.Bytes()

	dominant := func(img image.Image, x, y int) string {
		r, g, b, _ := img.At(x, y).RGBA()
		r8, g8, b8 := r>>8, g>>8, b>>8
		switch {
		case r8 > 180 && g8 < 100 && b8 < 100:
			return "red"
		case r8 < 100 && g8 > 180 && b8 < 100:
			return "green"
		case r8 < 100 && g8 < 100 && b8 > 180:
			return "blue"
		case r8 > 180 && g8 > 180 && b8 < 100:
			return "yellow"
		default:
			return "other"
		}
	}

	cases := []struct {
		orient uint16
		order  binary.ByteOrder
		w, h   int
		tl, tr string
	}{
		{2, binary.LittleEndian, 16, 8, "green", "red"},
		{3, binary.BigEndian, 16, 8, "yellow", "blue"},
		{4, binary.LittleEndian, 16, 8, "blue", "yellow"},
		{5, binary.BigEndian, 8, 16, "red", "blue"},
		{6, binary.LittleEndian, 8, 16, "blue", "red"},
		{7, binary.BigEndian, 8, 16, "yellow", "green"},
		{8, binary.LittleEndian, 8, 16, "green", "yellow"},
	}

	for _, tc := range cases {
		withEXIF := insertJPEGSegment(t, base, 0xe1, makeEXIFOrientationPayload(tc.order, tc.orient))
		out, err := processImage(bytes.NewReader(withEXIF), "image/jpeg", maxUploadBytes)
		if err != nil {
			t.Fatalf("orientation %d failed: %v", tc.orient, err)
		}
		decoded, err := jpeg.Decode(bytes.NewReader(out))
		if err != nil {
			t.Fatalf("orientation %d decode failed: %v", tc.orient, err)
		}
		if sz := decoded.Bounds().Size(); sz.X != tc.w || sz.Y != tc.h {
			t.Fatalf("orientation %d size = %v, want %dx%d", tc.orient, sz, tc.w, tc.h)
		}
		if got := dominant(decoded, 1, 1); got != tc.tl {
			t.Fatalf("orientation %d top-left = %s, want %s", tc.orient, got, tc.tl)
		}
		if got := dominant(decoded, tc.w-2, 1); got != tc.tr {
			t.Fatalf("orientation %d top-right = %s, want %s", tc.orient, got, tc.tr)
		}
	}
}
