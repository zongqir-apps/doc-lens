import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function findNewestInCache(prefix, relativeBin) {
  const roots = [
    path.join(os.homedir(), '.cache', 'ms-playwright'),
    '/root/.cache/ms-playwright'
  ];
  const candidates = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    let entries = [];
    try { entries = fs.readdirSync(root); } catch { continue; }
    for (const name of entries) {
      if (!name.startsWith(prefix)) continue;
      const rev = Number(name.slice(prefix.length)) || 0;
      const bin = path.join(root, name, relativeBin);
      if (fs.existsSync(bin)) {
        candidates.push({ rev, bin });
      }
    }
  }
  candidates.sort((a, b) => b.rev - a.rev);
  return candidates[0]?.bin || '';
}

function findChromeInPath() {
  const pathEnv = process.env.PATH || '';
  const names = ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable'];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // ignore unreadable entries
      }
    }
  }
  return '';
}

export function resolveChromeBinary() {
  if (process.env.DOCLENS_CHROME_BIN && fs.existsSync(process.env.DOCLENS_CHROME_BIN)) {
    const bin = process.env.DOCLENS_CHROME_BIN;
    return { bin, isHeadlessShell: /headless[-_]shell/.test(bin) };
  }
  const headlessShell = findNewestInCache(
    'chromium_headless_shell-',
    path.join('chrome-headless-shell-linux64', 'chrome-headless-shell')
  );
  if (headlessShell) return { bin: headlessShell, isHeadlessShell: true };

  const fullChrome = findNewestInCache(
    'chromium-',
    path.join('chrome-linux64', 'chrome')
  );
  if (fullChrome) return { bin: fullChrome, isHeadlessShell: false };

  const fromPath = findChromeInPath();
  if (fromPath) return { bin: fromPath, isHeadlessShell: false };

  throw new Error('Could not find Chromium/Chrome binary. Set DOCLENS_CHROME_BIN or install Playwright Chromium.');
}

function isIgnorableNetworkError(url, status) {
  if (status < 400) return true;
  if (status === 401 && /\/api\/(?:auth\/me|user-state|annotations|shares|listen)(?:\?|$)/.test(url)) return true;
  if (status === 404 && /\/favicon\.ico(?:\?|$)/.test(url)) return true;
  return false;
}

function buildSanitizedBrowserEnv() {
  const env = { ...process.env };
  for (const k of ['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY', 'DBUS_SESSION_BUS_ADDRESS']) {
    delete env[k];
  }
  return env;
}

async function connectPageTarget(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const onOpen = () => {
      ws.removeEventListener('error', onErr);
      resolve();
    };
    const onErr = (err) => {
      ws.removeEventListener('open', onOpen);
      reject(err instanceof Error ? err : new Error('CDP WebSocket connection failed'));
    };
    ws.addEventListener('open', onOpen, { once: true });
    ws.addEventListener('error', onErr, { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  const errors = [];
  let ignoreNetworkErrors = false;

  ws.addEventListener('message', (event) => {
    let msg;
    try {
      msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
    } catch {
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) {
        reject(new Error(`CDP error (${msg.error.code}): ${msg.error.message}`));
      } else {
        resolve(msg.result);
      }
      return;
    }
    if (!msg.method) return;
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params?.exceptionDetails;
      errors.push(`exception: ${d?.exception?.description || d?.text || 'unknown'}`);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? a.type).join(' ');
      if (/401 \(Unauthorized\)/i.test(text) && ignoreNetworkErrors) return;
      errors.push(`console.error: ${text}`);
    } else if (msg.method === 'Log.entryAdded' && msg.params?.entry?.level === 'error') {
      const entry = msg.params.entry;
      if (ignoreNetworkErrors && /status of 401/i.test(entry.text || '')) return;
      if (/status of 401/i.test(entry.text || '') && isIgnorableNetworkError(entry.url || '', 401)) return;
      errors.push(`log.error: ${entry.text} (${entry.url || 'no-url'})`);
    } else if (msg.method === 'Network.responseReceived') {
      const res = msg.params?.response;
      if (!res || ignoreNetworkErrors) return;
      if (!isIgnorableNetworkError(res.url || '', res.status || 0)) {
        errors.push(`http ${res.status}: ${res.url}`);
      }
    }
  });

  function send(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Network.enable');

  async function evaluate(expression) {
    const res = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      throw new Error(`Page eval error: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
    }
    return res.result?.value;
  }

  async function waitFor(predicateExpr, timeoutMs = 10000, intervalMs = 40) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const val = await evaluate(predicateExpr);
        if (val) return val;
      } catch {
        // Execution context may swap transiently during navigation
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    let diag = '';
    try {
      diag = await evaluate(`JSON.stringify({ url: location.href, ready: document.readyState, text: (document.body?.innerText || '').slice(0, 200) })`);
    } catch {}
    throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${predicateExpr} | diag=${diag}`);
  }

  async function settle() {
    await evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
  }

  async function setViewport({ width, height, mobile = false, deviceScaleFactor = 1 }) {
    await send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor,
      mobile
    });
    await send('Emulation.setTouchEmulationEnabled', mobile
      ? { enabled: true, maxTouchPoints: 5 }
      : { enabled: false }
    );
  }

  async function setCookie(cookie) {
    await send('Network.setCookie', cookie);
  }

  async function navigate(url) {
    const onLoad = new Promise((resolve) => {
      const handler = (event) => {
        try {
          const msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
          if (msg.method === 'Page.loadEventFired') {
            ws.removeEventListener('message', handler);
            clearTimeout(timer);
            resolve();
          }
        } catch {}
      };
      const timer = setTimeout(() => {
        ws.removeEventListener('message', handler);
        resolve();
      }, 15000);
      ws.addEventListener('message', handler);
    });
    await send('Page.navigate', { url });
    await onLoad;
    await waitFor('document.readyState === "complete"', 10000);
    await settle();
  }

  async function screenshot(outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const res = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(outPath, Buffer.from(res.data, 'base64'));
  }

  function close() {
    try { ws.close(); } catch {}
  }

  return {
    send,
    evaluate,
    waitFor,
    settle,
    setViewport,
    setCookie,
    navigate,
    screenshot,
    close,
    getErrors: () => [...errors],
    clearErrors: () => { errors.length = 0; },
    setIgnoreNetworkErrors: (flag) => { ignoreNetworkErrors = Boolean(flag); }
  };
}

