import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createCipheriv, createDecipheriv, pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';

import { loadTypeScript } from './helpers/load-typescript.mjs';
import { bindingAdapter } from './helpers/binding-adapter.mjs';
import { createDatabase } from './helpers/sqlite-bridge.mjs';

const hashes = await import('@noble/hashes/sha2.js');
const utils = await import('@noble/hashes/utils.js');
const ciphers = await import('@noble/ciphers/aes.js');
const pbkdf2 = await import('@noble/hashes/pbkdf2.js');
const model = await loadTypeScript('src/lib/account-sync-model.ts', { '@noble/hashes/sha2.js': hashes, '@noble/hashes/utils.js': utils, './credential-binding-payload': bindingAdapter });
const crypto = await loadTypeScript('src/lib/account-sync-crypto.ts', {
  '@noble/ciphers/aes.js': ciphers, '@noble/hashes/pbkdf2.js': pbkdf2, '@noble/hashes/sha2.js': hashes, '@noble/hashes/utils.js': utils,
  './account-sync-model': model,
});
const dates = await loadTypeScript('src/lib/date.ts');
const recurrence = await loadTypeScript('src/lib/task-recurrence.ts', { '@/lib/date': dates });
const databaseApi = await loadTypeScript('src/lib/database.ts', { '@/lib/date': dates, '@/lib/task-recurrence': recurrence });
const scope = 'a'.repeat(64);
const password = '独立同步密码-2026-Test!';
const newPassword = '新的同步密码-2026-Test!';
const entryId = '12345678-1234-4123-8123-123456789012';
const secret = { account: '私人账户', password: '只应存在密文内的密码', email: 'owner@example.com', nickname: '昵称', website: 'https://example.com', notes: '个人备注', tags: ['工作', '重要'] };
const credential = (patch = {}) => ({ kind: 'credential', id: entryId, deleted: false, data: { platformName: '平台', categoryId: 'work', icon: 'key.fill', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-10-28T00:00:00Z', secret: { ...secret }, ...patch } });
const document = (...records) => ({ version: 1, records });
const baseline = (record) => ({ kind: record.kind, id: record.id, local_hash: model.syncFingerprint(record), remote_hash: model.syncFingerprint(record) });
const rng = async (length) => new Uint8Array(randomBytes(length));

test('real Noble PBKDF2/AES-GCM interoperates with independent Node crypto and preserves every secret field', async () => {
  const input = document(credential());
  const envelope = await crypto.encryptSyncDocument(password, scope, input, rng);
  const key = pbkdf2Sync(password, Buffer.from(envelope.salt, 'base64'), 310000, 32, 'sha256');
  const combined = Buffer.from(envelope.ciphertext, 'base64');
  const nodeDecipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.nonce, 'base64'));
  nodeDecipher.setAAD(Buffer.from(`cardworkbench-sync|v1|${scope}`));
  nodeDecipher.setAuthTag(combined.subarray(-16));
  const plaintext = Buffer.concat([nodeDecipher.update(combined.subarray(0, -16)), nodeDecipher.final()]);
  assert.deepEqual(JSON.parse(plaintext), input);
  assert.deepEqual(await crypto.decryptSyncDocument(password, scope, envelope), input);
  assert.equal(JSON.stringify(envelope).includes(secret.password), false);
  const nodeNonce = randomBytes(12);
  const nodeCipher = createCipheriv('aes-256-gcm', key, nodeNonce);
  nodeCipher.setAAD(Buffer.from(`cardworkbench-sync|v1|${scope}`));
  const nodeEncrypted = Buffer.concat([nodeCipher.update(Buffer.from(JSON.stringify(input))), nodeCipher.final(), nodeCipher.getAuthTag()]);
  assert.deepEqual(await crypto.decryptSyncDocument(password, scope, { ...envelope, nonce: nodeNonce.toString('base64'), ciphertext: nodeEncrypted.toString('base64') }), input);
});

test('real crypto rejects wrong passwords, other account scopes and ciphertext tampering', async () => {
  const envelope = await crypto.encryptSyncDocument(password, scope, document(credential()), rng);
  await assert.rejects(crypto.decryptSyncDocument(newPassword, scope, envelope), /密码不正确/);
  await assert.rejects(crypto.decryptSyncDocument(password, 'b'.repeat(64), envelope), /密码不正确/);
  const corrupted = Buffer.from(envelope.ciphertext, 'base64');
  corrupted[0] ^= 1;
  await assert.rejects(crypto.decryptSyncDocument(password, scope, { ...envelope, ciphertext: corrupted.toString('base64') }), /密码不正确/);
});

test('fresh nonces, strict envelope keys/canonical Base64 and the 1 MiB cap are enforced before encryption', async () => {
  const first = await crypto.encryptSyncDocument(password, scope, document(), rng);
  const second = await crypto.encryptSyncDocument(password, scope, document(), rng, first.salt);
  assert.equal(first.salt, second.salt);
  assert.notEqual(first.nonce, second.nonce);
  assert.throws(() => crypto.validateSyncEnvelope({ ...first, extra: true }), /不兼容/);
  assert.throws(() => crypto.base64ToBytes('AB=='), /标准 Base64/);
  assert.throws(() => crypto.base64ToBytes('a==='));
  assert.throws(() => crypto.validateSyncPassword('short'), /至少 12/);
  let generated = false;
  await assert.rejects(crypto.encryptSyncDocument(password, scope, document(...Array.from({ length: 120 }, () => ({ ...credential({ secret: { ...secret, notes: 'n'.repeat(10000) } }), id: randomUUID() }))), async () => { generated = true; return new Uint8Array(16); }), /1 MiB/);
  assert.equal(generated, false);
});

test('three-way merge combines independent edits and explicitly blocks concurrent edits/deletes', () => {
  const original = credential();
  const changed = credential({ secret: { ...secret, password: '本机已编辑' } });
  const remoteChanged = credential({ secret: { ...secret, notes: '云端也编辑' } });
  const extra = { ...credential(), id: randomUUID() };
  const merged = model.mergeSyncDocuments(document(changed), document(original, extra), [baseline(original)]);
  assert.deepEqual(merged.records.find((record) => record.id === entryId), changed);
  assert.equal(merged.records.length, 2);
  assert.throws(() => model.mergeSyncDocuments(document(changed), document(remoteChanged), [baseline(original)]), model.AccountSyncConflict);
  assert.deepEqual(model.mergeSyncDocuments(document(changed), document(remoteChanged), [baseline(original)], 'remote').records, [remoteChanged]);
  const tombstone = { kind: 'credential', id: entryId, deleted: true, data: null };
  assert.deepEqual(model.mergeSyncDocuments(document(original), document(tombstone), [baseline(original)]).records, [tombstone]);
  assert.throws(() => model.mergeSyncDocuments(document(changed), document(tombstone), [baseline(original)]), model.AccountSyncConflict);
  assert.throws(() => model.mergeSyncDocuments(document(original), document(), [baseline(original)]), /缺少先前记录/);
});

test('separate local/cloud acknowledgement baselines preserve edits made after an upload before import', () => {
  const uploaded = credential({ secret: { ...secret, notes: '刚上传' } });
  const newer = credential({ secret: { ...secret, notes: '上传时又修改' } });
  const remoteOnly = { ...credential(), id: randomUUID() };
  const bases = [baseline(uploaded), { kind: remoteOnly.kind, id: remoteOnly.id, local_hash: null, remote_hash: model.syncFingerprint(remoteOnly) }];
  const merged = model.mergeSyncDocuments(document(newer), document(uploaded, remoteOnly), bases);
  assert.deepEqual(merged.records.find((record) => record.id === entryId), newer);
  assert.deepEqual(merged.records.find((record) => record.id === remoteOnly.id), remoteOnly);
});

// Native vault adapter uses real Node AES-GCM for these SQL tests. This tests
// application transactions/AAD, not AndroidKeyStore or iOS Keychain hardware.
function deviceVault() {
  const key = randomBytes(32);
  const calls = { encrypted: [], decrypted: [] };
  return {
    calls,
    newRecordId: randomUUID,
    async encryptAsync(id, text) {
      calls.encrypted.push(id);
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(`device-vault-test|${id}`));
      return { keyVersion: 1, ciphertext: Buffer.concat([iv, cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64') };
    },
    async decryptAsync(id, text, version) {
      calls.decrypted.push(id);
      assert.equal(version, 1);
      const data = Buffer.from(text, 'base64');
      const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      decipher.setAAD(Buffer.from(`device-vault-test|${id}`));
      decipher.setAuthTag(data.subarray(-16));
      return Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]).toString('utf8');
    },
  };
}
async function storageFixture(t) {
  const db = createDatabase(t);
  await databaseApi.migrateDatabase(db);
  const vault = deviceVault();
  const events = [];
  const credentials = await loadTypeScript('src/lib/credential-vault.ts', { '@credential-vault': { default: vault }, '@/lib/account-sync-events': { emitAccountSyncChange: (event) => events.push(event) }, './credential-binding-payload': bindingAdapter });
  const storage = await loadTypeScript('src/lib/account-sync-storage.ts', { '@credential-vault': { default: vault }, './credential-vault': credentials, './date': dates, './account-sync-model': model });
  return { db, vault, credentials, storage, events };
}

test('UUID upsert inserts absent IDs and preserves encrypted credential data and original creation time on import', async (t) => {
  const { db, credentials, storage, vault } = await storageFixture(t);
  await credentials.saveCredential(db, { id: entryId, platformName: '首次插入', categoryId: 'work', icon: 'key.fill', secret });
  assert.equal((await credentials.getCredentials(db)).length, 1);
  const snapshot = await storage.captureAccountSyncSnapshot(db);
  const imported = credential({ platformName: '来自另一台手机', createdAt: '2020-01-01T00:00:00Z' });
  const merged = document(...snapshot.document.records.filter((record) => record.kind !== 'credential'), imported);
  await storage.applyAccountSyncDocument(db, scope, 1, snapshot, merged);
  const row = await db.getFirstAsync('SELECT * FROM credential_entries WHERE id = ?', entryId);
  assert.equal(row.created_at, imported.data.createdAt);
  assert.equal(row.encrypted_payload.includes(secret.password), false);
  assert.deepEqual((await credentials.getCredential(db, entryId)).password, secret.password);
  await assert.rejects(deviceVault().decryptAsync(entryId, row.encrypted_payload, row.key_version));
  assert.ok(vault.calls.encrypted.includes(entryId));
});

test('baseline fingerprints are device-encrypted in SQLite and authenticated to their scope/kind/ID', async (t) => {
  const { db, storage } = await storageFixture(t);
  const record = credential();
  await storage.rememberAccountSyncAcknowledgement(db, scope, 1, document(record), document(record));
  const row = await db.getFirstAsync('SELECT * FROM account_sync_baselines');
  assert.equal(row.remote_hash, 'device-encrypted:v1');
  assert.equal(row.local_hash.includes(model.syncFingerprint(record)), false);
  assert.equal(row.local_hash.includes(secret.password), false);
  assert.equal((await storage.loadAccountSyncBaselines(db, scope))[0].local_hash, model.syncFingerprint(record));
  await db.runAsync('UPDATE account_sync_baselines SET id = ?', randomUUID());
  await assert.rejects(storage.loadAccountSyncBaselines(db, scope));
});

test('legacy snapshots keep v1 and explicit identities survive encrypted-only device and cloud round trips', async (t) => {
  const source = await storageFixture(t);
  const target = await storageFixture(t);
  const input = { id: entryId, platformName: 'Example', categoryId: 'work', icon: 'key.fill', secret };
  await source.credentials.saveCredential(source.db, input);
  const old = (await source.storage.captureAccountSyncSnapshot(source.db)).document;
  assert.equal(old.version, 1);
  assert.deepEqual(old.records.find(r => r.kind === 'credential').data.secret, secret);
  const bindings = [{ kind: 'wechat', value: 'synthetic_wechat' }];
  await source.credentials.saveCredential(source.db, { ...input, secret: { ...secret, password: '', bindings } });
  const { document: changed } = await source.storage.captureAccountSyncSnapshot(source.db, undefined, 'credentials-only');
  assert.equal(changed.version, 2);
  const envelope = await crypto.encryptSyncDocument(password, scope, changed, rng);
  assert.equal(envelope.version, 1);
  assert.ok(!JSON.stringify(envelope).includes(bindings[0].value));
  const downloaded = await crypto.decryptSyncDocument(password, scope, envelope);
  await target.storage.applyAccountSyncDocument(target.db, scope, 1, await target.storage.captureAccountSyncSnapshot(target.db, undefined, 'credentials-only'), downloaded);
  assert.ok(!JSON.stringify(await target.db.getAllAsync('SELECT * FROM credential_entries')).includes(bindings[0].value));
  const read = await target.credentials.getCredential(target.db, entryId);
  assert.deepEqual(read.bindings, bindings);
  assert.equal(read.password, '');
  for (const mode of ['all', 'credentials-only']) {
    const output = (await target.storage.captureAccountSyncSnapshot(target.db, undefined, mode)).document;
    assert.equal(output.version, 2);
    assert.equal(model.syncFingerprint(output.records.find(r => r.kind === 'credential')), model.syncFingerprint(downloaded.records.find(r => r.kind === 'credential')));
  }
  await target.credentials.saveCredential(target.db, { ...input, secret: { ...read, bindings: [] } });
  const cleared = (await target.storage.captureAccountSyncSnapshot(target.db, undefined, 'credentials-only')).document;
  const merged = model.mergeSyncDocuments(cleared, changed, changed.records.map(baseline));
  assert.equal(merged.version, 2, 'a once-upgraded remote document never silently downgrades');
  assert.equal(Object.hasOwn(merged.records.find(r => r.kind === 'credential').data.secret, 'bindings'), false);
});

test('reject malformed identities before import and never allow legacy writers to misinterpret bound records', () => {
  const bound = credential({ secret: { ...secret, bindings: [{ kind: 'qq', value: '12345678' }] } });
  assert.throws(() => model.validateSyncDocument(document(bound)), /绑定/);
  assert.doesNotThrow(() => model.validateSyncDocument({ version: 2, records: [bound] }));
  for (const invalid of [null, {}, [], ['x'], [{ kind: 'unsupported', value: 'x' }], [{ kind: 'qq', value: '12345678', password: 'x' }], Array(17).fill({ kind: 'qq', value: '12345678' })]) {
    assert.throws(() => model.validateSyncDocument({ version: 2, records: [credential({ secret: { ...secret, bindings: invalid } })] }), /绑定/);
  }
  assert.throws(() => model.validateSyncDocument({ version: 4, records: [] }), /不兼容/);
});

test('deletion tombstones survive sync and prevent credential resurrection', async (t) => {
  const { db, storage, credentials } = await storageFixture(t);
  await credentials.saveCredential(db, { id: entryId, platformName: '待删除', categoryId: 'work', icon: 'key.fill', secret });
  const before = await storage.captureAccountSyncSnapshot(db);
  await storage.rememberAccountSyncAcknowledgement(db, scope, 1, before.document, before.document);
  await credentials.deleteCredential(db, entryId);
  const after = await storage.captureAccountSyncSnapshot(db);
  const tombstone = after.document.records.find((record) => record.kind === 'credential');
  assert.deepEqual(tombstone, { kind: 'credential', id: entryId, deleted: true, data: null });
  const merged = model.mergeSyncDocuments(after.document, before.document, await storage.loadAccountSyncBaselines(db, scope));
  assert.equal(merged.records.find((record) => record.id === entryId).deleted, true);
  await storage.applyAccountSyncDocument(db, scope, 2, after, merged);
  assert.equal((await credentials.getCredentials(db)).length, 0);
  assert.equal((await db.getAllAsync('SELECT * FROM account_sync_deleted_credentials')).length, 1);
});

test('full task metadata uses remote identities, preserves date-only semantics and does not export fresh core defaults', async (t) => {
  const { db, storage } = await storageFixture(t);
  await db.runAsync("INSERT INTO todo_items (title, category_id, due_at, remote_id, sync_state) VALUES ('网页待办', 'work', ?, 'remote-shared', 'synced')", dates.localDueToRemote('2099-02-28'));
  const initial = await storage.captureAccountSyncSnapshot(db);
  assert.equal(initial.document.records.some((record) => record.kind === 'task'), false);
  const taskData = { notes: '完整备注', label: '生活', categoryId: 'media', isStarred: true, dueAt: '2099-02-28', coreDueAt: dates.localDueToRemote('2099-02-28'), repeatRule: 'monthly', recurrenceAnchorDueAt: '2099-01-31', recurrenceParentRemoteId: null };
  const merged = document(...initial.document.records, { kind: 'task', id: 'remote-shared', deleted: false, data: taskData });
  await storage.applyAccountSyncDocument(db, scope, 1, initial, merged);
  const row = await db.getFirstAsync("SELECT * FROM todo_items WHERE remote_id = 'remote-shared'");
  assert.equal(row.notes, taskData.notes);
  assert.equal(row.label, taskData.label);
  assert.equal(row.category_id, 'media');
  assert.equal(row.is_starred, 1);
  assert.equal(row.due_at, '2099-02-28');
  assert.equal(row.recurrence_anchor_due_at, '2099-01-31');
  assert.equal(row.repeat_rule, 'monthly');
  assert.equal(row.title, '网页待办');
  const exported = (await storage.captureAccountSyncSnapshot(db)).document.records.find((record) => record.kind === 'task');
  assert.equal(exported.id, 'remote-shared');
  assert.deepEqual(exported.data, taskData);
});

test('Atlas links survive encrypted full sync between independent devices, and unlink without a v3 downgrade', async t => {
  const a = await storageFixture(t), b = await storageFixture(t);
  const input = { title: '续订', categoryId: 'work', isStarred: false, dueAt: null };
  const { lastInsertRowId: id } = await databaseApi.insertTask(a.db, { ...input, atlasPlatform: ' Synthetic Service ' });
  await a.db.runAsync("UPDATE todo_items SET remote_id='shared-platform-task' WHERE id=?", id);
  await b.db.runAsync("INSERT INTO todo_items (title, category_id, remote_id) VALUES ('续订','work','shared-platform-task')");
  const first = (await a.storage.captureAccountSyncSnapshot(a.db)).document;
  const record = first.records.find(r => r.kind === 'task');
  assert.equal(first.version, 3);
  assert.equal(record.data.atlasPlatform, 'Synthetic Service');
  for (const version of [1,2]) assert.throws(() => model.validateSyncDocument({ ...first, version }), /关联平台/);
  for (const invalid of ['', ' padded', null, { id: 'no' }, 'x'.repeat(121)]) {
    assert.throws(() => model.validateSyncDocument({ version: 3, records: [{ ...record, data: { ...record.data, atlasPlatform: invalid } }] }), /关联平台/);
  }
  const envelope = await crypto.encryptSyncDocument(password, scope, first, rng);
  assert.equal(JSON.stringify(envelope).includes(record.data.atlasPlatform), false);
  const downloaded = await crypto.decryptSyncDocument(password, scope, envelope);
  await b.storage.applyAccountSyncDocument(b.db, scope, 1, await b.storage.captureAccountSyncSnapshot(b.db), downloaded);
  assert.equal((await databaseApi.getTasks(b.db))[0].atlasPlatform, record.data.atlasPlatform);
  await databaseApi.updateTask(a.db, { ...input, id, atlasPlatform: null });
  const cleared = (await a.storage.captureAccountSyncSnapshot(a.db)).document;
  const merged = model.mergeSyncDocuments(cleared, downloaded, downloaded.records.map(baseline));
  assert.equal(merged.version, 3);
  assert.equal('atlasPlatform' in merged.records.find(r => r.kind === 'task').data, false);
  await b.storage.applyAccountSyncDocument(b.db, scope, 2, await b.storage.captureAccountSyncSnapshot(b.db), merged);
  assert.equal((await databaseApi.getTasks(b.db))[0].atlasPlatform, null);
});

test('new local edits abort stale imports and a transaction failure rolls back all imported rows', async (t) => {
  const { db, storage, credentials } = await storageFixture(t);
  const snapshot = await storage.captureAccountSyncSnapshot(db);
  await databaseApi.insertTask(db, { title: '同步中新增', categoryId: 'work', isStarred: true, dueAt: null });
  await assert.rejects(storage.applyAccountSyncDocument(db, scope, 1, snapshot, document(...snapshot.document.records, credential())), storage.LocalAccountSyncChanged);
  assert.equal((await credentials.getCredentials(db)).length, 0);
  const fresh = await storage.captureAccountSyncSnapshot(db);
  await db.execAsync("CREATE TRIGGER fail_import BEFORE INSERT ON credential_entries BEGIN SELECT RAISE(ABORT, 'forced import rollback'); END;");
  const category = { kind: 'credential-category', id: 'custom-new', deleted: false, data: { name: '新分类', color: '#000', tint: '#fff', icon: 'key', sortOrder: 9 } };
  await assert.rejects(storage.applyAccountSyncDocument(db, scope, 1, fresh, document(...fresh.document.records, category, credential({ categoryId: 'custom-new' }))), /forced import rollback/);
  assert.equal(await db.getFirstAsync("SELECT * FROM credential_categories WHERE id='custom-new'"), null);
  assert.equal((await db.getAllAsync('SELECT * FROM credential_entries')).length, 0);
});

test('all-day raw dates survive China-to-US metadata import and later core refresh/title edits without shifting UTC', async (t) => {
  const originalZone = process.env.TZ;
  t.after(() => { if (originalZone === undefined) delete process.env.TZ; else process.env.TZ = originalZone; });
  process.env.TZ = 'Asia/Shanghai';
  const source = await storageFixture(t);
  await databaseApi.insertTask(source.db, { title: '跨时区全天待办', notes: '保留', categoryId: 'work', isStarred: true, dueAt: '2099-11-06', repeatRule: 'monthly' });
  await source.db.runAsync("UPDATE todo_items SET remote_id='shared-date', sync_state='synced'");
  const sourceSnapshot = await source.storage.captureAccountSyncSnapshot(source.db);
  const exported = sourceSnapshot.document.records.find((record) => record.kind === 'task');
  assert.equal(exported.data.coreDueAt, '2099-11-05T16:00:00.000Z');
  process.env.TZ = 'America/Los_Angeles';
  const destination = await storageFixture(t);
  await destination.db.runAsync("INSERT INTO todo_items (title, category_id, remote_id, due_at, metadata_core_due_at, sync_state) VALUES ('跨时区全天待办', 'work', 'shared-date', ?, ?, 'synced')", exported.data.coreDueAt, exported.data.coreDueAt);
  const before = await destination.storage.captureAccountSyncSnapshot(destination.db);
  await destination.storage.applyAccountSyncDocument(destination.db, scope, 1, before, sourceSnapshot.document);
  let row = await destination.db.getFirstAsync("SELECT * FROM todo_items WHERE remote_id='shared-date'");
  assert.equal(row.due_at, '2099-11-06');
  assert.equal(row.metadata_core_due_at, '2099-11-05T16:00:00.000Z');
  const coordinator = await loadTypeScript('src/lib/sync-coordinator.ts');
  const coreRequests = [];
  const remote = { id: 'shared-date', customer_id: null, customer_name: null, title: '跨时区全天待办', due_at: exported.data.coreDueAt, status: 'open', created_at: '2026-10-28', completed_at: null };
  const core = await loadTypeScript('src/lib/task-sync.ts', {
    '@/lib/date': dates, '@/lib/sync-coordinator': coordinator,
    '@/lib/workspace-api': { loadWorkspaceSession: async () => ({ baseUrl: 'https://workspace.example/' }), workspaceJson: async (path, init = {}) => {
      if (path === '/api/mobile-sync') return { scope };
      if (!init.method) return { items: [remote], nextCursor: null };
      const body = JSON.parse(init.body);
      coreRequests.push(body);
      return { task: { ...remote, title: body.title, due_at: body.dueAt } };
    } },
  });
  await core.syncWorkspaceTasks(destination.db);
  row = await destination.db.getFirstAsync("SELECT * FROM todo_items WHERE remote_id='shared-date'");
  assert.equal(row.due_at, '2099-11-06');
  await databaseApi.updateTask(destination.db, { id: row.id, title: '只改标题', notes: '保留', categoryId: 'work', isStarred: true, dueAt: '2099-11-06', repeatRule: 'monthly' });
  await core.syncWorkspaceTasks(destination.db);
  assert.equal(coreRequests[0].dueAt, '2099-11-05T16:00:00.000Z');
  assert.equal((await destination.storage.captureAccountSyncSnapshot(destination.db)).document.records.find((record) => record.kind === 'task').data.dueAt, '2099-11-06');
});

test('version-7 migration resumes after adding metadata_initialized without marking existing iPhone data', async (t) => {
  const { db, storage } = await storageFixture(t);
  await db.runAsync("INSERT INTO todo_items (title, notes, category_id, is_starred, remote_id, metadata_initialized) VALUES ('已有iPhone资料', '不能丢失的备注', 'work', 1, 'legacy-remote', 0)");
  await db.execAsync('PRAGMA user_version = 6;');
  await databaseApi.migrateDatabase(db);
  const row = await db.getFirstAsync("SELECT * FROM todo_items WHERE remote_id='legacy-remote'");
  assert.equal(row.metadata_initialized, 1);
  assert.equal(row.notes, '不能丢失的备注');
  assert.equal((await storage.captureAccountSyncSnapshot(db)).document.records.find((record) => record.kind === 'task').data.notes, row.notes);
});

test('legacy core sync checks bound account before uploading and binds every request to its captured session', async (t) => {
  const { db } = await storageFixture(t);
  await databaseApi.insertTask(db, { title: '不能发给B账号的待办', categoryId: 'work', isStarred: false, dueAt: null });
  await db.runAsync("INSERT INTO app_metadata (key, value) VALUES ('account-sync.bound-scope', ?)", scope);
  const coordinator = await loadTypeScript('src/lib/sync-coordinator.ts');
  const session = { baseUrl: 'https://workspace.example/', dispatchToken: 'dispatch-a', deviceToken: 'device-a' };
  const requests = [];
  let returnedScope = 'b'.repeat(64);
  const core = await loadTypeScript('src/lib/task-sync.ts', {
    '@/lib/date': dates, '@/lib/sync-coordinator': coordinator,
    '@/lib/workspace-api': {
      loadWorkspaceSession: async () => session,
      workspaceJson: async (path, init = {}, capturedSession) => {
        requests.push({ path, method: init.method ?? 'GET', captured: { ...capturedSession } });
        if (path === '/api/mobile-sync') return { scope: returnedScope };
        if (!init.method) { session.deviceToken = 'device-b'; return { items: [], nextCursor: null }; }
        const body = JSON.parse(init.body);
        return { task: { id: 'new-task', title: body.title, due_at: null, status: 'open' } };
      },
    },
  });
  await assert.rejects(core.syncWorkspaceTasks(db), /另一账号/);
  assert.deepEqual(requests.map((request) => request.path), ['/api/mobile-sync']);
  requests.length = 0;
  returnedScope = scope;
  await core.syncWorkspaceTasks(db);
  assert.equal(requests.find((request) => request.method === 'POST').captured.deviceToken, 'device-a');
});

test('basic-only first sync binds scope before writes even without a shared password, then blocks a different account', async (t) => {
  const { db } = await storageFixture(t);
  await databaseApi.insertTask(db, { title: '仅使用基础同步的记录', categoryId: 'work', isStarred: true, dueAt: null });
  const coordinator = await loadTypeScript('src/lib/sync-coordinator.ts');
  let owner = scope;
  const requests = [];
  const core = await loadTypeScript('src/lib/task-sync.ts', {
    '@/lib/date': dates, '@/lib/sync-coordinator': coordinator,
    '@/lib/workspace-api': {
      loadWorkspaceSession: async () => ({ baseUrl: 'https://workspace.example/', dispatchToken: 'dispatch', deviceToken: 'device' }),
      workspaceJson: async (path, init = {}) => {
        requests.push({ path, method: init.method ?? 'GET' });
        if (path === '/api/mobile-sync') return { scope: owner };
        if (!init.method) return { items: [], nextCursor: null };
        assert.equal((await db.getFirstAsync("SELECT value FROM app_metadata WHERE key='account-sync.bound-scope'")).value, scope);
        return { task: { id: 'basic-remote', title: JSON.parse(init.body).title, due_at: null, status: 'open' } };
      },
    },
  });
  await core.syncWorkspaceTasks(db);
  assert.equal((await db.getFirstAsync("SELECT value FROM app_metadata WHERE key='account-sync.bound-scope'")).value, scope);
  requests.length = 0;
  owner = 'b'.repeat(64);
  await assert.rejects(core.syncWorkspaceTasks(db), /另一账号/);
  assert.deepEqual(requests, [{ path: '/api/mobile-sync', method: 'GET' }]);
});

test('lock/session guards interrupt individual vault decrypts and prevent re-encryption writes', async (t) => {
  const { db, storage, credentials, vault } = await storageFixture(t);
  for (let index = 0; index < 2; index += 1) await credentials.saveCredential(db, { id: randomUUID(), platformName: '私密', categoryId: 'work', icon: 'key.fill', secret });
  const before = vault.calls.decrypted.length;
  const guard = async () => { if (vault.calls.decrypted.length > before) throw new Error('locked'); };
  await assert.rejects(storage.captureAccountSyncSnapshot(db, guard), /locked/);
  assert.equal(vault.calls.decrypted.length, before + 1, 'second credential is not decrypted after locking');
  const snapshot = await storage.captureAccountSyncSnapshot(db);
  const encryptedBefore = vault.calls.encrypted.length;
  await assert.rejects(storage.applyAccountSyncDocument(db, scope, 1, snapshot, document(...snapshot.document.records, { ...credential(), id: randomUUID() }), async () => { if (vault.calls.encrypted.length > encryptedBefore) throw new Error('locked'); }), /locked/);
  assert.equal((await db.getAllAsync('SELECT * FROM credential_entries')).length, 2);
});

test('two different next-occurrence IDs for the same parent report a clear conflict without deleting either', async (t) => {
  const { db, storage } = await storageFixture(t);
  for (const id of ['parent', 'child-a', 'child-b']) await db.runAsync("INSERT INTO todo_items (title, category_id, remote_id) VALUES (?, 'work', ?)", id, id);
  const snapshot = await storage.captureAccountSyncSnapshot(db);
  const data = { notes: null, label: null, categoryId: 'work', isStarred: false, dueAt: null, repeatRule: 'none', recurrenceAnchorDueAt: null, recurrenceParentRemoteId: 'parent' };
  await assert.rejects(storage.applyAccountSyncDocument(db, scope, 1, snapshot, document(...snapshot.document.records, ...['child-a', 'child-b'].map((id) => ({ kind: 'task', id, deleted: false, data })))), /两台手机生成了不同的下一期/);
  assert.equal((await db.getAllAsync('SELECT * FROM todo_items')).length, 3);
});

// Narrow transport/lifecycle fixtures exercise actual controller control flow;
// encryption correctness above is tested with real algorithms, independently.
async function controllerFixture(t, patch = {}) {
  const state = {
    session: { baseUrl: 'https://workspace.example/', dispatchToken: 'dispatch-a', deviceToken: 'device-a' },
    unlocked: true, requests: [], stored: new Map(), imports: 0, captures: 0, encrypts: 0,
    bound: null, knownRevision: 0, cloud: { scope, revision: 0, envelope: null, updatedAt: null },
    remoteDocument: document(), localDocument: document(credential()), putStatuses: [], events: [],
    ...patch,
  };
  const platform = { currentState: 'active', addEventListener: () => ({ remove() {} }) };
  state.platform = platform;
  state.stored.set(`account-sync.password.${scope}`, JSON.stringify({ current: password }));
  const envelopePasswords = new Map();
  let nonceCounter = 0;
  const mockCrypto = {
    ...crypto,
    async encryptSyncDocument(pw, account, doc, random = rng, salt) {
      state.encrypts += 1;
      await state.onEncrypt?.();
      if (state.realCrypto) {
        const envelope = await crypto.encryptSyncDocument(pw, account, doc, random, salt);
        state.uploadedDocument = doc;
        return envelope;
      }
      const envelope = { version: 1, kdf: 'pbkdf2-sha256', iterations: 310000, salt: Buffer.alloc(16).toString('base64'), nonce: Buffer.alloc(12, ++nonceCounter).toString('base64'), ciphertext: Buffer.alloc(16, nonceCounter).toString('base64') };
      envelopePasswords.set(envelope.ciphertext, pw);
      state.uploadedDocument = doc;
      return envelope;
    },
    async decryptSyncDocument(pw, account, envelope) {
      await state.onDecrypt?.();
      if (state.realCrypto) return crypto.decryptSyncDocument(pw, account, envelope);
      if (pw !== (envelopePasswords.get(envelope.ciphertext) ?? password)) throw new Error('同步密码不正确');
      return state.remoteDocument;
    },
  };
  state.makeEnvelope = async (pw = password) => mockCrypto.encryptSyncDocument(pw, scope, state.remoteDocument);
  const actualFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    state.requests.push({ url: String(url), ...init });
    if (init.method === 'PUT') {
      const code = state.putStatuses.shift() ?? 200;
      if (code !== 200) return new Response('{}', { status: code });
      const body = JSON.parse(init.body);
      state.cloud = { scope, revision: body.expectedRevision + 1, envelope: body.envelope, updatedAt: '2026-10-28T12:00:00Z' };
      state.remoteDocument = state.uploadedDocument;
      if (state.losePutResponse) { state.losePutResponse = false; throw new Error('response lost'); }
      return Response.json({ revision: state.cloud.revision, updatedAt: state.cloud.updatedAt });
    }
    if (state.getStatus) return new Response('{}', { status: state.getStatus });
    return Response.json(state.cloud);
  };
  t.after(() => { globalThis.fetch = actualFetch; });
  class ApiError extends Error { constructor(message, status) { super(message); this.status = status; } }
  const api = await loadTypeScript('src/lib/account-sync.ts', {
    'expo-crypto': { getRandomBytesAsync: rng },
    'expo-secure-store': { WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'device-only', getItemAsync: async (key) => state.stored.get(key) ?? null, setItemAsync: async (key, value) => { state.stored.set(key, value); }, deleteItemAsync: async (key) => { state.stored.delete(key); } },
    'react-native': { AppState: platform },
    './account-sync-crypto': mockCrypto, './account-sync-model': model,
    './account-sync-kdf': { deriveSyncKey: async (bytes, salt) => new Uint8Array(pbkdf2Sync(bytes, salt, 310000, 32, 'sha256')) },
    './account-sync-events': { emitAccountSyncChange: (event) => state.events.push(event) },
    './face-id-session': { loadValidFaceIdSession: async () => state.unlocked ? Date.now() + 60000 : null },
    './task-sync': { syncWorkspaceTasks: async () => { await state.onCore?.(); } },
    './workspace-api': { WorkspaceApiError: ApiError, loadWorkspaceSession: async () => state.session ? { ...state.session } : null,
      workspaceAuthHeaders: (session) => { state.onHeaders?.(); return { 'OAI-Sites-Authorization': `Bearer ${session.dispatchToken}`, 'X-Workspace-Device-Token': session.deviceToken }; } },
    './account-sync-storage': state.storageAdapter ?? {
      LocalAccountSyncChanged: class LocalAccountSyncChanged extends Error {},
      getAccountSyncBoundScope: async () => state.bound,
      bindAccountSyncScope: async (db, owner, guard) => { await guard(); if (state.bound && state.bound !== owner) throw new Error('另一账号'); state.bound = owner; await guard(); },
      getAccountSyncKnownRevision: async () => state.knownRevision,
      loadAccountSyncBaselines: async () => [],
      captureAccountSyncSnapshot: async (db, guard) => { await guard(); state.captures += 1; return { revision: 0, document: state.localDocument, taskRows: [] }; },
      rememberAccountSyncAcknowledgement: async (db, owner, revision, local, merged, guard) => { await guard(); },
      applyAccountSyncDocument: async (db, owner, revision, snapshot, merged, guard) => { await guard(); state.imports += 1; },
    },
  });
  return { state, api, db: state.database ?? {} };
}

