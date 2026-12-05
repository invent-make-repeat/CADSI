/** The editor's Explain: shows where to ask (a Bot over MCP); there is no built-in chat. */
import { BOT_INSTEAD_NOTE } from '../WorkWithBot';

export interface ExplainSink {
  /** The explanation so far (Markdown), after each new piece. */
  text(markdown: string): void;
  done(): void;
  error(message: string): void;
}

export interface ExplainBody {
  file: string;
  document_name?: string;
  selection_text: string;
  start_line: number;
  end_line: number;
  context_code: string;
}

/** Whole lines covered by `from`–`to`, with their numbers. */
export function selectedLines(code: string, from: number, to: number) {
  const lineOf = (offset: number) => code.slice(0, offset).split('\n').length;
  const start = lineOf(from), end = lineOf(Math.max(from, to - 1));
  const lines = code.split('\n').slice(start - 1, end).join('\n');
  return { start, end, text: lines, label: start === end ? `line ${start}` : `lines ${start}–${end}` };
}

/**
 * Explain used to stream an answer from the built-in chat. CAD SI has no built-in chat now (a Bot works on cadsi.studio
 * over MCP instead), so this says where to ask and never calls the old assistant route.
 */
export async function streamExplain(_body: ExplainBody, _signal: AbortSignal, sink: ExplainSink): Promise<void> {
  sink.text(BOT_INSTEAD_NOTE);
  sink.done();
}
