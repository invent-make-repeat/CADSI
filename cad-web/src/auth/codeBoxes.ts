/**
 * Pure helpers for the six-box email sign-in code (EmailSignIn.tsx). No DOM.
 * Each box holds one digit. Typing advances; the sixth digit or a 6-digit paste is ready to verify.
 */
export const CODE_LENGTH = 6;

export type CodeBoxesState = {
  digits: string[];
  focus: number;
};

export function emptyCode(): CodeBoxesState {
  return { digits: Array.from({ length: CODE_LENGTH }, () => ''), focus: 0 };
}

export const codeValue = (state: CodeBoxesState) => state.digits.join('');

export const codeComplete = (state: CodeBoxesState) =>
  state.digits.length === CODE_LENGTH && state.digits.every((digit) => digit.length === 1 && digit >= '0' && digit <= '9');

/** Digits only, at most six. */
export const digitsOf = (text: string) => text.replace(/\D/g, '').slice(0, CODE_LENGTH);

const clamp = (index: number) => Math.max(0, Math.min(CODE_LENGTH - 1, index));

/** Register one digit in the focused box and advance. The sixth filled digit is ready to auto-submit. */
export function typeDigit(state: CodeBoxesState, raw: string): { state: CodeBoxesState; submit: boolean } {
  const digit = digitsOf(raw);
  if (digit.length !== 1) return { state, submit: false };
  const digits = state.digits.slice();
  const at = clamp(state.focus);
  digits[at] = digit;
  const next = { digits, focus: at < CODE_LENGTH - 1 ? at + 1 : at };
  return { state: next, submit: codeComplete(next) };
}

/** Clear the current box, or the previous one if the current box is empty, and move back. */
export function backspace(state: CodeBoxesState): CodeBoxesState {
  const digits = state.digits.slice();
  const at = clamp(state.focus);
  if (digits[at]) {
    digits[at] = '';
    return { digits, focus: at > 0 ? at - 1 : 0 };
  }
  if (at > 0) {
    digits[at - 1] = '';
    return { digits, focus: at - 1 };
  }
  return { digits, focus: 0 };
}

/** Fill boxes from pasted or autofilled text. A full six-digit code is ready to auto-submit. */
export function pasteCode(text: string): { state: CodeBoxesState; submit: boolean } {
  const found = digitsOf(text);
  const digits = emptyCode().digits.slice();
  for (let i = 0; i < found.length; i++) digits[i] = found[i]!;
  const focus = found.length >= CODE_LENGTH ? CODE_LENGTH - 1 : found.length;
  const next = { digits, focus: clamp(focus) };
  return { state: next, submit: found.length === CODE_LENGTH };
}

export function moveFocus(state: CodeBoxesState, delta: number): CodeBoxesState {
  return { digits: state.digits.slice(), focus: clamp(state.focus + delta) };
}
