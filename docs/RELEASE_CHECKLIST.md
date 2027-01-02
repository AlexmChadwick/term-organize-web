# Term Organize web 1.1.0 release checklist

Term Organize is unofficial and is not affiliated with, endorsed by, or sponsored by Northeastern University or Sandbox.

[Draft PR #47](https://github.com/AlexmChadwick/term-organize-web/pull/47) builds on [privacy PR #39](https://github.com/AlexmChadwick/term-organize-web/pull/39). The draft reuses navigation and contrast work from #38 and usage corrections from #35. Review the combined changes before choosing the release commit.

## Verification

Run these commands in Bash from the repository root. **done** records local verification on Linux with Node 24.24.0 unless stated otherwise. CI uses Node 22. **needs Alex** marks an owner decision or action. **blocked** marks work that requires an earlier step.

The table covers `f3bc5309b35d400ada0f230c99425058000cada4`. Verification of any later head stays pending until a run record names that SHA and the results of blocks 1 to 6. GitHub CI runs typecheck, lint, Vitest, build, packaging and archive smoke. Pull request CI also runs Playwright against the standalone production build. The archive browser checks and Lighthouse measurements below ran locally.

| Status | Step | How to check |
| --- | --- | --- |
| done | Inspect open work and the release baseline | `gh pr list --state open --limit 100` and `git log --oneline v1.1.0-rc.1..HEAD` |
| done | Check version, dependencies, types, lint and unit tests | All 855 Vitest tests passed in 62 files. |
| done | Check the source offer, disclaimer, privacy page and notices | Review [README](../README.md), [privacy](../src/app/privacy/page.tsx), [legal text](../src/lib/legal.ts), [changelog](../CHANGELOG.md) and [release notes draft](RELEASE_NOTES_1.1.0.md). Block 1 checks the tracked license, web inventory and catalogs. Block 2 checks the license texts in both outputs against installed dependencies and the traced server packages. |
| done | Build the standalone host and rehearse packaging | Run block 2. The archive booted from a temporary directory with no VAPID configuration. Both bundled catalog APIs, static assets, service worker, PDF worker, legal files, version and privacy response passed. A mismatched version was rejected. |
| done | Check local production startup and keyboard navigation | Run blocks 3 and 4. The focused tests cover desktop and 320px Chromium, skip navigation, the footer, the web source link and the AGPL text. |
| done | Run axe on Home, Privacy, About and Settings | Block 4 found no violations in 16 page, theme and viewport combinations. Automated checks do not establish full accessibility conformance. |
| done | Run all Playwright cases | All 179 enabled cases passed on the unpacked archive (92 desktop and 87 mobile). Of these, 177 passed on the first run. Two mobile cases timed out and passed with `npm run e2e -- --last-failed --workers=1` on the same archive. Five desktop-only screenshot cases skipped mobile. |
| done | Run mobile Lighthouse | See block 5 for the scores and transfer sizes. Privacy made no API requests on direct entry. |
| done | Watch draft CI | [Push run 52939948989](https://github.com/AlexmChadwick/term-organize-web/actions/runs/52939948989) and [pull request run 52939957307](https://github.com/AlexmChadwick/term-organize-web/actions/runs/52939957307) passed. |

The [previous run](https://github.com/AlexmChadwick/term-organize-web/blob/5d3158a4092db510579c05af1244466d30abcc73/docs/RELEASE_CHECKLIST.md#verification) covered `1275227a9945eab994cd7c138c9acad64e25b573` with 823 unit tests in 60 files and 143 enabled browser cases.

### 1. Source and tests

```bash
node --version
npm --version
export NEXT_TELEMETRY_DISABLED=1
npm ci --no-audit --no-fund
node -e 'const p=require("./package.json"), l=require("./package-lock.json"); if (![p.version,l.version,l.packages[""].version].every(v=>v==="1.1.0")) process.exit(1)'
git diff --check origin/test/web-privacy-xss-hardening...HEAD
git diff --exit-code origin/test/web-privacy-xss-hardening...HEAD -- LICENSE data/
git diff origin/test/web-privacy-xss-hardening...HEAD -- NOTICE.md notices/
npm run typecheck
npm run lint
npm test -- --maxWorkers=1 --minWorkers=1
```

### 2. Local archive

```bash
npm run build
npm run package:release
npm run smoke:release
(cd release && sha256sum term-organize-web-1.1.0.tar.gz > SHA256SUMS && sha256sum --check SHA256SUMS)
```

This checksum checks the local copy only. The workflow creates a fresh checksum for its own build. Keep the generated `release/` directory out of Git.

### 3. Start on loopback in the first terminal

```bash
unset VAPID_PUBLIC_KEY VAPID_PRIVATE_KEY VAPID_SUBJECT
HOST=127.0.0.1 PORT=43179 npm start
```

Keep this terminal open through block 5. Press Ctrl+C afterwards.

### 4. Browser checks in the second terminal

```bash
export PLAYWRIGHT_BASE_URL=http://127.0.0.1:43179
export PLAYWRIGHT_BROWSERS_PATH=/tmp/term-organize-browsers
npx playwright install chromium --only-shell
npm run e2e -- e2e/release.spec.ts e2e/mobile-accessibility.spec.ts --workers=1
npm run e2e -- --workers=2
```

To repeat block 4 against the packaged copy, start a fresh archive on loopback in a separate terminal.

```bash
verify_app="$(mktemp -d)"
tar -xzf release/term-organize-web-1.1.0.tar.gz -C "$verify_app"
unset VAPID_PUBLIC_KEY VAPID_PRIVATE_KEY VAPID_SUBJECT
HOSTNAME=127.0.0.1 PORT=43182 node "$verify_app/term-organize-web-1.1.0/server.js"
```

In the browser test terminal, run the full suite against the archive.

```bash
PLAYWRIGHT_BASE_URL=http://127.0.0.1:43182 npm run e2e -- --workers=2
```

These checks use synthetic planner input. Keep real student information out of test data and reports. No physical device, screen reader, actual registration, live seat accuracy or push delivery was verified.

### 5. Lighthouse in the same second terminal

```bash
export CHROME_PATH="$(find "$PLAYWRIGHT_BROWSERS_PATH" -type f -name chrome-headless-shell | head -1)"
for page in home privacy; do
  url="$PLAYWRIGHT_BASE_URL/"
  if [ "$page" = privacy ]; then url="${url}privacy"; fi
  npm exec --yes --package lighthouse@13.9.1 -- lighthouse "$url" \
    --chrome-flags="--headless --no-sandbox --disable-dev-shm-usage" \
    --output=json --output-path="/tmp/lh-$page.json" --quiet
  node -e 'const r=require(process.argv[1]); if(r.runtimeError) throw Error(r.runtimeError.message); for(const [key,c] of Object.entries(r.categories)) console.log(key, Math.round(c.score*100))' "/tmp/lh-$page.json"
done
```

Use these browser flags only for this isolated local test. Each row is one mobile run of Lighthouse 13.9.1 on 2026-12-31 against the unpacked archive at `f3bc530` on loopback. Lighthouse flagged a slower than expected CPU on the Home run. Scores can vary with machine load and upstream response times.

| Page | Performance | Accessibility | Best Practices | SEO | Transferred |
| --- | ---: | ---: | ---: | ---: | ---: |
| Home | 65 | 100 | 100 | 100 | 7,841 KiB |
| Privacy | 85 | 100 | 100 | 100 | 221 KiB |

Home loads and indexes the full term snapshot and defers course detail batches until a planner page opens. Lighthouse reported 12,180 ms of total blocking time on Home and 590 ms on Privacy. A direct visit to Privacy opens without reading saved plans or requesting a catalog.

### 6. GitHub review

```bash
gh pr view 47 --json isDraft,baseRefName,headRefOid,url
gh pr checks 47 --watch
gh run list --commit "$(git rev-parse HEAD)" --workflow ci.yml --json databaseId,event,conclusion
```

## Host configuration

| Status | Step | Command or input |
| --- | --- | --- |
| done | Prepare the Node host without deploying | Install with `npm ci` including dev dependencies, build with `npm run build`, then use the [Procfile](../Procfile) command `HOST=0.0.0.0 npm start`. The host provides `PORT`. The default local bind is 127.0.0.1 on port 43123. |
| needs Alex | Only if hosting a public instance | Supply an HTTPS origin at the site root, a single long-running Node process, private writable storage mounted at runtime at `.next/standalone/data/built/` and outbound HTTPS to `nubanner.neu.edu` and `catalog.northeastern.edu`. Avoid logging request bodies or query strings. Builds fetch Google fonts. No paid service or store account is required for local use. |
| done | Leave optional push off | `curl -fsS http://127.0.0.1:43179/api/push/vapid` returns `configured: false` without runtime keys. In-tab checks still work. |
| needs Alex | Only if enabling closed-browser alerts | Supply `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and a contact URI in `VAPID_SUBJECT` through the server environment. Allow push service connections. Protect `data/built/push-subscriptions.json` on the persistent volume. Never copy this directory, keys or environment files into a release. |

## Alex only after review

These steps describe the existing [tag-triggered workflow](../.github/workflows/release.yml). A hosted deployment is independent of the downloadable web archive.

| Status | Step | Command or action |
| --- | --- | --- |
| done | Check signing configuration by name only | `gh secret list --app actions --json name` lists `GPG_PRIVATE_KEY` and `GPG_PASSPHRASE`. Their contents were not read or tested. Actions supplies `github.token` to the draft step. |
| needs Alex | Confirm the signing identity and approve the final source | Confirm the signing key in the Actions secrets matches the expected fingerprint `52763E589A37573E2C755AE2A12052B3ED284C89` and the passphrase is current. Review #39 and #47, the notes and the final CI results. If the reviewed tree changes, repeat blocks 1 to 6 on the candidate and inspect its CI run IDs. |
| needs Alex | Select the approved commit and initiate the draft build | After confirming the approved source includes both drafts, use the commands below only for that exact commit. Stop if the tag already exists. The existing v1.1.0-rc.1 draft stays separate. The v1.1.0 source and license links in the notes resolve once the tag exists. |
| blocked | Check the signed draft | Requires Alex’s approved tag and a successful Release workflow. Verify the three assets, signature and checksum as shown below. |
| needs Alex | Publish only after verification | Open the verified draft with `gh release view v1.1.0 --web`, review the disclaimer and notes, then choose **Publish release** in GitHub. If any check fails, keep the draft unpublished. |

Alex can start the tag-only workflow from the approved checkout with the following commands.

```bash
git status --short
git log -1 --format=fuller
approved_sha="$(git rev-parse HEAD)"
gh run list --commit "$approved_sha" --workflow ci.yml --json databaseId,event,conclusion
git ls-remote --tags origin refs/tags/v1.1.0
```

After confirming the SHA, a clean checkout, green checks and no existing tag, Alex can push just the approved tag.

```bash
git push origin "$approved_sha:refs/tags/v1.1.0"
gh run list --workflow release.yml --commit "$approved_sha" --json databaseId,status,conclusion
```

Once the run appears, Alex can verify it and the draft assets with the trusted release public key already imported. Compare its fingerprint with the one above.

```bash
run_id="$(gh run list --workflow release.yml --commit "$approved_sha" --limit 1 --json databaseId --jq '.[0].databaseId')"
gh run watch "$run_id" --exit-status
gh release view v1.1.0 --json isDraft,tagName,assets,body
verify_dir="$(mktemp -d)"
gh release download v1.1.0 --dir "$verify_dir"
gpg --fingerprint 52763E589A37573E2C755AE2A12052B3ED284C89
(cd "$verify_dir" && gpg --verify SHA256SUMS.asc SHA256SUMS && sha256sum --check SHA256SUMS)
```

Expect `term-organize-web-1.1.0.tar.gz`, `SHA256SUMS` and `SHA256SUMS.asc`. To revert a hosted upgrade, stop the new process and restart the previous verified server with its own saved configuration and private data volume. Do not overwrite a published tag.
