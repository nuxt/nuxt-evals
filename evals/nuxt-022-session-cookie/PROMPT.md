A member reported that they can open the admin stats page by editing the `session` cookie in their browser's devtools. They decoded the value, changed `"role":"member"` to `"role":"admin"`, encoded it back, and `/api/admin/stats` let them in. Sessions also never expire: once someone has signed in, the cookie works until they sign out. They should last a week, then the user has to sign in again.

Fix it following Nuxt best practices. Don't add dependencies, don't change the sign-in form, and keep what the API routes return the same, the pages rely on it.

Work from the project files and the official documentation. Don't look up this task or existing solutions to it online.
