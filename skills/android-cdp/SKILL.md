---
name: android-cdp
description: Control Android devices via ADB — tap, swipe, screenshot, UI dump, app management, and network interception (only on explicit user approval)
---

# Android CDP

Lightweight Android device control CLI via ADB. Stateless commands — no daemon needed (unlike chrome-cdp). Network interception via mitmproxy + android-unpinner for capturing app HTTPS traffic.

## Prerequisites

- `adb` in PATH (Android SDK Platform Tools)
- Device connected via USB or wireless ADB (`adb devices` shows it)
- Node.js 22+ (for `fetch()` in replay)
- `mitmproxy` (for network interception): `pipx install mitmproxy`
- `android-unpinner` (for SSL unpinning): `pipx install git+https://github.com/mitmproxy/android-unpinner`
- Java JRE (required by android-unpinner's apksigner): `sudo apt install default-jre-headless`

Run `scripts/install.sh` to install all prerequisites.

## Commands

All commands use `scripts/android-cdp.mjs`. The `<dev>` is a device serial prefix from `list`; the CLI rejects ambiguous prefixes.

### Device & screen

```bash
scripts/android-cdp.mjs list                                     # list connected devices
scripts/android-cdp.mjs info    <dev>                            # device model, OS, screen
scripts/android-cdp.mjs screenshot <dev> [file]                  # capture screen (default: /tmp/screenshot.png)
scripts/android-cdp.mjs dump    <dev>                            # UI hierarchy tree
scripts/android-cdp.mjs tap     <dev> <x> <y>                    # tap at pixel coords
scripts/android-cdp.mjs swipe   <dev> <x1> <y1> <x2> <y2> [ms]  # swipe gesture
scripts/android-cdp.mjs type    <dev> <text>                     # type into focused field
scripts/android-cdp.mjs key     <dev> <name>                     # press key (home/back/enter)
```

### App management

```bash
scripts/android-cdp.mjs apps    <dev>                # foreground + recent apps
scripts/android-cdp.mjs launch  <dev> <pkg>          # launch app
scripts/android-cdp.mjs kill    <dev> <pkg>          # force stop app
scripts/android-cdp.mjs shell   <dev> <cmd>          # run arbitrary shell command
```

### Device setup

```bash
scripts/android-cdp.mjs setup-cert  <dev>            # push & install mitmproxy CA cert
scripts/android-cdp.mjs remove-cert <dev>            # remove CA cert from device
scripts/android-cdp.mjs set-proxy   <dev> [host:port] # set device HTTP proxy
scripts/android-cdp.mjs clear-proxy <dev>            # clear device HTTP proxy
scripts/android-cdp.mjs restore     <dev> <pkg>      # uninstall patched app, reinstall original
scripts/android-cdp.mjs cleanup     <dev>            # full cleanup before handing device back
```

### SSL unpinning

```bash
scripts/android-cdp.mjs unpin   <dev> <pkg>          # patch app to disable SSL pinning (one-time)
scripts/android-cdp.mjs start   <dev> <pkg>          # re-launch unpinned app with Frida injection
```

### Network interception

```bash
scripts/android-cdp.mjs intercept <dev> [--app=pkg]  # start mitmproxy capture
scripts/android-cdp.mjs requests  <dev>              # list captured requests
scripts/android-cdp.mjs request   <dev> <idx>        # full request/response details
scripts/android-cdp.mjs replay    <dev> <idx>        # replay captured request via fetch()
scripts/android-cdp.mjs stop      [dev]              # stop capture, clear proxy
```

## HTTPS Interception Workflow

To capture HTTPS traffic from an app:

```bash
# 1. Install CA cert on device (one-time, user confirms on phone)
scripts/android-cdp.mjs setup-cert <dev>

# 2. Unpin the target app (one-time per app — uninstalls & reinstalls patched version)
scripts/android-cdp.mjs unpin <dev> com.example.app

# 3. Start interception proxy
scripts/android-cdp.mjs intercept <dev>

# 4. Re-launch the unpinned app (Frida injects SSL bypass at launch — required each time)
scripts/android-cdp.mjs start <dev> com.example.app

# 5. Interact with app, then inspect captured traffic
scripts/android-cdp.mjs requests <dev>
scripts/android-cdp.mjs request <dev> 5

# 6. When done, stop and clean up
scripts/android-cdp.mjs stop <dev>
```

### Important notes

- `unpin` **uninstalls the original app** (removes app data — you will need to log in again).
- `start` must be used instead of `launch` for unpinned apps — it injects Frida at launch time.
- The desktop must be connected via USB when using `start` (JDWP injection requires active ADB).
- Some apps with native-level cert pinning (e.g. Instagram, Facebook) may not work with generic unpinning. See Limitations below.

## Coordinates

ADB uses physical pixel coordinates for everything. Screenshot image pixels = input coordinates. No conversion needed.

To find tap targets:
1. `screenshot` to see the screen
2. `dump` to get element bounds (e.g. `[100,200][300,400]`)
3. Tap center of bounds: `tap <dev> 200 300`

## Security

**IMPORTANT: Always clean up before returning the device to the user.**

The interception workflow modifies the device in several ways that reduce its security:
- Installs a user CA certificate (enables MITM of HTTPS in some apps)
- Sets an HTTP proxy (routes traffic through your machine)
- Installs patched APKs (app data is accessible, debuggable flag set)
- Pushes Frida gadgets to `/data/local/tmp/`

### Before handing the device back

Run `cleanup` to undo all changes:

```bash
scripts/android-cdp.mjs cleanup <dev>
```

This will:
- Stop any active mitmproxy interception
- Clear the HTTP proxy setting
- Clear the debug app flag
- Remove the CA cert file from storage
- Remove Frida resources from the device

Additionally, **manually** do the following (cleanup will open the settings screen):
- Remove the mitmproxy CA from **Settings > Security > Trusted credentials > User** tab
- Reinstall any patched apps from the Play Store (or use `restore <dev> <pkg>`)

### What cleanup does NOT do automatically
- Remove user-installed CA certificates (requires manual confirmation on device)
- Reinstall original apps (use `restore <dev> <pkg>` per app, or reinstall from Play Store)
- Revoke USB debugging authorization

## Limitations

- **Apps with native cert pinning** (Instagram, Facebook, TikTok) implement SSL verification in native libraries (`libliger.so`, `libstartup.so`). The generic Frida unpinning script cannot bypass these. App-specific Frida scripts or patched APKs may be needed.
- **Android 7+**: User-installed CA certs are not trusted by apps by default. The `unpin` command works around this via Frida.
- **Split APKs with unusual manifests**: Some apps (e.g. Instagram) have duplicate `debuggable` attributes that confuse the manifest patcher, causing `unpin` to fail.
- **USB connection required**: `start` (Frida injection via JDWP) needs an active USB/ADB connection at app launch time.

## Keys

Named keys: home, back, enter, tab, space, delete, up, down, left, right, power, volumeup, volumedown, camera, search, escape, recent.
Or pass a numeric keyevent code directly.

## Tips

- Use `dump` instead of screenshots to find interactive elements — it gives exact bounds and clickable/scrollable flags.
- Combine `screenshot` + `dump` for full context: visual layout plus element metadata.
- `shell` runs any `adb shell` command for anything not covered by built-in commands.
- After `unpin`, always use `start` (not `launch`) to open the app with SSL bypass active.
- Use `restore <dev> <pkg>` to put the original app back when done with interception.
