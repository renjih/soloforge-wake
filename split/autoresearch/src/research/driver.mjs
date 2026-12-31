import {createDeliveryDriver} from '../../../wake/driver.mjs'
export {serve} from '../../../wake/driver.mjs'

// Only the application advances the workflow. Multiple listeners share one
// transition so that two notifications cannot process the same receipt.
export function researchDriver(db, ports, options) {
  const transport = createDeliveryDriver(db, ports, options)
  let active, notified = false
  async function advance() {
    for (;;) {
      const signal = notified
      notified = false
      const status = await transport.wake(signal)
      if (status.recheckDue) db.autoRecheck()
      else if (status.mode === 'ACTIVE' && status.phase === 'RECEIVED') db.process()
      else if (!notified) return status
    }
  }
  function wake() {
    notified = true
    if (!active) active = advance().finally(() => { active = null })
    return active
  }
  return {wake}
}
