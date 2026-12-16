import { convertFileSrc } from '@tauri-apps/api/core';

/** Accept explicit image locations, never interpret arbitrary input as CSS. */
export function resolveBackgroundImage(input: string): string | null {
  const value = input.trim().replace(/^"(.*)"$/, '$1');
  if (!value) return null;
  if (/^[a-z]:[\\/]/i.test(value) || /^\\\\[^\\]+\\/.test(value)) {
    return convertFileSrc(value);
  }
  if (/^https:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      return url.username || url.password ? null : url.href;
    } catch { return null; }
  }
  return null;
}

export function backgroundImageCss(input: string): string {
  const url = resolveBackgroundImage(input);
  return url ? `url(${JSON.stringify(url)})` : 'none';
}
