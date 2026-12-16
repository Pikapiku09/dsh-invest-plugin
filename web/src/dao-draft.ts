import type { DaoDraft, DaoEntry } from './types';

/** 标签只比较集合：先删后加导致顺序变化不算未保存修改 */
export function sameDaoTags(a: readonly string[], b: readonly string[]): boolean {
  return JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
}

/** 编辑器里有没有未保存改动；新建条目看是否动过任何字段，已有条目逐项比对原值 */
export function isDaoDraftDirty(draft: DaoDraft, original: DaoEntry | null | undefined, isNew: boolean): boolean {
  if (isNew) return Boolean(draft.title || draft.body || draft.tags.length || draft.pinned || draft.kind !== '纪律');
  if (!original) return false;
  return draft.kind !== original.kind || draft.title !== original.title || draft.body !== original.body || draft.pinned !== original.pinned
    || !sameDaoTags(draft.tags, original.tags || []);
}

/** 保存请求提交时的快照：回来时只清理仍然是这一份、且没被继续修改的草稿 */
export function daoDraftFingerprint(draft: DaoDraft): string {
  return JSON.stringify({ id: draft.id, kind: draft.kind, title: draft.title, body: draft.body, tags: draft.tags.slice(0, 2).sort(), pinned: draft.pinned });
}
