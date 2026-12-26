import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import type { TvApi } from '../../tv/contract'
import { Icon } from '../../ui/icons'
import { Sheet } from '../../ui/layout/Sheet'
import './sheets.css'

type Props = {
  tv: Pick<TvApi, 'typeText' | 'deleteText' | 'submitText' | 'textFocus'>
  onClose: () => void
}

/** How often to ask whether a text field is open on the TV. */
export const FOCUS_MS = 1000

const FAILED = 'La TV non ha accettato il testo.'

/** What turns `from` into `to` working only at the end of the text, by whole characters. */
export function difference(from: string, to: string): { remove: number; add: string } {
  const a = Array.from(from)
  const b = Array.from(to)
  let same = 0
  while (same < a.length && same < b.length && a[same] === b[same]) same++
  return { remove: a.length - same, add: b.slice(same).join('') }
}

/** Writes on the TV with the phone's keyboard: the text appears there while it is typed. */
export function KeyboardSheet({ tv, onClose }: Props) {
  const [text, setText] = useState('')
  const [focus, setFocus] = useState<boolean | null>(null)
  const [failed, setFailed] = useState(false)
  /** What the field should hold, and what the TV has already received. */
  const wanted = useRef('')
  const sent = useRef('')
  /** One command at a time: the order of the letters matters. */
  const queue = useRef<Promise<void>>(Promise.resolve())
  const lastFocus = useRef<boolean | null>(null)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const enqueue = useCallback((job: () => Promise<void>) => {
    queue.current = queue.current.then(job).then(
      () => {
        if (alive.current) setFailed(false)
      },
      () => {
        if (alive.current) setFailed(true)
      },
    )
  }, [])

  /** Brings the TV to the wanted text; letters typed meanwhile go out together. */
  const align = useCallback(async () => {
    while (sent.current !== wanted.current) {
      const target = wanted.current
      const { remove, add } = difference(sent.current, target)
      if (remove > 0) {
        await tv.deleteText(remove)
        sent.current = Array.from(sent.current).slice(0, -remove).join('')
      }
      if (add) await tv.typeText(add)
      sent.current = target
    }
  }, [tv])

  const change = useCallback(
    (next: string) => {
      setText(next)
      wanted.current = next
      enqueue(align)
    },
    [align, enqueue],
  )

  useEffect(() => {
    let stopped = false
    let asking = false
    const ask = () => {
      if (asking) return
      asking = true
      tv.textFocus()
        .then(
          (now) => {
            if (stopped) return
            const before = lastFocus.current
            lastFocus.current = now
            setFocus(now)
            if (before === true && now === false) {
              // That field is gone, with its text: the next one starts empty.
              wanted.current = ''
              sent.current = ''
              setText('')
              setFailed(false)
            } else if (before === false && now === true) {
              // Whatever was typed before the field opened never got there.
              sent.current = ''
              enqueue(align)
            }
          },
          () => undefined,
        )
        .finally(() => {
          asking = false
        })
    }
    ask()
    const timer = setInterval(ask, FOCUS_MS)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [tv, align, enqueue])

  function erase() {
    if (wanted.current) change(Array.from(wanted.current).slice(0, -1).join(''))
    // Text that was already in the field of the TV.
    else enqueue(() => tv.deleteText(1))
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    enqueue(async () => {
      await align()
      await tv.submitText()
      wanted.current = ''
      sent.current = ''
      if (alive.current) setText('')
    })
  }

  let hint
  if (focus === false) hint = 'Sulla TV non c’è un campo aperto: selezionalo con le frecce. Netflix e YouTube di solito accettano solo le frecce.'
  else if (failed) hint = FAILED
  else hint = 'Il testo compare sulla TV mentre scrivi.'

  return (
    <Sheet title="Scrivi sulla TV" onClose={onClose}>
      <form className="scrivi" onSubmit={submit}>
        <input
          data-autofocus
          type="text"
          aria-label="Testo per la TV"
          aria-describedby="scrivi-nota"
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
          value={text}
          onChange={(event) => change(event.target.value)}
        />
        <p id="scrivi-nota" className={failed && focus !== false ? 'err' : undefined} role="status">
          {hint}
        </p>
        <div className="scrivi-tasti">
          <button type="button" onClick={erase}>
            <Icon name="canc" size={26} />
            Cancella
          </button>
          <button type="submit" className="oro">
            Invio
          </button>
        </div>
      </form>
    </Sheet>
  )
}
