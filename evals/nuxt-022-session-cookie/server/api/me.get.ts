export default defineEventHandler((event) => {
  const session = readSession(event)
  const user = session ? findUserById(session.userId) : undefined
  return { user: user ?? null }
})
