# android-cdp

Let your AI agent control a **physical Android device** — tap, swipe, screenshot, read UI trees, manage apps, and intercept network traffic. All through ADB, no root required.

Works with any Android device connected via USB or wireless ADB. Agents call simple commands like `android-cdp.mjs tap <dev> 540 960` without understanding ADB internals.

## Why this matters

Mobile apps are where most users spend their time, but they're a black box for AI agents. This skill gives agents the same level of access to Android apps that chrome-cdp gives for web pages:

- **See the screen** — screenshots and UI hierarchy dumps with element bounds
- **Interact** — tap, swipe, type, press keys at exact coordinates
- **Manage apps** — launch, kill, inspect foreground/recent apps
- **Intercept HTTPS** — capture API traffic from any app via mitmproxy + SSL unpinning

## Installation

### For Claude Code, Cursor, and other agents

Clone or copy the `skills/android-cdp/` directory wherever your agent loads skills from. Then run the install script to set up dependencies:

```bash
cd skills/android-cdp
./scripts/install.sh
```

This installs: `adb`, `mitmproxy`, `android-unpinner`, and checks for Java and Node.js 22+.

### Device setup

1. Enable **USB Debugging** on the device: Settings > Developer Options > USB Debugging
2. Connect via USB and approve the "Allow USB debugging?" prompt
3. Verify: `scripts/android-cdp.mjs list` shows the device

## Usage

```bash
# Device & screen
scripts/android-cdp.mjs list                               # list connected devices
scripts/android-cdp.mjs info       <dev>                   # device model, OS, screen
scripts/android-cdp.mjs screenshot <dev> [file]            # capture screen
scripts/android-cdp.mjs dump       <dev>                   # UI hierarchy tree
scripts/android-cdp.mjs tap        <dev> <x> <y>           # tap at pixel coords
scripts/android-cdp.mjs swipe      <dev> <x1> <y1> <x2> <y2> [ms]
scripts/android-cdp.mjs type       <dev> <text>            # type into focused field
scripts/android-cdp.mjs key        <dev> <name>            # press key (home/back/enter)

# App management
scripts/android-cdp.mjs apps       <dev>                   # foreground + recent apps
scripts/android-cdp.mjs launch     <dev> <pkg>             # launch app
scripts/android-cdp.mjs kill       <dev> <pkg>             # force stop app
scripts/android-cdp.mjs shell      <dev> <cmd>             # run shell command

# Device setup
scripts/android-cdp.mjs setup-cert  <dev>                  # install mitmproxy CA cert
scripts/android-cdp.mjs remove-cert <dev>                  # remove CA cert
scripts/android-cdp.mjs cleanup     <dev>                  # full cleanup before handoff

# SSL unpinning (one-time per app)
scripts/android-cdp.mjs unpin      <dev> <pkg>             # patch app to disable SSL pinning
scripts/android-cdp.mjs start      <dev> <pkg>             # re-launch unpinned app

# Network interception
scripts/android-cdp.mjs intercept  <dev>                   # start mitmproxy capture
scripts/android-cdp.mjs requests   <dev>                   # list captured requests
scripts/android-cdp.mjs request    <dev> <idx>             # full request details
scripts/android-cdp.mjs replay     <dev> <idx>             # replay request via fetch()
scripts/android-cdp.mjs stop       [dev]                   # stop capture, clear proxy
```

`<dev>` is a unique prefix of the device serial shown by `list`.

## HTTPS interception workflow

```bash
# 1. Install CA cert on device (one-time)
scripts/android-cdp.mjs setup-cert <dev>

# 2. Patch the target app to disable SSL pinning (one-time per app)
scripts/android-cdp.mjs unpin <dev> com.example.app

# 3. Start proxy and launch the unpinned app
scripts/android-cdp.mjs intercept <dev>
scripts/android-cdp.mjs start <dev> com.example.app

# 4. Browse captured traffic
scripts/android-cdp.mjs requests <dev>
scripts/android-cdp.mjs request <dev> 5

# 5. Clean up
scripts/android-cdp.mjs stop <dev>
scripts/android-cdp.mjs cleanup <dev>
```

## How it works

All device commands are stateless `adb` calls — no daemon needed (unlike chrome-cdp which maintains WebSocket sessions). For network interception, `mitmdump` runs as a managed background process with PID tracking. SSL unpinning uses `android-unpinner` to repackage the target APK as debuggable and inject Frida gadget at launch time, which hooks SSL verification APIs.

**Coordinates** are physical pixels everywhere — screenshot pixels match input coordinates directly. No DPR conversion needed.

## Security

The interception workflow modifies the device (installs CA cert, sets proxy, replaces apps with patched versions). Always run `cleanup <dev>` before returning the device to the user. See [SKILL.md](skills/android-cdp/SKILL.md#security) for full details.

## Limitations

- **Apps with native cert pinning** (Instagram, Facebook, TikTok) may resist generic SSL unpinning.
- **Android 7+**: User-installed CA certs are not trusted by apps by default. The `unpin` flow works around this.
- **USB required**: `start` (Frida injection) needs an active ADB connection at app launch time.
