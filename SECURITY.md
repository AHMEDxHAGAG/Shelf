# Reporting a security issue

Please keep suspected vulnerabilities out of public issues, chat, screenshots and pull requests. Use [GitHub private vulnerability reporting](https://github.com/AHMEDxHAGAG/Shelf/security/advisories/new) when available. If it is unavailable, request a private contact from [the maintainer](https://github.com/AHMEDxHAGAG) without posting technical details.

Include the version or commit, affected feature, expected access boundary, observed behavior and a minimal reproduction using only your own test space. Remove credentials, signed storage URLs, invite codes, transcripts and member information. Avoid accessing anyone else's data.

The current production version receives fixes. Reports against stage are also welcome. Maintainers should reproduce the issue privately, assess affected releases, coordinate a regression test and publish remediation guidance once users can update.

For self-hosting, use separate development and production credentials. Keep PDF objects private, configure exact trusted origins and rotate any exposed credential at its provider. The [deployment guide](docs/RELEASING.md) covers the release process and maintenance configuration.
