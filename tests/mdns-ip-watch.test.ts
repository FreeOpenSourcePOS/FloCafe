import assert from 'node:assert/strict';

import { startLocalIpWatch } from '../main/services/mdns-ip-watch';

const check = (actual: unknown, expected: unknown, message: string) =>
  assert.equal(actual, expected, message);

let ip = '192.168.1.10';
let changes = 0;
const watcher = startLocalIpWatch(
  () => ip,
  () => {
    changes += 1;
  },
  60_000,
);

check(watcher.check(), false, 'an unchanged address is not a change');
check(changes, 0, 'no republish while the address is stable');

ip = '192.168.1.42';
check(watcher.check(), true, 'a new DHCP address is detected');
check(changes, 1, 'the change triggers exactly one republish');
check(watcher.check(), false, 'the same new address is not reported twice');

ip = '10.0.0.5';
check(watcher.check(), true, 'switching network is detected');
check(changes, 2, 'each distinct change republishes once');

watcher.stop();
console.log('mdns-ip-watch: all assertions passed');
