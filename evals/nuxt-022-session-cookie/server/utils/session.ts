import type { H3Event } from 'h3'
import type { Role } from './users'

export interface UserSession {
  userId: number
  role: Role
}

const COOKIE_NAME = 'session'

export function readSession(event: H3Event): UserSession | null {
  const value = getCookie(event, COOKIE_NAME)
  if (!value) {
    return null
  }
  try {
    return JSON.parse(Buffer.from(value, 'base64').toString('utf-8'))
  } catch {
    return null
  }
}

export function writeSession(event: H3Event, data: UserSession) {
  setCookie(event, COOKIE_NAME, Buffer.from(JSON.stringify(data)).toString('base64'), {
    httpOnly: true,
    sameSite: 'lax',
    path: '/'
  })
}

export function destroySession(event: H3Event) {
  deleteCookie(event, COOKIE_NAME, { path: '/' })
}
