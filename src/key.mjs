import {randomBytes} from 'node:crypto'

export const key=()=>randomBytes(10).toString('hex').toUpperCase()
