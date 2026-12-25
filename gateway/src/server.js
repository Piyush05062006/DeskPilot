import { app } from './app.js';
import { config } from './config.js';

// Default 127.0.0.1: only this computer can connect. Docker sets HOST inside its own network.
app.listen(config.port, process.env.HOST || '127.0.0.1', (err) => {
  if (err) throw err;
  console.log(`Gateway running on http://localhost:${config.port}`);
});
