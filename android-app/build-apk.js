const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const ANDROID_APP_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

function findAndroidSdk() {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk'),
    path.join(os.homedir(), 'Android', 'Sdk'),
  ].filter(Boolean);

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'platforms')) && fs.existsSync(path.join(dir, 'build-tools'))) {
      return dir;
    }
  }
  throw new Error('Android SDK not found. Set ANDROID_HOME or install Android SDK.');
}

function pickLatestSubdir(parentDir) {
  const dirs = fs
    .readdirSync(parentDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (dirs.length === 0) throw new Error(`No entries in ${parentDir}`);
  return path.join(parentDir, dirs[dirs.length - 1]);
}

function findJdkBin() {
  const candidates = [
    process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin') : '',
    'C:\\Program Files\\Microsoft\\jdk-17.0.19.10-hotspot\\bin',
    'C:\\Program Files\\Microsoft\\jdk-21.0.11.10-hotspot\\bin',
  ].filter(Boolean);

  for (const bin of candidates) {
    if (fs.existsSync(path.join(bin, 'javac.exe')) && fs.existsSync(path.join(bin, 'keytool.exe'))) {
      return bin;
    }
  }
  return '';
}

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

function collectFiles(dir, ext, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, ext, out);
    else if (entry.name.endsWith(ext)) out.push(full);
  }
  return out;
}

function run(exe, args, opts = {}) {
  const isBat = exe.toLowerCase().endsWith('.bat') || exe.toLowerCase().endsWith('.cmd');
  if (isBat) {
    return execFileSync('cmd.exe', ['/c', exe, ...args], { stdio: 'inherit', ...opts });
  }
  return execFileSync(exe, args, { stdio: 'inherit', ...opts });
}

