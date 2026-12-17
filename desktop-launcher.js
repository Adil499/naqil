const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const PORT = Number(process.env.PORT) || 3000;
const APP_URL = `http://localhost:${PORT}`;
const HEALTH_URL = `http://127.0.0.1:${PORT}/health`;
const PROJECT_DIR = __dirname;

function checkServerAlive() {
  return new Promise((resolve) => {
    const req = http.get(HEALTH_URL, { timeout: 1000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findAppBrowser() {
  const localAppData = process.env.LOCALAPPDATA || '';
  const programFiles = process.env.PROGRAMFILES || 'C:\\Program Files';
  const programFilesX86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';

  const candidates = [
    path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    path.join(programFiles, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
  ];

  for (const exe of candidates) {
    if (exe && fs.existsSync(exe)) return exe;
  }
  return null;
}

async function main() {
  let alive = await checkServerAlive();
  if (!alive) {
    const serverProc = spawn(process.execPath, [path.join(PROJECT_DIR, 'server.js')], {
      cwd: PROJECT_DIR,
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    });
    serverProc.unref();

    for (let i = 0; i < 30; i++) {
      await sleep(200);
      alive = await checkServerAlive();
      if (alive) break;
    }
  }

  const browserExe = findAppBrowser();
  if (browserExe) {
    const win = spawn(
      browserExe,
      [`--app=${APP_URL}`, '--window-size=1180,760'],
      {
        detached: true,
        windowsHide: false,
        stdio: 'ignore',
      }
    );
    win.unref();
  } else {
    const fallback = spawn('cmd', ['/c', 'start', '', APP_URL], {
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    });
    fallback.unref();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
