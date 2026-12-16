import DOMPurify from 'dompurify';

/** Document previews stay passive even when user-selected HTTPS wallpapers are allowed. */
export function sanitizePreviewHtml(html: string): string {
  const template = document.createElement('template');
  template.innerHTML = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'link', 'video', 'audio', 'source', 'input'],
    FORBID_ATTR: ['style', 'srcset', 'poster', 'background'],
  });
  template.content.querySelectorAll('img, source').forEach(image => {
    image.removeAttribute('srcset');
    const src = image.getAttribute('src') || '';
    if (!/^(?:data:image\/|blob:|asset:\/\/|http:\/\/asset\.localhost\/)/i.test(src)) {
      image.removeAttribute('src');
    }
  });
  return template.innerHTML;
}
