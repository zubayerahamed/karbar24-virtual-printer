/**
 * Runs Gradle in android/ (`npm run android:apk`, `npm run android:release`) on Windows, macOS or Linux.
 * If JAVA_HOME is not set, uses the Java that ships with Android Studio.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const android = join(dirname(fileURLToPath(import.meta.url)), '..', 'android');
const env = { ...process.env };
if (!env.JAVA_HOME) {
  const studioJava = [
    'C:/Program Files/Android/Android Studio/jbr',
    '/Applications/Android Studio.app/Contents/jbr/Contents/Home',
    '/opt/android-studio/jbr',
  ].find((path) => existsSync(path));
  if (studioJava) env.JAVA_HOME = studioJava;
}
if (!env.ANDROID_HOME && !env.ANDROID_SDK_ROOT && !existsSync(join(android, 'local.properties'))) {
  const sdk = [
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Android', 'Sdk'),
    env.HOME && join(env.HOME, 'Library', 'Android', 'sdk'),
    env.HOME && join(env.HOME, 'Android', 'Sdk'),
  ].find((path) => path && existsSync(path));
  if (sdk) env.ANDROID_HOME = sdk;
}
// Full path: Windows may be set not to run programs from the current folder.
const gradlew = join(android, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
const result = spawnSync(process.platform === 'win32' ? `"${gradlew}"` : gradlew, process.argv.slice(2), {
  cwd: android,
  env,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
if (result.status === 0) {
  console.log('\nBuilt files are in android/app/build/outputs/ (apk/ and bundle/).');
}
process.exit(result.status ?? 1);
