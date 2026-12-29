const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
function androidVersionName() {
  const text = fs.readFileSync(path.join(root, 'android', 'version.properties'), 'utf8');
  const match = /^\s*versionName=(.+?)\s*$/m.exec(text);
  if (!match) throw new Error('android/version.properties 缺少 versionName。');
  return match[1];
}
function run(command, args, env, cwd = root) {
  const result = spawnSync(command, args, { cwd, env, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Build command failed (${result.status}): ${command}`);
}
try {
  const env = { ...process.env, CAP_TELEMETRY_DISABLED: '1' };
  run(process.execPath, [path.join(__dirname, 'build-mobile.cjs')], env);
  run(process.execPath, [path.join(root, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor'), 'sync', 'android'], env);
  if (process.argv.includes('--sync-only')) process.exit(0);
  const tools = path.join(root, '.android-tools');
  // Robolectric and some Gradle workers write into user.home/tmp. The user's
  // profile may be read-only in sandboxed sessions, so keep both tools-local.
  const toolsHome = env.CALENDER_ANDROID_TOOLS_HOME || path.join(tools, 'home');
  const toolsTemp = env.CALENDER_ANDROID_TOOLS_TEMP || path.join(tools, 'tmp');
  fs.mkdirSync(toolsHome, { recursive: true });
  fs.mkdirSync(toolsTemp, { recursive: true });
  const javaPath = value => value.replaceAll('\\', '/');
  env.JAVA_TOOL_OPTIONS = [env.JAVA_TOOL_OPTIONS, `-Duser.home=${javaPath(toolsHome)}`, `-Djava.io.tmpdir=${javaPath(toolsTemp)}`]
    .filter(Boolean).join(' ');
  env.TEMP = toolsTemp;
  env.TMP = toolsTemp;
  env.TMPDIR = toolsTemp;
  const javaDirectory = path.join(tools, 'java');
  const localJava = fs.existsSync(javaDirectory) ? fs.readdirSync(javaDirectory).map(name => path.join(javaDirectory, name)).find(directory => fs.existsSync(path.join(directory, 'bin', 'java.exe'))) : undefined;
  env.JAVA_HOME = localJava || env.JAVA_HOME;
  env.ANDROID_HOME = env.ANDROID_HOME || env.ANDROID_SDK_ROOT || (fs.existsSync(path.join(tools, 'sdk')) ? path.join(tools, 'sdk') : path.join(env.LOCALAPPDATA || '', 'Android', 'Sdk'));
  if (!env.JAVA_HOME || !fs.existsSync(env.ANDROID_HOME)) throw new Error('请安装 JDK 21 和 Android SDK，并设置 JAVA_HOME、ANDROID_HOME；详见 mobile/README.md。');
  env.ANDROID_SDK_ROOT = env.ANDROID_HOME;
  env.ANDROID_USER_HOME ||= path.join(tools, 'android-user');
  env.GRADLE_USER_HOME ||= path.join(tools, 'gradle');
  const wrapper = path.join(root, 'android', process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
  env.CALENDER_GRADLE_WRAPPER = wrapper;
  const sdkPath = env.ANDROID_HOME.replaceAll('\\', '/').replaceAll(':', '\\:')
    .replace(/[^\x20-\x7e]/g, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
  fs.writeFileSync(path.join(root, 'android', 'local.properties'), `sdk.dir=${sdkPath}\n`);
  const tasks = process.argv.includes('--check') ? [':app:testDebugUnitTest', ':app:lintDebug', ':app:assembleDebug'] : [':app:assembleDebug'];
  const flags = ['--no-daemon', '--console=plain', ...(process.argv.includes('--offline') ? ['--offline'] : [])];
  if (process.platform === 'win32') run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `& $env:CALENDER_GRADLE_WRAPPER ${[...tasks, ...flags].join(' ')}`], env, path.join(root, 'android'));
  else run(wrapper, [...tasks, ...flags], env, path.join(root, 'android'));
  const output = path.join(root, 'release', 'android', `Calender-${androidVersionName()}-debug.apk`);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.copyFileSync(path.join(root, 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk'), output);
  console.log(`Android APK: ${output}`);
} catch (error) { console.error(error.message); process.exitCode = 1; }
