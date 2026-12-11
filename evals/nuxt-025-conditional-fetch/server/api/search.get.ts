export default defineEventHandler((event) => {
  const { q } = getQuery(event)
  if (typeof q !== 'string' || q.length < 2) {
    throw createError({ statusCode: 400, statusMessage: 'Query must be at least 2 characters' })
  }

  const term = q.toLowerCase()
  return orders
    .filter(order => order.customer.toLowerCase().includes(term) || String(order.id).includes(term))
    .map(({ id, customer }) => ({ id, customer }))
})
