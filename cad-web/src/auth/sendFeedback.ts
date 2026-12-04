/** Click feedback for "Send code" / "Send a new code" on the email sign-in screen (EmailSignIn.tsx). */
// Busy while the request runs, then a short confirmation. Words and icons, never colour alone.
export type SendFeedback = { state: 'idle' } | { state: 'sending' } | { state: 'sent'; at: Date };
export const sendLabel = (feedback: SendFeedback, again: boolean) =>
  feedback.state === 'sending' ? (again ? 'Sending a new code…' : 'Sending code…') : again ? 'Send a new code' : 'Send code';
export const sentText = (at: Date) => `A new code was requested at ${at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. Check your email. The older code no longer works.`;

