import { expect, test, type CDPSession, type Page } from '@playwright/test'

// The isolated page `/?pagina=foglio&caso=<name>` has an `Apri` button and a `Sotto: <n>` button at the top,
// the text `Chiusure: <n>` (calls to onClose), and a sheet titled `Prova` with a `Tocchi: <n>` button.
// y is how far the sheet is below its open position: 0 open, its height when closed.

type Frame = {
  y: number | null
  top: number | null
  height: number
  opacity: number | null
  hitBelow: boolean
  velo: boolean
  reopened: boolean
}

type Recorder = {
  frames: Frame[]
  stopFrames: boolean
  lastMove: number
}

async function goToCase(page: Page, name: string) {
  await page.goto(`/?pagina=foglio&caso=${name}`)
  await expect(page.getByRole('button', { name: 'Apri' })).toBeVisible()
  // Time of the last pointer move, to release from a still finger.
  await page.evaluate(() => {
    const w = window as unknown as Recorder
    w.lastMove = performance.now()
    window.addEventListener('pointermove', () => (w.lastMove = performance.now()), true)
  })
}

/** Sheet offset from the open position, and backdrop opacity, as now on screen. */
async function sheetState(page: Page) {
  return page.evaluate(() => {
    const sheet = document.querySelector('.foglio')
    const veil = document.querySelector('.velo-fondo')
    if (!sheet) return null
    const r = sheet.getBoundingClientRect()
    return {
      y: r.bottom - window.innerHeight,
      height: r.height,
      opacity: veil ? Number(getComputedStyle(veil).opacity) : null,
    }
  })
}

async function waitOpen(page: Page) {
  await expect(page.getByRole('dialog', { name: 'Prova' })).toBeVisible()
  await page.waitForFunction(() => {
    const sheet = document.querySelector('.foglio')
    const veil = document.querySelector('.velo-fondo')
    if (!sheet || !veil) return false
    const r = sheet.getBoundingClientRect()
    return Math.abs(r.bottom - window.innerHeight) < 0.5 && Number(getComputedStyle(veil).opacity) > 0.99
  })
}

async function waitGone(page: Page) {
  await expect(page.locator('.velo')).toHaveCount(0)
}

async function open(page: Page) {
  await page.getByRole('button', { name: 'Apri' }).click()
  await waitOpen(page)
}

/** Starts collecting one frame per requestAnimationFrame. With `reopen`, presses `Apri` once when the
 * sheet is between those fractions of its travel; with `press`, clicks that button right after starting. */
async function startFrames(page: Page, options: { reopen?: [number, number]; press?: string } = {}) {
  await page.evaluate(({ reopen, press }) => {
    const w = window as unknown as Recorder
    w.frames = []
    w.stopFrames = false
    let reopened = false
    const button = (text: string) =>
      Array.from(document.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === text || b.getAttribute('aria-label') === text,
      )
    const below = () => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.startsWith('Sotto:'))
    const tick = () => {
      if (w.stopFrames) return
      const sheet = document.querySelector('.foglio')
      const veil = document.querySelector('.velo-fondo')
      const frame: Frame = {
        y: null,
        top: null,
        height: 0,
        opacity: veil ? Number(getComputedStyle(veil).opacity) : null,
        hitBelow: false,
        velo: document.querySelector('.velo') !== null,
        reopened: false,
      }
      if (sheet) {
        const r = sheet.getBoundingClientRect()
        frame.y = r.bottom - window.innerHeight
        frame.top = r.top
        frame.height = r.height
      }
      const target = below()
      if (target) {
        const r = target.getBoundingClientRect()
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        frame.hitBelow = hit !== null && target.contains(hit)
      }
      if (reopen && !reopened && frame.y !== null && frame.height > 0) {
        const travel = frame.y / frame.height
        if (travel >= reopen[0] && travel <= reopen[1]) {
          reopened = true
          frame.reopened = true
          button('Apri')?.click()
        }
      }
      w.frames.push(frame)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
    if (press) button(press)?.click()
  }, options)
}

async function stopFrames(page: Page): Promise<Frame[]> {
  return page.evaluate(() => {
    const w = window as unknown as Recorder
    w.stopFrames = true
    return w.frames
  })
}

/** Waits until the pointer has been still for more than 50 ms, with the finger still down. */
async function waitStill(page: Page) {
  await page.waitForFunction(() => performance.now() - (window as unknown as Recorder).lastMove > 100)
}

function withSheet(frames: Frame[]) {
  return frames.filter((f): f is Frame & { y: number; top: number } => f.y !== null && f.height > 0)
}

