import { expect, test, type Locator, type Page } from '@playwright/test'

// The exit of every sheet of the app, on the simulated TV. y is how far the sheet is below its open position:
// 0 open, its height when closed. Every sheet is closed in a different way.

type Frame = {
  y: number | null
  height: number
  opacity: number | null
  velo: boolean
  /** The heading of the Canali tab is on the page, outside the sheet. */
  channels: boolean
}

type Recorder = {
  frames: Frame[]
  stopFrames: boolean
}

const tab = (page: Page, name: 'Telecomando' | 'App' | 'Canali') =>
  page.getByRole('navigation', { name: 'Sezioni' }).getByRole('button', { name, exact: true })

/** Waits until the sheet is at its open position with the backdrop fully shown. */
async function waitOpen(page: Page, sheet: Locator) {
  await expect(sheet).toBeVisible()
  await page.waitForFunction(() => {
    const panel = document.querySelector('.foglio')
    const veil = document.querySelector('.velo-fondo')
    if (!panel || !veil) return false
    const r = panel.getBoundingClientRect()
    return Math.abs(r.bottom - window.innerHeight) < 0.5 && Number(getComputedStyle(veil).opacity) > 0.99
  })
}

/** Starts collecting one frame per requestAnimationFrame. */
async function startFrames(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as Recorder
    w.frames = []
    w.stopFrames = false
    const tick = () => {
      if (w.stopFrames) return
      const panel = document.querySelector('.foglio')
      const veil = document.querySelector('.velo-fondo')
      const frame: Frame = {
        y: null,
        height: 0,
        opacity: veil ? Number(getComputedStyle(veil).opacity) : null,
        velo: document.querySelector('.velo') !== null,
        channels: Array.from(document.querySelectorAll('h1')).some(
          (h) => h.textContent?.trim() === 'Canali' && !h.closest('.velo'),
        ),
      }
      if (panel) {
        const r = panel.getBoundingClientRect()
        frame.y = r.bottom - window.innerHeight
        frame.height = r.height
      }
      w.frames.push(frame)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}

async function stopFrames(page: Page): Promise<Frame[]> {
  return page.evaluate(() => {
    const w = window as unknown as Recorder
    w.stopFrames = true
    return w.frames
  })
}

function withSheet(frames: Frame[]) {
  return frames.filter((f): f is Frame & { y: number } => f.y !== null && f.height > 0)
}

function intermediate(frames: Frame[]) {
  return withSheet(frames).filter((f) => f.y > f.height * 0.05 && f.y < f.height * 0.95)
}

/** Records the exit started by `close`: down to the bottom edge, backdrop tied to the position, then `.velo` goes away. */
async function recordExit(page: Page, label: string, close: () => Promise<unknown>): Promise<Frame[]> {
  await startFrames(page)
  await close()
  await expect(page.locator('.velo'), `${label}: .velo removed at the end of the exit`).toHaveCount(0)
  const frames = await stopFrames(page)
  const seen = withSheet(frames)
  expect(seen.length, `${label}: the sheet is seen`).toBeGreaterThan(0)
  for (let i = 0; i < seen.length; i++) {
    expect(seen[i].y, `${label}: never above the open position`).toBeGreaterThanOrEqual(-0.5)
    expect(seen[i].y, `${label}: never past the bottom edge`).toBeLessThanOrEqual(seen[i].height + 0.5)
    if (i > 0) expect(seen[i].y, `${label}: only downwards`).toBeGreaterThanOrEqual(seen[i - 1].y - 0.5)
    expect(seen[i].opacity, `${label}: backdrop present`).not.toBeNull()
    expect(
      Math.abs((seen[i].opacity as number) - (1 - seen[i].y / seen[i].height)),
      `${label}: opacity at y=${seen[i].y}`,
    ).toBeLessThan(0.03)
  }
  expect(intermediate(frames).length, `${label}: animated exit, not a jump`).toBeGreaterThanOrEqual(3)
  expect(frames.at(-1)?.velo, `${label}: no .velo in the last frame`).toBe(false)
  return frames
}

/** Keeps the finger on `target` until its item sheet opens, then lifts it. */
async function holdUntilSheet(page: Page, target: Locator, sheetName: string): Promise<Locator> {
  await target.scrollIntoViewIfNeeded()
  const box = await target.boundingBox()
  expect(box).not.toBeNull()
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
  await page.mouse.down()
  const sheet = page.getByRole('dialog', { name: sheetName })
  await expect(sheet).toBeVisible({ timeout: 3000 })
  await page.mouse.up()
  return sheet
}

test("fogli dell'app: uscita", async ({ page }) => {
  // The simulated TV, paired.
  await page.goto('/')
  await page.getByRole('button', { name: /192\.168\.1\.42/ }).click()
  await expect(page.getByRole('button', { name: 'Spegni la TV' })).toBeEnabled()

  // Scrivi: the phone's back.
  await page.getByRole('button', { name: 'Scrivi', exact: true }).click()
  const keyboard = page.getByRole('dialog', { name: 'Scrivi sulla TV' })
  await waitOpen(page, keyboard)
  await recordExit(page, 'Scrivi, indietro', () => page.goBack())
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // Ingressi: Esc.
  await page.getByRole('button', { name: 'Ingressi', exact: true }).click()
  const inputs = page.getByRole('dialog', { name: 'Ingressi' })
  await waitOpen(page, inputs)
  await expect(inputs.getByRole('button', { name: /HDMI 2/ })).toBeVisible()
  await recordExit(page, 'Ingressi, Esc', () => page.keyboard.press('Escape'))

  // Numeri: Canali shows the Canali tab right away, with the sheet finishing its exit over it.
  await page.getByRole('button', { name: 'Numeri', exact: true }).click()
  const numbers = page.getByRole('dialog', { name: 'Numeri' })
  await waitOpen(page, numbers)
  const frames = await recordExit(page, 'Numeri, Canali', () =>
    numbers.getByRole('button', { name: 'Canali', exact: true }).click(),
  )
  const leaving = withSheet(frames).filter((f) => f.y > 1)
  expect(leaving.length, 'Numeri leaves on screen').toBeGreaterThanOrEqual(3)
  for (const f of leaving) expect(f.channels, `Canali under the sheet at y=${f.y}`).toBe(true)
  await expect(page.getByRole('heading', { name: 'Canali', exact: true })).toBeVisible()
  await expect(tab(page, 'Canali')).toHaveAttribute('aria-current', 'page')

  // The sheet of a channel: X.
  const channel = await holdUntilSheet(page, page.getByRole('button', { name: /Canale 5/ }), '5, Canale 5')
  await waitOpen(page, channel)
  await recordExit(page, 'canale, X', () => channel.getByRole('button', { name: 'Chiudi' }).click())
  await expect(page.getByRole('heading', { name: 'Canali', exact: true })).toBeVisible()

  // The sheet of an app: a touch on the backdrop, above the sheet.
  await tab(page, 'App').click()
  await expect(page.getByRole('heading', { name: 'App', exact: true })).toBeVisible()
  const app = await holdUntilSheet(page, page.getByRole('button', { name: /Spotify/ }), 'Spotify')
  await waitOpen(page, app)
  const viewport = page.viewportSize()!
  await recordExit(page, 'app, backdrop', () => page.mouse.click(viewport.width / 2, 40))
  await expect(page.getByRole('heading', { name: 'App', exact: true })).toBeVisible()

  // «Dimenticare la TV?»: Annulla, and the TV stays paired.
  await tab(page, 'Telecomando').click()
  await page.getByRole('button', { name: /TV salotto/ }).click()
  await expect(page.getByRole('heading', { name: 'La tua TV' })).toBeVisible()
  await page.getByRole('button', { name: 'Dimentica questa TV' }).click()
  const forget = page.getByRole('dialog', { name: /^Dimenticare .*\?$/ })
  await waitOpen(page, forget)
  await recordExit(page, 'Dimenticare, Annulla', () => forget.getByRole('button', { name: 'Annulla' }).click())
  await expect(page.getByRole('heading', { name: 'La tua TV' })).toBeVisible()
})
