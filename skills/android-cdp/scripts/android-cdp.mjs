#!/usr/bin/env node
// android-cdp - lightweight Android device control CLI via ADB
// No Node.js dependencies — only built-ins + system `adb` and `mitmdump` binaries.

import { readFileSync, writeFileSync, unlinkSync, existsSync, mkdirSync, readdirSync } from 'fs';
import { execFileSync, spawn } from 'child_process';
import { networkInterfaces } from 'os';
import { resolve } from 'path';
import { createReadStream } from 'fs';
import { createInterface } from 'readline';

const REQUESTS_DIR = '/tmp/android-cdp-requests';
const PID_DIR = '/tmp/android-cdp-pids';
const APKS_DIR = '/tmp/android-cdp-apks';
const MITM_BASE_PORT = 8099;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function adb(args, serial) {
  const fullArgs = serial ? ['-s', serial, ...args] : args;
  try {
    return execFileSync('adb', fullArgs, { encoding: 'utf8', timeout: 15000 });
  } catch (e) {
    const msg = (e.stderr || e.message || '').trim();
    throw new Error(`adb ${fullArgs.join(' ')} failed: ${msg}`);
  }
}

function resolvePrefix(prefix, candidates, noun = 'device', missingHint = '') {
  const lower = prefix.toLowerCase();
  const matches = candidates.filter(c => c.toLowerCase().startsWith(lower));
  if (matches.length === 0) {
    const hint = missingHint ? ` ${missingHint}` : '';
    throw new Error(`No ${noun} matching prefix "${prefix}".${hint}`);
  }
  if (matches.length > 1) {
    throw new Error(`Ambiguous prefix "${prefix}" — matches ${matches.length} ${noun}s. Use more characters.`);
  }
  return matches[0];
}

function resolveDevice(prefix) {
  const serials = getDeviceSerials();
  if (serials.length === 0) throw new Error('No devices connected. Run "adb devices" to check.');
  return resolvePrefix(prefix, serials, 'device', 'Run "android-cdp list".');
}

function getDeviceSerials() {
  const output = adb(['devices', '-l']);
  return output.split('\n')
    .slice(1) // skip header
    .filter(line => line.includes('device') && !line.includes('offline') && !line.includes('unauthorized'))
    .map(line => line.split(/\s+/)[0])
    .filter(Boolean);
}

function getHostIp() {
  const ifaces = networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address;
    }
  }
  return '127.0.0.1';
}

function ensureDir(dir) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

// ---------------------------------------------------------------------------
// Phase 1: Device commands
// ---------------------------------------------------------------------------

function cmdList() {
  const output = adb(['devices', '-l']);
  const lines = output.split('\n').slice(1).filter(l => l.trim());
  if (lines.length === 0) return 'No devices connected.';

  return lines.map(line => {
    const parts = line.split(/\s+/);
    const serial = parts[0];
    const state = parts[1];
    const props = parts.slice(2).join(' ');
    return `${serial}  ${state}  ${props}`;
  }).join('\n');
}

function cmdInfo(serial) {
  const model = adb(['shell', 'getprop', 'ro.product.model'], serial).trim();
  const brand = adb(['shell', 'getprop', 'ro.product.brand'], serial).trim();
  const version = adb(['shell', 'getprop', 'ro.build.version.release'], serial).trim();
  const sdk = adb(['shell', 'getprop', 'ro.build.version.sdk'], serial).trim();
  const size = adb(['shell', 'wm', 'size'], serial).trim();
  const density = adb(['shell', 'wm', 'density'], serial).trim();

  const lines = [
    `Model: ${brand} ${model}`,
    `Android: ${version} (SDK ${sdk})`,
    `Screen: ${size}`,
    `Density: ${density}`,
  ];
  return lines.join('\n');
}

function cmdShell(serial, cmdStr) {
  if (!cmdStr) throw new Error('Shell command required.');
  return adb(['shell', cmdStr], serial).trim();
}

// ---------------------------------------------------------------------------
// Phase 2: Screen interaction
// ---------------------------------------------------------------------------

