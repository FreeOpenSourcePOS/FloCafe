/**
 * Pure zero-dependency assertion helpers and counters for unit and integration tests.
 *
 * `assert`/`assertEqual`/`assertIncludes`/`assertGreaterThan` only print and count;
 * the `*OrThrow` variants report the same line and counters and then throw so a
 * suite using them cannot pass while red.
 */

let passed = 0;
let failed = 0;
let total = 0;

export function assert(condition: boolean, message: string): void {
  total++;
  if (condition) {
    passed++;
    console.log(`  ✓ ${message}`);
  } else {
    failed++;
    console.error(`  ✗ ${message}`);
  }
}

export function assertEqual(actual: any, expected: any, message: string): void {
  total++;
  if (actual === expected) {
    passed++;
    console.log(`  ✓ ${message}`);
  } else {
    failed++;
    console.error(
      `  ✗ ${message} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

export function assertIncludes(haystack: string, needle: string, message: string): void {
  total++;
  if (haystack && haystack.includes(needle)) {
    passed++;
    console.log(`  ✓ ${message}`);
  } else {
    failed++;
    console.error(`  ✗ ${message} — "${haystack}" does not contain "${needle}"`);
  }
}

export function assertGreaterThan(actual: number, expected: number, message: string): void {
  total++;
  if (actual > expected) {
    passed++;
    console.log(`  ✓ ${message}`);
  } else {
    failed++;
    console.error(`  ✗ ${message} — expected > ${expected}, got ${actual}`);
  }
}

export function assertOrThrow(condition: boolean, message: string): void {
  assert(condition, message);
  if (!condition) throw new Error(message);
}

export function assertEqualOrThrow(actual: any, expected: any, message: string): void {
  assertEqual(actual, expected, message);
  if (actual !== expected)
    throw new Error(
      `${message} - expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
}

export function assertIncludesOrThrow(haystack: string, needle: string, message: string): void {
  assertIncludes(haystack, needle, message);
  if (!haystack || !haystack.includes(needle))
    throw new Error(`${message} - "${haystack}" does not contain "${needle}"`);
}

export function assertGreaterThanOrThrow(actual: number, expected: number, message: string): void {
  assertGreaterThan(actual, expected, message);
  if (!(actual > expected)) throw new Error(`${message} - expected > ${expected}, got ${actual}`);
}

export function getResults(): { passed: number; failed: number; total: number } {
  return { passed, failed, total };
}

export function resetCounters(): void {
  passed = 0;
  failed = 0;
  total = 0;
}
