# Browser Autonomous

Headed Chrome autonomy for `pi`, with a visible side panel that lets you watch a workflow, record it, save it, and replay it later. The same live Chrome session can also be shared with Hermes through CDP.

## What It Adds

- Real Chrome control for `pi` against your live profile
- A Chrome side panel with `Watch`, `Record`, and `Learn`
- A local workflow learner backend
- Replay tools inside `pi`
- Cooperative handoff so you can take over the browser and return control later
- Optional Hermes CDP integration against the same Chrome session

## Included Pieces

- `pi/extensions/browser-tools.ts`
  Pi extension that adds:
  - `browser_open`
  - `browser_snapshot`
  - `browser_click`
  - `browser_type`
  - `browser_wait`
  - `browser_screenshot`
  - `browser_takeover`
  - `browser_return_control`
  - `browser_list_learned_tasks`
  - `browser_get_learned_task`
  - `browser_run_learned_task`

- `chrome-extension/`
  Chrome side panel extension with the `Watch`, `Record`, and `Learn` buttons.

- `browser-task-learner/server.mjs`
  Local backend that stores learned browser workflows.

- `bin/pi-browser-use-live-chrome`
  Launches your real Chrome profile with:
  - remote debugging on `127.0.0.1:9222`
  - the learner side panel loaded

- `bin/pi-browser-takeover`
  Puts browser automation into user-control mode.

- `bin/pi-browser-return`
  Returns browser automation to the agent.

## One-Line Install

Pi only:

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/mrmoe28/browser-autonomous/main/install.sh) --pi
```

Pi + Hermes:

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/mrmoe28/browser-autonomous/main/install.sh) --pi --hermes
```

## What The Installer Does

For `pi`:

- installs the `browser-tools.ts` extension into `~/.pi/agent/extensions/`
- installs the Chrome side panel into `~/.pi/browser-sidebar-extension/`
- installs the learner backend into `~/.pi/browser-task-learner/`
- installs helper launchers into `~/.local/bin/`
- overrides the local Chrome desktop entry so normal Chrome launches go through the `pi` wrapper
- refreshes the local desktop database and default `http` / `https` handlers

For Hermes:

- updates `~/.hermes/config.yaml`
- sets:

```yaml
browser:
  cdp_url: 'http://127.0.0.1:9222'
```

That makes Hermes attach to the same live Chrome session when its browser toolset is used.

## How To Use It

### 1. Open Chrome Normally

After install, launching Chrome from your app menu should already start it in the `pi`-enabled mode.

If you need to force it manually:

```bash
pi-browser-use-live-chrome
```

### 2. Open The Side Panel

In Chrome:

- click the extension button
- open `Pi Learner`

The panel gives you:

- `Watch`
- `Record`
- `Learn`

### 3. Teach A Workflow

1. Enter a task name
2. Click `Record`
3. Perform the workflow in the browser
4. Click `Learn`

Saved workflows go to:

```text
~/.pi/browser-learned-tasks/
```

### 4. Replay It In Pi

Examples:

```text
List my learned browser tasks.
Run the learned task "example replay".
Open Chrome, take over the browser, then wait for me to return control.
```

## Takeover / Return Control

You can interrupt automation at any time.

From `pi`:

```text
Take over the browser.
Return browser control.
```

From the shell:

```bash
pi-browser-takeover
pi-browser-return
```

While takeover mode is active, `pi` blocks browser action tools instead of fighting your input.

## Hermes Support

Hermes can reuse the same live Chrome session through CDP if:

- its browser toolset is enabled
- `browser.cdp_url` points at `http://127.0.0.1:9222`

This repo’s installer can set that automatically with `--hermes`.

What Hermes gets:

- the same live browser session
- the same authenticated Chrome profile
- access to pages you have already opened/logged into

What Hermes does not get from this repo:

- direct use of the `pi` extension tools
- the `pi` learned-task replay commands

The side panel and saved workflows are shared on disk, but replay is currently wired into `pi`.

## Security Notes

- Password fields are stored as `[password]`, not the real secret
- This package drives your real Chrome profile
- Browser actions are visible and headed, not hidden
- Remote debugging is enabled on `127.0.0.1:9222`

## Files

```text
pi/extensions/browser-tools.ts
chrome-extension/manifest.json
chrome-extension/background.js
chrome-extension/content-script.js
chrome-extension/sidepanel.html
chrome-extension/sidepanel.css
chrome-extension/sidepanel.js
browser-task-learner/server.mjs
bin/pi-browser-use-live-chrome
bin/pi-browser-takeover
bin/pi-browser-return
install.sh
```

## Local Development

Clone the repo and install from the working tree:

```bash
git clone https://github.com/mrmoe28/browser-autonomous.git
cd browser-autonomous
./install.sh --pi --hermes
```

## Publish Checklist

- push this repo to GitHub
- confirm `install.sh` is reachable from `raw.githubusercontent.com`
- run the one-line installer on a clean machine
- verify Chrome opens with the side panel loaded
- verify `pi` can replay a learned task
