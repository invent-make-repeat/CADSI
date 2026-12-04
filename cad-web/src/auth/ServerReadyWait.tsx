/**
 * Full-page wait after Access sign-in, before the CAD SI workspace opens. Active progress (motion +
 * labels, not color alone) so a cold CAD start is visibly working. Colorblind-safe: blue / purple /
 * amber, plus patterns and text. Product name is "CAD SI".
 */
import { useEffect, useRef, useState } from 'react';
import { formatWaitElapsed, waitForCadServer, type CadReadyStatus } from './serverReady';
import css from './ServerReadyWait.module.css';

const CHECKING: CadReadyStatus = {
  state: 'starting',
  message: 'Checking the CAD server…',
  elapsed_ms: 0,
  cold_start: false,
};

export default function ServerReadyWait({ onReady }: { onReady: () => void }) {
  const [status, setStatus] = useState<CadReadyStatus>(CHECKING);
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const [, setTick] = useState(0);
  const [cycle, setCycle] = useState(0);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  useEffect(() => {
    const timer = window.setInterval(() => setTick((n) => n + 1), 250);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    let latest: CadReadyStatus = CHECKING;
    void waitForCadServer({
      signal: abort.signal,
    }).then((result) => {
      if (abort.signal.aborted) return;
      latest = result.status;
      setStatus(result.status);
      if (result.status.state === 'ready') onReadyRef.current();
    }, (error: unknown) => {
      if (abort.signal.aborted) return;
      const failed: CadReadyStatus = {
        state: 'failed',
        message: error instanceof Error ? error.message : 'Could not check the CAD server. Try again.',
        elapsed_ms: Date.now() - startedAt,
        cold_start: latest.cold_start,
      };
      setStatus(failed);
    });
    return () => abort.abort();
  }, [cycle, startedAt]);

  const working = status.state !== 'failed' && status.state !== 'ready';
  const elapsedMs = Math.max(status.elapsed_ms, Date.now() - startedAt);
  const title = status.state === 'failed' ? "Couldn't start the CAD server" : status.state === 'restoring' ? 'Loading saved models' : 'Starting the CAD server';

  return (
    <div id="cad-server-ready" className={css.page} data-state={status.state}>
      <div className={css.card}>
        <div className={css.brand}>CAD SI</div>
        <h1 className={css.title}>{title}</h1>
        <p className={css.status} role={status.state === 'failed' ? 'alert' : 'status'} aria-live="polite">
          {status.message}{' '}
          <span className={css.elapsed}>({formatWaitElapsed(elapsedMs)})</span>
        </p>
        <div
          className={css.bar}
          role="progressbar"
          aria-label="CAD server readiness"
          aria-busy={working || undefined}
          aria-valuetext={status.message}
        >
          <div className={css.barFill} />
        </div>
        {working ? <p className={css.note}>This can take a minute or two after a quiet period. CAD SI will open when the server is ready.</p> : null}
        {status.state === 'failed' ? (
          <button type="button" className={css.retry} id="cad-server-ready-retry" onClick={() => { setStartedAt(Date.now()); setStatus(CHECKING); setCycle((n) => n + 1); }}>
            Try again
          </button>
        ) : null}
      </div>
    </div>
  );
}
