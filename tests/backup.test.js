import test from 'node:test';
import assert from 'node:assert/strict';
import { isBackup, isEncryptedBackup, makeBackup, readBackup } from '../src/core/backup.js';

const content = { files: [{ id: 'x', name: 'dummy.csv', text: 'テスト', importedAt: '2030-01-01T00:00:00Z', seq: 0 }], kv: { budgets: { 食費: 50000 } } };

test('バックアップ: 平文の書き出しと読み込み', async () => {
  const text = await makeBackup(content);
  assert.ok(isBackup(text));
  assert.ok(!isEncryptedBackup(text));
  assert.deepEqual((await readBackup(text)).files, content.files);
});

test('バックアップ: パスワード暗号化（平文が残らない／誤パスワードは失敗）', async () => {
  const text = await makeBackup(content, 'correct horse');
  assert.ok(isEncryptedBackup(text));
  assert.ok(!text.includes('dummy.csv'));
  assert.deepEqual((await readBackup(text, 'correct horse')).kv, content.kv);
  await assert.rejects(readBackup(text, 'wrong'), /パスワード/);
  await assert.rejects(readBackup(text), /パスワード/);
});
