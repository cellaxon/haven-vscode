# Changelog

## 0.2.5 — 2026-12-28

- Renamed from Haven for VS Code: the extension is now called CELLAXON Haven. Its ID, settings and commands stay the same.
- Correct a few words in the README, the user guide and the Korean interface.

## 0.2.4 — 2026-12-26

- Haven for VS Code is now open source under the MIT License.
- Fix the Compose preview for Docker Engine. It said keys such as `include`, `secrets` and `privileged` were ignored,
  but the distribution's `docker compose` applies them. The preview now says so, and lists the settings that widen
  privileges or access at the top before you bring the project up.
- The same preview now shows paths in the distribution (`/…`, `~/…`) as written instead of as Windows folders.
- Refuse to copy container files to Windows when their name contains `\` or `:`, which Windows could read as another
  folder, drive or stream.
- Add Docker to the trademark and non-affiliation notice.

## 0.2.3 — 2026-12-22

- `wslc` 3.1.0: Compose files can use `restart: unless-stopped` and `on-failure[:N]`, and container details show the
  retry limit and how many times the container was restarted automatically.
- Fix the run form offering the `on-failure` and `unless-stopped` restart policies on `wslc` 3.0.5, which rejects them.
- Shorten image IDs in Activity when an image event has no readable name.

## 0.2.2 — 2026-11-30

- Load the `haven.logs.tail` line count when opening container logs by default.
- Clarify the Compose down confirmation dialog so Docker Engine (`docker compose down --volumes`) warns that declared named volumes are also deleted, while `wslc` Compose down only deletes anonymous volumes.
- Improve image update check reliability on high-latency / dual-stack networks by using `node:https` with a 2s Happy Eyeballs connect timeout (preventing premature 250ms `ETIMEDOUT` failures against Docker Hub).
- Expand automated verification with offline webview React UI tests (`test/webview.test.tsx`), strict live `wslc` + WSL Docker Engine E2E coverage (`test/live-e2e.test.ts`), and an isolated VS Code Extension Host E2E runner (`scripts/e2e-vscode.mjs`).

## 0.2.1 — 2026-11-27

- The extension page now links to the [product page and help](https://cellaxon.com/products/haven-vscode/)
  and only covers using the extension.
- Clearer Korean wording: 종료 for ending sessions and containers, 로그 필터, 확보 가능(추정), 수정.

## 0.2.0 — 2026-11-27

The rest of Haven Desktop's features.

- The views now follow the VS Code color theme by default (status colors come from the theme's chart colors).
  Haven Desktop's colors are still available with `haven.appearance.palette: haven`.

- Compose: bring a Compose file up with `wslc` (networks, volumes, labels, `depends_on` waits, `build:`, profiles,
  warnings for unsupported keys) and bring projects down again.
- Docker Engine in WSL distributions shown together with `wslc`, with a "Create in" choice and `docker compose`.
- Files tab as a two-pane window (Windows and container folders), drag and drop, and a comparison table when names
  already exist.
- Usage → Disk & session: session disk size, usage inside, reclaimable estimate, and editing the `wslc` settings file.
- Checking pulled public images for newer versions (on request only).
- File transfer history with retry and Show in Explorer.
- System page: versions, sessions (end a session) and a masked diagnostic copy to send.
- Container filesystem export and import; build form with build args, target and no-cache; advanced run options.

Fixes from usability testing:

- The extension now starts with VS Code, so the status bar count and health notifications work before the
  sidebar is opened.
- The details panel no longer stays on "Waiting for logs…" or an empty folder when it opens on the Logs or Files tab.
- A narrow sidebar no longer cuts off names: row actions and check boxes show on hover or focus, badges move under
  the name, form tabs and buttons wrap, and the duplicated title and buttons in the header are gone.
- A user guide with screenshots on the [product page](https://cellaxon.com/products/haven-vscode/).

## 0.1.0 — 2026-11-27

First version: Haven Desktop's everyday container work inside VS Code.

- Haven sidebar with Containers, Images, Volumes, Networks, Ports, Activity and Usage, in Haven Desktop's
  colors or the VS Code theme, in English and Korean.
- Live updates through `wslc events`, with polling as a fallback and automatic reconnection.
- Container actions (start, stop, restart, kill, remove, prune), grouping by project label, multi-select.
- Container detail panel with Info, Logs (follow, filter, save), Usage (history) and Files (browse, download,
  upload, open); shells and attach in the VS Code terminal.
- Run form, image pull/build/push/tag/save/load, volume and network management, registry log in/out.
- Notifications for unhealthy containers and unexpected exits; running count in the status bar.
- Setup guide when `wslc` is missing or older than 3.0.5.
