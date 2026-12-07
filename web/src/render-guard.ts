// 整页重绘（view.innerHTML = …）会连同打开着的下拉框/输入框一起换掉，change 还没触发就被销毁。
// 只看 tagName、不依赖 DOM 全局，node --test 里用普通对象就能测。
const FORM_TAGS = new Set(['SELECT', 'INPUT', 'TEXTAREA']);

export function isEditingFormControl(
  active: { tagName?: string } | null | undefined,
  container: { contains(node: never): boolean } | null | undefined,
): boolean {
  if (!active || !container) return false;
  return FORM_TAGS.has(String(active.tagName || '').toUpperCase()) && container.contains(active as never);
}
