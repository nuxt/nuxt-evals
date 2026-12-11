export default defineEventHandler(() => {
  return products.map(({ id, name }) => ({ id, name }))
})