function cmdScreenshot(serial, filePath) {
  const out = filePath || '/tmp/screenshot.png';
  const data = execFileSync('adb', ['-s', serial, 'exec-out', 'screencap', '-p'], {
    encoding: 'buffer',
    timeout: 15000,
    maxBuffer: 50 * 1024 * 1024,
  });
  writeFileSync(out, data);

  const size = adb(['shell', 'wm', 'size'], serial).trim();
  const lines = [out];
  lines.push(`Screenshot saved. ${size}`);
  lines.push('ADB uses physical pixel coordinates for both screenshots and input — no conversion needed.');
  return lines.join('\n');
}

function cmdTap(serial, x, y) {
  const cx = parseInt(x), cy = parseInt(y);
  if (isNaN(cx) || isNaN(cy)) throw new Error('x and y must be numbers (physical pixels).');
  adb(['shell', 'input', 'tap', String(cx), String(cy)], serial);
  return `Tapped (${cx}, ${cy})`;
}

function cmdSwipe(serial, x1, y1, x2, y2, ms) {
  const args = [x1, y1, x2, y2].map(v => {
    const n = parseInt(v);
    if (isNaN(n)) throw new Error('Swipe coordinates must be numbers.');
    return String(n);
  });
  const duration = ms ? String(parseInt(ms) || 300) : '300';
  adb(['shell', 'input', 'swipe', ...args, duration], serial);
  return `Swiped (${args[0]},${args[1]}) → (${args[2]},${args[3]}) in ${duration}ms`;
}

