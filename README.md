# design-review-ci

**A design lead that reviews every pull request.** Renders your changed UI in CI, flags design +
accessibility regressions, and comments on the PR with ranked findings — optionally gating the merge.

This is the CI/server-side sibling of the [`design-review`](https://github.com/Superfuture/design-review)
Claude Code skill: the skill reviews on demand in your terminal; this runs automatically on every PR.

```
PR opened → render changed UI (Playwright) → analyze → ranked PR comment + ✅/❌ status check
```

## What it checks (MVP — deterministic)
- **Contrast, alt text, labels, ARIA, heading order, roles** — via [axe-core](https://github.com/dequelabs/axe-core)
- **Tap-target size** (≥44px on mobile viewports)
- Findings ranked **blocking → important → polish**, with a health score; blocking issues can fail the check.

> Roadmap (Pro): the **visual-judgment layer** (hierarchy, type rhythm, brand-token drift) via Claude,
> **auto-fix** commits, Storybook story discovery, and a multi-repo dashboard.

## Use it
1. Add `.design-review.yml` to your repo:
   ```yaml
   urls:
     - http://localhost:3000/         # or a built static path / Storybook story
     - http://localhost:3000/pricing
   viewports: [375, 1280]
   fail_on: blocking                  # blocking | any | none
   ```
2. Add a workflow:
   ```yaml
   name: design-review
   on: pull_request
   permissions:
     contents: read
     pull-requests: write
   jobs:
     review:
       runs-on: ubuntu-latest
       steps:
         - uses: actions/checkout@v4
         - uses: actions/setup-node@v4
           with: { node-version: 20 }
         # start your app/Storybook here if you review live URLs
         - uses: Superfuture/design-review-ci@v0
           with:
             config: .design-review.yml
   ```

That's it — open a PR and you'll get a comment like:

```
🎨 design-review · 2 blocking · 1 important · 2 polish · score 63 → ❌
🔴 Elements must meet contrast ratio — <p class="muted">  examples/sample.html @1280px
🔴 Images must have alternate text — <img>             examples/sample.html @1280px
🟠 Tap target too small — 24×24px (need ≥44px) — <button> "×"
```

## How this repo is organized
```
action.yml                     # the composite GitHub Action
src/run.js                     # render + analyze + comment
examples/.design-review.yml    # sample config
examples/sample.html           # intentionally-flawed demo page
.github/workflows/             # dogfoods the action on this repo's PRs
```

MIT © Joey Primiani
