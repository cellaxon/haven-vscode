# CELLAXON Haven help

[한국어](README.ko.md)

CELLAXON Haven is a VS Code extension for managing WSL containers without leaving the editor. It works with `wslc`, the
container tool included with WSL. Containers, Compose projects, logs, resource usage, images, volumes, networks, ports, file
transfers and activity history all work the way they do in CELLAXON Haven Desktop, our Windows app, right in the editor.

![Container list and details](images/containers-en-dark-2026.png)

> The screenshots in this guide use fictional sample data (demo mode). You'll see your own containers.
> This extension is unofficial: it is not made by, affiliated with, or endorsed by Microsoft or Docker.

## Contents

1. [Getting started](#getting-started)
2. [A tour of the sidebar](#a-tour-of-the-sidebar)
3. [Containers](#containers)
4. [Container details: info, logs, usage, files](#container-details)
5. [Running a container](#running-a-container)
6. [Bringing up a Compose project](#bringing-up-a-compose-project)
7. [Images](#images)
8. [Volumes, networks and ports](#volumes-networks-and-ports)
9. [Activity and file transfers](#activity-and-file-transfers)
10. [Usage, disk and session](#usage-disk-and-session)
11. [System and diagnostics](#system-and-diagnostics)
12. [Docker Engine in WSL distributions](#docker-engine-in-wsl-distributions)
13. [Theme and language](#theme-and-language)
14. [Settings](#settings)
15. [Privacy](#privacy)
16. [Troubleshooting](#troubleshooting)

## Getting started

**You need**

- Windows 10 or 11 with WSL that includes `wslc` 3.0.5 or later
- VS Code 1.106 or later

**Install**

1. Install *CELLAXON Haven* from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=cellaxon.haven-vscode)
   or [Open VSX](https://open-vsx.org/extension/cellaxon/haven-vscode), or install a downloaded `.vsix` with
   **Extensions view → `…` → Install from VSIX**.
2. Click the **Haven** icon in the Activity Bar.
3. When `wslc` is found, your containers appear right away. If it is missing or too old, the sidebar shows a
   **setup guide**. To use a `wslc` somewhere else, put its full path in `haven.wslcPath` (or the
   `HAVEN_DESKTOP_WSLC` environment variable, shared with Haven Desktop).

The extension starts in the background once VS Code has loaded, so even with the sidebar closed the status bar
shows how many containers are running, and you're notified when one turns unhealthy or stops unexpectedly.

## A tour of the sidebar

| Where | What it does |
|---|---|
| Header | **Live**: connected to `wslc events`, so changes show at once (*Polling* when disconnected). `6/8`: running / all containers. Refresh, **Run** |
| Icon tabs | Containers · Images · Volumes · Networks · Ports · Activity & transfers · Usage · System, each with a count. Widen the sidebar to see their names |
| `…` in the view title | Compose up, pull/build/load images, create volumes and networks, prune, registry log in and out, and more |
| Status bar | Running containers and how many are unhealthy. Click to open the sidebar |

Most things are also in the Command Palette (`Ctrl+Shift+P`) under `Haven:`.

## Containers

![Container list](images/containers-en-dark-2026.png)

- **Grouped by project**: containers are grouped by the Compose project label (`com.docker.compose.project`).
  From a group header you can start, restart or stop them all, and its `…` menu has Select all,
  **Bring down Compose project** and Remove all. Change the labels with `haven.groupLabels`.
- **State at a glance**: running (green), health check result (Healthy / Unhealthy) and exit code
  (`Stopped (1)`) on every row. Click an open port (`:8080`) to open it in the browser.
- **Row actions**: hover over a row or focus it with the keyboard to show Start/Stop · Restart · Remove · `…`
  (Details, Logs, Terminal, Attach, Files, Inspect (JSON), Copy ID, Export filesystem, Kill). In a wide sidebar
  they are always shown.
- **Several at once**: select the check boxes to start, stop or remove several containers together.
- **Search** by name, image, state or group.
- **Prune stopped** containers with the button above the list.
- **Keyboard**: `Enter` opens details, `Space` selects, `Delete` removes.

Every destructive action asks for confirmation first.

## Container details

Click a row to open its details in an editor tab. **Terminal** opens a shell in the VS Code terminal
(`wslc exec -it`); **Console** attaches to the main process.

**Info**: state, health check with its recent results, command, ports (open in the browser or copy), mounts,
networks, environment (values hidden by default) and labels.

**Logs**: follow, choose how many lines, filter, timestamps, wrap, copy and save to a file.

![Logs](images/logs-en-dark-2026.png)

**Usage**: CPU and memory with a short history, network and disk I/O.

![Container usage](images/usage-en-dark-2026.png)

**Files**: a Windows folder on the left, a container folder on the right.

![Files](images/files-en-dark-2026.png)

- Select several with `Ctrl`/`Shift`, then drag them across or use the middle arrow buttons.
- `Shift`-drag from the VS Code Explorer to upload into the container.
- When names already exist, a table compares sizes and times so you can pick what to overwrite.
- Double-click a small file to open a copy in the editor. `Backspace` goes to the folder above.

## Running a container

Open the form with **Run** in the header or ▷ on an image row. It checks input with the same rules as Haven Desktop.

![Run a container](images/run-en-dark-2026.png)

- **Basics**: image (pulled first if missing), name, command, restart policy (`on-failure` and `unless-stopped` need
  `wslc` 3.1.0 or later), remove when it exits (`--rm`)
- **Ports & volumes**: publish ports, mount Windows folders or volumes
- **Environment**: variables and env files
- **Advanced**: network and alias, memory and CPU limits, working folder, user, entrypoint, host name, labels,
  health check, GPUs, interactive, other `wslc run` options

## Bringing up a Compose project

`wslc` has no Compose, so Haven reads the Compose file and runs the equivalent `network create`,
`volume create` and `run` commands in order (with Docker Compose labels). It waits for `depends_on` health and
completion conditions and builds images from `build:`.

![Compose up](images/compose-en-dark-2026.png)

- Right-click a `compose.yaml` in the Explorer, or use **Compose** on the Containers page.
- Before anything runs you see the services in the file in start order, the Windows folders it will open to
  containers, profiles you can turn on, and warnings for keys that aren't supported.
- If you choose a Docker Engine under **Create in**, that distribution's `docker compose` reads the file itself, so
  keys the preview doesn't show also apply. Haven lists them, with the settings that widen privileges or access
  (`privileged`, `include`, `cap_add`, `devices`, `pid: host`, `network_mode: host` and similar) at the top. Services
  and folders that come from included or extended files aren't in the preview, so open those files yourself before
  bringing up a project you didn't write.
- To take it down again: group header `…` → **Bring down Compose project**.

## Images

![Images](images/images-en-dark-2026.png)

- **Pull** an image, watch its progress and cancel it if needed.
- **Build** from a Dockerfile: context, tag, build args, target stage, no-cache. Or right-click a Dockerfile in
  the Explorer.
- **Check for newer versions**: pulled public images get an *update* badge when the registry has a newer image for the same tag.
- Push, tag, save to and load from a tar file, import a filesystem tar, inspect, remove, prune.
- Badges: *used by N* (containers using it), *latest*, *local* (not pulled from a registry).

## Volumes, networks and ports

- **Volumes and networks**: create, inspect, remove, prune; connect and disconnect containers.
- **Ports**: every published port in one list. Click to open it in the browser.

## Activity and file transfers

**Activity** collects what happened in time order: containers starting and stopping, health changes, image pulls, volumes
created. Filter by kind or search by name.

![Activity](images/activity-en-dark-2026.png)

**File transfers** records container file copies, image save and load, and filesystem export and import, with
full paths, size and result. Show a file in Explorer or retry what failed.

![File transfers](images/transfers-en-dark-2026.png)

## Usage, disk and session

**Usage → Containers** shows CPU and memory of running containers side by side (stats are read only while this
screen is visible).

**Usage → Disk & session** shows how much of the Windows drive the session disk takes, usage inside the session
and an estimate of the space you could reclaim. Below, edit the session resources (CPUs, memory, disk limit, idle
timeout) in the [wslc settings file](https://learn.microsoft.com/windows/wsl/wsl-container-settings). Only the
keys you change are edited, comments are kept, and the original is saved as `.bak` the first time.

![Disk and session](images/disk-en-dark-2026.png)

## System and diagnostics

Shows the `wslc`, session manager, kernel and Windows versions and the running sessions (you can end one).
**Show diagnostic log** and **Make a copy to send** (which masks your user folder, user name and computer name)
give you a log to attach when reporting a problem.

![System](images/system-en-dark-2026.png)

## Docker Engine in WSL distributions

If you installed Docker Engine (docker-ce) in a WSL distribution, turn it on with
**Haven: Manage Docker Engines in WSL Distributions…** (or *Choose distributions* on the System page). Its
containers, images, volumes and networks then appear together with `wslc`'s, marked with the distribution's
name, and the same actions work on them. When you create something, a **Create in** option lets you pick where, and Compose projects there run
with that distribution's `docker compose`. Prune applies only to `wslc`. Docker Desktop isn't supported.

## Theme and language

By default Haven follows your VS Code color theme. To use Haven Desktop's colors (navy and sky blue), set
`haven.appearance.palette` to `haven`. High-contrast themes always use the theme colors.

![Light theme](images/containers-en-light-2026.png)

The interface is in English and Korean. It follows the VS Code display language; set `haven.language` to choose.

## Settings

| Setting | Default | Description |
|---|---|---|
| `haven.wslcPath` | | Full path to `wslc.exe` |
| `haven.session` | | `wslc` session (`--session`) |
| `haven.refreshInterval` | `5` | Seconds between container list reads |
| `haven.groupLabels` | `["com.docker.compose.project"]` | Labels that group containers into projects |
| `haven.groupByDefault` | `true` | Group containers by project in the sidebar |
| `haven.appearance.palette` | `vscode` | `vscode` (follow the color theme) or `haven` (Haven Desktop colors) |
| `haven.language` | `auto` | `auto`, `en` or `ko` |
| `haven.notifications.unhealthy` | `true` | Notify when a container turns unhealthy |
| `haven.notifications.unexpectedExit` | `true` | Notify when a container stops with a non-zero code |
| `haven.terminal.shell` | `/bin/sh` | Shell to open in containers |
| `haven.logs.tail` | `500` | Log lines to load first |
| `haven.details.revealEnvironment` | `false` | Show environment variable values |
| `haven.statusBar` | `true` | Show the running count in the status bar |
| `haven.dockerEngines` | `[]` | WSL distributions whose Docker Engine to show |

## Privacy

Everything runs locally through `wslc` (and `wsl.exe` for Docker engines you turn on). The extension itself
contacts the network only for **Check for newer versions** on the Images page, which asks the image's registry for the
tag's current digest anonymously (no login, no cookies). When you pull, push or build an image, run an image that isn't
on this PC yet, bring up a Compose project or log in to a registry, `wslc` or Docker does the work and connects
to the registry or other servers it needs.

The **Haven** output channel records the commands it runs, with environment
and build-argument values masked.

## Troubleshooting

| Symptom | Try |
|---|---|
| The sidebar only shows the setup guide | Check that `wslc --version` is 3.0.5 or later; if it's elsewhere, set `haven.wslcPath` |
| *Polling* instead of **Live** | The event stream dropped, so the list is re-read every few seconds. Everything still works, and the extension reconnects by itself with growing delays |
| Wrong session | Put the session name in `haven.session`. The System page lists running sessions |
| What did it run? | System → **Show diagnostic log** (the *Haven* output channel) |
| Reporting a problem | System → **Make a copy to send** creates a log with personal details masked |
