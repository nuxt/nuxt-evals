export default defineEventHandler(async (event) => {
  const body = await readBody<{ email?: string, password?: string }>(event)
  const user = body?.email && body.password
    ? findUserByCredentials(body.email, body.password)
    : undefined
  if (!user) {
    throw createError({ statusCode: 401, statusMessage: 'Wrong email or password' })
  }

  writeSession(event, { userId: user.id, role: user.role })
  return { user }
})