test('captured identity binds PUT auth even if pairing changes immediately after the final guard', async (t) => {
  const { state, api, db } = await controllerFixture(t);
  let headers = 0;
  state.onHeaders = () => { if (++headers === 2) state.session = { baseUrl: 'https://other.example/', dispatchToken: 'dispatch-b', deviceToken: 'device-b' }; };
  await assert.rejects(api.syncAccountData(db), /凭证已变化/);
  const put = state.requests.find((request) => request.method === 'PUT');
  assert.ok(put);
  assert.equal(put.url, 'https://workspace.example/api/mobile-sync');
  assert.equal(put.headers['X-Workspace-Device-Token'], 'device-a');
  assert.equal(put.headers['OAI-Sites-Authorization'], 'Bearer dispatch-a');
  assert.equal(state.imports, 0);
});

for (const code of [401, 404, 500]) test(`GET ${code} is an error, never an empty vault or an upload`, async (t) => {
  const { state, api, db } = await controllerFixture(t, { getStatus: code });
  await assert.rejects(api.syncAccountData(db));
  assert.equal(state.requests.some((request) => request.method === 'PUT'), false);
  assert.equal(state.captures, 0);
});

test('wrong password, another bound account and cloud rollback never overwrite cloud/local data', async (t) => {
  const fixture = await controllerFixture(t);
  fixture.state.cloud = { scope, revision: 1, envelope: await fixture.state.makeEnvelope(newPassword), updatedAt: '2026-10-28' };
  await assert.rejects(fixture.api.syncAccountData(fixture.db), /密码不正确/);
  assert.equal(fixture.state.imports, 0);
  assert.equal(fixture.state.requests.some((request) => request.method === 'PUT'), false);
  fixture.state.bound = 'b'.repeat(64);
  await assert.rejects(fixture.api.syncAccountData(fixture.db), /另一账号/);
  fixture.state.bound = null;
  fixture.state.knownRevision = 3;
  await assert.rejects(fixture.api.syncAccountData(fixture.db), /回退/);
});