export async function launchBrowserSession({ chrome = resolveChromeBinary() } = {}) {
  const { bin, isHeadlessShell } = typeof chrome === 'string'
    ? { bin: chrome, isHeadlessShell: /headless[-_]shell/.test(chrome) }
    : chrome;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doclens-cdp-'));
  const args = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-proxy-server',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ];
  if (!isHeadlessShell) {
    args.unshift('--headless=new', '--password-store=basic', '--use-mock-keychain');
  }

  const proc = spawn(bin, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: buildSanitizedBrowserEnv()
  });

  const devToolsUrl = await new Promise((resolve, reject) => {
    let stderrBuf = '';
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for Chrome DevTools endpoint.\n${stderrBuf}`));
    }, 15000);
    proc.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (code=${code}, signal=${signal}).\n${stderrBuf}`));
    });
    proc.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
      const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
  });

  const debugOrigin = devToolsUrl.replace(/^ws:\/\//, 'http://').replace(/\/devtools\/.*$/, '');
  const listRes = await fetch(`${debugOrigin}/json/list`);
  const targets = await listRes.json();
  let reusableTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || null;
  let browserWs = null;
  const openPages = [];
  const createdContexts = [];

  async function ensureBrowserWs() {
    if (browserWs) return browserWs;
    const verRes = await fetch(`${debugOrigin}/json/version`);
    const ver = await verRes.json();
    const ws = new WebSocket(ver.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    let nextId = 1;
    const pending = new Map();
    ws.addEventListener('message', (event) => {
      let msg;
      try { msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data)); } catch { return; }
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(`CDP browser error: ${msg.error.message}`));
        else resolve(msg.result);
      }
    });
    browserWs = {
      send: (method, params = {}) => new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      }),
      close: () => { try { ws.close(); } catch {} }
    };
    return browserWs;
  }

  async function openPage({ initScript = '', isolated = true } = {}) {
    let target = null;
    if (isolated) {
      const bws = await ensureBrowserWs();
      const { browserContextId } = await bws.send('Target.createBrowserContext', { disposeOnDetach: false });
      createdContexts.push(browserContextId);
      const { targetId } = await bws.send('Target.createTarget', { url: 'about:blank', browserContextId });
      target = { webSocketDebuggerUrl: `${debugOrigin.replace(/^http/, 'ws')}/devtools/page/${targetId}` };
    } else if (reusableTarget) {
      target = reusableTarget;
      reusableTarget = null;
    } else {
      const newRes = await fetch(`${debugOrigin}/json/new?about:blank`, { method: 'PUT' });
      target = await newRes.json();
    }
    if (!target?.webSocketDebuggerUrl) {
      throw new Error('Failed to acquire Chrome page WebSocket debugger URL.');
    }
    const page = await connectPageTarget(target);
    if (initScript) {
      await page.send('Page.addScriptToEvaluateOnNewDocument', { source: initScript });
    }
    openPages.push(page);
    return page;
  }

  async function close() {
    for (const page of openPages) {
      page.close();
    }
    openPages.length = 0;
    if (browserWs) {
      for (const id of createdContexts) {
        try { await browserWs.send('Target.disposeBrowserContext', { browserContextId: id }); } catch {}
      }
      browserWs.close();
      browserWs = null;
    }
    if (proc.exitCode === null) {
      proc.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { proc.kill('SIGKILL'); } catch {}
          resolve();
        }, 2000);
        proc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {}
  }

  return {
    bin,
    isHeadlessShell,
    openPage,
    close
  };
}
