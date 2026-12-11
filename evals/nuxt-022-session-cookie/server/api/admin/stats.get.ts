export default defineEventHandler((event) => {
  const session = readSession(event)
  if (!session) {
    throw createError({ statusCode: 401, statusMessage: 'Not signed in' })
  }
  if (session.role !== 'admin') {
    throw createError({ statusCode: 403, statusMessage: 'Admins only' })
  }

  return { ...countUsers(), signupsThisWeek: 12 }
})
