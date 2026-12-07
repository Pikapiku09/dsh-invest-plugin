// 任务轮询期间不打断表单（2026-12-04）：模型设置页「改不了模型、页面一直刷新」的判定逻辑。
import test from 'node:test';
import assert from 'node:assert/strict';

const { isEditingFormControl } = await import('../web/src/render-guard.ts');

const view = { contains: (node) => node.inView === true };
const inView = (tagName) => ({ tagName, inView: true });
const outOfView = (tagName) => ({ tagName, inView: false });

test('正在操作下拉框或输入框：推迟重绘', () => {
  assert.equal(isEditingFormControl(inView('SELECT'), view), true);
  assert.equal(isEditingFormControl(inView('INPUT'), view), true);
  assert.equal(isEditingFormControl(inView('TEXTAREA'), view), true);
  assert.equal(isEditingFormControl(inView('select'), view), true);
});

test('焦点在按钮/普通元素/页外控件/无焦点：不推迟', () => {
  assert.equal(isEditingFormControl(inView('BUTTON'), view), false);
  assert.equal(isEditingFormControl(inView('DIV'), view), false);
  assert.equal(isEditingFormControl(outOfView('SELECT'), view), false);
  assert.equal(isEditingFormControl(null, view), false);
  assert.equal(isEditingFormControl(inView('SELECT'), null), false);
});