test('configuring a wrong shared password preserves the previously saved password and never resets cloud data', async (t) => {
  const { state, api, db } = await controllerFixture(t);
  state.cloud = { scope, revision: 1, envelope: await state.makeEnvelope(), updatedAt: '2026-10-28' };
  const before = state.stored.get(`account-sync.password.${scope}`);
  await assert.rejects(api.configureAccountSyncPassword(db, newPassword), /密码不正确/);
  assert.equal(state.stored.get(`account-sync.password.${scope}`), before);
  assert.equal(state.requests.some((request) => request.method === 'PUT'), false);
  assert.equal(state.imports, 0);
});

test('unpaired or locked devices do not request cloud data or read the credential snapshot', async (t) => {
  const { state, api, db } = await controllerFixture(t, { session: null });
  await api.syncAccountData(db);
  assert.equal(api.getAccountSyncStatus().phase, 'unpaired');
  assert.equal(state.requests.length, 0);
  state.session = { baseUrl: 'https://workspace.example/', dispatchToken: 'dispatch-a', deviceToken: 'device-a' };
  state.unlocked = false;
  await api.syncAccountData(db);
  assert.equal(api.getAccountSyncStatus().phase, 'paused');
  assert.equal(state.requests.length, 0);
  assert.equal(state.captures, 0);
});

