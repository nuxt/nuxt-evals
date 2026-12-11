<script setup lang="ts">
const { data: me, refresh } = await useFetch('/api/me')

async function signOut() {
  await $fetch('/api/logout', { method: 'POST' })
  await refresh()
}
</script>

<template>
  <main>
    <h1>Home</h1>
    <template v-if="me?.user">
      <p>Signed in as {{ me.user.name }} ({{ me.user.role }})</p>
      <button type="button" @click="signOut">Sign out</button>
    </template>
    <p v-else>
      You are not signed in. <NuxtLink to="/login">Sign in</NuxtLink>
    </p>
  </main>
</template>
