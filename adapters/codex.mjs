import {check, sameSession} from './shared.mjs'

const disabled = ['shell_tool','apps','plugins','browser_use','browser_use_external',
  'computer_use','in_app_browser','multi_agent','unified_exec']
const args = ['app-server','-c','forced_login_method="chatgpt"','-c','web_search="disabled"',
  ...disabled.flatMap(name => ['--disable',name])]

// One private stdio channel per turn. Never answer permission requests or
// select the most recent session. Check the resumed id BEFORE sending text.
export async function codex({client, session, text, model, cwd}) {
  return client.dialog(args, async ({request,notify,next}) => {
    await request('initialize',{clientInfo:{name:'wake',version:'1.0.0'}})
    notify('initialized',{})
    const {account} = await request('account/read',{refreshToken:false})
    check(account?.type === 'chatgpt', 'Existing ChatGPT login required')
    const limits = await request('account/rateLimits/read')
    const q = limits.rateLimitsByLimitId?.codex ?? limits.rateLimits
    check(q?.primary && (!q.limitId || q.limitId === 'codex') && !q.rateLimitReachedType &&
      [q.primary,q.secondary].filter(Boolean).every(w => Number.isFinite(w.usedPercent) &&
        w.usedPercent >= 0 && w.usedPercent < 100), 'Included Codex quota unavailable')
    const options = {cwd, sandbox:'read-only', approvalPolicy:'never', modelProvider:'openai',
      ...(model && {model})}
    const result = session
      ? await request('thread/resume',{...options,threadId:session})
      : await request('thread/start',{...options,ephemeral:false})
    const id = sameSession(result.thread?.id,session)
    const {turn} = await request('turn/start',{threadId:id,input:[{type:'text',text}]})
    check(typeof turn?.id === 'string' && turn.id, 'Missing turn ID')
    const finals = [], plain = []
    while (true) {
      const {method, params:p} = await next()
      if (p?.threadId !== id || (p.turnId ?? p.turn?.id) !== turn.id) continue
      if (method === 'item/completed' && p.item?.type === 'agentMessage') {
        if (p.item.phase === 'final_answer') finals.push(p.item.text)
        else if (p.item.phase == null) plain.push(p.item.text)
      }
      if (method === 'turn/completed') {
        check(p.turn?.status === 'completed', 'Codex turn did not finish')
        const answers = finals.length ? finals : plain
        check(answers.length === 1, 'Missing or ambiguous Codex reply')
        return {session:id,text:answers[0]}
      }
    }
  })
}
