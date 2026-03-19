#!/usr/bin/env bash
# install.sh - Install prerequisites for android-cdp
set -euo pipefail

echo "=== android-cdp prerequisites installer ==="
echo

# 1. ADB (Android Debug Bridge)
if command -v adb &>/dev/null; then
  echo "[✓] adb already installed: $(adb version | head -1)"
else
  echo "[*] Installing adb (android-tools / platform-tools)..."
  if command -v apt-get &>/dev/null; then
    sudo apt-get update -qq && sudo apt-get install -y -qq adb
  elif command -v pacman &>/dev/null; then
    sudo pacman -S --noconfirm android-tools
  elif command -v dnf &>/dev/null; then
    sudo dnf install -y android-tools
  elif command -v brew &>/dev/null; then
    brew install android-platform-tools
  else
    echo "[!] Could not detect package manager. Install adb manually:"
    echo "    https://developer.android.com/tools/releases/platform-tools"
    exit 1
  fi
  echo "[✓] adb installed: $(adb version | head -1)"
fi

echo

# 2. mitmproxy (for network interception)
if command -v mitmdump &>/dev/null; then
  echo "[✓] mitmproxy already installed: $(mitmdump --version | head -1)"
else
  echo "[*] Installing mitmproxy..."
  if command -v pipx &>/dev/null; then
    pipx install mitmproxy
  else
    # pipx not found — install it first, then use it
    echo "[*] pipx not found, installing pipx first..."
    if command -v apt-get &>/dev/null; then
      sudo apt-get install -y -qq pipx
    elif command -v pip3 &>/dev/null; then
      pip3 install --user pipx
    else
      echo "[!] Cannot install pipx. Install mitmproxy manually: https://mitmproxy.org/"
      exit 1
    fi
    pipx ensurepath 2>/dev/null || true
    export PATH="$HOME/.local/bin:$PATH"
    pipx install mitmproxy
  fi

  # Ensure ~/.local/bin is in PATH
  if ! command -v mitmdump &>/dev/null; then
    if [[ -f "$HOME/.local/bin/mitmdump" ]]; then
      echo "[!] mitmdump installed to ~/.local/bin but not in PATH."
      echo "    Add to your shell profile: export PATH=\"\$HOME/.local/bin:\$PATH\""
    fi
  else
    echo "[✓] mitmproxy installed: $(mitmdump --version | head -1)"
  fi
fi

echo

# 3. Java (required by android-unpinner's apksigner)
if command -v java &>/dev/null; then
  echo "[✓] Java already installed: $(java -version 2>&1 | head -1)"
else
  echo "[*] Installing Java JRE (headless)..."
  if command -v apt-get &>/dev/null; then
    sudo apt-get update -qq && sudo apt-get install -y -qq default-jre-headless
  elif command -v pacman &>/dev/null; then
    sudo pacman -S --noconfirm jre-openjdk-headless
  elif command -v dnf &>/dev/null; then
    sudo dnf install -y java-latest-openjdk-headless
  elif command -v brew &>/dev/null; then
    brew install openjdk
  else
    echo "[!] Install Java JRE manually (needed for apksigner)"
  fi
  echo "[✓] Java installed: $(java -version 2>&1 | head -1)"
fi

echo

# 4. android-unpinner (for SSL pinning bypass)
if command -v android-unpinner &>/dev/null || command -v aup &>/dev/null; then
  echo "[✓] android-unpinner already installed"
else
  echo "[*] Installing android-unpinner..."
  if command -v pipx &>/dev/null; then
    pipx install "git+https://github.com/mitmproxy/android-unpinner"
  elif command -v pip3 &>/dev/null; then
    pip3 install --user "git+https://github.com/mitmproxy/android-unpinner"
  else
    echo "[!] pipx/pip3 not found. Install manually: pipx install git+https://github.com/mitmproxy/android-unpinner"
  fi

  if command -v android-unpinner &>/dev/null || command -v aup &>/dev/null; then
    echo "[✓] android-unpinner installed"
  elif [[ -f "$HOME/.local/bin/android-unpinner" ]]; then
    echo "[!] android-unpinner installed to ~/.local/bin but not in PATH."
    echo "    Add to your shell profile: export PATH=\"\$HOME/.local/bin:\$PATH\""
  fi
fi

echo
echo "=== Verify ==="
echo

# Check Node.js
if command -v node &>/dev/null; then
  NODE_VER=$(node --version)
  NODE_MAJOR=${NODE_VER#v}
  NODE_MAJOR=${NODE_MAJOR%%.*}
  if (( NODE_MAJOR >= 22 )); then
    echo "[✓] Node.js $NODE_VER"
  else
    echo "[!] Node.js $NODE_VER — need v22+ for fetch() support"
  fi
else
  echo "[!] Node.js not found — need v22+"
fi

# Verify adb
if command -v adb &>/dev/null; then
  echo "[✓] adb ready"
  DEVICES=$(adb devices -l 2>/dev/null | tail -n +2 | grep -v '^$' || true)
  if [[ -n "$DEVICES" ]]; then
    echo "    Connected devices:"
    echo "$DEVICES" | sed 's/^/      /'
  else
    echo "    No devices connected. Connect via USB or wireless ADB."
  fi
else
  echo "[✗] adb not found"
fi

# Verify mitmdump
if command -v mitmdump &>/dev/null; then
  echo "[✓] mitmdump ready"
else
  echo "[~] mitmdump not in PATH (optional — only needed for network interception)"
fi

# Verify android-unpinner
if command -v android-unpinner &>/dev/null || command -v aup &>/dev/null; then
  echo "[✓] android-unpinner ready"
else
  echo "[~] android-unpinner not in PATH (needed for SSL unpinning)"
fi

echo
echo "=== Done ==="
echo "Run: node scripts/android-cdp.mjs list"
