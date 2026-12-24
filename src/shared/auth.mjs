// Accept only a normalized diagnostic from the private connector boundary.
// Message text, assistant summaries and generic 503 responses are insufficient.
export function retryableAuth(e){
  return e?.operation==='authenticate_agent'&&e.status===503&&
    e.code==='auth_unavailable'&&e.retryAfterMs===1000
}
