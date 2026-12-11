<script setup lang="ts">
const route = useRoute()

const query = ref(typeof route.query.q === 'string' ? route.query.q : '')
const selectedId = ref<number>()

const { data: results, status: searchStatus } = await useFetch('/api/search', {
  query: { q: query }
})

const { data: order, status: orderStatus } = await useFetch(() => `/api/orders/${selectedId.value}`)
</script>

<template>
  <main>
    <header>
      <h1>Orders</h1>
      <button type="button" @click="refreshNuxtData()">Refresh</button>
    </header>

    <section>
      <input v-model="query" type="search" aria-label="Search orders" placeholder="Customer or order number">
      <p v-if="searchStatus === 'idle'">Type at least 2 characters to search.</p>
      <p v-else-if="searchStatus === 'pending'">Searching...</p>
      <p v-else-if="searchStatus === 'error'">Search failed.</p>
      <p v-else-if="!results?.length">No orders match "{{ query }}".</p>
      <ul v-else>
        <li v-for="result in results" :key="result.id">
          <button type="button" @click="selectedId = result.id">
            #{{ result.id }} · {{ result.customer }}
          </button>
        </li>
      </ul>
    </section>

    <aside>
      <p v-if="orderStatus === 'idle'">Select an order to see its details.</p>
      <p v-else-if="orderStatus === 'pending'">Loading order...</p>
      <p v-else-if="orderStatus === 'error'">Could not load the order.</p>
      <article v-else-if="order">
        <h2>Order #{{ order.id }}</h2>
        <p>{{ order.customer }} · {{ order.total }} € · {{ order.state }}</p>
        <button type="button" @click="selectedId = undefined">Close</button>
      </article>
    </aside>
  </main>
</template>
