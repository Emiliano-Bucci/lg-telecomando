// @vitest-environment node
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'vite'
import { afterAll, beforeAll, expect, test } from 'vitest'

// The phone build (`vite build`, default mode), made once in a temporary folder.
let outDir = ''
let files: string[] = []
let output = ''

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const nested = await Promise.all(
    entries.map((entry) => (entry.isDirectory() ? listFiles(join(dir, entry.name)) : Promise.resolve([join(dir, entry.name)]))),
  )
  return nested.flat()
}

beforeAll(async () => {
  outDir = await mkdtemp(join(tmpdir(), 'lg-telecomando-build-'))
  await build({
    root: process.cwd(),
    mode: 'production',
    logLevel: 'silent',
    build: { outDir, emptyOutDir: true },
  })
  files = (await listFiles(outDir)).filter((file) => /\.(js|mjs|html|css)$/.test(file))
  output = (await Promise.all(files.map((file) => readFile(file, 'utf8')))).join('\n')
}, 180_000)

afterAll(async () => {
  if (outDir) await rm(outDir, { recursive: true, force: true })
})

test('build: adattatore tauri nella versione vera', () => {
  expect(files.some((file) => file.endsWith('.js'))).toBe(true)
  // Command names of `contract/commands.json`, only used by the Tauri adapter.
  // The event of the connection state too. Checked by name, so a failure does not print the whole bundle.
  const missing = ['pair_with', 'load_favorites', 'save_favorites', 'tv-state'].filter((name) => !output.includes(name))
  expect(missing).toEqual([])
})

test('build: niente tv finta', () => {
  expect(files.some((file) => file.endsWith('.js'))).toBe(true)
  // Name and model of the fake TV (src/tv/fake.ts).
  const found = ['TV salotto', 'OLED55C24LA'].filter((name) => output.includes(name))
  expect(found).toEqual([])
})
