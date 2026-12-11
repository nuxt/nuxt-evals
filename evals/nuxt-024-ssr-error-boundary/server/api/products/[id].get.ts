export default defineEventHandler((event) => {
  const id = Number(getRouterParam(event, 'id'))
  const product = products.find(p => p.id === id)
  if (!product) {
    throw createError({ status: 404, statusText: 'Product not found' })
  }
  return product
})
