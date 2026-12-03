// 任务卡文案契约（2026-12-03 A）：零结论块不能继续只写「分析完成，报告已归档」。
import test from 'node:test';
import assert from 'node:assert/strict';

const { progressDetails } = await import('../web/src/job-progress.ts');

const done = (conclusions) => ({ id: 'job_x', status: 'done', createdAt: 0, result: { reports: ['r.md'], conclusions } });

test('零结论块：done 任务仍要明确说结论未落库，并标记 warning', () => {
  const p = progressDetails(undefined, done({
    written: 0, failed: 0, noBlocks: true, syncError: '', issues: [],
    error: '本轮没有任何阶段输出【结论结构化】块，结论库与标的档案未更新',
  }));
  assert.equal(p.percent, 100);
  assert.equal(p.warn, true);
  assert.match(p.label, /分析完成，但结论未落库/);
  assert.match(p.label, /没有任何阶段输出【结论结构化】块/);
});

test('档案同步失败：结论已写但档案未跟上，也要在任务卡上提示', () => {
  const p = progressDetails(undefined, done({
    written: 1, failed: 0, noBlocks: false, error: '',
    syncError: '档案同步失败：EIO watchlist.json', issues: [],
  }));
  assert.equal(p.warn, true);
  assert.match(p.label, /档案同步失败/);
});

test('正常落库：保持原来的完成文案，不误报 warning', () => {
  const p = progressDetails(undefined, done({
    written: 2, failed: 0, noBlocks: false, error: '', syncError: '', issues: [],
  }));
  assert.deepEqual(p, { label: '分析完成，报告已归档', percent: 100 });
});
