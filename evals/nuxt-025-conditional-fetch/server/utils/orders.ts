export interface Order {
  id: number
  customer: string
  total: number
  state: 'pending' | 'shipped' | 'delivered'
}

export const orders: Order[] = [
  { id: 1042, customer: 'Ada Lovelace', total: 129, state: 'shipped' },
  { id: 1043, customer: 'Alan Turing', total: 54, state: 'pending' },
  { id: 1044, customer: 'Grace Hopper', total: 310, state: 'delivered' },
  { id: 1045, customer: 'Adele Goldberg', total: 87, state: 'pending' }
]
