package pdfs

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"io"
	"io/fs"
	"net/url"
	"path"
	"strings"
)

const epubMIME = "application/epub+zip"

func fileType(name string) string {
	if strings.EqualFold(path.Ext(name), ".epub") {
		return epubMIME
	}
	return "application/pdf"
}

// Check the entire EPUB before publishing the attachment. The ZIP directory is
// untrusted. Bound both declared and actual output, check CRCs and reject aliases.
// Never extract to disk or dereference URLs, entities or external resources.
func validateEPUB(r io.Reader, in UploadInput) error {
	if in.ByteSize < 5 || in.ByteSize > MaxPDFBytes {
		return ErrInvalidObject
	}
	raw, err := io.ReadAll(io.LimitReader(r, in.ByteSize+1))
	if err != nil {
		return err
	}
	digest := sha256.Sum256(raw)
	if int64(len(raw)) != in.ByteSize || hex.EncodeToString(digest[:]) != in.SHA256 || !bytes.HasPrefix(raw, []byte("PK\x03\x04")) {
		return ErrInvalidObject
	}
	z, err := zip.NewReader(bytes.NewReader(raw), in.ByteSize)
	if err != nil || len(z.File) > 4096 {
		return ErrInvalidObject
	}
	files := map[string]*zip.File{}
	var total, text uint64
	for _, f := range z.File {
		name := strings.TrimSuffix(f.Name, "/")
		if !fs.ValidPath(name) || len(name) > 512 || strings.ContainsAny(name, "\\\x00:") ||
			files[name] != nil || f.Flags&1 != 0 || f.UncompressedSize64 > 12<<20 || f.CompressedSize64 > uint64(len(raw)) {
			return ErrInvalidObject
		}
		total += f.UncompressedSize64
		switch strings.ToLower(path.Ext(name)) {
		case ".xml", ".opf", ".ncx", ".xhtml", ".html", ".htm":
			text += f.UncompressedSize64
		}
		if total > 96<<20 || text > 16<<20 {
			return ErrInvalidObject
		}
		files[name] = f
		src, err := f.Open()
		if err != nil {
			return ErrInvalidObject
		}
		n, err := io.Copy(io.Discard, io.LimitReader(src, int64(f.UncompressedSize64)+1))
		src.Close()
		if err != nil || uint64(n) != f.UncompressedSize64 {
			return ErrInvalidObject
		}
	}
	read := func(name string, limit uint64) []byte {
		f := files[name]
		if f == nil || f.UncompressedSize64 > limit {
			return nil
		}
		src, err := f.Open()
		if err != nil {
			return nil
		}
		defer src.Close()
		data, err := io.ReadAll(io.LimitReader(src, int64(limit)))
		if err != nil {
			return nil
		}
		return data
	}
	var container struct {
		XMLName xml.Name `xml:"container"`
		Roots   []struct {
			Path string `xml:"full-path,attr"`
		} `xml:"rootfiles>rootfile"`
	}
	if string(read("mimetype", 64)) != epubMIME || xml.Unmarshal(read("META-INF/container.xml", 64<<10), &container) != nil || len(container.Roots) == 0 {
		return ErrInvalidObject
	}
	root := container.Roots[0].Path
	var pkg struct {
		XMLName xml.Name `xml:"package"`
		Items   []struct {
			ID    string `xml:"id,attr"`
			Href  string `xml:"href,attr"`
			Media string `xml:"media-type,attr"`
		} `xml:"manifest>item"`
		Spine []struct {
			Ref string `xml:"idref,attr"`
		} `xml:"spine>itemref"`
	}
	if xml.Unmarshal(read(root, 1<<20), &pkg) != nil || len(pkg.Spine) == 0 || len(pkg.Spine) > 2000 {
		return ErrInvalidObject
	}
	chapters := map[string]string{}
	for _, item := range pkg.Items {
		if item.Media != "application/xhtml+xml" && item.Media != "text/html" {
			continue
		}
		u, err := url.Parse(item.Href)
		if err != nil || u.IsAbs() || u.Host != "" || strings.HasPrefix(u.Path, "/") || item.ID == "" || chapters[item.ID] != "" {
			return ErrInvalidObject
		}
		chapters[item.ID] = path.Join(path.Dir(root), u.Path)
	}
	seen := map[string]bool{}
	for _, ref := range pkg.Spine {
		name := chapters[ref.Ref]
		if name == "" || files[name] == nil || seen[name] {
			return ErrInvalidObject
		}
		seen[name] = true
		// Use tokens, not a DOM, to bound memory even on deeply nested input.
		data := read(name, 4<<20)
		dec := xml.NewDecoder(bytes.NewReader(data))
		depth, body := 0, false
		for {
			t, err := dec.Token()
			if err == io.EOF {
				break
			}
			if err != nil {
				return ErrInvalidObject
			}
			switch v := t.(type) {
			case xml.StartElement:
				depth++
				if depth > 128 || strings.EqualFold(v.Name.Local, "script") {
					return ErrInvalidObject
				}
				if v.Name.Local == "body" {
					body = true
				}
			case xml.EndElement:
				depth--
			case xml.Directive:
				if bytes.Contains(v, []byte("ENTITY")) {
					return ErrInvalidObject
				}
			}
		}
		if !body {
			return ErrInvalidObject
		}
	}
	return nil
}
