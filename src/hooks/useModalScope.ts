import { useEffect, useRef } from 'react';

export function isModalOpen(): boolean {
  return !!document.querySelector('[aria-modal="true"], [data-command-menu="true"]');
}

export function useModalScope(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open || !ref.current) return;
    const root = ref.current;
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () => [...root.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select, textarea, a[href], [tabindex="0"]')].filter(el => el.getClientRects().length);
    (focusable()[0] || root).focus();
    const keydown = (event: KeyboardEvent) => {
      const dialogs = document.querySelectorAll('[aria-modal="true"]');
      if (dialogs[dialogs.length - 1] !== root) return;
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopImmediatePropagation(); closeRef.current();
      } else if (event.key === 'Tab') {
        const items = focusable();
        const current = items.indexOf(document.activeElement as HTMLElement);
        const next = event.shiftKey ? current - 1 : current + 1;
        event.preventDefault();
        (items[(next + items.length) % items.length] || root).focus();
      }
    };
    document.addEventListener('keydown', keydown, true);
    return () => {
      document.removeEventListener('keydown', keydown, true);
      if (previous?.isConnected) previous.focus();
    };
  }, [open]);
  return ref;
}
