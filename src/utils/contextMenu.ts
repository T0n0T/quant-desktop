const TEXT_INPUT_TYPES = new Set([
  'text',
  'search',
  'url',
  'tel',
  'email',
  'password',
  'number',
]);

/** 判断右键目标是否应保留浏览器原生编辑菜单（剪切/复制/粘贴/全选等）。 */
export function isEditableContextMenuTarget(target: EventTarget | null): boolean {
  const el = target instanceof Element
    ? target
    : target instanceof Node
      ? target.parentElement
      : null;
  if (!el) return false;

  if (el instanceof HTMLTextAreaElement) return !el.disabled;
  if (el instanceof HTMLInputElement) {
    return !el.disabled && TEXT_INPUT_TYPES.has(el.type.toLowerCase());
  }
  return el instanceof HTMLElement && el.isContentEditable;
}
