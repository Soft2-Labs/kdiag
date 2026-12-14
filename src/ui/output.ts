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

  /**
   * A chunk of a command's output; a trailing partial line is held until its end arrives (or flush).
   * Terminal escape sequences are dropped, and a carriage return starts the line over (progress bars).
   */
  chunk(text: string, stream: 'out' | 'err') {
    const parts = ((this.partial[stream] ?? '') + plain(text)).split('\n');
    this.partial[stream] = parts.pop()!;
    for (const line of parts) this.lines.push({ text: overwrite(line), kind: stream });
    this.trim();
  }

  flush() {
    for (const stream of ['out', 'err'] as const) {
      if (this.partial[stream]) this.lines.push({ text: overwrite(this.partial[stream]!), kind: stream });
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

/** Text without escape sequences and control characters, with \r\n as \n. */
function plain(text: string): string {
  return text
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[@-Z\\-_]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f]/g, '');
}

/** What a line shows after its carriage returns: the text written last. */
const overwrite = (line: string) => line.split('\r').filter(Boolean).at(-1) ?? '';
