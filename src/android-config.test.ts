import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, test } from 'vitest'

const root = resolve(__dirname, '..')
const androidDir = join(root, 'src-tauri/gen/android')
const manifestPath = join(androidDir, 'app/src/main/AndroidManifest.xml')
const gradlePath = join(androidDir, 'app/build.gradle.kts')
const scriptPath = join(root, 'scripts/build-apk.sh')

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

function readManifest(): Document {
  const xml = readFileSync(manifestPath, 'utf8')
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  expect(doc.getElementsByTagName('parsererror')).toHaveLength(0)
  return doc
}

/**
 * Copia lo script in una cartella temporanea che ricalca il progetto, con finti
 * `npm`, `npx`, `cargo` e `gradlew` in testa al PATH: se lo script prova a
 * compilare, i finti lo annotano in `compile.log`.
 */
function sandbox(withKeystore: boolean): { dir: string; marker: string; env: NodeJS.ProcessEnv } {
  expect(existsSync(scriptPath), 'scripts/build-apk.sh deve esistere').toBe(true)
  const dir = mkdtempSync(join(tmpdir(), 'build-apk-'))
  tempDirs.push(dir)
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  mkdirSync(join(dir, 'src-tauri/gen/android/app'), { recursive: true })
  copyFileSync(scriptPath, join(dir, 'scripts/build-apk.sh'))
  copyFileSync(join(root, 'package.json'), join(dir, 'package.json'))
  copyFileSync(join(root, 'src-tauri/tauri.conf.json'), join(dir, 'src-tauri/tauri.conf.json'))

  const marker = join(dir, 'compile.log')
  const bin = join(dir, 'fake-bin')
  mkdirSync(bin)
  for (const tool of ['npm', 'npx', 'cargo', 'gradle', 'gradlew', 'tauri']) {
    const fake = join(bin, tool)
    writeFileSync(fake, `#!/bin/sh\necho "${tool} $*" >> "${marker}"\nexit 0\n`)
    chmodSync(fake, 0o755)
  }
  const fakeGradlew = join(dir, 'src-tauri/gen/android/gradlew')
  writeFileSync(fakeGradlew, `#!/bin/sh\necho "gradlew $*" >> "${marker}"\nexit 0\n`)
  chmodSync(fakeGradlew, 0o755)

  if (withKeystore) {
    const props = 'storeFile=/tmp/inesistente.jks\nstorePassword=x\nkeyAlias=x\nkeyPassword=x\npassword=x\n'
    for (const where of ['keystore.properties', 'src-tauri/keystore.properties', 'src-tauri/gen/android/keystore.properties']) {
      writeFileSync(join(dir, where), props)
    }
  }

  const env = { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` }
  return { dir, marker, env }
}

function runScript(dir: string, env: NodeJS.ProcessEnv, args: string[]) {
  const result = spawnSync('bash', [join(dir, 'scripts/build-apk.sh'), ...args], {
    cwd: dir,
    env,
    encoding: 'utf8',
    timeout: 20_000,
  })
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` }
}

test('android: manifest', () => {
  const doc = readManifest()
  const application = doc.getElementsByTagName('application')[0]
  expect(application, 'il manifest deve avere <application>').toBeDefined()
  expect(application.getAttribute('android:allowBackup')).toBe('false')

  const activity = Array.from(doc.getElementsByTagName('activity')).find(
    (a) => a.getAttribute('android:name') === '.MainActivity',
  )
  expect(activity, 'il manifest deve dichiarare .MainActivity').toBeDefined()
  expect(['portrait', 'sensorPortrait', 'userPortrait']).toContain(activity?.getAttribute('android:screenOrientation'))
})

test('android: la firma non è facoltativa', () => {
  const { dir, marker, env } = sandbox(false)
  const { status, output } = runScript(dir, env, [])
  expect(status).not.toBe(0)
  expect(output).toContain('keystore.properties')
  expect(existsSync(marker), 'lo script non deve compilare senza keystore.properties').toBe(false)
})

test('android: build solo arm64', () => {
  const { dir, marker, env } = sandbox(true)
  const { status, output } = runScript(dir, env, ['--dry-run'])
  expect(status).toBe(0)
  expect(existsSync(marker), 'con --dry-run lo script non deve compilare').toBe(false)
  expect(output).toMatch(/tauri android build/)
  expect(output).toMatch(/(--target|-t)[ =]aarch64\b/)
  expect(output).not.toMatch(/--debug/)
  expect(output).not.toMatch(/armv7|i686|x86_64|armeabi|\bx86\b/)
})

test('android: versione di destinazione', () => {
  const gradle = readFileSync(gradlePath, 'utf8')
  expect(gradle).toMatch(/^\s*targetSdk\s*=\s*36\s*$/m)
  expect(gradle.match(/targetSdk\s*=/g)).toHaveLength(1)
})

test('android: permessi minimi', () => {
  const doc = readManifest()
  const permissions = Array.from(doc.getElementsByTagName('uses-permission')).map((p) =>
    p.getAttribute('android:name'),
  )
  expect(permissions).toEqual(['android.permission.INTERNET'])
})
