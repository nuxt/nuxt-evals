export type Role = 'admin' | 'member'

export interface User {
  id: number
  name: string
  email: string
  role: Role
}

// Demo accounts until the user service is wired in.
const accounts: Array<User & { password: string }> = [
  { id: 1, name: 'Ada Lovelace', email: 'ada@example.com', role: 'admin', password: 'analytical-engine' },
  { id: 2, name: 'Grace Hopper', email: 'grace@example.com', role: 'member', password: 'flow-matic' }
]

function toUser({ password: _password, ...user }: User & { password: string }): User {
  return user
}

export function findUserByCredentials(email: string, password: string): User | undefined {
  const account = accounts.find(a => a.email === email && a.password === password)
  return account && toUser(account)
}

export function findUserById(id: number): User | undefined {
  const account = accounts.find(a => a.id === id)
  return account && toUser(account)
}

export function countUsers() {
  return { users: accounts.length, admins: accounts.filter(a => a.role === 'admin').length }
}
