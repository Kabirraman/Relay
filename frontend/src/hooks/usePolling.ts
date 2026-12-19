import { useEffect, useState } from 'react';

export function usePolling<T>(load: (signal: AbortSignal) => Promise<T>, interval: number) {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({
    data: null,
    error: null,
    loading: true,
  });
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    setState({ data: null, error: null, loading: true });
    async function refresh() {
      try {
        const data = await load(controller.signal);
        if (!controller.signal.aborted) setState({ data, error: null, loading: false });
      } catch (error) {
        if (!controller.signal.aborted)
          setState((previous) => ({
            ...previous,
            error: error instanceof Error ? error.message : 'Request failed',
            loading: false,
          }));
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, interval);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [load, interval]);
  return state;
}
