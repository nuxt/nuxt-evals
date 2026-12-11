export default defineEventHandler((event) => {
  const id = Number(getRouterParam(event, 'id'))
  if (!Number.isInteger(id)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid order id' })
  }

  const order = orders.find(order => order.id === id)
  if (!order) {
    throw createError({ statusCode: 404, statusMessage: 'Order not found' })
  }
  return order
})
