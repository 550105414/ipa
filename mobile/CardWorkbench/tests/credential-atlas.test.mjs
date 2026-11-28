import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './helpers/load-typescript.mjs';

const { buildCredentialAtlas, normalizeCredentialBindings, getCredentialBindings, maskAtlasValue } =
  await loadTypeScript('src/lib/credential-atlas-bindings.ts');
const row = (id, values = {}) => ({ id, account: '', email: '', nickname: '', platformName: 'Mail app', ...values });

test('legacy email/phone entries become linked cards without changing the original record', () => {
  const entry = Object.freeze(row('old', { email: ' A@Example.org ', account: '138 0000 1234' }));
  assert.deepEqual(getCredentialBindings(entry), [{ kind: 'email', value: 'a@example.org' }, { kind: 'phone', value: '+8613800001234' }]);
  assert.deepEqual(getCredentialBindings(row('numeric', { account: '12345678' })), []);
});

test('one identity has many apps, each app can keep several distinct accounts', () => {
  const entries = [
    row('a',{account:'alpha', email:'one@example.org', bindings:[{kind:'email', value:'ONE@example.org'}]}),
    row('b',{account:'beta', email:'one@example.org', platformName:'mail APP'}),
    row('c',{email:'one@example.org', platformName:'Maps', bindings:[{kind:'wechat',value:'example_id'}]}),
  ];
  const [email, wechat] = buildCredentialAtlas(entries);
  assert.deepEqual(email.apps.map((a) => [a.platformName,a.accounts.map((x) => x.id)]),
    [['Mail app',['a','b']],['Maps',['c']]]);
  assert.deepEqual(wechat.apps[0].accounts, [{ id:'c', label:'example_id' }]);
  assert.deepEqual(buildCredentialAtlas(entries.slice(1)).flatMap(c => c.apps).flatMap(a => a.accounts).filter(a => a.id === 'a'), []);
});

test('separate providers do not merge; explicit phone numbers normalize and invalid values are excluded', () => {
  const links = normalizeCredentialBindings([
    { kind:'wechat',value:'123456' }, { kind:'qq',value:'123456' },
    { kind:'phone', value:'0086 (138) 0000-1234' }, { kind:'phone',value:'+8613800001234' },
    { kind:'phone', value:'+44 7700 900123' }, { kind:'phone',value:'12' },
    { kind:'email',value:'not an address' }, { kind:'password',value:'x' }, null,
  ]);
  assert.equal(links.length,4);
  assert.deepEqual(links.map(x => x.value), ['123456','123456','+8613800001234','+447700900123']);
});

test('atlas sees only display fields, never secrets or freeform notes; masking covers short values', () => {
  const entry = row('safe',{email:'member@example.org'});
  for (const name of ['password','notes','tags','website']) Object.defineProperty(entry,name,{get(){ throw Error('read sensitive field: '+name); }});
  const [card] = buildCredentialAtlas([entry]);
  assert.deepEqual(Object.keys(card.apps[0].accounts[0]).sort(), ['id','label']);
  assert.equal(maskAtlasValue('x'),'•••');
  assert.equal(maskAtlasValue('member@example.org'), 'm•••g');
});
