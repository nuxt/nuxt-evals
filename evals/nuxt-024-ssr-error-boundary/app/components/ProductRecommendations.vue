<script setup lang="ts">
// Owned by the discovery team.
const props = defineProps<{ productId: number }>()

interface Recommendation {
  id: number
  name: string
  price: { amount: number, currency: string }
}

const { data } = await useFetch<{ items: Recommendation[] }>(() => `/api/recommendations/${props.productId}`)

const cards = computed(() => (data.value?.items ?? []).map(item => ({
  id: item.id,
  name: item.name,
  price: `${item.price.amount.toFixed(2)} ${item.price.currency}`
})))
</script>

<template>
  <section class="recommendations">
    <h2>You may also like</h2>
    <ul>
      <li v-for="card in cards" :key="card.id">
        <NuxtLink :to="`/products/${card.id}`">{{ card.name }}</NuxtLink>
        <span>{{ card.price }}</span>
      </li>
    </ul>
  </section>
</template>
