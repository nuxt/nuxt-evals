// Stands in for the external recommendations service, which we don't control.
// It replays a response it really sent for product 2.
export default defineEventHandler((event) => {
  const id = Number(getRouterParam(event, 'id'))

  if (id === 2) {
    return {
      items: [
        { id: 1, name: 'Trail Runner 2', price: { amount: 129, currency: 'EUR' } },
        { id: 3, name: 'Merino Running Socks', price: null }
      ]
    }
  }

  return {
    items: products
      .filter(p => p.id !== id)
      .map(p => ({ id: p.id, name: p.name, price: { amount: p.price, currency: 'EUR' } }))
  }
})
