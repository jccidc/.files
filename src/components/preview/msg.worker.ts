import { Buffer } from 'buffer';
import { parseMessage } from './msgParser';

// RTF/token and encoding libraries expect Buffer. Keep it inside this worker.
Object.assign(globalThis, { Buffer });
self.onmessage = (event: MessageEvent<ArrayBuffer>) => {
  try { self.postMessage({ message: parseMessage(event.data) }); }
  catch { self.postMessage({ error: 'Could not preview this message. It may be damaged, unsupported, or exceed the preview limits. Open it in Outlook.' }); }
};