test('CAS conflict retries at most three times and ordinary network failures are not blindly retried', async (t) => {
  const { state, api, db } = await controllerFixture(t, { putStatuses: [409, 409, 409] });
  await assert.rejects(api.syncAccountData(db), /正在修改资料/);
  assert.equal(state.requests.filter((request) => request.method === 'PUT').length, 3);
  assert.equal(state.imports, 0);
});

test('locking during cloud decryption stops before any local credential snapshot/decrypt', async (t) => {
  const { state, api, db } = await controllerFixture(t);
  state.cloud = { scope, revision: 1, envelope: await state.makeEnvelope(), updatedAt: '2026-10-28' };
  state.onDecrypt = async () => { state.unlocked = false; };
  await assert.rejects(api.syncAccountData(db), /解锁/);
  assert.equal(state.captures, 0);
  assert.equal(state.imports, 0);
});

test('forgetting a pending rotation during PBKDF2 cannot restore the forgotten password or upload with it', async (t) => {
  const { state, api, db } = await controllerFixture(t);
  state.stored.set(`account-sync.password.${scope}`, JSON.stringify({ current: password, pending: newPassword }));
  state.cloud = { scope, revision: 1, envelope: await state.makeEnvelope(newPassword), updatedAt: '2026-10-28' };
  let entered;
  let release;
  const entering = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  state.onDecrypt = async () => { entered(); await gate; };
  const running = api.syncAccountData(db);
  const failure = assert.rejects(running, /密码设置已变化/);
  await entering;
  await api.forgetAccountSyncPassword();
  release();
  await failure;
  assert.equal(state.stored.has(`account-sync.password.${scope}`), false);
  assert.equal(state.requests.some((request) => request.method === 'PUT'), false);
  assert.equal(state.captures, 0);
  assert.equal(api.getAccountSyncStatus().configured, false);
});

