<script setup lang="ts">
const email = ref('')
const password = ref('')
const failed = ref(false)

async function signIn() {
  failed.value = false
  try {
    await $fetch('/api/login', {
      method: 'POST',
      body: { email: email.value, password: password.value }
    })
    await navigateTo('/')
  } catch {
    failed.value = true
  }
}
</script>

<template>
  <main>
    <h1>Sign in</h1>
    <form @submit.prevent="signIn">
      <label>
        Email
        <input v-model="email" name="email" type="email" required>
      </label>
      <label>
        Password
        <input v-model="password" name="password" type="password" required>
      </label>
      <button type="submit">Sign in</button>
      <p v-if="failed">Wrong email or password.</p>
    </form>
  </main>
</template>
