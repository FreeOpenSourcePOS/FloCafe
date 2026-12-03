import { loadConfig } from './config';
import { Gateway } from './server';

const config = loadConfig();
const gateway = new Gateway(config);

gateway.listen().then((port) => {
  console.log(JSON.stringify({ event: 'listening', host: config.host, port }));
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void gateway.close().then(() => process.exit(0));
  });
}