test('lost rotation response is recovered using staged password on the next authenticated GET', async (t) => {
  const { state, api, db } = await controllerFixture(t);
  state.cloud = { scope, revision: 1, envelope: await state.makeEnvelope(), updatedAt: '2026-10-28' };
  state.remoteDocument = state.localDocument;
  state.losePutResponse = true;
  await assert.rejects(api.changeAccountSyncPassword(db, newPassword), /网络中断/);
  const staged = JSON.parse(state.stored.get(`account-sync.password.${scope}`));
  assert.equal(staged.current, password);
  assert.equal(staged.pending, newPassword);
  await api.syncAccountData(db);
  assert.deepEqual(JSON.parse(state.stored.get(`account-sync.password.${scope}`)), { current: newPassword });
  assert.equal(api.getAccountSyncStatus().phase, 'ready');
});

const remoteTaskRecord = () => ({ kind: 'task', id: 'task-kept-remotely', deleted: false, data: {
  notes: '远端任务备注', label: '保留', categoryId: 'work', isStarred: true, dueAt: '2099-10-29',
  repeatRule: 'none', recurrenceAnchorDueAt: null, recurrenceParentRemoteId: null, compatibleExtra: 'preserve-extra-field',
} });

test('full sync promotes v1 only for explicit bindings and remains v2 after the last unlink', async (t) => {
  const fixture = await storageFixture(t);
  const input = { id: entryId, platformName: 'Atlas', categoryId: 'work', icon: 'key.fill', secret };
  await fixture.credentials.saveCredential(fixture.db, input);
  const { state, api, db } = await controllerFixture(t, { database: fixture.db, storageAdapter: fixture.storage });
  await api.syncAccountData(db);
  assert.equal(state.remoteDocument.version, 1);
  const bindings = [{ kind: 'qq', value: '12345678' }];
  await fixture.credentials.saveCredential(fixture.db, { ...input, secret: { ...secret, bindings } });
  await api.syncAccountData(db);
  assert.equal(state.remoteDocument.version, 2);
  assert.deepEqual(state.remoteDocument.records.find(r => r.kind === 'credential').data.secret.bindings, bindings);
  await fixture.credentials.saveCredential(fixture.db, input);
  await api.syncCredentialVault(db);
  assert.equal(state.remoteDocument.version, 2);
  assert.equal(Object.hasOwn(state.remoteDocument.records.find(r => r.kind === 'credential').data.secret, 'bindings'), false);
  const writes = state.requests.filter(r => r.method === 'PUT').length;
  await api.syncAccountData(db);
  assert.equal(state.requests.filter(r => r.method === 'PUT').length, writes);
});

