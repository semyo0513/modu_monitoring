import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRoomCode, isRoomCode, normalizeRoomCode, normalizeName, isConfigured,
} from '../js/common.js';
import {
  sortStudents, pageCount, clampPage, stepPage, pageItems, createRandomRotation,
} from '../js/order.js';
import { planQuality } from '../js/rtc.js';

test('room code generation and validation', () => {
  for (let i = 0; i < 20; i += 1) {
    const code = createRoomCode();
    assert.equal(code.length, 6);
    assert.equal(isRoomCode(code), true);
  }
  assert.equal(normalizeRoomCode(' ab cd 23 '), 'ABCD23');
  assert.equal(isRoomCode('ABCD01'), false); // 0 and 1 are excluded
  assert.equal(isRoomCode('ABCDOI'), false); // O and I are excluded
});

test('normalizeName strips control chars and collapses whitespace', () => {
  assert.equal(normalizeName('  홍   길동\u202E '), '홍 길동');
  assert.equal(normalizeName('\u0000김철수\n'), '김철수');
});

test('isConfigured detects YOUR_ placeholders', () => {
  assert.equal(isConfigured({ a: 'YOUR_KEY' }), false);
  assert.equal(isConfigured({ a: 'real-key' }, 'https://example.workers.dev'), true);
});

test('sortStudents pins starred students and sorts by joined or name', () => {
  const students = [
    { uid: 'u1', name: '김철수', joinedAt: 200 },
    { uid: 'u2', name: '강감찬', joinedAt: 100 },
    { uid: 'u3', name: '박영희', joinedAt: 300 },
  ];
  const byJoined = sortStudents(students, { mode: 'joined', starred: new Set(['u3']) });
  assert.deepEqual(byJoined.map((s) => s.uid), ['u3', 'u2', 'u1']);

  const byName = sortStudents(students, { mode: 'name', starred: new Set(['u1']) });
  assert.deepEqual(byName.map((s) => s.uid), ['u1', 'u2', 'u3']);
});

test('pagination helpers and random rotation', () => {
  assert.equal(pageCount(0, 25), 1);
  assert.equal(pageCount(26, 25), 2);
  assert.equal(clampPage(-1, 3), 0);
  assert.equal(clampPage(5, 3), 2);
  assert.equal(stepPage(0, -1, 3), 2);
  assert.deepEqual(pageItems([1, 2, 3, 4, 5], 1, 2), [3, 4]);

  const rot = createRandomRotation(() => 0.5);
  const seen = new Set([0]);
  let current = 0;
  for (let i = 0; i < 3; i += 1) {
    const peeked = rot.peek(4, current);
    const taken = rot.take(4, current);
    assert.equal(peeked, taken);
    seen.add(taken);
    current = taken;
  }
  assert.equal(seen.size, 4);
});

test('planQuality assigns high/mid/low/off based on viewSize and nextId', () => {
  assert.deepEqual(
    planQuality(['a', 'b', 'c'], ['a'], 1, 'b'),
    { a: 'high', b: 'low', c: 'off' },
  );
  assert.deepEqual(
    planQuality(['a', 'b', 'c'], ['a', 'b'], 4, null),
    { a: 'mid', b: 'mid', c: 'off' },
  );
  assert.deepEqual(
    planQuality(['a', 'b'], ['a', 'b'], 9, null),
    { a: 'low', b: 'low' },
  );
  assert.deepEqual(
    planQuality(['a', 'b'], [], 25, null),
    { a: 'off', b: 'off' },
  );
});
