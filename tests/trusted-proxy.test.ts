import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import { configureTrustedProxies } from '../main/middleware/trusted-proxy';

async function run() {
  const previous = process.env.FLO_TRUSTED_PROXIES;
  try {
    const make = () => {
      const app = express();
      configureTrustedProxies(app);
      app.get('/', (req, res) => res.json({ ip: req.ip, peer: req.socket.remoteAddress }));
      return app;
    };
    delete process.env.FLO_TRUSTED_PROXIES;
    const direct = await request(make()).get('/').set('X-Forwarded-For', '203.0.113.9').set('X-Real-IP', '203.0.113.8');
    assert.equal(direct.body.ip, direct.body.peer);
    console.log('PASS default ignores forged forwarding headers');
    process.env.FLO_TRUSTED_PROXIES = '192.0.2.1';
    const untrusted = await request(make()).get('/').set('X-Forwarded-For', '203.0.113.9');
    assert.equal(untrusted.body.ip, untrusted.body.peer);
    console.log('PASS untrusted peer cannot spoof client IP');
    process.env.FLO_TRUSTED_PROXIES = '127.0.0.1, ::1';
    const trusted = await request(make()).get('/').set('X-Forwarded-For', '198.51.100.1, 203.0.113.9').set('X-Real-IP', '203.0.113.8');
    assert.equal(trusted.body.ip, '203.0.113.9');
    console.log('PASS trusted peer resolves nearest untrusted client');
    process.env.FLO_TRUSTED_PROXIES = '*';
    assert.throws(make, /literal IP addresses/);
    console.log('PASS wildcard rejected');
  } finally {
    if (previous === undefined) delete process.env.FLO_TRUSTED_PROXIES;
    else process.env.FLO_TRUSTED_PROXIES = previous;
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
