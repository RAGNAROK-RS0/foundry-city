// Minimal zero-dependency Chrome DevTools Protocol client for local browser smoke/perf scripts.
// Requires Node >=22 (global WebSocket) and a local Chrome/Edge; set CHROME_PATH or FOUNDRY_CDP_URL.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || null;
}

export class Cdp {
  constructor(ws, child = null, profile = null) {
    this.ws = ws; this.child = child; this.profile = profile; this.id = 0; this.pending = new Map(); this.listeners = new Map();
    ws.addEventListener('message', (ev) => {
      let msg; try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id); this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message || 'CDP error'} (${msg.error.code || ''})`)); else resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) || []) { try { fn(msg.params); } catch { /* listener error */ } }
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try { this.ws.send(JSON.stringify({ id, method, params })); } catch (err) { this.pending.delete(id); reject(err); }
    });
  }
  on(method, fn) { if (!this.listeners.has(method)) this.listeners.set(method, []); this.listeners.get(method).push(fn); }
  async evaluate(expression, { awaitPromise = true } = {}) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
    if (r?.exceptionDetails) throw new Error(r.exceptionDetails.text || 'Runtime.evaluate failed');
    return r?.result?.value;
  }
  async viewport(width, height, { mobile = false } = {}) {
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    await this.send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  }
  async blockUrls(urls) { await this.send('Network.enable'); await this.send('Network.setBlockedURLs', { urls }); }
  async waitFor(expression, timeoutMs = 30000, label = 'condition') {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try { if (await this.evaluate(expression)) return true; } catch { /* page still booting */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms`);
  }
  async key(key, code, vk, holdMs = 40) {
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await new Promise((r) => setTimeout(r, holdMs));
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  }
  async close() {
    try { this.ws.close(); } catch { /* noop */ }
    if (this.child) { try { this.child.kill(); } catch { /* noop */ } }
    if (this.profile) { try { rmSync(this.profile, { recursive: true, force: true }); } catch { /* noop */ } }
  }
}

export async function connectCdp({ width = 1440, height = 900 } = {}) {
  const external = process.env.FOUNDRY_CDP_URL;
  let wsUrl = external || '';
  let child = null, profile = null;
  if (!wsUrl) {
    if (typeof WebSocket !== 'function') throw new Error('Node >=22 with global WebSocket is required (or set FOUNDRY_CDP_URL)');
    const bin = findChrome();
    if (!bin) throw new Error('No Chrome/Edge found; set CHROME_PATH');
    profile = mkdtempSync(join(tmpdir(), 'foundry-cdp-'));
    const args = [
      '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
      `--window-size=${width},${height}`, '--hide-scrollbars', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows', '--ignore-gpu-blocklist', '--enable-webgl', 'about:blank',
    ];
    child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
    const active = join(profile, 'DevToolsActivePort');
    let port = 0;
    for (let i = 0; i < 80; i++) {
      if (existsSync(active)) {
        const txt = readFileSync(active, 'utf8').split(/\r?\n/);
        if (txt[0] && Number(txt[0])) { port = Number(txt[0]); wsUrl = `ws://127.0.0.1:${port}${txt[1] || ''}`; break; }
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!wsUrl) { try { child.kill(); } catch { /* noop */ } throw new Error('Chrome did not expose a DevTools websocket'); }
    // Resolve the page target's own WS URL (the DevToolsActivePort path is the browser endpoint).
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = list.find((t) => t.type === 'page') || list[0];
    if (!page?.webSocketDebuggerUrl) throw new Error('No page target found');
    wsUrl = page.webSocketDebuggerUrl;
  }
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', () => reject(new Error(`WebSocket connect failed: ${wsUrl}`)), { once: true }); });
  const cdp = new Cdp(ws, child, profile);
  if (!external) {
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable');
    await cdp.viewport(width, height);
  }
  return cdp;
}