/** In every frame the backdrop opacity is 1 - y / height. */
function expectOpacityFollows(frames: Frame[], label: string) {
  for (const f of withSheet(frames)) {
    expect(f.opacity, `${label}: backdrop present`).not.toBeNull()
    expect(Math.abs((f.opacity as number) - (1 - f.y / f.height)), `${label}: opacity at y=${f.y}`).toBeLessThan(0.03)
  }
}

function intermediate(frames: Frame[]) {
  return withSheet(frames).filter((f) => f.y > f.height * 0.05 && f.y < f.height * 0.95)
}

async function headerPoint(page: Page) {
  const box = await page.getByRole('heading', { name: 'Prova' }).boundingBox()
  expect(box).not.toBeNull()
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
}

test('foglio: trascinamento', async ({ page }) => {
  await goToCase(page, 'corto')
  await open(page)
  const start = (await sheetState(page))!
  expect(start.y).toBeCloseTo(0, 0)
  expect(start.opacity).toBeCloseTo(1, 2)
  const h = start.height
  expect(h).toBeGreaterThan(360)

  // Finger down on the header, 60 px down: the sheet moves 60 px, the backdrop fades with it.
  const grab = await headerPoint(page)
  await page.mouse.move(grab.x, grab.y)
  await page.mouse.down()
  await page.mouse.move(grab.x, grab.y + 30, { steps: 3 })
  await page.mouse.move(grab.x, grab.y + 60, { steps: 3 })
  let now = (await sheetState(page))!
  expect(Math.abs(now.y - 60), `y while dragging: ${now.y}`).toBeLessThanOrEqual(2)
  expect(Math.abs((now.opacity ?? 0) - (1 - now.y / h))).toBeLessThan(0.03)

  // Above the starting point it never goes past the open position.
  await page.mouse.move(grab.x, grab.y - 80, { steps: 6 })
  now = (await sheetState(page))!
  expect(now.y, 'never above the open position').toBeGreaterThanOrEqual(-0.5)
  expect(now.y).toBeLessThanOrEqual(0.5)
  expect(now.opacity).toBeCloseTo(1, 2)

  // Released short of the threshold (120 px) from still: back to the open position.
  await page.mouse.move(grab.x, grab.y + 50, { steps: 6 })
  now = (await sheetState(page))!
  expect(Math.abs(now.y - 50)).toBeLessThanOrEqual(2)
  await waitStill(page)
  await page.mouse.up()
  await waitOpen(page)
  await expect(page.getByText('Chiusure: 0')).toBeVisible()

  // Released past the threshold from still: closes once, going down from the finger.
  await page.mouse.move(grab.x, grab.y)
  await page.mouse.down()
  await page.mouse.move(grab.x, grab.y + 200, { steps: 10 })
  await waitStill(page)
  const held = (await sheetState(page))!
  expect(Math.abs(held.y - 200)).toBeLessThanOrEqual(2)
  await startFrames(page)
  await page.mouse.up()
  await waitGone(page)
  let frames = await stopFrames(page)
  await expect(page.getByText('Chiusure: 1')).toBeVisible()
  let seen = withSheet(frames)
  expect(seen.length).toBeGreaterThan(0)
  for (let i = 0; i < seen.length; i++) {
    expect(seen[i].y, 'never higher than the release point').toBeGreaterThanOrEqual(held.y - 1)
    if (i > 0) expect(seen[i].y, 'only downwards').toBeGreaterThanOrEqual(seen[i - 1].y - 0.5)
  }
  expect(intermediate(frames).length, 'animated exit, not a jump').toBeGreaterThanOrEqual(2)
  expectOpacityFollows(frames, 'exit after release')

  // A quick flick down shorter than the threshold also closes it, once.
  // Recorded from before the press: anything between the last move and the release would leave the finger still.
  await open(page)
  await page.mouse.move(grab.x, grab.y)
  await startFrames(page)
  await page.mouse.down()
  await page.mouse.move(grab.x, grab.y + 40)
  await page.mouse.move(grab.x, grab.y + 80)
  await page.mouse.up()
  await waitGone(page)
  frames = await stopFrames(page)
  await expect(page.getByText('Chiusure: 2')).toBeVisible()
  seen = withSheet(frames)
  expect(seen.length).toBeGreaterThan(0)
  for (let i = 1; i < seen.length; i++) {
    expect(seen[i].y, 'flick: only downwards').toBeGreaterThanOrEqual(seen[i - 1].y - 0.5)
  }
  expect(intermediate(frames).some((f) => f.y >= 70), 'flick: goes on from the finger, no jump').toBe(true)

  // The parent refuses the close: the sheet goes back to the open position.
  await goToCase(page, 'rifiuta')
  await open(page)
  const grab2 = await headerPoint(page)
  await page.mouse.move(grab2.x, grab2.y)
  await page.mouse.down()
  await page.mouse.move(grab2.x, grab2.y + 200, { steps: 10 })
  await waitStill(page)
  await page.mouse.up()
  await expect(page.getByText('Chiusure: 1')).toBeVisible()
  await waitOpen(page)
  await expect(page.getByRole('dialog', { name: 'Prova' })).toBeVisible()

  // A notice inside a low sheet stays visible and moves with the sheet.
  await goToCase(page, 'avviso')
  await open(page)
  const notice = page.getByRole('alert')
  await expect(notice).toBeVisible()
  const noticeBefore = (await notice.boundingBox())!
  const grab3 = await headerPoint(page)
  await page.mouse.move(grab3.x, grab3.y)
  await page.mouse.down()
  await page.mouse.move(grab3.x, grab3.y + 40, { steps: 4 })
  const moved = (await sheetState(page))!
  expect(Math.abs(moved.y - 40)).toBeLessThanOrEqual(2)
  await expect(notice).toBeVisible()
  await expect(notice).toBeInViewport()
  const noticeAfter = (await notice.boundingBox())!
  expect(Math.abs(noticeAfter.y - noticeBefore.y - moved.y), 'notice moves with the sheet').toBeLessThanOrEqual(2)
  await waitStill(page)
  await page.mouse.up()
  await waitOpen(page)
  await expect(notice).toBeVisible()
})

