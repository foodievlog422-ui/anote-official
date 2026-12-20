// Phone-size screenshots of the local prototype (390x844).
// Playwright's launch hangs in this VM, so this drives the existing
// Chromium binary from ~/workspace/exn-apk/shots-tool directly.
// Run: python3 -m http.server 8931 &  then  node screenshot.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';

const OUT = process.env.HOME + '/workspace/giftstore-tg-bot/screenshots';
const CHROME = process.env.HOME + '/workspace/exn-apk/shots-tool/chrome/chrome-linux64/chrome';
mkdirSync(OUT, { recursive: true });

const env = { ...process.env, NO_PROXY: '127.0.0.1' };
delete env.http_proxy; delete env.https_proxy;
delete env.HTTP_PROXY; delete env.HTTPS_PROXY;

for (const [hash, file] of [['home', 'home.png'], ['premium', 'premium-checkout.png']]) {
  execFileSync(CHROME, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--no-proxy-server', '--hide-scrollbars', '--window-size=390,844',
    '--virtual-time-budget=5000',
    '--screenshot=' + OUT + '/' + file,
    'http://127.0.0.1:8931/?nosplash#' + hash,
  ], { env, stdio: 'inherit', timeout: 70000 });
  console.log(file);
}
console.log('DONE');
