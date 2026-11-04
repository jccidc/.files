// Share only an outstanding read. Completed results are never cached, so the
// next refresh still observes drive changes or newly saved files.
export function singleFlight<T>(read: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => {
    if (!pending) {
      pending = Promise.resolve().then(read).finally(() => { pending = undefined; });
    }
    return pending;
  };
}
