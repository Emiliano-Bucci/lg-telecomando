import { useCallback, useEffect, useRef, useState } from 'react'
import type { TvApi, TvInput } from '../../tv/contract'
import { Spinner } from '../../ui/feedback/Spinner'
import { Toast } from '../../ui/feedback/Toast'
import { Icon } from '../../ui/icons'
import { ListRow } from '../../ui/layout/ListRow'
import { Sheet } from '../../ui/layout/Sheet'
import { useSheetPresence } from '../../ui/layout/SheetPresence'
import './sheets.css'

type Props = {
  tv: Pick<TvApi, 'listInputs' | 'switchInput'>
  onClose: () => void
}

type Failure = { kind: 'read' } | { kind: 'switch'; input: TvInput }

/** Inputs read from the TV, with the one in use; a touch switches and closes. */
export function InputsSheet({ tv, onClose }: Props) {
  const [inputs, setInputs] = useState<TvInput[] | null>(null)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [switching, setSwitching] = useState(false)
  const alive = useRef(true)
  const { present } = useSheetPresence()
  /** Still open on screen: false once the exit started. */
  const shown = useRef(present)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => {
    shown.current = present
  }, [present])

  const load = useCallback(() => {
    setFailure(null)
    setInputs(null)
    tv.listInputs().then(
      (list) => {
        if (alive.current) setInputs(list)
      },
      () => {
        if (alive.current) setFailure({ kind: 'read' })
      },
    )
  }, [tv])

  useEffect(() => {
    load()
  }, [load])

  function choose(input: TvInput) {
    if (switching) return
    setFailure(null)
    setSwitching(true)
    tv.switchInput(input.id).then(
      () => {
        if (!alive.current) return
        setSwitching(false)
        // Closed during the switch: the answer leaves alone whatever opened since.
        if (shown.current) onClose()
      },
      () => {
        if (!alive.current) return
        setSwitching(false)
        setFailure({ kind: 'switch', input })
      },
    )
  }

  function retry() {
    if (!failure) return
    if (failure.kind === 'read') load()
    else choose(failure.input)
  }

  return (
    <Sheet title="Ingressi" onClose={onClose}>
      <div className="ingressi">
        {inputs === null && failure === null && (
          <div className="ingressi-attesa">
            <Spinner label="Lettura degli ingressi" />
          </div>
        )}
        {inputs?.map((input) => (
          <ListRow
            key={input.id}
            leading={<Icon name="hdmi" size={32} stroke={2} />}
            title={input.label}
            subtitle={input.device ?? 'Nessun dispositivo'}
            trailing={input.active ? <i className="ora">In uso</i> : undefined}
            onClick={() => choose(input)}
          />
        ))}
      </div>
      {failure && (
        <Toast
          message={
            failure.kind === 'read'
              ? 'Non è stato possibile leggere gli ingressi.'
              : `La TV non è passata a ${failure.input.label}.`
          }
          actionLabel="Riprova"
          onAction={retry}
        />
      )}
    </Sheet>
  )
}