function cmdType(serial, text) {
  if (!text) throw new Error('Text required.');
  // ADB input text needs spaces escaped
  const escaped = text.replace(/ /g, '%s').replace(/[&|;<>$`\\!"'(){}]/g, c => '\\' + c);
  adb(['shell', 'input', 'text', escaped], serial);
  return `Typed ${text.length} characters`;
}

const KEY_MAP = {
  home: '3', back: '4', menu: '82', enter: '66', return: '66',
  tab: '61', space: '62', delete: '67', del: '67', backspace: '67',
  up: '19', down: '20', left: '21', right: '22',
  power: '26', volumeup: '24', volumedown: '25',
  camera: '27', search: '84', escape: '111', esc: '111',
  recent: '187', recents: '187', appswitch: '187',
};

function cmdKey(serial, keyName) {
  if (!keyName) throw new Error('Key name required (home, back, enter, etc.).');
  const code = KEY_MAP[keyName.toLowerCase()] || keyName;
  adb(['shell', 'input', 'keyevent', code], serial);
  return `Pressed key: ${keyName} (code ${code})`;
}

// ---------------------------------------------------------------------------
// Phase 3: App + UI commands
// ---------------------------------------------------------------------------

function cmdApps(serial) {
  // Get focused activity
  const focusedRaw = adb(['shell', 'dumpsys', 'activity', 'activities'], serial);
  const focusMatch = focusedRaw.match(/mResumedActivity: ActivityRecord\{[^ ]+ [^ ]+ ([^ ]+)/);
  const focused = focusMatch ? focusMatch[1] : 'unknown';

  // Get running apps (recent tasks)
  const tasksRaw = adb(['shell', 'dumpsys', 'activity', 'recents'], serial);
  const taskMatches = [...tasksRaw.matchAll(/\* Recent #\d+: TaskRecord\{[^ ]+ #\d+ [^ ]* ([^ }]+)/g)];
  const recentApps = taskMatches.map(m => m[1]).slice(0, 10);

  const lines = [`Foreground: ${focused}`, '', 'Recent tasks:'];
  for (const app of recentApps) {
    const marker = focused.startsWith(app) ? ' ← foreground' : '';
    lines.push(`  ${app}${marker}`);
  }
  return lines.join('\n');
}

function cmdLaunch(serial, pkg) {
  if (!pkg) throw new Error('Package name required.');
  adb(['shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1'], serial);
  return `Launched ${pkg}`;
}

function cmdKill(serial, pkg) {
  if (!pkg) throw new Error('Package name required.');
  adb(['shell', 'am', 'force-stop', pkg], serial);
  return `Force-stopped ${pkg}`;
}

function cmdDump(serial) {
  // Dump UI hierarchy
  const remotePath = '/sdcard/window_dump.xml';
  adb(['shell', 'uiautomator', 'dump', remotePath], serial);
  const xml = adb(['shell', 'cat', remotePath], serial);
  adb(['shell', 'rm', '-f', remotePath], serial);

  return parseUiXml(xml);
}

function parseUiXml(xml) {
  const lines = [];
  // Match each <node ... /> or <node ...> element
  const nodeRegex = /<node\s([^>]+?)\/?>|<\/hierarchy>/g;
  const depthStack = [];
  let match;

  // Simple XML parser — extract node attributes
  const allNodes = [];
  const attrRegex = /(\w[\w-]*)="([^"]*)"/g;

  // Split by node tags
  const parts = xml.split(/(<\/?node[^>]*\/?>|<\/?hierarchy[^>]*\/?>)/g);

  let depth = 0;
  for (const part of parts) {
    if (part.startsWith('<node') && !part.startsWith('</node')) {
      const attrs = {};
      let m;
      const re = /(\w[\w-]*)="([^"]*)"/g;
      while ((m = re.exec(part)) !== null) {
        attrs[m[1]] = m[2];
      }

      const cls = (attrs['class'] || '').replace(/^android\.widget\./, '').replace(/^android\.view\./, '');
      const text = attrs['text'] || '';
      const resId = (attrs['resource-id'] || '').replace(/^[^:]+:id\//, '');
      const bounds = attrs['bounds'] || '';
      const clickable = attrs['clickable'] === 'true';
      const scrollable = attrs['scrollable'] === 'true';
      const desc = attrs['content-desc'] || '';

      const indent = '  '.repeat(Math.min(depth, 15));
      let line = `${indent}[${cls}]`;
      if (text) line += ` "${text}"`;
      if (desc) line += ` desc="${desc}"`;
      if (resId) line += ` id=${resId}`;
      if (bounds) line += ` ${bounds}`;
      const flags = [];
      if (clickable) flags.push('clickable');
      if (scrollable) flags.push('scrollable');
      if (flags.length) line += ` ${flags.join(' ')}`;

      lines.push(line);

      // Self-closing tag
      if (part.endsWith('/>')) {
        // depth stays same
      } else {
        depth++;
      }
    } else if (part.startsWith('</node')) {
      depth = Math.max(0, depth - 1);
    }
  }

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Phase 4: Network interception
// ---------------------------------------------------------------------------

function getMitmPort(serial) {
  // Deterministic port from serial hash
  let hash = 0;
  for (let i = 0; i < serial.length; i++) hash = ((hash << 5) - hash + serial.charCodeAt(i)) | 0;
  return MITM_BASE_PORT + (Math.abs(hash) % 100);
}

function pidFile(serial) { return resolve(PID_DIR, `${serial}.pid`); }
function requestsFile(serial) { return resolve(REQUESTS_DIR, `${serial}.jsonl`); }

function cmdIntercept(serial, appFilter) {
  ensureDir(PID_DIR);
  ensureDir(REQUESTS_DIR);

  // Check if already running
  const pf = pidFile(serial);
  if (existsSync(pf)) {
    const pid = parseInt(readFileSync(pf, 'utf8').trim());
    try {
      process.kill(pid, 0); // check if alive
      return `Interception already running for ${serial} (PID ${pid}). Use "requests" to view captured traffic.`;
    } catch {
      unlinkSync(pf); // stale pid
    }
  }

  // Check mitmdump is available
  try {
    execFileSync('which', ['mitmdump'], { encoding: 'utf8' });
  } catch {
    throw new Error('mitmdump not found. Install mitmproxy: pip install mitmproxy');
  }

  const port = getMitmPort(serial);
  const reqFile = requestsFile(serial);
  const addonPath = resolve(import.meta.dirname, 'mitm-addon.py');

  // Clear previous requests
  if (existsSync(reqFile)) unlinkSync(reqFile);

  // Start mitmdump
  const mitmArgs = [
    '-s', addonPath,
    '--set', `requests_file=${reqFile}`,
    '-p', String(port),
    '--set', 'flow_detail=0',
    '-q',
  ];
  if (appFilter) {
    // Filter by host patterns if provided — not direct app filtering,
    // but useful for narrowing traffic
    mitmArgs.push('--set', `app_filter=${appFilter}`);
  }

  const child = spawn('mitmdump', mitmArgs, {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  writeFileSync(pf, String(child.pid));

  // Wait a moment for mitmdump to bind
  execFileSync('sleep', ['1']);

  // Set device proxy
  const hostIp = getHostIp();
  adb(['shell', 'settings', 'put', 'global', 'http_proxy', `${hostIp}:${port}`], serial);

  const lines = [
    `Interception started for ${serial}`,
    `  Proxy: ${hostIp}:${port} (PID ${child.pid})`,
    `  Requests file: ${reqFile}`,
    '',
    'NOTE: HTTPS interception requires mitmproxy CA cert installed on device.',
    'Install: adb push ~/.mitmproxy/mitmproxy-ca-cert.cer /sdcard/ && open on device.',
    '',
    'Use "requests" to view captured traffic, "stop" to end interception.',
  ];
  return lines.join('\n');
}

function cmdStop(serial) {
  if (!serial) {
    // Stop all
    ensureDir(PID_DIR);
    const files = readdirSync(PID_DIR).filter(f => f.endsWith('.pid'));
    if (files.length === 0) return 'No active interceptions.';
    const results = [];
    for (const f of files) {
      const s = f.replace('.pid', '');
      results.push(stopOne(s));
    }
    return results.join('\n');
  }
  return stopOne(serial);
}

function stopOne(serial) {
  const pf = pidFile(serial);
  if (!existsSync(pf)) return `No active interception for ${serial}.`;

  const pid = parseInt(readFileSync(pf, 'utf8').trim());
  try {
    process.kill(pid, 'SIGTERM');
  } catch {}
  unlinkSync(pf);

  // Clear device proxy
  try {
    adb(['shell', 'settings', 'put', 'global', 'http_proxy', ':0'], serial);
  } catch {}

  return `Stopped interception for ${serial} (PID ${pid}), proxy cleared.`;
}

async function cmdRequests(serial) {
  const reqFile = requestsFile(serial);
  if (!existsSync(reqFile)) return 'No captured requests. Start interception first with "intercept".';

  const lines = [];
  const rl = createInterface({ input: createReadStream(reqFile) });
  let idx = 0;
  for await (const line of rl) {
    if (!line.trim()) continue;
    try {
      const req = JSON.parse(line);
      const status = req.status || '---';
      const method = (req.method || 'GET').padEnd(6);
      const size = req.response_size != null ? `${req.response_size}B` : '?';
      const url = (req.url || '').substring(0, 120);
      lines.push(`${String(idx).padStart(4)}  ${status}  ${method}  ${size.padStart(8)}  ${url}`);
    } catch {}
    idx++;
  }

  if (lines.length === 0) return 'No requests captured yet.';
  return `${lines.length} requests captured:\n` + lines.join('\n');
}

async function cmdRequest(serial, idxStr) {
  const idx = parseInt(idxStr);
  if (isNaN(idx)) throw new Error('Request index required (number).');

  const reqFile = requestsFile(serial);
  if (!existsSync(reqFile)) throw new Error('No captured requests.');

  const rl = createInterface({ input: createReadStream(reqFile) });
  let current = 0;
  for await (const line of rl) {
    if (!line.trim()) continue;
    if (current === idx) {
      const req = JSON.parse(line);
      return JSON.stringify(req, null, 2);
    }
    current++;
  }
  throw new Error(`Request index ${idx} not found. Have ${current} requests.`);
}

async function cmdReplay(serial, idxStr) {
  const idx = parseInt(idxStr);
  if (isNaN(idx)) throw new Error('Request index required (number).');

  const reqFile = requestsFile(serial);
  if (!existsSync(reqFile)) throw new Error('No captured requests.');

  const rl = createInterface({ input: createReadStream(reqFile) });
  let current = 0;
  let entry;
  for await (const line of rl) {
    if (!line.trim()) continue;
    if (current === idx) {
      entry = JSON.parse(line);
      break;
    }
    current++;
  }
  if (!entry) throw new Error(`Request index ${idx} not found.`);

  // Replay with fetch
  const headers = entry.request_headers || {};
  // Remove hop-by-hop headers
  delete headers['host'];
  delete headers['transfer-encoding'];
  delete headers['connection'];
  delete headers['proxy-connection'];

  const fetchOpts = {
    method: entry.method || 'GET',
    headers,
  };
  if (entry.request_body && entry.method !== 'GET' && entry.method !== 'HEAD') {
    fetchOpts.body = entry.request_body;
  }

  const resp = await fetch(entry.url, fetchOpts);
  const body = await resp.text();

  const lines = [
    `Replayed: ${entry.method} ${entry.url}`,
    `Status: ${resp.status} ${resp.statusText}`,
    `Response size: ${body.length} bytes`,
    '',
    body.substring(0, 2000),
  ];
  if (body.length > 2000) lines.push(`\n... (truncated, ${body.length} total bytes)`);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Phase 5: Device setup (cert, proxy, cleanup)
// ---------------------------------------------------------------------------

function cmdSetupCert(serial) {
  const certPath = resolve(process.env.HOME || '/root', '.mitmproxy/mitmproxy-ca-cert.cer');
  if (!existsSync(certPath)) {
    // Generate cert by running mitmdump briefly
    try {
      execFileSync('which', ['mitmdump'], { encoding: 'utf8' });
    } catch {
      throw new Error('mitmdump not found. Install mitmproxy first.');
    }
    console.log('Generating mitmproxy CA certificate...');
    const child = spawn('mitmdump', ['-p', '0', '-q'], { stdio: 'ignore' });
    execFileSync('sleep', ['2']);
    child.kill();
    if (!existsSync(certPath)) throw new Error('Failed to generate mitmproxy CA cert.');
  }

  // Push cert to device
  adb(['push', certPath, '/sdcard/Download/mitmproxy-ca-cert.cer'], serial);

  // Try to install via settings intent (user will need to confirm on device)
  try {
    adb(['shell', 'am', 'start', '-a', 'android.credentials.INSTALL',
      '-t', 'application/x-x509-ca-cert',
      '-d', 'file:///sdcard/Download/mitmproxy-ca-cert.cer'], serial);
  } catch {
    // Fallback: open security settings
    adb(['shell', 'am', 'start', '-a', 'com.android.settings.TRUSTED_CREDENTIALS'], serial);
  }

  return [
    'CA certificate pushed to /sdcard/Download/mitmproxy-ca-cert.cer',
    '',
    'Complete installation on your device:',
    '  Settings → Security → Install from storage → CA certificate',
    '  Select mitmproxy-ca-cert.cer from Downloads',
    '',
    'NOTE: On Android 7+, user-installed CAs are not trusted by apps.',
    'Use "unpin <dev> <pkg>" to bypass SSL pinning for specific apps.',
  ].join('\n');
}

function cmdRemoveCert(serial) {
  // Remove the cert file from device
  try {
    adb(['shell', 'rm', '-f', '/sdcard/Download/mitmproxy-ca-cert.cer'], serial);
  } catch {}

  // Open credential settings so user can remove installed cert
  try {
    adb(['shell', 'am', 'start', '-a', 'com.android.settings.TRUSTED_CREDENTIALS_USER'], serial);
  } catch {
    adb(['shell', 'am', 'start', '-n', 'com.android.settings/.Settings$SecurityDashboardActivity'], serial);
  }

  return [
    'Certificate file removed from /sdcard/Download/',
    'Settings opened — remove the mitmproxy CA from Trusted credentials → User tab.',
  ].join('\n');
}

function cmdSetProxy(serial, hostPort) {
  if (hostPort) {
    adb(['shell', 'settings', 'put', 'global', 'http_proxy', hostPort], serial);
    return `Proxy set to ${hostPort}`;
  }
  const hostIp = getHostIp();
  const port = getMitmPort(serial);
  adb(['shell', 'settings', 'put', 'global', 'http_proxy', `${hostIp}:${port}`], serial);
  return `Proxy set to ${hostIp}:${port}`;
}

function cmdClearProxy(serial) {
  adb(['shell', 'settings', 'put', 'global', 'http_proxy', ':0'], serial);
  return 'Proxy cleared.';
}

function cmdRestore(serial, pkg) {
  if (!pkg) throw new Error('Package name required.');
  const apkDir = resolve(APKS_DIR, pkg);
  const origApks = existsSync(apkDir)
    ? readdirSync(apkDir).filter(f => f.endsWith('.apk') && !f.includes('.unpinned.')).map(f => resolve(apkDir, f))
    : [];

  // Uninstall the patched app
  console.log(`Uninstalling patched ${pkg}...`);
  try {
    adb(['uninstall', pkg], serial);
  } catch (e) {
    console.log(`  Note: ${e.message}`);
  }

  if (origApks.length > 0) {
    // Reinstall original APKs
    console.log(`Reinstalling original APKs (${origApks.length} files)...`);
    if (origApks.length === 1) {
      adb(['install', origApks[0]], serial);
    } else {
      adb(['install-multiple', ...origApks], serial);
    }
    return `Restored original ${pkg} from cached APKs.`;
  }

  return [
    `Uninstalled ${pkg}.`,
    'No cached original APKs found — reinstall from Play Store.',
  ].join('\n');
}

function cmdCleanup(serial) {
  const lines = [];

  // Stop any active interception
  const stopResult = cmdStop(serial);
  lines.push(stopResult);

  // Clear proxy
  try {
    adb(['shell', 'settings', 'put', 'global', 'http_proxy', ':0'], serial);
    lines.push('Proxy cleared.');
  } catch {}

  // Clear debug app
  try {
    adb(['shell', 'am', 'clear-debug-app'], serial);
    lines.push('Debug app cleared.');
  } catch {}

  // Remove cert file
  try {
    adb(['shell', 'rm', '-f', '/sdcard/Download/mitmproxy-ca-cert.cer'], serial);
    lines.push('CA cert file removed from device.');
  } catch {}

  // Remove frida resources
  try {
    adb(['shell', 'rm', '-rf', '/data/local/tmp/android-unpinner', '/data/local/tmp/libgadget.so', '/data/local/tmp/libgadget.config.so'], serial);
    lines.push('Frida resources removed.');
  } catch {}

  // Clean local temp files
  try {
    const reqFile = requestsFile(serial);
    if (existsSync(reqFile)) { unlinkSync(reqFile); lines.push('Captured requests cleared.'); }
  } catch {}

  lines.push('', 'Device cleaned up. Safe to hand back to user.');
  lines.push('NOTE: Uninstalled user CA cert and patched apps must be removed manually if installed.');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Phase 6: SSL unpinning (android-unpinner)
// ---------------------------------------------------------------------------

function findUnpinner() {
  try {
    return execFileSync('which', ['android-unpinner'], { encoding: 'utf8' }).trim();
  } catch {}
  try {
    return execFileSync('which', ['aup'], { encoding: 'utf8' }).trim();
  } catch {}
  throw new Error('android-unpinner not found. Install: pipx install git+https://github.com/mitmproxy/android-unpinner');
}

function unpinner(args, serial, timeout = 120000) {
  const bin = findUnpinner();
  // Flags like -f and -d go after the subcommand, not before
  const subCmd = args[0];
  const subArgs = args.slice(1);
  const fullArgs = [subCmd, '-f']; // force (no interactive prompts)
  if (serial) fullArgs.push('-d', serial);
  fullArgs.push(...subArgs);
  try {
    return execFileSync(bin, fullArgs, { encoding: 'utf8', timeout, maxBuffer: 10 * 1024 * 1024 });
  } catch (e) {
    const msg = (e.stderr || e.stdout || e.message || '').trim();
    throw new Error(`android-unpinner ${subCmd} failed: ${msg}`);
  }
}

function cmdUnpin(serial, pkg) {
  if (!pkg) throw new Error('Package name required.');

  const apkDir = resolve(APKS_DIR, pkg);
  ensureDir(apkDir);

  // Step 1: Pull APKs from device
  console.log(`[1/4] Pulling APKs for ${pkg}...`);
  unpinner(['get-apks', pkg, apkDir], serial);

  // Find the pulled APK files
  const apkFiles = readdirSync(apkDir).filter(f => f.endsWith('.apk')).map(f => resolve(apkDir, f));
  if (apkFiles.length === 0) throw new Error(`No APK files found in ${apkDir}`);
  console.log(`  Found ${apkFiles.length} APK file(s)`);

  // Step 2: Patch + install + push resources + start (the "all" command)
  console.log(`[2/4] Patching APKs (making debuggable)...`);
  console.log(`[3/4] Installing patched APKs + pushing Frida resources...`);
  console.log(`[4/4] Starting ${pkg} with SSL unpinning...`);
  const output = unpinner(['all', ...apkFiles], serial, 300000);

  const lines = [
    `Unpinned and launched ${pkg}`,
    `  APKs: ${apkFiles.length} file(s) from ${apkDir}`,
    '',
    'The app is now running with certificate pinning disabled.',
    'Use "intercept" to start capturing HTTPS traffic.',
    'Use "start" to re-launch with unpinning after the app is closed.',
  ];
  return lines.join('\n');
}

function cmdStart(serial, pkg) {
  if (!pkg) throw new Error('Package name required.');
  console.log(`Starting ${pkg} with SSL unpinning...`);
  unpinner(['start-app', pkg], serial, 60000);
  return `Started ${pkg} with SSL unpinning active.`;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const USAGE = `android-cdp - lightweight Android device control CLI via ADB

Usage: android-cdp <command> [args]

Device commands:
  list                                    List connected devices
  info    <dev>                           Device info (model, screen, OS)
  shell   <dev> <cmd>                     Run shell command on device

Screen interaction:
  screenshot <dev> [file]                 Capture screen (default: /tmp/screenshot.png)
  tap     <dev> <x> <y>                   Tap at coordinates (physical pixels)
  swipe   <dev> <x1> <y1> <x2> <y2> [ms] Swipe gesture (default 300ms)
  type    <dev> <text>                    Type text into focused field
  key     <dev> <name>                    Press key (home/back/enter/tab/up/down/etc.)

App & UI commands:
  apps    <dev>                           Show foreground + recent apps
  launch  <dev> <pkg>                     Launch app by package name
  kill    <dev> <pkg>                     Force stop app
  dump    <dev>                           UI hierarchy tree (like accessibility snap)

Device setup:
  setup-cert  <dev>                       Push & install mitmproxy CA cert on device
  remove-cert <dev>                       Remove CA cert from device
  set-proxy   <dev> [host:port]           Set device HTTP proxy (default: auto)
  clear-proxy <dev>                       Clear device HTTP proxy
  restore     <dev> <pkg>                 Uninstall patched app, reinstall original
  cleanup     <dev>                       Full cleanup: stop proxy, clear certs, remove frida

SSL unpinning (requires android-unpinner):
  unpin   <dev> <pkg>                     Pull, patch, install & launch app with SSL unpinning
  start   <dev> <pkg>                     Re-launch unpinned app (after unpin)

Network interception (requires mitmproxy):
  intercept <dev> [--app=pkg]             Start network capture via mitmproxy
  requests  <dev>                         List captured HTTP requests
  request   <dev> <idx>                   Full request/response details
  replay    <dev> <idx>                   Replay captured request via fetch()
  stop      [dev]                         Stop interception, clear proxy

<dev> is a device serial prefix from "android-cdp list". If ambiguous, use more characters.

COORDINATE SYSTEM
  ADB uses physical pixels for both screenshots and input commands.
  No DPR conversion needed — screenshot coords = input coords.

SSL UNPINNING
  "unpin" uses android-unpinner to repackage an app as debuggable, reinstall it,
  and inject Frida at launch to disable certificate pinning. One-time per app.
  "start" re-launches an unpinned app with Frida injection (required each launch).
  Note: "unpin" uninstalls the original app (removes app data).

NETWORK INTERCEPTION
  "intercept" starts mitmdump as a background proxy and sets the device's
  HTTP proxy. For HTTPS, first "unpin" the target app.
  "stop" kills mitmdump and clears the proxy setting.

KEYS
  Named keys: home, back, enter, tab, space, delete, up, down, left, right,
  power, volumeup, volumedown, camera, search, escape, recent.
  Or pass a numeric keyevent code directly.
`;

const NEEDS_DEVICE = new Set([
  'info', 'shell', 'screenshot', 'tap', 'swipe', 'type', 'key',
  'apps', 'launch', 'kill', 'dump',
  'setup-cert', 'remove-cert', 'set-proxy', 'clear-proxy', 'restore', 'cleanup',
  'unpin', 'start',
  'intercept', 'requests', 'request', 'replay',
]);

async function main() {
  const [cmd, ...args] = process.argv.slice(2);

  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log(USAGE);
    process.exit(0);
  }

  // Commands that don't need a device
  if (cmd === 'list' || cmd === 'ls') {
    console.log(cmdList());
    return;
  }

  if (cmd === 'stop') {
    const serial = args[0] ? resolveDevice(args[0]) : null;
    console.log(cmdStop(serial));
    return;
  }

  // All other commands need a device
  if (!NEEDS_DEVICE.has(cmd)) {
    console.error(`Unknown command: ${cmd}\n`);
    console.log(USAGE);
    process.exit(1);
  }

  if (!args[0]) {
    console.error(`Error: device serial required. Run "android-cdp list" first.`);
    process.exit(1);
  }

  const serial = resolveDevice(args[0]);
  const cmdArgs = args.slice(1);

  let result;
  try {
    switch (cmd) {
      case 'info':       result = cmdInfo(serial); break;
      case 'shell':      result = cmdShell(serial, cmdArgs.join(' ')); break;
      case 'screenshot': result = cmdScreenshot(serial, cmdArgs[0]); break;
      case 'tap':        result = cmdTap(serial, cmdArgs[0], cmdArgs[1]); break;
      case 'swipe':      result = cmdSwipe(serial, cmdArgs[0], cmdArgs[1], cmdArgs[2], cmdArgs[3], cmdArgs[4]); break;
      case 'type':       result = cmdType(serial, cmdArgs.join(' ')); break;
      case 'key':        result = cmdKey(serial, cmdArgs[0]); break;
      case 'apps':       result = cmdApps(serial); break;
      case 'launch':     result = cmdLaunch(serial, cmdArgs[0]); break;
      case 'kill':       result = cmdKill(serial, cmdArgs[0]); break;
      case 'dump':       result = cmdDump(serial); break;
      case 'setup-cert': result = cmdSetupCert(serial); break;
      case 'remove-cert': result = cmdRemoveCert(serial); break;
      case 'set-proxy':  result = cmdSetProxy(serial, cmdArgs[0]); break;
      case 'clear-proxy': result = cmdClearProxy(serial); break;
      case 'restore':    result = cmdRestore(serial, cmdArgs[0]); break;
      case 'cleanup':    result = cmdCleanup(serial); break;
      case 'unpin':      result = cmdUnpin(serial, cmdArgs[0]); break;
      case 'start':      result = cmdStart(serial, cmdArgs[0]); break;
      case 'intercept': {
        const appFlag = cmdArgs.find(a => a.startsWith('--app='));
        const appFilter = appFlag ? appFlag.replace('--app=', '') : null;
        result = cmdIntercept(serial, appFilter);
        break;
      }
      case 'requests':   result = await cmdRequests(serial); break;
      case 'request':    result = await cmdRequest(serial, cmdArgs[0]); break;
      case 'replay':     result = await cmdReplay(serial, cmdArgs[0]); break;
      default:
        console.error(`Unknown command: ${cmd}`);
        process.exit(1);
    }
  } catch (e) {
    console.error('Error:', e.message);
    process.exit(1);
  }

  if (result) console.log(result);
}

main().catch(e => { console.error(e.message); process.exit(1); });
