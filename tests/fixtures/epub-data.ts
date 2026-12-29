import { zipSync, strToU8 } from "fflate";

export function epubBytes(
  body = '<p id="intro">The morning light.</p><p id="end">The evening light.</p>',
  ncx = false,
) {
  return zipSync({
    mimetype: [strToU8("application/epub+zip"), { level: 0 }],
    "META-INF/container.xml": strToU8(
      '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>',
    ),
    "OPS/book.opf":
      strToU8(`<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <metadata><dc:title>Garden</dc:title><dc:creator>Sam</dc:creator></metadata>
      <manifest><item id="body" href="book.xhtml" media-type="application/xhtml+xml"/>
      ${ncx ? '<item id="toc" href="toc.ncx" media-type="application/x-dtbncx+xml"/>' : '<item id="toc" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>'}
      </manifest><spine><itemref idref="body"/></spine></package>`),
    "OPS/book.xhtml": strToU8(
      `<html xmlns="http://www.w3.org/1999/xhtml"><body>${body}</body></html>`,
    ),
    "OPS/nav.xhtml": strToU8(
      '<html><body><nav><a href="book.xhtml#intro">Opening passage</a><a href="book.xhtml#end">Closing passage</a></nav></body></html>',
    ),
    "OPS/toc.ncx": strToU8(
      '<ncx><navMap><navPoint><navLabel><text>First part</text></navLabel><content src="book.xhtml#intro"/></navPoint><navPoint><navLabel><text>Last part</text></navLabel><content src="book.xhtml#end"/></navPoint></navMap></ncx>',
    ),
  });
}