test('core failure syncs credentials with real crypto/SQLite while preserving remote tasks and unrelated damaged baselines', async (t) => {
  const fixture = await storageFixture(t);
  const boundSecret = { ...secret, bindings: [{ kind: 'email', value: 'atlas@example.test' }] };
  await fixture.credentials.saveCredential(fixture.db, { id: entryId, platformName: '独立密码库', categoryId: 'work', icon: 'key.fill', secret: boundSecret });
  await fixture.db.runAsync("INSERT INTO todo_items (title, category_id, remote_id, due_at, metadata_initialized) VALUES ('无关待办', 'work', 'task-kept-remotely', 'not-a-date', 1)");
  await fixture.db.runAsync("INSERT INTO account_sync_baselines (scope, kind, id, local_hash, remote_hash) VALUES (?, 'task', 'task-kept-remotely', 'unrelated-damaged-baseline', 'old-format')", scope);
  const tasksBefore = await fixture.db.getAllAsync('SELECT * FROM todo_items');
  const taskBaselinesBefore = await fixture.db.getAllAsync("SELECT * FROM account_sync_baselines WHERE kind='task'");
  const remoteTask = remoteTaskRecord();
  const { state, api, db } = await controllerFixture(t, { database: fixture.db, storageAdapter: fixture.storage, realCrypto: true, remoteDocument: document(remoteTask), onCore: async () => { throw new Error('synthetic unrelated task failure'); } });
  state.cloud = { scope, revision: 1, envelope: await state.makeEnvelope(), updatedAt: '2026-10-29' };
  await api.syncAccountData(db);
  const decoded = await crypto.decryptSyncDocument(password, scope, state.cloud.envelope);
  assert.deepEqual(decoded.records.find((record) => record.kind === 'task'), remoteTask);
  assert.equal(decoded.version, 2);
  assert.deepEqual(decoded.records.find((record) => record.kind === 'credential').data.secret, boundSecret);
  assert.deepEqual(await fixture.db.getAllAsync('SELECT * FROM todo_items'), tasksBefore);
  assert.deepEqual(await fixture.db.getAllAsync("SELECT * FROM account_sync_baselines WHERE kind='task'"), taskBaselinesBefore);
  assert.equal(api.getAccountSyncStatus().phase, 'partial');
  assert.match(api.getAccountSyncStatus().message, /密码库已同步.*基础待办未完成/);
  assert.ok(api.getAccountSyncStatus().lastVaultSyncedAt);
  assert.equal(api.getAccountSyncStatus().lastSyncedAt, null);
  const writes = state.requests.filter((request) => request.method === 'PUT').length;
  await api.syncCredentialVault(db);
  assert.equal(state.requests.filter((request) => request.method === 'PUT').length, writes, 'unchanged subset does not continually upload due to record ordering');
  assert.deepEqual(await fixture.db.getAllAsync("SELECT * FROM account_sync_baselines WHERE kind='task'"), taskBaselinesBefore);
});

test('two real SQLite device vaults exchange edits, resolve only credential conflicts, and propagate deletion tombstones', async (t) => {
  const first = await storageFixture(t);
  const second = await storageFixture(t);
  const byDatabase = new Map([[first.db, first.storage], [second.db, second.storage]]);
  const routedStorage = { LocalAccountSyncChanged: first.storage.LocalAccountSyncChanged };
  for (const name of ['getAccountSyncBoundScope', 'bindAccountSyncScope', 'getAccountSyncKnownRevision', 'loadAccountSyncBaselines', 'captureAccountSyncSnapshot', 'rememberAccountSyncAcknowledgement', 'applyAccountSyncDocument']) {
    routedStorage[name] = (database, ...args) => byDatabase.get(database)[name](database, ...args);
  }
  await first.credentials.saveCredential(first.db, { id: entryId, platformName: '原手机', categoryId: 'work', icon: 'key.fill', secret });
  const { api } = await controllerFixture(t, { storageAdapter: routedStorage, realCrypto: true, onCore: async () => { throw new Error('credential-only must not call core'); } });
  await api.syncCredentialVault(first.db);
  await api.syncCredentialVault(second.db);
  assert.equal((await second.credentials.getCredential(second.db, entryId)).password, secret.password);
  const firstCiphertext = await first.db.getFirstAsync('SELECT encrypted_payload FROM credential_entries WHERE id = ?', entryId);
  await assert.rejects(second.vault.decryptAsync(entryId, firstCiphertext.encrypted_payload, 1));
  const save = (device, value) => device.credentials.saveCredential(device.db, { id: entryId, platformName: '同步测试', categoryId: 'work', icon: 'key.fill', secret: { ...secret, password: value } });
  await save(second, 'second-device-updated');
  await api.syncCredentialVault(second.db);
  await api.syncCredentialVault(first.db);
  assert.equal((await first.credentials.getCredential(first.db, entryId)).password, 'second-device-updated');
  await save(first, 'first-concurrent');
  await save(second, 'second-concurrent');
  await api.syncCredentialVault(first.db);
  await assert.rejects(api.syncCredentialVault(second.db), model.AccountSyncConflict);
  assert.equal((await second.credentials.getCredential(second.db, entryId)).password, 'second-concurrent');
  const context = api.getAccountSyncStatus().conflictContext;
  assert.ok(Object.isFrozen(context));
  assert.ok(Object.isFrozen(context.conflictKeys));
  await api.syncCredentialVault(second.db, 'remote', context);
  assert.equal((await second.credentials.getCredential(second.db, entryId)).password, 'first-concurrent');
  await first.credentials.deleteCredential(first.db, entryId);
  await api.syncCredentialVault(first.db);
  await api.syncCredentialVault(second.db);
  assert.equal(await second.credentials.getCredential(second.db, entryId), null);
  assert.equal((await second.db.getAllAsync('SELECT id FROM account_sync_deleted_credentials')).length, 1);
});

test('credential-only storage enforces the boundary even when passed a full document accidentally', async (t) => {
  const { db, storage } = await storageFixture(t);
  await db.runAsync("INSERT INTO todo_items (title, category_id, remote_id, notes, metadata_initialized) VALUES ('本机任务', 'work', 'task-kept-remotely', '本机备注', 1)");
  const full = await storage.captureAccountSyncSnapshot(db);
  await storage.rememberAccountSyncAcknowledgement(db, scope, 1, full.document, full.document);
  const beforeRows = await db.getAllAsync('SELECT * FROM todo_items');
  const beforeBaselines = await db.getAllAsync("SELECT * FROM account_sync_baselines WHERE kind IN ('task','todo-category')");
  const snapshot = await storage.captureAccountSyncSnapshot(db, undefined, 'credentials-only');
  assert.equal(snapshot.taskRows.length, 0);
  assert.ok(snapshot.document.records.every((record) => record.kind.startsWith('credential')));
  const misleadingFull = document(...snapshot.document.records, remoteTaskRecord(), credential());
  await storage.rememberAccountSyncAcknowledgement(db, scope, 2, snapshot.document, misleadingFull, undefined, 'credentials-only');
  await storage.applyAccountSyncDocument(db, scope, 2, snapshot, misleadingFull);
  assert.deepEqual(await db.getAllAsync('SELECT * FROM todo_items'), beforeRows);
  assert.deepEqual(await db.getAllAsync("SELECT * FROM account_sync_baselines WHERE kind IN ('task','todo-category')"), beforeBaselines);
});

