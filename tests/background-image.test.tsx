import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { resolveBackgroundImage, backgroundImageCss } from '../src/utils/backgroundImage';
import { sanitizePreviewHtml } from '../src/utils/previewHtml';
import { BackgroundImagePreview } from '../src/components/settings/BackgroundImagePreview';

vi.mock('@tauri-apps/api/core', () => ({ convertFileSrc: (path: string) => `http://asset.localhost/${encodeURIComponent(path)}` }));

describe('custom background images', () => {
  it('accepts direct HTTPS URLs and converts quoted local paths', () => {
    expect(resolveBackgroundImage(' https://i.imgur.com/B30geP1.jpeg ')).toBe('https://i.imgur.com/B30geP1.jpeg');
    expect(resolveBackgroundImage('"D:\\My Pictures\\bg.jpg"')).toBe('http://asset.localhost/D%3A%5CMy%20Pictures%5Cbg.jpg');
    expect(resolveBackgroundImage('\\\\server\\photos\\bg.jpg')).toContain('asset.localhost');
    expect(resolveBackgroundImage('javascript:alert(1)')).toBeNull();
    expect(resolveBackgroundImage('https://')).toBeNull();
    expect(resolveBackgroundImage('https://user:pass@example.com/a.jpg')).toBeNull();
    expect(backgroundImageCss('')).toBe('none');
  });

  it('reports load failure and recovers when another image loads', async () => {
    const view = render(<BackgroundImagePreview value="https://example.com/missing.jpg" />);
    fireEvent.error(await screen.findByAltText('Background preview'));
    expect(screen.getByRole('status').textContent).toContain('could not load');
    view.rerender(<BackgroundImagePreview value="https://example.com/working.jpg" />);
    fireEvent.load(await screen.findByAltText('Background preview'));
    expect(screen.getByRole('status').textContent).toContain('Image loaded');
  });

  it('keeps embedded document images but strips remote tracking images and srcsets', () => {
    const result = sanitizePreviewHtml('<img src="https://example.com/track"><img src="//example.com/track"><img src="data:image/png;base64,AAAA" srcset="https://example.com/track 2x"><div style="background:url(https://example.com/track)">Text</div><video poster="https://example.com/track"></video><script>alert(1)</script>');
    expect(result).not.toContain('example.com');
    expect(result).toContain('data:image/png');
    expect(result).not.toContain('<script');
  });
});
