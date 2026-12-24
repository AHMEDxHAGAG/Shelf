package covers

import (
	"bytes"
	"encoding/binary"
	"errors"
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

var (
	unsupportedImage = &httpx.Error{Status: http.StatusUnsupportedMediaType, Code: "unsupported_media",
		Message: "Use a static JPEG, WebP, or PNG image."}
	unsupportedUploadImage = &httpx.Error{Status: http.StatusUnsupportedMediaType, Code: "unsupported_media",
		Message: "Upload a static JPEG, WebP, or PNG image."}
)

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
		var maxBytesErr *http.MaxBytesError
		if errors.As(err, &maxBytesErr) {
			return nil, imageTooLarge(limit)
		}
		return nil, httpx.Invalid("image")
	}
	if len(body) > limit {
		return nil, imageTooLarge(limit)
	}
	return processImageBytes(body, mediaType)
}

func processImageBytes(body []byte, mediaType string) ([]byte, error) {
	if mediaType != "image/jpeg" && mediaType != "image/webp" && mediaType != "image/png" {
		return nil, unsupportedImage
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
	if format == "jpeg" {
		source = applyOrientation(source, jpegOrientation(body))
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
			if isJPEGEndPadding(body[i:]) {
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
			if !isSingleImageMPF(body[i+2 : i+length]) {
				return unsupportedImage
			}
		}
		inScan = marker == 0xda
		i += length
	}
	return httpx.Invalid("image")
}

func isJPEGEndPadding(trailing []byte) bool {
	for _, b := range trailing {
		if b != 0x00 && b != ' ' && b != '\t' && b != '\r' && b != '\n' {
			return false
		}
	}
	return true
}

func tiffByteOrder(tiff []byte) (binary.ByteOrder, bool) {
	if len(tiff) < 8 {
		return nil, false
	}
	switch {
	case tiff[0] == 'I' && tiff[1] == 'I' && tiff[2] == 0x2a && tiff[3] == 0x00:
		return binary.LittleEndian, true
	case tiff[0] == 'M' && tiff[1] == 'M' && tiff[2] == 0x00 && tiff[3] == 0x2a:
		return binary.BigEndian, true
	default:
		return nil, false
	}
}

// isSingleImageMPF permits APP2 MPF metadata describing a single image (such as
// gain-map/preview camera metadata without extra frames) and rejects multi-image or malformed MPF.
func isSingleImageMPF(seg []byte) bool {
	if len(seg) < 14 || !bytes.HasPrefix(seg, []byte("MPF\x00")) {
		return false
	}
	tiff := seg[4:]
	order, ok := tiffByteOrder(tiff)
	if !ok {
		return false
	}
	ifdOffset := int(order.Uint32(tiff[4:8]))
	if ifdOffset < 8 || ifdOffset > len(tiff)-2 {
		return false
	}
	numEntries := int(order.Uint16(tiff[ifdOffset : ifdOffset+2]))
	tableEnd := ifdOffset + 2 + numEntries*12
	if tableEnd > len(tiff) {
		return false
	}
	foundCount := false
	for idx := range numEntries {
		entry := tiff[ifdOffset+2+idx*12 : ifdOffset+2+(idx+1)*12]
		tag := order.Uint16(entry[0:2])
		fieldType := order.Uint16(entry[2:4])
		count := order.Uint32(entry[4:8])
		switch tag {
		case 0xb001: // NumberOfImages (LONG, count=1)
			if fieldType != 4 || count != 1 {
				return false
			}
			if order.Uint32(entry[8:12]) != 1 {
				return false
			}
			foundCount = true
		case 0xb002: // MPEntry (UNDEFINED, 16 bytes per image)
			if fieldType != 7 || count != 16 {
				return false
			}
			entryOffset := int(order.Uint32(entry[8:12]))
			if entryOffset < 8 || entryOffset > len(tiff)-16 {
				return false
			}
			imageType := order.Uint32(tiff[entryOffset:entryOffset+4]) & 0x00ffffff
			if imageType == 0x020001 || imageType == 0x020002 || imageType == 0x020003 {
				return false
			}
		}
	}
	return foundCount
}

func jpegOrientation(body []byte) int {
	if len(body) < 2 || body[0] != 0xff || body[1] != 0xd8 {
		return 1
	}
	for i := 2; i < len(body); {
		if body[i] != 0xff {
			return 1
		}
		for i < len(body) && body[i] == 0xff {
			i++
		}
		if i >= len(body) {
			return 1
		}
		marker := body[i]
		i++
		if marker == 0xda || marker == 0xd9 {
			return 1
		}
		if marker == 0x01 || (marker >= 0xd0 && marker <= 0xd7) {
			continue
		}
		if len(body)-i < 2 {
			return 1
		}
		length := int(binary.BigEndian.Uint16(body[i : i+2]))
		if length < 2 || length > len(body)-i {
			return 1
		}
		if marker == 0xe1 && length >= 16 && bytes.HasPrefix(body[i+2:i+length], []byte("Exif\x00\x00")) {
			if orient := parseEXIFOrientation(body[i+8 : i+length]); orient >= 1 && orient <= 8 {
				return orient
			}
		}
		i += length
	}
	return 1
}

func parseEXIFOrientation(tiff []byte) int {
	order, ok := tiffByteOrder(tiff)
	if !ok {
		return 1
	}
	ifdOffset := int(order.Uint32(tiff[4:8]))
	if ifdOffset < 8 || ifdOffset > len(tiff)-2 {
		return 1
	}
	numEntries := int(order.Uint16(tiff[ifdOffset : ifdOffset+2]))
	tableEnd := ifdOffset + 2 + numEntries*12
	if tableEnd > len(tiff) {
		return 1
	}
	for idx := range numEntries {
		entry := tiff[ifdOffset+2+idx*12 : ifdOffset+2+(idx+1)*12]
		tag := order.Uint16(entry[0:2])
		fieldType := order.Uint16(entry[2:4])
		count := order.Uint32(entry[4:8])
		if tag == 0x0112 && fieldType == 3 && count == 1 {
			val := int(order.Uint16(entry[8:10]))
			if val >= 1 && val <= 8 {
				return val
			}
			return 1
		}
	}
	return 1
}

func applyOrientation(src image.Image, orientation int) image.Image {
	if orientation <= 1 || orientation > 8 {
		return src
	}
	bounds := src.Bounds()
	w, h := bounds.Dx(), bounds.Dy()
	var dst *image.RGBA
	if orientation >= 5 {
		dst = image.NewRGBA(image.Rect(0, 0, h, w))
	} else {
		dst = image.NewRGBA(image.Rect(0, 0, w, h))
	}
	dw, dh := dst.Bounds().Dx(), dst.Bounds().Dy()
	for dy := range dh {
		for dx := range dw {
			var sx, sy int
			switch orientation {
			case 2: // flip horizontal
				sx, sy = w-1-dx, dy
			case 3: // rotate 180
				sx, sy = w-1-dx, h-1-dy
			case 4: // flip vertical
				sx, sy = dx, h-1-dy
			case 5: // transpose
				sx, sy = dy, dx
			case 6: // rotate 90 CW
				sx, sy = dy, h-1-dx
			case 7: // transverse
				sx, sy = w-1-dy, h-1-dx
			case 8: // rotate 270 CW
				sx, sy = w-1-dy, dx
			}
			dst.Set(dx, dy, src.At(bounds.Min.X+sx, bounds.Min.Y+sy))
		}
	}
	return dst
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
