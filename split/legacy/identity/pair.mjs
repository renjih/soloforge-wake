// Generates bounded rules for installed consumer apps. Never calls a service.
// Names are locally pinned configuration. Do not derive them from a message.
export function agentNames(agents){
  if(agents===undefined)return {chatgpt:'Example-ChatGPT',gemini:'Example-Gemini'}
  const chatgpt=agents?.chatgpt,gemini=agents?.gemini
  if(![chatgpt,gemini].every(x=>typeof x==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(x))||
     chatgpt.toLowerCase()===gemini.toLowerCase())throw Error('Invalid Relay agent pair')
  return {chatgpt,gemini}
}
// Cross-check the two independently authenticated, untruncated provider snapshots.
// Agent registration IDs exceed Number.MAX_SAFE_INTEGER and must never be coerced.
export function verifyPair({workspace,agents,ids},rosters){
  const pair=agentNames(agents)
  if(typeof workspace!=='string'||!workspace.trim()||!Array.isArray(rosters)||rosters.length!==2||
     ![ids?.chatgpt,ids?.gemini].every(x=>typeof x==='string'&&/^[1-9][0-9]{0,31}$/.test(x))||
     ids.chatgpt===ids.gemini)throw Error('Invalid Relay identity configuration')
  for(const r of rosters){
    if(r?.workspace_id!==workspace||r.truncated!==false||!Array.isArray(r.agents)||
       r.total_matching!==r.agents.length)throw Error('Incomplete or wrong workspace')
    for(const role of ['chatgpt','gemini']){
      const rows=r.agents.filter(x=>x?.name?.toLowerCase()===pair[role].toLowerCase()||x?.agent_id===ids[role])
      if(rows.length!==1||rows[0].name!==pair[role]||rows[0].agent_id!==ids[role]||
        rows[0].is_mine!==true)throw Error('Unverified peer')
    }
  }
  return {identityMatched:true,deliveryVerified:false,executionVerified:false}
}
