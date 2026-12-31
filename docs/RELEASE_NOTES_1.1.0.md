# Term Organize web 1.1.0

**Term Organize is unofficial and is not affiliated with, endorsed by, or sponsored by Northeastern University or Sandbox.** This planner cannot register you. Confirm course availability and degree requirements with Northeastern.

## What changed

- Filter search results by prerequisites and corequisites. Move through results and sections with the arrow keys. On a phone, find Professors and Seat alerts under Settings.
- See when a waitlist takes priority over available seats. Review full sections, meeting conflicts and classes without meeting times before you register.
- Export a calendar with New York time and listed final exams. Edit repeated degree courses individually and keep your chosen credits on variable-credit rows.

## Before opening an existing plan

Keep a private backup before upgrading. Opening a saved session or importing an older backup removes student headers and original filenames. The app warns you when it filters planner text. Review your plan after importing and check downloads before sharing.

Your audit files and degree plans stay on this device. The server receives course codes for public catalog lookups, including declared equivalents, possible course renumberings and outstanding requirements. Loading programs sends the catalog page URL, including the selected program path and any archived edition, to the server. It caches pages by URL for reuse for up to one week. Your browser compares titles and applies your declared equivalences locally. If you turn on closed-browser alerts, the server also stores your push subscription, revision ID, check interval, last check time and alert data for the first 40 watched sections across all terms. See **Privacy** in the footer for details and removal instructions.

## Run locally

Use Node.js 22.13 or newer on Linux. Download the archive and both checksum files from this release. With the trusted release public key already imported, verify the signature and checksum before extracting.

```bash
gpg --verify SHA256SUMS.asc SHA256SUMS
sha256sum --check SHA256SUMS
tar -xzf term-organize-web-1.1.0.tar.gz
cd term-organize-web-1.1.0
HOSTNAME=127.0.0.1 PORT=3000 node server.js
```

Open <http://127.0.0.1:3000>. The server includes Fall 2026 and Spring 2027 snapshots. Live checks require a connection. See `RUN.md` for hosting requirements. Web Push is off by default.

[Web source and installation instructions](https://github.com/AlexmChadwick/term-organize-web/tree/v1.1.0) · [AGPL-3.0-only](https://github.com/AlexmChadwick/term-organize-web/blob/v1.1.0/LICENSE) · [Notices](https://github.com/AlexmChadwick/term-organize-web/blob/v1.1.0/NOTICE.md)
