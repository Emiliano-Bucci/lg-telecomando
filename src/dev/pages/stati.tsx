import '../../app.css'
import { useEffect, useMemo, useState } from 'react'
import { StatusScreen } from '../../screens/status/StatusScreen'
import type { ConnectionState } from '../../tv/contract'
import { createFakeTv } from '../../tv/fake'

const noop = () => {}

/** The status screen in the state of `&stato=`; `window.stato(...)` changes it in place. */
export default function Stati() {
  const tv = useMemo(() => createFakeTv({ paired: true, state: 'off' }), [])
  const [state, setState] = useState<ConnectionState>(
    () => (new URLSearchParams(location.search).get('stato') as ConnectionState | null) ?? 'connecting',
  )
  useEffect(() => {
    Object.assign(window, { stato: setState })
  }, [])
  return (
    <div className="app">
      <StatusScreen tv={tv} tvName="TV salotto" state={state} onOpenTvInfo={noop} onSearch={noop} />
    </div>
  )
}