function main() {
  const sdk = findAndroidSdk();
  const buildTools = pickLatestSubdir(path.join(sdk, 'build-tools'));
  const platformDir = pickLatestSubdir(path.join(sdk, 'platforms'));
  const androidJar = path.join(platformDir, 'android.jar');

  const jdkBin = findJdkBin();
  const javac = jdkBin ? path.join(jdkBin, 'javac.exe') : 'javac';
  const jarExe = jdkBin ? path.join(jdkBin, 'jar.exe') : 'jar';
  const keytool = jdkBin ? path.join(jdkBin, 'keytool.exe') : 'keytool';

  const aapt2 = path.join(buildTools, 'aapt2.exe');
  const d8 = path.join(buildTools, 'd8.bat');
  const zipalign = path.join(buildTools, 'zipalign.exe');
  const apksigner = path.join(buildTools, 'apksigner.bat');

  console.log('Using Android SDK :', sdk);
  console.log('Using Build-Tools :', buildTools);
  console.log('Using Platform    :', platformDir);

  // Use clean ASCII temp workdir so Windows .bat & aapt2 never choke on Unicode project paths
  const workDir = path.join(os.tmpdir(), 'localdrop-apk-build');
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });

  const stageRes = path.join(workDir, 'res');
  const stageAssets = path.join(workDir, 'assets');
  const stageSrc = path.join(workDir, 'src');
  const stageManifest = path.join(workDir, 'AndroidManifest.xml');
  const genDir = path.join(workDir, 'gen');
  const classesDir = path.join(workDir, 'classes');
  const dexDir = path.join(workDir, 'dex');

  fs.mkdirSync(genDir, { recursive: true });
  fs.mkdirSync(classesDir, { recursive: true });
  fs.mkdirSync(dexDir, { recursive: true });

  // Copy Android sources, resources, and web public/ bundle
  copyDirRecursive(path.join(ANDROID_APP_DIR, 'res'), stageRes);
  copyDirRecursive(path.join(ANDROID_APP_DIR, 'src'), stageSrc);
  fs.copyFileSync(path.join(ANDROID_APP_DIR, 'AndroidManifest.xml'), stageManifest);

  // Sync latest web UI into assets/www
  copyDirRecursive(PUBLIC_DIR, path.join(stageAssets, 'www'));

  // Place crisp launcher icons
  const iconSrc = path.join(PUBLIC_DIR, 'icons', 'icon-192.png');
  const mipmapDir = path.join(stageRes, 'mipmap-xxxhdpi');
  fs.mkdirSync(mipmapDir, { recursive: true });
  fs.copyFileSync(iconSrc, path.join(mipmapDir, 'ic_launcher.png'));

  // 1. Compile Android resources
  const resZip = path.join(workDir, 'res.zip');
  run(aapt2, ['compile', '--dir', stageRes, '-o', resZip]);

  // 2. Link APK skeleton + generate R.java (NOTE: pack assets via jar so ZIP paths use strict POSIX forward slashes '/')
  const unsignedApk = path.join(workDir, 'unsigned.apk');
  run(aapt2, [
    'link',
    '-I', androidJar,
    '--manifest', stageManifest,
    '--java', genDir,
    '-o', unsignedApk,
    resZip,
  ]);

  // 3. Compile Java sources
  const javaFiles = [...collectFiles(stageSrc, '.java'), ...collectFiles(genDir, '.java')];
  run(javac, [
    '--release', '11',
    '-encoding', 'UTF-8',
    '-classpath', androidJar,
    '-d', classesDir,
    ...javaFiles,
  ]);

  // 4. Convert bytecode to classes.dex
  const classFiles = collectFiles(classesDir, '.class');
  run(d8, [
    '--min-api', '24',
    '--lib', androidJar,
    '--output', dexDir,
    ...classFiles,
  ]);

  // 5. Pack classes.dex and assets/ into APK with strict POSIX forward slashes
  run(jarExe, ['uf', unsignedApk, '-C', dexDir, 'classes.dex']);
  run(jarExe, ['uf', unsignedApk, '-C', workDir, 'assets']);

  // Guard: verify no Windows backslashes leaked into ZIP entry paths
  const zipListing = execFileSync(jarExe, ['tf', unsignedApk], { encoding: 'utf8' });
  if (zipListing.includes('\\')) {
    throw new Error('APK contains backslash ZIP paths:\n' + zipListing);
  }
  if (!zipListing.includes('assets/www/index.html')) {
    throw new Error('APK missing assets/www/index.html:\n' + zipListing);
  }

  // 6. Align APK
  const alignedApk = path.join(workDir, 'aligned.apk');
  run(zipalign, ['-f', '-p', '4', unsignedApk, alignedApk]);

  // 7. Create once or reuse persistent signing keystore so future APK updates install cleanly without conflicts
  const keystorePath = path.join(ANDROID_APP_DIR, 'naqil-release.keystore');
  if (!fs.existsSync(keystorePath)) {
    const tempKeystore = path.join(workDir, 'naqil-release.keystore');
    run(keytool, [
      '-genkeypair',
      '-v',
      '-keystore', tempKeystore,
      '-alias', 'localdrop',
      '-keyalg', 'RSA',
      '-keysize', '2048',
      '-validity', '10000',
      '-storepass', 'localdrop123',
      '-keypass', 'localdrop123',
      '-dname', 'CN=Naqil, OU=Mobile, O=Naqil, L=Local, ST=Local, C=US',
    ]);
    fs.copyFileSync(tempKeystore, keystorePath);
  }

  // Copy persistent keystore to ASCII workDir so Windows apksigner.bat handles Unicode repo paths cleanly
  const workKeystore = path.join(workDir, 'naqil-release.keystore');
  fs.copyFileSync(keystorePath, workKeystore);

  // 8. Sign APK (v1 + v2 + v3 for full compatibility across Android 7-16)
  const signedApk = path.join(workDir, 'Naqil.apk');
  run(apksigner, [
    'sign',
    '--ks', workKeystore,
    '--ks-key-alias', 'localdrop',
    '--ks-pass', 'pass:localdrop123',
    '--key-pass', 'pass:localdrop123',
    '--v1-signing-enabled', 'true',
    '--v2-signing-enabled', 'true',
    '--v3-signing-enabled', 'true',
    '--out', signedApk,
    alignedApk,
  ]);

  // 9. Verify APK signature
  run(apksigner, ['verify', '--verbose', signedApk]);

  // 10. Copy final APK to dist/Naqil.apk
  fs.mkdirSync(DIST_DIR, { recursive: true });
  const finalApk = path.join(DIST_DIR, 'Naqil.apk');
  fs.copyFileSync(signedApk, finalApk);

  const sizeKb = Math.round(fs.statSync(finalApk).size / 1024);
  console.log(`\nSUCCESS! Built and verified: ${finalApk} (${sizeKb} KB)`);
}

main();
