/**
 * CAD SI's sign-in screen (auth mode "email"): enter an email address, get a 6-digit code by email, enter it
 * in six boxes. On the hosted app this is the second step after the network gate: that gate lets the page load,
 * the code makes the CAD SI session. Nothing here wakes the CAD server; the wait screen runs only after a
 * successful code. The server answers the same way whether or not an address may sign in, so this screen never
 * says which can. On success the server has set the session cookie and the page loads again, signed in (a
 * pending desktop Connect request kept in sessionStorage by main.tsx then shows its consent dialog).
 */
import { useEffect, useRef, useState, type CSSProperties, type ClipboardEvent, type FormEvent, type KeyboardEvent } from 'react';
import { requestEmailCode, verifyEmailCode } from './auth';
import { backspace, CODE_LENGTH, codeValue, digitsOf, emptyCode, moveFocus, pasteCode, typeDigit, type CodeBoxesState } from './codeBoxes';
import { sendLabel, sentText, type SendFeedback } from './sendFeedback';

const page: CSSProperties = { minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, background: 'var(--bg-1)', color: 'var(--text-1)', fontFamily: 'var(--font-sans)' };
const card: CSSProperties = { width: 'min(400px, 100%)', display: 'flex', flexDirection: 'column', gap: 12 };
const input: CSSProperties = { font: 'inherit', fontSize: 14, padding: '8px 10px', borderRadius: 6, border: '1px solid var(--bg-5)', background: 'var(--bg-2)', color: 'var(--text-1)' };
const button: CSSProperties = { font: 'inherit', fontSize: 14, padding: '8px 18px', borderRadius: 6, border: '1px solid var(--bg-5)', background: 'var(--bg-3)', color: 'var(--text-1)', cursor: 'pointer' };
const link: CSSProperties = { ...button, border: 'none', background: 'none', padding: 0, color: 'var(--text-2)', fontSize: 13, alignSelf: 'flex-start' };
// "Send a new code" is a real, outlined button (not a bare link) so a click visibly does something.
const resendButton: CSSProperties = { ...button, fontSize: 13, padding: '6px 12px', alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: 8 };
const brandName: CSSProperties = { fontSize: 28, fontWeight: 650, letterSpacing: '0.04em', lineHeight: 1.15, color: 'var(--text-1)' };
const brandSub: CSSProperties = { fontSize: 13, color: 'var(--text-2)', lineHeight: 1.4, maxWidth: '16.5em' };
const heading: CSSProperties = { fontSize: 16, fontWeight: 600 };
const hint: CSSProperties = { fontSize: 13, color: 'var(--text-2)' };
const boxes: CSSProperties = { display: 'flex', gap: 8, justifyContent: 'space-between' };
const box: CSSProperties = { width: 44, height: 48, boxSizing: 'border-box', textAlign: 'center', font: 'inherit', fontSize: 22, fontWeight: 600, padding: 0, borderRadius: 6, border: '1px solid var(--line-4)', background: 'var(--bg-2)', color: 'var(--text-1)', caretColor: 'var(--azure)' };
// Status lines carry an icon AND words, never hue alone (blue / purple / amber — not a red-versus-other pair).
const status: CSSProperties = { fontSize: 13, display: 'flex', alignItems: 'flex-start', gap: 8, padding: '6px 10px', borderRadius: 6, border: '1px solid var(--azure)', background: 'var(--bg-2)', color: 'var(--text-1)' };
const sendingStatus: CSSProperties = { ...status, borderColor: 'var(--azure)', color: 'var(--azure)' };
const sentStatus: CSSProperties = { ...status, borderColor: 'var(--iris)', color: 'var(--iris)' };
const failure: CSSProperties = { ...status, borderStyle: 'dashed', borderWidth: 2, borderColor: 'var(--amber)', color: 'var(--warning)' };

function Brand() {
  return (
    <div id="email-sign-in-brand">
      <div id="email-sign-in-title" style={brandName}>CAD SI</div>
      <div id="email-sign-in-subtitle" style={brandSub}>Computer Aided Design Super Intelligence Studio</div>
    </div>
  );
}

