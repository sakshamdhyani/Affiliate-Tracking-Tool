// PM2 process file. Start:  pm2 start deploy/ecosystem.config.cjs
// Reload with zero downtime:  pm2 reload deploy/ecosystem.config.cjs
module.exports = {
  apps: [
    {
      // Click server: cluster mode so `pm2 reload` keeps answering clicks during a deploy.
      name: 'tracker-click',
      cwd: __dirname + '/..',
      script: 'apps/click/src/server.js',
      exec_mode: 'cluster',
      instances: -1, // one per CPU core, minus one
      max_memory_restart: '500M',
      kill_timeout: 10000,
      env: { NODE_ENV: 'production' },
    },
    {
      // API + built panel (admin domain only).
      name: 'tracker-api',
      cwd: __dirname + '/..',
      script: 'apps/api/src/server.js',
      exec_mode: 'fork',
      instances: 1,
      max_memory_restart: '400M',
      kill_timeout: 10000,
      env: { NODE_ENV: 'production' },
    },
    {
      // Worker: outgoing postbacks, the click writer and scheduled jobs. Run exactly one.
      name: 'tracker-worker',
      cwd: __dirname + '/..',
      script: 'apps/worker/src/server.js',
      exec_mode: 'fork',
      instances: 1,
      max_memory_restart: '300M',
      kill_timeout: 10000,
      env: { NODE_ENV: 'production' },
    },
  ],
};
