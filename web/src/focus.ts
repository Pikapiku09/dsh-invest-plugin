/**
 * 重绘后把焦点还回原处：给人一个能重新选中的定位标识。
 *
 * 根因（v0.87.1）：`data-field` 在多张卡片里会重复——行动卡每个标的一行「理由」框、
 * 悟道每条草稿一个标题/正文框。只按 field 找回，querySelector 命中第一张，
 * 光标就跳到别的卡片上（用户实测：写完一张卡的理由，焦点自己跳走）。
 * 所以身份属性（code / signature / index）必须一起带上。
 *
 * 本文件要能被 node --test 直接导入（类型剥离），不依赖 DOM 全局。
 */

type FocusLike = {
  dataset?: Record<string, string | undefined>;
  getAttribute?: (name: string) => string | null;
};

/** 同一个 data-field 会有多份时，用来区分「哪一个」的属性 */
const IDENTITY_ATTRS = ['data-code', 'data-signature', 'data-index'] as const;

function attr(selector: string, value: string): string {
  const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/["\\]/g, '\\$&');
  return selector + '="' + escaped + '"]';
}

export function describeFocus(el: FocusLike | null): string | null {
  if (!el || !el.dataset) return null;
  const data = el.dataset;
  const head = data.field ? attr('[data-field', data.field)
    : data.templateId && data.draft ? attr('[data-template-id', data.templateId) + attr('[data-draft', data.draft)
      : data.positionIndex !== undefined && data.positionField ? '[data-position-index="' + data.positionIndex + '"]' + attr('[data-position-field', data.positionField)
        : data.accountField ? attr('[data-account-field', data.accountField)
          : null;
  if (!head) return null;
  // 身份属性没有就不加，保持原有单选输入框的选择器不变
  return IDENTITY_ATTRS.reduce((acc, name) => {
    const value = el.getAttribute ? el.getAttribute(name) : undefined;
    return value === null || value === undefined ? acc : acc + attr('[' + name, value);
  }, head);
}