test('foglio: entrata e uscita', async ({ page }) => {
  await goToCase(page, 'corto')

  // Entry: from the bottom edge up to the open position, no bounce, backdrop tied to the position.
  await startFrames(page, { press: 'Apri' })
  await waitOpen(page)
  let frames = await stopFrames(page)
  let seen = withSheet(frames)
  expect(seen.length).toBeGreaterThan(0)
  expect(seen[0].y, 'entry starts at the bottom edge').toBeGreaterThanOrEqual(seen[0].height * 0.9)
  for (let i = 0; i < seen.length; i++) {
    expect(seen[i].y, 'entry: no bounce past the open position').toBeGreaterThanOrEqual(-0.5)
    if (i > 0) expect(seen[i].y, 'entry: only upwards').toBeLessThanOrEqual(seen[i - 1].y + 0.5)
  }
  expect(intermediate(frames).length, 'animated entry').toBeGreaterThanOrEqual(3)
  expectOpacityFollows(frames, 'entry')

  // Exit with X: down to the bottom edge, the screen below takes the touches, then `.velo` goes away.
  await startFrames(page, { press: 'Chiudi' })
  await waitGone(page)
  frames = await stopFrames(page)
  seen = withSheet(frames)
  expect(seen.length).toBeGreaterThan(0)
  for (let i = 0; i < seen.length; i++) {
    expect(seen[i].y, 'exit: never above the open position').toBeGreaterThanOrEqual(-0.5)
    expect(seen[i].y, 'exit: never past the bottom edge').toBeLessThanOrEqual(seen[i].height + 0.5)
    if (i > 0) expect(seen[i].y, 'exit: only downwards').toBeGreaterThanOrEqual(seen[i - 1].y - 0.5)
    expect(seen[i].hitBelow, `exit: the screen below takes the touch at y=${seen[i].y}`).toBe(true)
  }
  expect(intermediate(frames).length, 'animated exit').toBeGreaterThanOrEqual(3)
  expectOpacityFollows(frames, 'exit')
  expect(frames.at(-1)?.velo).toBe(false)
  await expect(page.getByText('Chiusure: 1')).toBeVisible()

  // Opening again during the exit: the sheet rises from where it had got to.
  await open(page)
  await startFrames(page, { press: 'Chiudi', reopen: [0.2, 0.8] })
  await page.waitForFunction(() => (window as unknown as Recorder).frames.some((f) => f.reopened))
  await waitOpen(page)
  frames = await stopFrames(page)
  const at = frames.findIndex((f) => f.reopened)
  expect(at).toBeGreaterThanOrEqual(0)
  const from = frames[at]
  const after = frames.slice(at + 1)
  expect(after.length).toBeGreaterThan(0)
  for (const f of after) {
    expect(f.y, 'the sheet stays on screen while it comes back').not.toBeNull()
    expect(f.y as number, 'it never goes lower than where it was').toBeLessThanOrEqual((from.y as number) + 2)
    expect(f.y as number).toBeGreaterThanOrEqual(-0.5)
  }
  expect(Math.abs((after[0].y as number) - (from.y as number)), 'no jump on reopening').toBeLessThan(from.height * 0.15)
  expectOpacityFollows(after, 'reopen')
  await expect(page.getByRole('dialog', { name: 'Prova' })).toBeVisible()

  // Reduced motion: open and close with no frame in between.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await goToCase(page, 'corto')
  await startFrames(page, { press: 'Apri' })
  await waitOpen(page)
  frames = await stopFrames(page)
  expect(withSheet(frames).length, 'reduced motion: the sheet was recorded').toBeGreaterThan(0)
  expect(withSheet(frames).filter((f) => f.y > 1 && f.y < f.height - 1), 'reduced motion: no frame in between on entry').toEqual([])
  await startFrames(page, { press: 'Chiudi' })
  await waitGone(page)
  frames = await stopFrames(page)
  expect(withSheet(frames).filter((f) => f.y > 1 && f.y < f.height - 1), 'reduced motion: no frame in between on exit').toEqual([])
})

