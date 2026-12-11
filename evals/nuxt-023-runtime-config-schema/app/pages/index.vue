<script setup lang="ts">
const config = useRuntimeConfig()

const maxItems = Number(config.public.maxCartItems)
const testMode = String(config.public.checkoutMode).trim().toLowerCase() === 'test'

const items = ref([
  { id: 'tee', name: 'T-shirt', price: 25, quantity: 1 },
  { id: 'mug', name: 'Mug', price: 12, quantity: 2 },
  { id: 'cap', name: 'Cap', price: 18, quantity: 0 }
])

const count = computed(() => items.value.reduce((n, item) => n + item.quantity, 0))
const status = ref('')

function add(item: { quantity: number }) {
  if (count.value >= maxItems) return
  item.quantity++
}

async function checkout() {
  const order = await $fetch('/api/checkout', {
    method: 'POST',
    body: { items: items.value.filter(item => item.quantity > 0).map(({ id, quantity }) => ({ id, quantity })) }
  })
  status.value = `Order ${order.orderId} confirmed, ${order.total} €`
}
</script>

<template>
  <main>
    <p v-if="testMode">
      Test mode: no real payment is made.
    </p>
    <h1>Your cart</h1>
    <ul>
      <li v-for="item in items" :key="item.id">
        {{ item.name }} × {{ item.quantity }}
        <button :disabled="count >= maxItems" @click="add(item)">
          +
        </button>
      </li>
    </ul>
    <p>{{ count }} / {{ maxItems }} items</p>
    <button :disabled="count === 0" @click="checkout">
      Pay
    </button>
    <p v-if="status">
      {{ status }}
    </p>
  </main>
</template>
