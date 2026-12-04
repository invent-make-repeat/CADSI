/**
 * CAD SI's sign-in screen (auth mode "email"): enter an email address, get a 6-digit code by email, enter it.
 * On the hosted app this is the second step after Cloudflare Access: Access lets the page load, the code makes the
 * CAD SI session. Nothing here wakes the CAD server; the wait screen runs only after a successful code.
 * The server answers the same way whether or not an address may sign in, so this screen never says which can.
 * On success the server has set the session cookie and the page loads again, signed in (a pending desktop Connect
 * request kept in sessionStorage by main.tsx then shows its consent dialog).
 */
import { useState, type CSSProperties, type FormEvent } from 'react';
import { requestEmailCode, verifyEmailCode } from './auth';
import { sendLabel, sentText, type SendFeedback } from './sendFeedback';

const page: CSSProperties = { minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, background: 'var(--bg-1)', color: 'var(--text-1)', fontFamily: 'var(--font-sans)' };
const card: CSSProperties = { width: 'min(360px, 100%)', display: 'flex', flexDirection: 'column', gap: 12 };
const input: CSSProperties = { font: 'inherit', fontSize: 14, padding: '8px 10px', borderRadius: 6, border: '1px solid var(--bg-5)', background: 'var(--bg-2)', color: 'var(--text-1)' };
const button: CSSProperties = { font: 'inherit', fontSize: 14, padding: '8px 18px', borderRadius: 6, border: '1px solid var(--bg-5)', background: 'var(--bg-3)', color: 'var(--text-1)', cursor: 'pointer' };
const link: CSSProperties = { ...button, border: 'none', background: 'none', padding: 0, color: 'var(--text-2)', fontSize: 13, alignSelf: 'flex-start' };
// "Send a new code" is a real, outlined button (not a bare link) so a click visibly does something.
const resendButton: CSSProperties = { ...button, fontSize: 13, padding: '6px 12px', alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: 8 };
// Status lines carry an icon AND words, never colour alone (works for colour-blind readers).
const status: CSSProperties = { fontSize: 13, display: 'flex', alignItems: 'flex-start', gap: 8, padding: '6px 10px', borderRadius: 6, border: '1px solid var(--bg-5)', background: 'var(--bg-2)', color: 'var(--text-1)' };
const failure: CSSProperties = { ...status, borderStyle: 'dashed', borderWidth: 2 };

export default function EmailSignIn() {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<SendFeedback>({ state: 'idle' });

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    const again = step === 'code';
    setBusy(true); setError(''); setFeedback({ state: 'sending' });
    try {
      setNote(await requestEmailCode(email.trim()));
      if (again) setCode('');   // the new code replaces the old one
      setStep('code');
      setFeedback(again ? { state: 'sent', at: new Date() } : { state: 'idle' });
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
      setFeedback({ state: 'idle' });
    } finally { setBusy(false); }
  };
  const verify = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      await verifyEmailCode(email.trim(), code.trim());
      location.reload();   // signed in: the page loads again, then the wait-until-ready screen starts the CAD server
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
      setBusy(false);
    }
  };

  return (
    <div id="email-sign-in" style={page}>
      {step === 'email' ? (
        <form style={card} onSubmit={(event) => void send(event)}>
          <div style={{ fontSize: 18, fontWeight: 600 }}>Sign in to CAD SI</div>
          <div style={{ fontSize: 13, color: 'var(--text-2)' }}>Enter your work email. We’ll send you a sign-in code.</div>
          <input id="email-sign-in-address" style={input} type="email" autoComplete="email" required autoFocus
                 value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@company.com" />
          <button id="email-sign-in-send" style={button} type="submit" disabled={busy || !email.trim()} aria-busy={feedback.state === 'sending'}>{sendLabel(feedback, false)}</button>
          {feedback.state === 'sending' && <div role="status" style={status}><span aria-hidden="true">⏳</span><span>Sending your code…</span></div>}
          {error && <div role="alert" style={failure}><span aria-hidden="true">⚠</span><span>{error}</span></div>}
        </form>
      ) : (
        <form style={card} onSubmit={(event) => void verify(event)}>
          <div style={{ fontSize: 18, fontWeight: 600 }}>Enter your code</div>
          <div style={{ fontSize: 13, color: 'var(--text-2)' }}>{note}</div>
          <input id="email-sign-in-code" style={{ ...input, letterSpacing: 4, fontSize: 18 }} inputMode="numeric" autoComplete="one-time-code"
                 pattern="[0-9]{6}" maxLength={6} required autoFocus value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))} />
          <button id="email-sign-in-verify" style={button} type="submit" disabled={busy || code.length !== 6}>Sign in</button>
          {error && <div role="alert" style={failure}><span aria-hidden="true">⚠</span><span>{error}</span></div>}
          <button id="email-sign-in-resend" type="button" style={resendButton} disabled={busy} aria-busy={feedback.state === 'sending'} onClick={() => void send()}>
            <span aria-hidden="true">{feedback.state === 'sending' ? '⏳' : '↻'}</span>{sendLabel(feedback, true)}
          </button>
          <div id="email-sign-in-resend-status" role="status" aria-live="polite">
            {feedback.state === 'sending' && <div style={status}><span aria-hidden="true">⏳</span><span>Sending a new code…</span></div>}
            {feedback.state === 'sent' && <div style={status}><span aria-hidden="true">✔</span><span>{sentText(feedback.at)}</span></div>}
          </div>
          <button type="button" style={link} disabled={busy} onClick={() => { setStep('email'); setCode(''); setError(''); setFeedback({ state: 'idle' }); }}>Use a different email</button>
        </form>
      )}
    </div>
  );
}
