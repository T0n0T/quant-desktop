// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { isEditableContextMenuTarget } from './contextMenu';

describe('isEditableContextMenuTarget', () => {
  it('allows native context menu on enabled and readonly textarea', () => {
    const textarea = document.createElement('textarea');
    expect(isEditableContextMenuTarget(textarea)).toBe(true);

    textarea.readOnly = true;
    expect(isEditableContextMenuTarget(textarea)).toBe(true);

    textarea.disabled = true;
    expect(isEditableContextMenuTarget(textarea)).toBe(false);
  });

  it('allows native context menu on text-entry inputs only when enabled', () => {
    for (const type of ['', 'text', 'search', 'url', 'tel', 'email', 'password', 'number']) {
      const input = document.createElement('input');
      if (type) input.type = type;
      expect(isEditableContextMenuTarget(input)).toBe(true);

      input.readOnly = true;
      expect(isEditableContextMenuTarget(input)).toBe(true);

      input.readOnly = false;
      input.disabled = true;
      expect(isEditableContextMenuTarget(input)).toBe(false);
    }

    for (const type of ['checkbox', 'radio', 'file', 'button', 'submit', 'range']) {
      const input = document.createElement('input');
      input.type = type;
      expect(isEditableContextMenuTarget(input)).toBe(false);
    }
  });

  it('handles contenteditable elements and nested text nodes', () => {
    const editable = document.createElement('div');
    editable.contentEditable = 'true';
    const child = document.createElement('span');
    const text = document.createTextNode('600519');
    child.appendChild(text);
    editable.appendChild(child);

    expect(isEditableContextMenuTarget(editable)).toBe(true);
    expect(isEditableContextMenuTarget(child)).toBe(true);
    expect(isEditableContextMenuTarget(text)).toBe(true);
  });

  it('blocks native context menu on non-editable targets', () => {
    expect(isEditableContextMenuTarget(null)).toBe(false);
    expect(isEditableContextMenuTarget(document.createElement('div'))).toBe(false);
    expect(isEditableContextMenuTarget(document.createElement('button'))).toBe(false);

    const text = document.createTextNode('label');
    const div = document.createElement('div');
    div.appendChild(text);
    expect(isEditableContextMenuTarget(text)).toBe(false);
  });
});
