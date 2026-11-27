// Rifà le schermate del README (1440 px, dpr 1) con l'app vera e la patch iniziale di Surge XT.
//  1. avvia il server:   SURGE_VST3=".../Surge XT.vst3" preview/.venv-mac/bin/python preview/server.py
//  2. avvia Chrome:      "Google Chrome" --headless=new --user-data-dir=/tmp/fxp-shots --remote-debugging-port=9333 --hide-scrollbars about:blank &
//  3. cattura:           node tools/screenshots.mjs <cartella-png>
//  4. converti:          cwebp -q 82 -m 6 <png> -o docs/screenshots/<nome>.webp
//  Chrome headless non si chiude da solo: pkill -f user-data-dir=/tmp/fxp-shots
const out = process.argv[2];
const tabs = await (await fetch('http://127.0.0.1:9333/json')).json();
const ws = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);
let id = 0; const pend = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails)); return r.result?.result?.value; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const fs = await import('node:fs');
async function shot(name, h = 900) {
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: h, deviceScaleFactor: 1, mobile: false });
  await wait(400);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(`${out}/${name}.png`, Buffer.from(r.result.data, 'base64'));
  console.log('saved', name);
}
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: 'http://127.0.0.1:8766/' });
await wait(2500);
const step = process.argv[3];
if (step === 'probe') {
  console.log(await ev(`JSON.stringify({h: document.documentElement.scrollHeight, init: document.getElementById('openInit').disabled})`));
} else {
  await ev(`(async()=>{for(let i=0;i<60&&document.getElementById('openInit').disabled;i++) await new Promise(r=>setTimeout(r,500)); document.getElementById('openInit').click();})()`);
  await wait(3000);
  await shot('surge-editor', 1240);
  await ev(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim().toLowerCase()==='genera'&&b.offsetParent).click()`);
  await wait(1200);
  await shot('surge-generate', 900);
  await send('Page.navigate', { url: 'http://127.0.0.1:8766/' });
  await wait(2000);
  await ev(`document.getElementById('newDetails').open=true; document.getElementById('nName').value='Demo Pad'; document.getElementById('nCount').value='24'; document.getElementById('nCreate').click()`);
  await wait(1000);
  await ev(`document.getElementById('rndBtn').click()`);
  await wait(5000);
  await shot('generic-editor', 900);
}
ws.close(); process.exit(0);
