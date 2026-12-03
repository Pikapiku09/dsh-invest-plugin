import type { Job, JobProgress } from './types';

/** 任务卡进度文案：零结论块/档案同步失败时，done 任务也必须说清「结论未落库」。 */
export function progressDetails(progress: JobProgress | undefined, job: Job): { label: string; percent: number | null; warn?: boolean } {
  if (job.status === 'done') {
    const conclusionIssue = job.result?.conclusions?.error || job.result?.conclusions?.syncError;
    if (conclusionIssue) return { label: `分析完成，但结论未落库：${conclusionIssue}`, percent: 100, warn: true };
    return { label: '分析完成，报告已归档', percent: 100 };
  }
  if (job.status === 'failed') return { label: job.error || '任务执行失败', percent: null };
  if (job.status === 'cancelled') return { label: job.error || '任务已取消', percent: null };
  if (job.status === 'queued') return { label: '任务已入队，等待执行器接收', percent: 0 };
  if (typeof progress === 'string') return { label: progress, percent: null };
  if (typeof progress === 'number') return { label: `当前进度 ${Math.round(progress)}%`, percent: progress };
  if (progress && typeof progress === 'object') {
    const percent = typeof progress.index === 'number' && typeof progress.total === 'number' && progress.total > 0
      ? progress.index / progress.total * 100 : null;
    const step = typeof progress.index === 'number' && typeof progress.total === 'number' ? `（${progress.index}/${progress.total}）` : '';
    return { label: `${progress.message || progress.stage || progress.label || '投研流水线运行中'}${step}`, percent };
  }
  return { label: '投研流水线运行中', percent: null };
}
