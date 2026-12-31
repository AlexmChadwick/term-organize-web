# Term Organize web changelog

## 1.1.0 (unreleased)

Changes since [v1.1.0-rc.1](https://github.com/AlexmChadwick/term-organize-web/tree/v1.1.0-rc.1).

### Planning and registration

- Search can filter out prerequisites and corequisites. Results and section rows support keyboard navigation. Known restrictions for the College of Professional Studies appear on bundled courses too.
- Sections with a waitlist no longer count as open when Banner shows spare seats. Schedule notices flag conflicts and full sections. Online and untimed sections appear separately from the weekly grid.
- Calendar exports use New York time and include final exams when listed. Variable-credit rows keep the chosen value. The degree editor marks duplicate courses individually and preserves other copies when a row is removed.

### Privacy and accessibility

- Audit imports, saved plans and backups discard student headers and source filenames. The app reports filtered fields. Free-text searches stay out of new links and saved history.
- The [privacy page](src/app/privacy/page.tsx) explains local storage, public catalog queries and optional Web Push. The footer links to the web source and license information.
- A skip link, visible keyboard focus and higher dark-theme contrast improve navigation. On small screens, Settings includes Seat alerts and Professors.

### Self-hosting

- Use Node.js 22.13 or newer. The production build now prepares the standalone server for `npm start` and a Procfile host.
- Packaging checks the release version against the manifest, lockfile and build. CI starts a freshly extracted archive and checks the bundled terms, public assets, notices and default push configuration.

Term Organize is unofficial and is not affiliated with, endorsed by, or sponsored by Northeastern University or Sandbox.
