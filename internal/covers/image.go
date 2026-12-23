package covers

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/jpeg"
	_ "image/png"
	"io"
	"mime"
	"net/http"

	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

const (
	maxUploadBytes   = 499999
	maxDownloadBytes = 5 << 20
	maxImageSide     = 4096
	maxPixels        = 12000000
	maxJPEGSide      = 1600
	maxJPEGBytes     = 500000
)

var unsupportedImage = &httpx.Error{Status: http.StatusUnsupportedMediaType, Code: "unsupported_media",
	Message: "Use a static JPEG, WebP, or PNG image."}

func imageTooLarge(limit int) *httpx.Error {
	message := "The provider cover exceeds 5 MiB."
	if limit == maxUploadBytes {
		message = "The cover upload must be smaller than 500,000 bytes."
	}
	return &httpx.Error{Status: http.StatusRequestEntityTooLarge, Code: "too_large", Message: message}
}

func processImage(reader io.Reader, contentType string, limit int) ([]byte, error) {
	mediaType, _, err := mime.ParseMediaType(contentType)
	if err != nil || (mediaType != "image/jpeg" && mediaType != "image/webp" && mediaType != "image/png") {
		return nil, unsupportedImage
	}
	body, err := io.ReadAll(io.LimitReader(reader, int64(limit)+1))
	if err != nil {
		return nil, httpx.Invalid("image")
	}
	if len(body) > limit {
		return nil, imageTooLarge(limit)
	}
	if http.DetectContentType(body) != mediaType {
		return nil, unsupportedImage
	}

	config, format, err := image.DecodeConfig(bytes.NewReader(body))
	if err != nil || !allowedDimensions(config.Width, config.Height) {
		return nil, httpx.Invalid("image")
	}
	switch format {
	case "png":
		if err := checkPNG(body); err != nil {
			return nil, err
		}
	case "webp":
		if err := checkWebP(body, config); err != nil {
			return nil, err
		}
	case "jpeg":
		if err := checkJPEG(body); err != nil {
			return nil, err
		}
	default:
		return nil, unsupportedImage
	}
	source, _, err := image.Decode(bytes.NewReader(body))
	if err != nil || source.Bounds().Size() != image.Pt(config.Width, config.Height) {
		return nil, httpx.Invalid("image")
	}
	return encodeJPEG(source)
}

func allowedDimensions(w, h int) bool {
	return w > 0 && h > 0 && w <= maxImageSide && h <= maxImageSide && w*h <= maxPixels
}

func checkJPEG(body []byte) error {
	// The JPEG decoder stops at the first end marker. Walk segments to reject
	// multi-picture files and extra frames, including concatenated JPEG streams.
	inScan := false
	for i := 2; i < len(body); {
		if inScan {
			offset := bytes.IndexByte(body[i:], 0xff)
			if offset < 0 {
				break
			}
			i += offset
		}
		if body[i] != 0xff {
			break
		}
		for i < len(body) && body[i] == 0xff {
			i++
		}
		if i == len(body) {
			break
		}
		marker := body[i]
		i++
		switch {
		case marker == 0xd9:
			if i == len(body) {
				return nil
			}
			return unsupportedImage
		case marker == 0xd8:
			return unsupportedImage
		case marker == 0x01:
			continue
		case inScan && (marker == 0x00 || marker >= 0xd0 && marker <= 0xd7):
			continue
		}

		if len(body)-i < 2 {
			break
		}
		length := int(binary.BigEndian.Uint16(body[i : i+2]))
		if length < 2 || length > len(body)-i {
			break
		}
		if marker == 0xe2 && bytes.HasPrefix(body[i+2:i+length], []byte("MPF\x00")) {
			return unsupportedImage
		}
		inScan = marker == 0xda
		i += length
	}
	return httpx.Invalid("image")
}

