'use strict';
const { createApp } = require('./src/app');

const PORT = Number(process.env.PORT || 3000);
const app = createApp(process.env.DB_FILE ? { dbFile: process.env.DB_FILE } : undefined);

app.listen(PORT, () => {
  console.log(`SiPadel berjalan di http://localhost:${PORT}`);
  console.log(`Dashboard admin: http://localhost:${PORT}/admin  (password default: admin123 — ganti via ADMIN_PASSWORD)`);
});
