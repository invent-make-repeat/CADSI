/**
 * CAD SI Studio's sign-in screen (auth mode "email"): enter an email address, get a 6-digit code by email, enter it.
 * The server answers the same way whether or not an address may sign in, so this screen never says which can.
 * On success the server has set the session cookie and the page loads again, signed in (a pending desktop Connect
 * request kept in sessionStorage by main.tsx then shows its consent dialog).
 */
import { useState, type CSSProperties, type FormEvent } from 'react';
import { requestEmailCode, verifyEmailCode } from './auth';

const page: CSSProperties = { minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, background: 'var(--bg-1)', color: 'var(--text-1)', fontFamily: 'var(--font-sans)' };
const card: CSSProperties = { width: 'min(360px, 100%)', display: 'flex', flexDirection: 'column', gap: 12 };
const input: CSSProperties = { font: 'inherit', fontSize: 14, padding: '8px 10px', borderRadius: 6, border: '1px solid var(--bg-5)', background: 'var(--bg-2)', color: 'var(--text-1)' };
const button: CSSProperties = { font: 'inherit', fontSize: 14, padding: '8px 18px', borderRadius: 6, border: '1px solid var(--bg-5)', background: 'var(--bg-3)', color: 'var(--text-1)', cursor: 'pointer' };
const link: CSSProperties = { ...button, border: 'none', background: 'none', padding: 0, color: 'var(--text-2)', fontSize: 13, alignSelf: 'flex-start' };

export default function EmailSignIn() {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    setBusy(true); setError('');
    try {
      setNote(await requestEmailCode(email.trim()));
      setStep('code');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally { setBusy(false); }
  };
  const verify = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      await verifyEmailCode(email.trim(), code.trim());
      location.reload();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setBusy(false);
    }
  };

  return (
    <div id="email-sign-in" style={page}>
      {step === 'email' ? (
        <form style={card} onSubmit={(event) => void send(event)}>
          <div style={{ fontSize: 18, fontWeight: 600 }}>Sign in to CAD SI Studio</div>
          <div style={{ fontSize: 13, color: 'var(--text-2)' }}>Enter your work email. We’ll send you a sign-in code.</div>
          <input id="email-sign-in-address" style={input} type="email" autoComplete="email" required autoFocus
                 value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@company.com" />
          <button id="email-sign-in-send" style={button} type="submit" disabled={busy || !email.trim()}>Send code</button>
          {error && <div role="alert" style={{ fontSize: 13, color: 'var(--danger, #e5484d)' }}>{error}</div>}
        </form>
      ) : (
        <form style={card} onSubmit={(event) => void verify(event)}>
          <div style={{ fontSize: 18, fontWeight: 600 }}>Enter your code</div>
          <div style={{ fontSize: 13, color: 'var(--text-2)' }}>{note}</div>
          <input id="email-sign-in-code" style={{ ...input, letterSpacing: 4, fontSize: 18 }} inputMode="numeric" autoComplete="one-time-code"
                 pattern="[0-9]{6}" maxLength={6} required autoFocus value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))} />
          <button id="email-sign-in-verify" style={button} type="submit" disabled={busy || code.length !== 6}>Sign in</button>
          {error && <div role="alert" style={{ fontSize: 13, color: 'var(--danger, #e5484d)' }}>{error}</div>}
          <button type="button" style={link} disabled={busy} onClick={() => void send()}>Send a new code</button>
          <button type="button" style={link} disabled={busy} onClick={() => { setStep('email'); setCode(''); setError(''); }}>Use a different email</button>
        </form>
      )}
    </div>
  );
}
