<script setup lang="ts">
const route = useRoute()

const { data: product } = await useFetch(() => `/api/products/${route.params.id}`)

if (!product.value) {
  throw createError({ status: 404, statusText: 'Product not found', fatal: true })
}
</script>

<template>
  <main v-if="product">
    <h1>{{ product.name }}</h1>
    <p class="price">{{ product.price.toFixed(2) }} €</p>
    <p>{{ product.description }}</p>
    <button type="button">Add to cart</button>

    <ProductRecommendations :product-id="product.id" />
  </main>
</template>