func checkPNG(body []byte) error {
	// DecodeConfig can stop before animation or truncation in later chunks.
	for remaining := body[8:]; len(remaining) >= 12; {
		length := binary.BigEndian.Uint32(remaining[:4])
		if length > uint32(len(remaining)-12) {
			return httpx.Invalid("image")
		}
		switch string(remaining[4:8]) {
		case "acTL", "fcTL", "fdAT":
			return unsupportedImage
		case "IEND":
			if length == 0 && len(remaining) == 12 {
				return nil
			}
			return httpx.Invalid("image")
		}
		remaining = remaining[int(length)+12:]
	}
	return httpx.Invalid("image")
}

func checkWebP(body []byte, config image.Config) error {
	if len(body) < 12 || binary.LittleEndian.Uint32(body[4:8]) != uint32(len(body)-8) {
		return httpx.Invalid("image")
	}
	seenPixels := false
	for remaining := body[12:]; len(remaining) > 0; {
		if len(remaining) < 8 {
			return httpx.Invalid("image")
		}
		chunkLen := binary.LittleEndian.Uint32(remaining[4:8])
		available := uint32(len(remaining) - 8)
		if chunkLen > available || chunkLen+(chunkLen%2) > available {
			return httpx.Invalid("image")
		}
		data := remaining[8 : 8+int(chunkLen)]
		tag := string(remaining[:4])
		switch tag {
		case "ANIM", "ANMF":
			return unsupportedImage
		case "VP8X":
			if len(data) != 10 {
				return httpx.Invalid("image")
			}
			if data[0]&0x02 != 0 {
				return unsupportedImage
			}
		case "VP8 ", "VP8L":
			// In extended WebP, DecodeConfig reads the canvas size, not these encoded frame dimensions.
			w, h := webpFrameSize(tag, data)
			if seenPixels || w != config.Width || h != config.Height {
				return httpx.Invalid("image")
			}
			seenPixels = true
		}
		remaining = remaining[8+int(chunkLen+chunkLen%2):]
	}
	if !seenPixels {
		return httpx.Invalid("image")
	}
	return nil
}

func webpFrameSize(tag string, data []byte) (int, int) {
	if tag == "VP8 " && len(data) >= 10 && data[0]&1 == 0 &&
		bytes.Equal(data[3:6], []byte{0x9d, 0x01, 0x2a}) {
		return int(binary.LittleEndian.Uint16(data[6:8]) & 0x3fff), int(binary.LittleEndian.Uint16(data[8:10]) & 0x3fff)
	}
	if tag == "VP8L" && len(data) >= 5 && data[0] == 0x2f {
		bits := binary.LittleEndian.Uint32(data[1:5])
		return int(bits&0x3fff) + 1, int((bits>>14)&0x3fff) + 1
	}
	return 0, 0
}

func encodeJPEG(source image.Image) ([]byte, error) {
	size := source.Bounds().Size()
	if longest := max(size.X, size.Y); longest > maxJPEGSide {
		size = image.Pt(max(1, size.X*maxJPEGSide/longest), max(1, size.Y*maxJPEGSide/longest))
	}
	var output bytes.Buffer
	for {
		target := image.NewRGBA(image.Rectangle{Max: size})
		draw.Draw(target, target.Bounds(), image.NewUniform(color.White), image.Point{}, draw.Src)
		if size == source.Bounds().Size() {
			draw.Draw(target, target.Bounds(), source, source.Bounds().Min, draw.Over)
		} else {
			draw.CatmullRom.Scale(target, target.Bounds(), source, source.Bounds(), draw.Over, nil)
		}
		for quality := 88; quality >= 28; quality -= 10 {
			output.Reset()
			if err := jpeg.Encode(&output, target, &jpeg.Options{Quality: quality}); err != nil {
				return nil, err
			}
			if output.Len() < maxJPEGBytes {
				return output.Bytes(), nil
			}
		}
		size = image.Pt(max(1, size.X*4/5), max(1, size.Y*4/5))
	}
}