for (const code of [401, 403]) test(`core identity failure ${code} never falls back to password upload`, async (t) => {
  const { state, api, db } = await controllerFixture(t, { onCore: async () => { const error = new Error('synthetic identity failure'); error.status = code; throw error; } });
  await assert.rejects(api.syncAccountData(db), /identity failure/);
  assert.equal(state.requests.length, 0);
  assert.equal(state.captures, 0);
});

test('independent credential sync still stops on wrong password, wrong account, lock and changed session', async (t) => {
  const { state, api, db } = await controllerFixture(t);
  state.cloud = { scope, revision: 1, envelope: await state.makeEnvelope(newPassword), updatedAt: '2026-10-29' };
  await assert.rejects(api.syncCredentialVault(db), /密码不正确/);
  state.bound = 'b'.repeat(64);
  await assert.rejects(api.syncCredentialVault(db), /另一账号/);
  state.bound = null;
  state.unlocked = false;
  const requests = state.requests.length;
  await api.syncCredentialVault(db);
  assert.equal(state.requests.length, requests);
  state.unlocked = true;
  state.cloud.envelope = await state.makeEnvelope();
  state.onDecrypt = async () => { state.session = { ...state.session, deviceToken: 'changed-device' }; };
  await assert.rejects(api.syncCredentialVault(db), /凭证已变化/);
  assert.equal(state.captures, 0);
  assert.equal(state.requests.some((request) => request.method === 'PUT'), false);
});

test('pending full sync is not replaced or starved by narrow automatic requests', async (t) => {
  let entered, release;
  const entering = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  let coreCalls = 0;
  const { state, api, db } = await controllerFixture(t, { onCore: async () => { coreCalls += 1; } });
  state.onEncrypt = async () => { entered(); await gate; };
  const narrow = api.syncCredentialVault(db);
  await entering;
  const full = api.syncAccountData(db);
  const laterNarrow = api.syncCredentialVault(db);
  release();
  await Promise.all([narrow, full, laterNarrow]);
  assert.equal(coreCalls, 1);
  assert.equal(api.getAccountSyncStatus().phase, 'ready');
  assert.ok(api.getAccountSyncStatus().lastSyncedAt);
});

test('missing local password explains existing ciphertext and later full failure retains proven vault success time', async (t) => {
  const { state, api, db } = await controllerFixture(t);
  state.cloud = { scope, revision: 1, envelope: await state.makeEnvelope(), updatedAt: '2026-10-29' };
  state.stored.clear();
  await api.syncCredentialVault(db);
  assert.equal(api.getAccountSyncStatus().phase, 'disabled');
  assert.match(api.getAccountSyncStatus().message, /云端已有加密资料.*原同步密码/);
  assert.equal(state.captures, 0);
  state.stored.set(`account-sync.password.${scope}`, JSON.stringify({ current: password }));
  await api.syncCredentialVault(db);
  const lastVault = api.getAccountSyncStatus().lastVaultSyncedAt;
  state.onCore = async () => { const error = new Error('synthetic auth failure'); error.status = 401; throw error; };
  await assert.rejects(api.syncAccountData(db));
  assert.equal(api.getAccountSyncStatus().phase, 'error');
  assert.equal(api.getAccountSyncStatus().lastVaultSyncedAt, lastVault);
  assert.equal(api.getAccountSyncStatus().lastSyncedAt, null);
});

async function conflictedController(t, patch = {}) {
  const fixture = await controllerFixture(t, { remoteDocument: document(credential({ secret: { ...secret, password: 'remote-conflicting-value' } })), ...patch });
  fixture.state.cloud = { scope, revision: 1, envelope: await fixture.state.makeEnvelope(), updatedAt: '2026-10-29' };
  await assert.rejects(fixture.api.syncCredentialVault(fixture.db), model.AccountSyncConflict);
  fixture.context = fixture.api.getAccountSyncStatus().conflictContext;
  assert.ok(Object.isFrozen(fixture.context));
  assert.ok(Object.isFrozen(fixture.context.conflictKeys));
  return fixture;
}

test('unchanged conflict confirmation is bound to the displayed account/revision/mode/records and can resolve', async (t) => {
  const { state, api, db, context } = await conflictedController(t);
  assert.equal(context.scope, scope);
  assert.equal(context.cloudRevision, 1);
  assert.equal(context.mode, 'credentials-only');
  assert.deepEqual(context.conflictKeys, [`credential:${entryId}`]);
  await api.syncCredentialVault(db, 'local', context);
  assert.equal(state.uploadedDocument.records.find((record) => record.kind === 'credential').data.secret.password, secret.password);
  assert.equal(api.getAccountSyncStatus().conflictContext, null);
  assert.equal(api.getAccountSyncStatus().phase, 'partial');
});

for (const change of ['remote-revision', 'local-record', 'conflict-keys', 'mode']) test(`stale conflict confirmation stops instead of applying old choice after ${change} changes`, async (t) => {
  const secondLocal = { ...credential({ secret: { ...secret, password: 'local-second' } }), id: 'second-record' };
  const fixture = await conflictedController(t, change === 'conflict-keys' ? {
    localDocument: document(credential(), secondLocal),
    remoteDocument: document(credential({ secret: { ...secret, password: 'remote-conflicting-value' } }), secondLocal),
  } : {});
  const { state, api, db, context } = fixture;
  if (change === 'remote-revision') state.cloud = { ...state.cloud, revision: 2 };
  if (change === 'local-record') state.localDocument = document(credential({ secret: { ...secret, password: 'edited-after-alert' } }));
  if (change === 'conflict-keys') {
    // A synthetic inconsistent server keeps revision fixed; the key-set check
    // is independently protective even if revision alone cannot detect this.
    // Local participant data is deliberately unchanged in this variant.
    state.remoteDocument = document(credential(), { ...credential({ secret: { ...secret, password: 'remote-second' } }), id: 'second-record' });
  }
  const operation = change === 'mode' ? api.syncAccountData(db, { resolution: 'local', conflictContext: context }) : api.syncCredentialVault(db, 'local', context);
  await assert.rejects(operation, /冲突内容已变化/);
  assert.equal(state.requests.some((request) => request.method === 'PUT'), false);
  assert.equal(state.imports, 0);
  assert.equal(api.getAccountSyncStatus().phase, 'conflict');
});

test('non-block preference without a context fails closed and CAS retry discards an earlier selection', async (t) => {
  const fixture = await conflictedController(t);
  await assert.rejects(fixture.api.syncCredentialVault(fixture.db, 'local'), /确认已失效/);
  assert.equal(fixture.state.requests.some((request) => request.method === 'PUT'), false);
  fixture.state.putStatuses.push(409);
  await assert.rejects(fixture.api.syncCredentialVault(fixture.db, 'local', fixture.context), model.AccountSyncConflict);
  assert.equal(fixture.state.requests.filter((request) => request.method === 'PUT').length, 1);
  assert.equal(fixture.state.imports, 0);
});

test('a pending full request never inherits a credential-only conflict preference', async (t) => {
  const { state, api, db, context } = await conflictedController(t);
  let entered, release;
  const entering = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  state.onDecrypt = async () => { entered(); await gate; };
  const running = api.syncCredentialVault(db);
  const failure = assert.rejects(running, model.AccountSyncConflict);
  await entering;
  const full = api.syncAccountData(db);
  const selected = api.syncCredentialVault(db, 'local', context);
  release();
  await Promise.all([failure, assert.rejects(full, model.AccountSyncConflict), assert.rejects(selected, model.AccountSyncConflict)]);
  assert.equal(api.getAccountSyncStatus().syncScope, 'all');
  assert.equal(state.requests.some((request) => request.method === 'PUT'), false);
});