export default function EmailSignIn() {
  const [email, setEmail] = useState('');
  const [boxesState, setBoxesState] = useState<CodeBoxesState>(emptyCode);
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<SendFeedback>({ state: 'idle' });
  const boxesRef = useRef<CodeBoxesState>(boxesState);
  const inputsRef = useRef<Array<HTMLInputElement | null>>([]);
  const submittingRef = useRef(false);

  const setCodeBoxes = (next: CodeBoxesState) => {
    boxesRef.current = next;
    setBoxesState(next);
  };

  useEffect(() => {
    if (step !== 'code') return;
    inputsRef.current[boxesState.focus]?.focus();
  }, [step, boxesState.focus]);

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    const again = step === 'code';
    setBusy(true); setError(''); setFeedback({ state: 'sending' });
    try {
      setNote(await requestEmailCode(email.trim()));
      if (again) setCodeBoxes(emptyCode());   // the new code replaces the old one
      setStep('code');
      setFeedback(again ? { state: 'sent', at: new Date() } : { state: 'idle' });
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
      setFeedback({ state: 'idle' });
    } finally { setBusy(false); }
  };

  const verifyCode = async (value: string) => {
    if (value.length !== CODE_LENGTH || submittingRef.current) return;
    submittingRef.current = true;
    setBusy(true); setError('');
    try {
      await verifyEmailCode(email.trim(), value);
      location.reload();   // signed in: the page loads again, then the wait-until-ready screen starts the CAD server
    } catch (problem) {
      submittingRef.current = false;
      setError(problem instanceof Error ? problem.message : String(problem));
      setCodeBoxes(emptyCode());
      setBusy(false);
    }
  };

  const apply = (result: { state: CodeBoxesState; submit: boolean }) => {
    setCodeBoxes(result.state);
    if (result.submit) void verifyCode(codeValue(result.state));
  };

  const onBoxKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (busy) return;
    if (event.key === 'Backspace') {
      event.preventDefault();
      setCodeBoxes(backspace(boxesRef.current));
      return;
    }
    if (event.key === 'ArrowLeft') { event.preventDefault(); setCodeBoxes(moveFocus(boxesRef.current, -1)); return; }
    if (event.key === 'ArrowRight') { event.preventDefault(); setCodeBoxes(moveFocus(boxesRef.current, 1)); return; }
    if (event.key.length === 1 && digitsOf(event.key).length === 1) {
      event.preventDefault();
      apply(typeDigit(boxesRef.current, event.key));
    }
  };

  const onBoxChange = (event: FormEvent<HTMLInputElement>, index: number) => {
    if (busy) return;
    const found = digitsOf(event.currentTarget.value);
    if (found.length >= 2) { apply(pasteCode(found)); return; }
    if (found.length === 1) {
      const next = typeDigit({ ...boxesRef.current, focus: index }, found);
      apply(next);
    }
  };

  const onBoxPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    event.preventDefault();
    if (busy) return;
    apply(pasteCode(event.clipboardData.getData('text')));
  };

  const code = codeValue(boxesState);

  return (
    <div id="email-sign-in" style={page}>
      {step === 'email' ? (
        <form style={card} onSubmit={(event) => void send(event)}>
          <Brand />
          <div style={hint}>Enter your work email. We’ll send you a sign-in code.</div>
          <input id="email-sign-in-address" style={input} type="email" autoComplete="email" required autoFocus
                 value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@company.com" />
          <button id="email-sign-in-send" style={button} type="submit" disabled={busy || !email.trim()} aria-busy={feedback.state === 'sending'}>{sendLabel(feedback, false)}</button>
          {feedback.state === 'sending' && <div role="status" style={sendingStatus}><span aria-hidden="true">⏳</span><span>Sending your code…</span></div>}
          {error && <div role="alert" style={failure}><span aria-hidden="true">⚠</span><span>{error}</span></div>}
        </form>
      ) : (
        <form style={card} onSubmit={(event) => { event.preventDefault(); void verifyCode(code); }}>
          <Brand />
          <div style={heading}>Enter your code</div>
          <div style={hint}>{note}</div>
          <div id="email-sign-in-code" role="group" aria-label="Six-digit sign-in code" style={boxes}>
            {boxesState.digits.map((digit, index) => (
              <input
                key={index}
                id={`email-sign-in-code-${index}`}
                ref={(node) => { inputsRef.current[index] = node; }}
                style={box}
                type="text"
                inputMode="numeric"
                autoComplete={index === 0 ? 'one-time-code' : 'off'}
                pattern="[0-9]*"
                maxLength={index === 0 ? CODE_LENGTH : 1}
                aria-label={`Digit ${index + 1} of ${CODE_LENGTH}`}
                value={digit}
                disabled={busy}
                onChange={(event) => onBoxChange(event, index)}
                onKeyDown={onBoxKeyDown}
                onPaste={onBoxPaste}
                onFocus={() => setCodeBoxes({ ...boxesRef.current, focus: index })}
              />
            ))}
          </div>
          <button id="email-sign-in-verify" style={button} type="submit" disabled={busy || code.length !== CODE_LENGTH}>Sign in</button>
          {error && <div role="alert" style={failure}><span aria-hidden="true">⚠</span><span>{error}</span></div>}
          <button id="email-sign-in-resend" type="button" style={resendButton} disabled={busy} aria-busy={feedback.state === 'sending'} onClick={() => void send()}>
            <span aria-hidden="true">{feedback.state === 'sending' ? '⏳' : '↻'}</span>{sendLabel(feedback, true)}
          </button>
          <div id="email-sign-in-resend-status" role="status" aria-live="polite">
            {feedback.state === 'sending' && <div style={sendingStatus}><span aria-hidden="true">⏳</span><span>Sending a new code…</span></div>}
            {feedback.state === 'sent' && <div style={sentStatus}><span aria-hidden="true">✔</span><span>{sentText(feedback.at)}</span></div>}
          </div>
          <button type="button" style={link} disabled={busy} onClick={() => { setStep('email'); setCodeBoxes(emptyCode()); setError(''); setFeedback({ state: 'idle' }); }}>Use a different email</button>
        </form>
      )}
    </div>
  );
}
