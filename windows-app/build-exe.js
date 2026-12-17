const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const WIN_APP_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const CSC = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';

if (!fs.existsSync(CSC)) {
  throw new Error('C# compiler (csc.exe) not found in .NET Framework 4.x.');
}

function collectFiles(dir, baseRel = '', out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = baseRel ? `${baseRel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) collectFiles(full, rel, out);
    else out.push({ full, rel });
  }
  return out;
}

function main() {
  const workDir = path.join(os.tmpdir(), 'naqil-win-exe-build');
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });

  const stageResDir = path.join(workDir, 'res');
  fs.mkdirSync(stageResDir, { recursive: true });

  // Copy C# sources & icon to clean ASCII workDir
  const programCs = path.join(workDir, 'Program.cs');
  const qrCs = path.join(workDir, 'QrEncoder.cs');
  const iconIco = path.join(workDir, 'naqil.ico');
  fs.copyFileSync(path.join(WIN_APP_DIR, 'Program.cs'), programCs);
  fs.copyFileSync(path.join(WIN_APP_DIR, 'QrEncoder.cs'), qrCs);
  fs.copyFileSync(path.join(PUBLIC_DIR, 'icons', 'localdrop.ico'), iconIco);

  const rspLines = [
    '/nologo',
    '/target:winexe',
    '/optimize+',
    '/utf8output',
    '/platform:anycpu',
    `/win32icon:"${iconIco}"`,
    '/r:System.dll',
    '/r:System.Core.dll',
    '/r:System.Drawing.dll',
    '/r:System.Windows.Forms.dll',
    '/r:System.Web.Extensions.dll',
    `/out:"${path.join(workDir, 'Naqil.exe')}"`,
  ];

  // Embed every file in public/ as "www/<relative-path>"
  const webFiles = collectFiles(PUBLIC_DIR);
  for (const f of webFiles) {
    const safeName = 'www__' + f.rel.replace(/[\/\\]/g, '__');
    const staged = path.join(stageResDir, safeName);
    fs.copyFileSync(f.full, staged);
    rspLines.push(`/resource:"${staged}",www/${f.rel}`);
  }

  // Embed Naqil.apk so the standalone Windows .exe can serve the APK over Wi-Fi too!
  const apkSrc = path.join(DIST_DIR, 'Naqil.apk');
  if (fs.existsSync(apkSrc)) {
    const stagedApk = path.join(stageResDir, 'Naqil.apk');
    fs.copyFileSync(apkSrc, stagedApk);
    rspLines.push(`/resource:"${stagedApk}",dist/Naqil.apk`);
  }

  rspLines.push(`"${programCs}"`);
  rspLines.push(`"${qrCs}"`);

  const rspPath = path.join(workDir, 'build.rsp');
  fs.writeFileSync(rspPath, rspLines.join('\r\n'), 'utf8');

  console.log(`Compiling Naqil.exe with ${webFiles.length} embedded web assets + Naqil.apk...`);
  execFileSync(CSC, [`@${rspPath}`], { stdio: 'inherit' });

  fs.mkdirSync(DIST_DIR, { recursive: true });
  const finalExe = path.join(DIST_DIR, 'Naqil.exe');
  fs.copyFileSync(path.join(workDir, 'Naqil.exe'), finalExe);

  const sizeKb = Math.round(fs.statSync(finalExe).size / 1024);
  console.log(`\nSUCCESS! Built standalone Windows app: ${finalExe} (${sizeKb} KB)`);
}

main();
