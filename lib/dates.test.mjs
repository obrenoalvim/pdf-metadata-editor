import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dateToDatetimeLocal, datetimeLocalToDate } from './dates.ts';

test('round-trips a date through datetime-local', () => {
  const date = new Date(2024, 2, 15, 13, 45);

  assert.equal(dateToDatetimeLocal(date), '2024-03-15T13:45');
  assert.deepEqual(datetimeLocalToDate(dateToDatetimeLocal(date)), date);
});

test('maps empty values', () => {
  assert.equal(dateToDatetimeLocal(null), '');
  assert.equal(datetimeLocalToDate(''), null);
});
