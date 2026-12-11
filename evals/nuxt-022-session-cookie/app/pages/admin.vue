<script setup lang="ts">
const { data: stats, error } = await useFetch('/api/admin/stats')
</script>

<template>
  <main>
    <h1>Admin</h1>
    <p v-if="error">You don't have access to this page.</p>
    <dl v-else-if="stats">
      <dt>Users</dt>
      <dd>{{ stats.users }}</dd>
      <dt>Admins</dt>
      <dd>{{ stats.admins }}</dd>
      <dt>Signups this week</dt>
      <dd>{{ stats.signupsThisWeek }}</dd>
    </dl>
  </main>
</template>
