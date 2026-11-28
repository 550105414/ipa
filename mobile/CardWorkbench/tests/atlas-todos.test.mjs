import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './helpers/load-typescript.mjs';

const dates = await loadTypeScript('src/lib/date.ts');
const { projectAtlasTodos, nextAtlasCalendarDay } = await loadTypeScript('src/lib/atlas-todos.ts', { './date': dates });
const task = (id, dueAt, atlasPlatform = null, completedAt = null) => ({
  id, title: '示例 ' + id, dueAt, atlasPlatform, completedAt,
  get notes() { throw Error('notes must not cross the bridge'); },
});

test('mobile atlas includes the whole local day; future/undated rows only travel for a linked platform', () => {
  const now = new Date(2026, 10, 28, 8, 30);
  const rows = projectAtlasTodos([
    task(1, '2026-11-29'), task(2, null), task(3, '2026-11-27'), task(4, '2026-11-28'),
    task(5, new Date(2026,10,28,23,59).toISOString()), task(6,'2026-11-29',' Apple '),
    task(7, null,'自定义'), task(8,'2026-11-27','Apple','2026-11-27'), task(9,'2026-02-30'),
  ], now);
  assert.deepEqual(rows.map(x=>[x.id,x.period,x.platformKey]), [
    [3,'overdue',null],[4,'today',null],[5,'today',null],[6,'future','apple'],[7,'undated','自定义'],
  ]);
  assert.equal(rows[3].platformName, 'Apple');
  assert.equal(rows[2].dueLabel, '11月28日 23:59');
  assert.equal(rows[4].dueLabel, '未设日期');
  assert.deepEqual(Object.keys(rows[0]).sort(), ['dueLabel','id','period','platformKey','platformName','title']);
});

test('local midnight moves upcoming tasks into the home agenda without an edit', () => {
  const justBefore = new Date(2026,10,28,23,59,59,900);
  assert.equal(nextAtlasCalendarDay(justBefore), 100);
  const source = [task(1,'2026-11-29'),task(2,'2026-11-28')];
  assert.deepEqual(projectAtlasTodos(source,justBefore).map(t=>t.period),['today']);
  assert.deepEqual(projectAtlasTodos(source,new Date(+justBefore + 100)).map(t=>t.period),['overdue','today']);
});
