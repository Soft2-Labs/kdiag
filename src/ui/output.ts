/** A line of the terminal panel: a command typed, its output, or a note from kdiag. */
export interface OutLine {
  text: string;
  kind: 'cmd' | 'out' | 'err' | 'note' | 'fail';
}

const MAX_LINES = 5000;

/** The terminal panel's lines; output arrives in chunks that may end mid-line. */
export class OutputBuffer {
  lines: OutLine[] = [];
  private partial: Partial<Record<'out' | 'err', string>> = {};

  add(text: string, kind: OutLine['kind']) {
    for (const line of text.split('\n')) this.lines.push({ text: line, kind });
    this.trim();
  }

  /** A chunk of a command's output; a trailing partial line is held until its end arrives (or flush). */
  chunk(text: string, stream: 'out' | 'err') {
    const parts = ((this.partial[stream] ?? '') + text.replace(/\r\n/g, '\n')).split('\n');
    this.partial[stream] = parts.pop()!;
    for (const line of parts) this.lines.push({ text: line, kind: stream });
    this.trim();
  }

  flush() {
    for (const stream of ['out', 'err'] as const) {
      if (this.partial[stream]) this.lines.push({ text: this.partial[stream]!, kind: stream });
    }
    this.partial = {};
  }

  clear() {
    this.lines = [];
    this.partial = {};
  }

  private trim() {
    if (this.lines.length > MAX_LINES * 1.2) this.lines.splice(0, this.lines.length - MAX_LINES);
  }
}
