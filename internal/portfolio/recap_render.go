package portfolio

import (
	"image"
	"image/color"
	"image/draw"
	"strings"

	"golang.org/x/image/font"
	"golang.org/x/image/font/gofont/gobold"
	"golang.org/x/image/font/gofont/goregular"
	"golang.org/x/image/font/opentype"
	"golang.org/x/image/math/fixed"
)

var (
	regular = recapFont(goregular.TTF)
	bold    = recapFont(gobold.TTF)
)

func recapFont(data []byte) *opentype.Font {
	parsed, err := opentype.Parse(data)
	if err != nil {
		panic(err)
	}
	return parsed
}

func ink(rgb int) color.RGBA { return color.RGBA{uint8(rgb >> 16), uint8(rgb >> 8), uint8(rgb), 255} }

type plate struct {
	*image.RGBA
	scale int
}

func (p plate) fill(x, y, w, h, rgb int) {
	s := p.scale
	draw.Draw(p.RGBA, image.Rect(x*s, y*s, (x+w)*s, (y+h)*s), image.NewUniform(ink(rgb)), image.Point{}, draw.Src)
}

func (p plate) label(text string, face *opentype.Font, size, x, baseline, width, rgb int) {
	f, err := opentype.NewFace(face, &opentype.FaceOptions{Size: float64(size * p.scale), DPI: 72})
	if err != nil {
		return
	}
	defer f.Close()
	d := font.Drawer{Dst: p.RGBA, Src: image.NewUniform(ink(rgb)), Face: f, Dot: fixed.P(x*p.scale, baseline*p.scale)}
	text = strings.Join(strings.Fields(text), " ")
	runes := []rune(text)
	if d.MeasureString(text).Ceil() > width*p.scale {
		// Bound the work for unusually long, user-supplied book titles.
		runes = runes[:min(100, len(runes))]
		for len(runes) > 0 && d.MeasureString(string(runes)+"…").Ceil() > width*p.scale {
			runes = runes[:len(runes)-1]
		}
		text = string(runes) + "…"
	}
	d.DrawString(text)
}

// Draw the spine horizontally, then rotate the finished binding onto the shelf.
// Variations are deterministic, so revalidation never changes the artwork.
func (p plate) spine(x, y, w, h, index int, title string) {
	palette := [...]int{0x326965, 0x9c473b, 0x435379, 0xba703a, 0x5a744e, 0x743e56, 0x286179}
	base := palette[index%len(palette)]
	b := plate{image.NewRGBA(image.Rect(0, 0, h*p.scale, w*p.scale)), p.scale}
	b.fill(0, 0, h, w, base)
	for i := 0; i < w; i++ {
		shade := 0
		switch {
		case i < 5:
			shade = -20
		case i > w-8:
			shade = -14
		case i < 12:
			shade = 12
		case i%3 == 0:
			shade = 3
		}
		b.fill(0, i, h, 1, base+shade*0x010101)
	}
	for _, u := range []int{13, 18, h - 27, h - 22} {
		b.fill(u, 7, 2, w-14, 0xd8ad6c)
	}
	b.fill(h-55, w/2-4, 8, 8, 0xe3bc7a)
	size := min(32, max(18, h/14))
	// Split longer titles at the closest word boundary to the midpoint.
	lines := []string{title}
	words := strings.Fields(title)
	if len(words) > 1 && len([]rune(title))*size > (h-101)*17/10 {
		best, delta, prefix := 1, len(title)+1, -1
		midpoint := len([]rune(title)) / 2
		for j := 1; j < len(words); j++ {
			prefix += len([]rune(words[j-1])) + 1
			d := prefix - midpoint
			if d < 0 {
				d = -d
			}
			if d < delta {
				best, delta = j, d
			}
		}
		lines = []string{strings.Join(words[:best], " "), strings.Join(words[best:], " ")}
		size = min(size, w/3)
	}
	for i, line := range lines {
		y := w/2 + size/3 + (size+5)*i - (len(lines)-1)*(size+5)/2
		b.label(line, bold, size, 32, y+2, h-101, 0x29242a)
		b.label(line, bold, size, 32, y, h-101, 0xffe9b9)
	}
	for v := 0; v < w*p.scale; v++ {
		for u := 0; u < h*p.scale; u++ {
			p.SetRGBA(x*p.scale+v, y*p.scale-1-u, b.RGBAAt(u, v))
		}
	}
}

func (c recap) render(format string) *image.RGBA {
	height, scale := 630, 1
	if format == "landscape" {
		height, scale = 675, 2
	}
	if format == "portrait" {
		height, scale = 1500, 2
	}
	p := plate{image.NewRGBA(image.Rect(0, 0, 1200*scale, height*scale)), scale}
	const gold, cream = 0xe4b976, 0xffefd4
	p.fill(0, 0, 1200, height, 0x172732)
	for _, inset := range []int{22, 29} {
		for _, x := range []int{inset, 1199 - inset} {
			p.fill(x, inset, 1, height-2*inset, 0x856d49)
		}
		for _, y := range []int{inset, height - 1 - inset} {
			p.fill(inset, y, 1200-2*inset, 1, 0x856d49)
		}
	}
	top, handle, stats, bottom, current := 78, 148, 192, height-114, height-59
	if format == "portrait" {
		top, handle, stats, bottom, current = 120, 255, 340, height-220, height-106
	}
	p.label(c.Row, bold, 21, 76, top, 760, gold)
	p.label("readonshelf", bold, 26, 978, top, 164, gold)
	p.label("@"+c.Handle, bold, min(74, 1680/(len(c.Handle)+1)), 73, handle, 1048, cream)
	p.label(c.Stats, regular, 31, 76, stats, 1048, cream)
	p.fill(64, bottom, 1072, 13, 0x975936)
	p.fill(64, bottom, 1072, 4, 0xe3ae72)
	p.fill(70, bottom+13, 1060, 5, 0x392d2a)
	count := len(c.Titles)
	if count == 0 {
		p.label("No public books on this row", regular, 36, 76, (bottom+stats)/2, 1048, cream)
	} else {
		width := min(106, 1040/count)
		for i, title := range c.Titles {
			h := bottom - stats - 32 - (i * 37 % 49)
			p.spine(600-count*width/2+i*width, bottom, width-3, h, i, title)
		}
	}
	if c.Current != "" {
		p.label("READING", bold, 20, 76, current, 116, gold)
		p.label(c.Current, regular, 30, 200, current, 932, cream)
	} else {
		p.label("readonshelf.vercel.app/u/"+c.Handle, regular, 23, 76, current, 1048, gold)
	}
	return p.RGBA
}