test('first credential conflict binds authenticated scope before local capture, without acknowledging its cloud revision', async (t) => {
  const fixture = await storageFixture(t);
  await fixture.credentials.saveCredential(fixture.db, { id: entryId, platformName: '本机冲突', categoryId: 'work', icon: 'key.fill', secret });
  const { state, api, db } = await controllerFixture(t, { database: fixture.db, storageAdapter: fixture.storage,
    remoteDocument: document(credential({ secret: { ...secret, password: 'other-side-conflict' } })) });
  state.cloud = { scope, revision: 3, envelope: await state.makeEnvelope(), updatedAt: '2026-10-29' };
  await assert.rejects(api.syncCredentialVault(db), model.AccountSyncConflict);
  assert.equal(await fixture.storage.getAccountSyncBoundScope(db), scope);
  assert.equal(await fixture.storage.getAccountSyncKnownRevision(db, scope), 0);
  assert.equal((await db.getAllAsync('SELECT * FROM account_sync_baselines')).length, 0);
  const decryptedBefore = fixture.vault.calls.decrypted.length;
  state.cloud = { scope: 'b'.repeat(64), revision: 0, envelope: null, updatedAt: null };
  await assert.rejects(api.syncCredentialVault(db), /另一账号/);
  assert.equal(fixture.vault.calls.decrypted.length, decryptedBefore);
  assert.equal(state.requests.some((request) => request.method === 'PUT'), false);
});

test('wrong password, unpaired or locked credential sync cannot create an account binding', async (t) => {
  const fixture = await storageFixture(t);
  const { state, api, db } = await controllerFixture(t, { database: fixture.db, storageAdapter: fixture.storage });
  state.cloud = { scope, revision: 1, envelope: await state.makeEnvelope(newPassword), updatedAt: '2026-10-29' };
  await assert.rejects(api.syncCredentialVault(db), /密码不正确/);
  assert.equal(await fixture.storage.getAccountSyncBoundScope(db), null);
  state.unlocked = false;
  await api.syncCredentialVault(db);
  assert.equal(await fixture.storage.getAccountSyncBoundScope(db), null);
  state.unlocked = true; state.session = null;
  await api.syncCredentialVault(db);
  assert.equal(await fixture.storage.getAccountSyncBoundScope(db), null);
});

test('locking inside the first scope-binding transaction rolls back the binding', async (t) => {
  const { db, storage } = await storageFixture(t);
  let checks = 0;
  await assert.rejects(storage.bindAccountSyncScope(db, scope, async () => { if (++checks === 3) throw new Error('synthetic lock during binding'); }), /lock during binding/);
  assert.equal(await storage.getAccountSyncBoundScope(db), null);
  assert.equal(await storage.getAccountSyncKnownRevision(db, scope), 0);
});

test('progress names the actual CPU, network and import stages before upload and clears on success', async (t) => {
  const { state, api, db } = await controllerFixture(t);
  state.cloud = { scope, revision: 1, envelope: await state.makeEnvelope(), updatedAt: '2026-10-29' };
  const stages = [];
  const requestStages = [];
  const started = Date.now();
  const unsubscribe = api.subscribeAccountSyncStatus(() => {
    const current = api.getAccountSyncStatus();
    if (current.progress) stages.push({ ...current.progress });
  });
  t.after(unsubscribe);
  state.onDecrypt = async () => assert.equal(api.getAccountSyncStatus().progress?.stage, '正在计算密钥并解密云端资料');
  state.onEncrypt = async () => assert.equal(api.getAccountSyncStatus().progress?.stage, '正在加密待上传资料');
  state.onHeaders = () => requestStages.push(api.getAccountSyncStatus().progress?.stage);
  await api.syncCredentialVault(db);
  assert.deepEqual(requestStages, ['正在读取云端加密版本', '正在上传并等待云端确认']);
  const order = [...new Set(stages.map((stage) => stage.stage))];
  assert.deepEqual(order, [
    '正在读取云端加密版本',
    '正在计算密钥并解密云端资料',
    '正在读取本机密码库并合并',
    '正在加密待上传资料',
    '正在上传并等待云端确认',
    '正在安全导入本机密码库',
  ]);
  assert.ok(stages.every((stage) => stage.attempt === 1 && Number.isFinite(stage.startedAt) && stage.startedAt >= started));
  assert.ok(stages.every((stage) => Object.keys(stage).sort().join(',') === 'attempt,stage,startedAt'), 'Progress carries no passwords, records, keys or connection credentials');
  const final = api.getAccountSyncStatus();
  assert.equal(final.phase, 'partial');
  assert.equal(final.progress, null);
  assert.ok(Number.isFinite(final.lastDurationMs) && final.lastDurationMs >= 0);
  assert.equal(state.imports, 1);
});

test('CAS 409 exposes a fresh attempt number, reruns its stages and clears progress after success', async (t) => {
  const { state, api, db } = await controllerFixture(t, { putStatuses: [409] });
  const stages = [];
  const unsubscribe = api.subscribeAccountSyncStatus(() => {
    const progress = api.getAccountSyncStatus().progress;
    if (progress) stages.push({ ...progress });
  });
  t.after(unsubscribe);
  await api.syncCredentialVault(db);
  assert.equal(state.requests.filter((request) => request.method === 'PUT').length, 2);
  assert.ok(stages.some((progress) => progress.stage === '检测到新版本，正在重新读取并合并' && progress.attempt === 2));
  assert.deepEqual(stages.filter((progress, index) => progress.stage === '正在读取云端加密版本' && (index === 0 || stages[index - 1].stage !== progress.stage || stages[index - 1].attempt !== progress.attempt)).map((progress) => progress.attempt), [1, 2]);
  assert.ok(stages.some((progress) => progress.stage === '正在加密待上传资料' && progress.attempt === 2));
  assert.ok(stages.some((progress) => progress.stage === '正在安全导入本机密码库' && progress.attempt === 2));
  assert.equal(api.getAccountSyncStatus().progress, null);
  assert.equal(api.getAccountSyncStatus().phase, 'partial');
  assert.equal(state.imports, 1);
});

test('failed synchronization stops visible progress instead of leaving an old stage spinning', async (t) => {
  const { state, api, db } = await controllerFixture(t, { putStatuses: [409, 409, 409] });
  const attempts = [];
  const unsubscribe = api.subscribeAccountSyncStatus(() => {
    const progress = api.getAccountSyncStatus().progress;
    if (progress?.stage === '正在上传并等待云端确认') attempts.push(progress.attempt);
  });
  t.after(unsubscribe);
  await assert.rejects(api.syncCredentialVault(db), /正在修改资料/);
  assert.deepEqual([...new Set(attempts)], [1, 2, 3]);
  assert.equal(api.getAccountSyncStatus().phase, 'error');
  assert.equal(api.getAccountSyncStatus().progress, null);
  assert.equal(state.imports, 0);
});

test('wrong configured password clears its verification stage and preserves the saved password', async (t) => {
  const { state, api, db } = await controllerFixture(t);
  state.cloud = { scope, revision: 1, envelope: await state.makeEnvelope(), updatedAt: '2026-10-29' };
  const previous = state.stored.get(`account-sync.password.${scope}`);
  const stages = [];
  const unsubscribe = api.subscribeAccountSyncStatus(() => {
    const progress = api.getAccountSyncStatus().progress;
    if (progress) stages.push(progress.stage);
  });
  t.after(unsubscribe);
  state.onDecrypt = async () => assert.equal(api.getAccountSyncStatus().progress?.stage, '正在计算密钥并验证原同步密码');
  await assert.rejects(api.configureAccountSyncPassword(db, newPassword), /密码不正确/);
  assert.ok(stages.includes('正在读取云端以验证同步密码'));
  assert.ok(stages.includes('正在计算密钥并验证原同步密码'));
  assert.equal(api.getAccountSyncStatus().phase, 'error');
  assert.equal(api.getAccountSyncStatus().progress, null);
  assert.equal(state.stored.get(`account-sync.password.${scope}`), previous);
  assert.equal(state.requests.some((request) => request.method === 'PUT'), false);
});

test('cancelled old synchronization cannot resurrect progress after a newer password setup error', async (t) => {
  let enteredCore;
  let releaseCore;
  const entered = new Promise((resolve) => { enteredCore = resolve; });
  const gate = new Promise((resolve) => { releaseCore = resolve; });
  const { state, api, db } = await controllerFixture(t, { onCore: async () => { enteredCore(); await gate; } });
  const old = api.syncAccountData(db);
  const cancelled = assert.rejects(old, /密码设置已变化/);
  await entered;
  await assert.rejects(api.configureAccountSyncPassword(db, 'short'), /至少 12/);
  assert.equal(api.getAccountSyncStatus().phase, 'error');
  releaseCore();
  await cancelled;
  assert.equal(api.getAccountSyncStatus().phase, 'error', 'A cancelled old operation must not repaint a new error as syncing');
  assert.equal(api.getAccountSyncStatus().progress, null);
  assert.equal(state.requests.some((request) => request.method === 'PUT'), false);
});
