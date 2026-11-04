// One read running, at most one newer request waiting. Intermediate navigation
// requests are superseded; isCurrent prevents an old result repainting the UI.
export function latestTask<T>(read: (value: T, isCurrent: () => boolean) => Promise<void>) {
  let next: { value: T; version: number } | undefined;
  let version = 0;
  let worker: Promise<void> | undefined;
  return (value: T): Promise<void> => {
    next = { value, version: ++version };
    if (!worker) {
      worker = Promise.resolve().then(async () => {
        try {
          while (next) {
            const request = next;
            next = undefined;
            await read(request.value, () => request.version === version);
          }
        } finally { worker = undefined; }
      });
    }
    return worker;
  };
}