/** Real touches through the Chrome input pipeline, so that `touch-action` and scrolling apply. */
class Finger {
  constructor(private cdp: CDPSession) {}
  async down(x: number, y: number) {
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  }
  async move(fromX: number, fromY: number, toX: number, toY: number, steps = 8) {
    for (let i = 1; i <= steps; i++) {
      const x = fromX + ((toX - fromX) * i) / steps
      const y = fromY + ((toY - fromY) * i) / steps
      await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] })
    }
  }
  async up() {
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
}

test('foglio: scorrimento e tocchi', async ({ page }) => {
  const cdp = await page.context().newCDPSession(page)
  const finger = new Finger(cdp)

  // Long content: the body scrolls and the sheet stays still.
  await goToCase(page, 'lungo')
  await open(page)
  const body = page.locator('.foglio-corpo')
  const bodyBox = (await body.boundingBox())!
  const bx = bodyBox.x + bodyBox.width / 2
  const by = bodyBox.y + bodyBox.height * 0.7
  await startFrames(page)
  await finger.down(bx, by)
  await finger.move(bx, by, bx, by - 250, 10)
  await finger.up()
  await page.waitForFunction(() => (document.querySelector('.foglio-corpo')?.scrollTop ?? 0) > 50)
  const frames = await stopFrames(page)
  for (const f of withSheet(frames)) expect(Math.abs(f.y), 'the sheet stays still while the body scrolls').toBeLessThanOrEqual(1)
  await expect(page.getByText('Chiusure: 0')).toBeVisible()

  // ... and it is still dragged from the header.
  const grab = await headerPoint(page)
  await finger.down(grab.x, grab.y)
  await finger.move(grab.x, grab.y, grab.x, grab.y + 60)
  let now = (await sheetState(page))!
  expect(Math.abs(now.y - 60), `long: drag from the header, y=${now.y}`).toBeLessThanOrEqual(4)
  await waitStill(page)
  await finger.up()
  await waitOpen(page)

  // Content that fits: dragged from the body too.
  await goToCase(page, 'corto')
  await open(page)
  const fitBox = (await page.locator('.foglio-corpo').boundingBox())!
  const fx = fitBox.x + fitBox.width / 2
  const fy = fitBox.y + fitBox.height - 10
  await finger.down(fx, fy)
  await finger.move(fx, fy, fx, fy + 60)
  now = (await sheetState(page))!
  expect(Math.abs(now.y - 60), `short: drag from the body, y=${now.y}`).toBeLessThanOrEqual(4)
  await waitStill(page)
  await finger.up()
  await waitOpen(page)

  // ... and from a button, without pressing it.
  const taps = page.getByRole('button', { name: /^Tocchi: / })
  await expect(taps).toHaveText(/Tocchi: 0/)
  const tapBox = (await taps.boundingBox())!
  const tx = tapBox.x + tapBox.width / 2
  const ty = tapBox.y + tapBox.height / 2
  await finger.down(tx, ty)
  await finger.move(tx, ty, tx, ty + 60)
  now = (await sheetState(page))!
  expect(Math.abs(now.y - 60), `short: drag from a button, y=${now.y}`).toBeLessThanOrEqual(4)
  await waitStill(page)
  await finger.up()
  await waitOpen(page)
  await expect(taps).toHaveText(/Tocchi: 0/)

  // A tap on the button presses it once.
  await finger.down(tx, ty)
  await finger.up()
  await expect(taps).toHaveText(/Tocchi: 1/)
  await page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  )
  await expect(taps).toHaveText(/^Tocchi: 1$/)
  await expect(page.getByText('Chiusure: 0')).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Prova' })).toBeVisible()
})
