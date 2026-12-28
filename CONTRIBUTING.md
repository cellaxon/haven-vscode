# Developing CELLAXON Haven

This file is for people working on the extension. The published listing (Open VSX / Marketplace) shows
`README.md` only, so keep that file about using the extension.

## Commands

```bash
npm ci
npm run check        # TypeScript 7 type check, unit & Webview UI tests, build
npm run test:smoke   # runs the extension in the installed VS Code against your wslc (read-only)
npm run test:live    # read-only tests against the real wslc
npm run test:live:compose  # brings a throwaway Compose project up and down
npm run test:e2e     # prefix-scoped full write E2E against real wslc (save/load/build/pull/run/events/logs/stats/files/export/import/compose/registry/disk/diag)
npm run test:e2e:vscode    # requires npm run build first; runs isolated VS Code Extension Host E2E (commands, webviews, terminal, config hot-reload)
HAVEN_LIVE=1 HAVEN_LIVE_DOCKER=Ubuntu-24.04 npx vitest run test/live.test.ts     # also merge a distribution's Docker Engine (read-only)
HAVEN_LIVE_E2E=1 HAVEN_LIVE_DOCKER=Ubuntu-24.04 npx vitest run test/live-e2e.test.ts  # also test distribution Docker Engine write operations (prefix-scoped)
npm run package      # builds a .vsix
npm run capture      # re-shoots the user guide screenshots in demo mode (needs a .vsix; see scripts/capture.ps1)
npm run images:optimize  # shrinks docs/guide/images to palette PNGs (capture does this too)
```

Live E2E tests (`test:live:compose`, `test:e2e`, `test:e2e:vscode`) create only uniquely prefixed throwaway resources (`haven-e2e-*` / `haven-vs-e2e-*`), test `settings.yaml` editing against a temporary copy, and clean up every created resource in `afterAll`/`finally` without running `prune*` or `terminateSession` on the active default session. Destructive session-wide CLI arguments are covered offline in `test/runner.test.ts`.

## Layout

- `src/extension` — extension host (Node, bundled by esbuild). `src/extension/wslc` and `compose.ts` are ports
  of CELLAXON Haven Desktop's `wslc-core`; `engines.ts` adds Docker Engine in WSL distributions.
- `src/shared` — message protocol and view models shared with the webviews.
- `webview` — React 19 sidebar and detail panel (Vite), type-checked with TypeScript 7.
- `docs/guide` — the user guide with screenshots (also the source for the product page).

## Design rules

- Parse only `--format json` output from the CLIs. Show localized CLI messages as they are; never interpret them.
- Start processes without a shell (`shell: false`), and validate IDs, names and image references before passing them on.
- Pass passwords through stdin only. Keep secrets out of arguments and logs.
- Ask for confirmation before every destructive action.
- Treat webview messages as untrusted: they are defined in `src/shared/protocol.ts` and validated by the extension host.
- Ignore unknown fields and use defaults for missing ones, so other `wslc` versions keep working. Features that depend on
  the `wslc` version go through `src/shared/capabilities.ts`.
- Write interface text in Korean and English together (`tr(ko, en)`).

## The published README

- `package.json` points `repository` and `bugs` to `https://github.com/cellaxon/haven-vscode` and `homepage` to the product
  page (`https://cellaxon.com/products/haven-vscode/`).
- `README.md` and `CHANGELOG.md` use absolute links, so they work the same on every listing. `test/readme.test.ts` checks
  this.
- Not included compared with Haven Desktop: the tray icon, single instance, starting at sign-in, closing to the
  tray, the in-app help and the separate `haven-mcp` server.
