<script setup lang="ts">
const { data: products } = await useFetch('/api/products')
</script>

<template>
  <main>
    <h1>All products</h1>
    <ul>
      <li v-for="product in products" :key="product.id">
        <NuxtLink :to="`/products/${product.id}`">{{ product.name }}</NuxtLink>
      </li>
    </ul>
  </main>
</template>
