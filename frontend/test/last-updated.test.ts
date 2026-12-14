import assert from 'node:assert/strict';
import test from 'node:test';
import { PRESETS } from '../src/ui/presets';
import { updatedText } from '../src/ui/last-updated';

test('updatedText words the age of the data the chat frame shows (P0-7)', () => {
  const at = Date.parse('2026-12-11T12:00:00Z');
  assert.equal(updatedText(at, at), 'Updated just now');
  assert.equal(updatedText(at, at + 44_000), 'Updated just now');
  assert.equal(updatedText(at, at + 120_000), 'Updated 2m ago');
  assert.equal(updatedText(at, at + 3 * 3600_000), 'Updated 3h ago');
  assert.equal(updatedText(at, at - 5_000), 'Updated just now', 'a clock step backwards is not "in the future"');
});

test('only the chat surface claims a load time; the web UI follows the hub live', () => {
  assert.equal(PRESETS.chat.lastUpdated, true);
  assert.equal(PRESETS.web.lastUpdated, undefined);
  assert.equal(PRESETS.share.lastUpdated, undefined);
});
