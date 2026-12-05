import assert from 'node:assert/strict';
import { validateTaskTitle } from './lib.mjs';

assert.deepEqual(validateTaskTitle('Ship harness'), { ok: true, value: 'Ship harness' });
assert.deepEqual(validateTaskTitle('  Trim me  '), { ok: true, value: 'Trim me' });
assert.equal(validateTaskTitle('').ok, false);
assert.equal(validateTaskTitle('   ').ok, false);
assert.equal(validateTaskTitle(null).ok, false);
assert.equal(validateTaskTitle('a'.repeat(121)).ok, false);

console.log('sample-app unit tests passed (6 assertions)');
