# The midnight shelf

Open [/classics.html](/classics.html) from the sign-in screen or signed-in header. This follow-up to #236 provides a public reading collection for #218. The share link and social card assume https://shelf-blush-tau.vercel.app. Confirm that host before release.

## Public boundary

The release artifact is an explicit catalog of reviewed, public editions. All other spaces stay private. The public page does not initialize authentication, join rooms, parse space or book identifiers from the address, expose a download proxy, call Shelf APIs or access Drive. The only same-origin data source is the versioned static catalog in this repository. Search, filtering and paging are client-side. Remove a title from the catalog and release again to withdraw it. Purge the CDN copy for urgent removals.

The page, manifest, scripts and art have a one-hour edge cache. Each reader tab starts at most two section changes per second, cancels superseded selections and fetches only on demand. These controls do not enforce a per-IP limit. Before an X announcement, configure and test edge rate limits on the public assets in Vercel. No new dynamic backend route needs a rate-limit exemption.

## Edition review

- The catalog records the edition, authors, publisher, license, evidence and original source. Standard Ebooks links point to immutable publisher repository commits. The OPF contains the rights statement, authors and contributors, source references and ordered text manifest. The US public-domain assessment applies to the underlying work and translation. The publisher dedicates its editorial work under CC0. [Publisher policy](https://standardebooks.org/about/standard-ebooks-and-the-public-domain). Outside the US check local rights. The reader presents plain text extracted from XHTML. It omits images, footnote navigation, typographic layout and publisher boilerplate. Each original file remains at its publisher.
- PDF publishers must support direct, credential-free HTTPS and CORS, exact 206 ranges and verified file size. The PDF.js adapter requests ranges on demand and rejects redirects and full responses. The catalog is metadata only. No persistent book cache, import or upload is involved. Publisher updates can break ranges. Recheck after any change and exclude broken sources. Do not allow user-provided URLs.
- Review each edition separately, including the original title page, attribution, exclusions and license link. [OpenStax terms](https://help.openstax.org/s/article/Openstax-textbook-licensing-and-customization?language=en_US) require attribution. NC titles are for noncommercial educational use only. Keep all publisher notices intact. Confirm the intended launch qualifies before release or remove NC entries. Roadmaps and mirrors without primary rights evidence are excluded.
- Run `node scripts/check-classics.mjs` for a network audit of source samples, OPF rights and chapter paths, CORS, PDF signatures, sizes and end markers. This samples each edition, not every page. Also open the reader manually, test forward and back, inspect browser requests, and run `node --test tests/classics.browser.mjs` with Chromium. Check social metadata in a logged-out browser on the actual release host.

## Provisioning remains blocked

Migration 0034 enforces one active owner per database space, and Drive and transfer logic rely on it. Do not drop the index, promote guests, repurpose a private space or use a display-only credit as a substitute for ownership. This static library has no database owners. No authoring privileges are granted by this change.

1. Design and release a separate public collection record with two genuine, equal owner grants, private-by-default visibility and explicit curated-edition references. Keep the existing single-owner member and Drive invariants intact. Test the migration and both owner permissions on a local disposable database first.
2. Confirm the production project and branch with the operator. In a scoped transaction resolve the first account from the operator-supplied reference space by joining its active owner to its owner witness and checking the expected profile. Resolve the second from the confirmed Ahmed Hagag account. Require exactly one match each and distinct IDs. Never publish these identifiers.
3. Use a fixed unique collection slug, require matching grants on retries, and fail closed on any mismatch. Register only reviewed metadata, verify both owners can administer the collection and no other grants exist, then explicitly publish. Test anonymous browsing, no writes or seat allocation, denial of private identifiers and PDFs, and a rollback to private visibility before releasing. No production migration, branch change, deployment or social announcement is part of this PR.

