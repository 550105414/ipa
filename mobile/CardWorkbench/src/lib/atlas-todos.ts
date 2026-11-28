import { formatDueDate, parseTodoDueDate, toLocalDateKey } from './date';
import type { TodoTask } from '../types/todo';

export type AtlasTodoRow = {
  id: number;
  title: string;
  dueLabel: string;
  period: 'overdue' | 'today' | 'future' | 'undated';
  platformName: string | null;
  platformKey: string | null;
};

// This is an in-app agenda, not the "only after the exact time" widget.
// Unlinked future/undated tasks, completed tasks, notes and account details
// are not needed in the embedded page and must not cross its bridge.
export function projectAtlasTodos(
  tasks: readonly Pick<TodoTask, 'id' | 'title' | 'dueAt' | 'completedAt' | 'atlasPlatform'>[],
  now: Date,
): AtlasTodoRow[] {
  const today = toLocalDateKey(now);
  const selected: { row: AtlasTodoRow; time: number }[] = [];
  for (const task of tasks) {
    if (task.completedAt || !Number.isSafeInteger(task.id) || task.id <= 0) continue;
    const date = parseTodoDueDate(task.dueAt);
    const day = date && toLocalDateKey(date);
    const period = !day ? 'undated' : day < today ? 'overdue' : day === today ? 'today' : 'future';
    const platformName = task.atlasPlatform?.trim() || null;
    if (!platformName && (period === 'future' || period === 'undated')) continue;
    selected.push({ time: date?.getTime() ?? Infinity, row: {
      id: task.id, title: task.title, dueLabel: date ? formatDueDate(task.dueAt)! : '未设日期',
      period, platformName, platformKey: platformName?.toLowerCase() ?? null,
    } });
  }
  return selected.sort((a, b) => a.time - b.time || a.row.id - b.row.id).map(x => x.row);
}

export function nextAtlasCalendarDay(now: Date): number {
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  return midnight.getTime() - now.getTime();
}
