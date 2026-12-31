export const sameFile=(a,b)=>!!a&&!!b&&a.id===b.id&&a.version===b.version&&a.sha256===b.sha256
export const samePreview=(a,b)=>!a&&!b||sameFile(a,b)&&a.at===b.at&&
  a.defect===b.defect&&Boolean(a.editing)===Boolean(b.editing)&&
  a.due===b.due&&a.readStartedAt===b.readStartedAt&&a.readCompletedAt===b.readCompletedAt
