import type { Key } from 'ink';

/** The command line being typed: its text, the cursor, and where in the history ↑ ↓ are. */
export interface LineState {
  text: string;
  cursor: number;
  history: string[];
  /** Index into history while browsing it; history.length when editing a new line. */
  at: number;
  /** The new line being typed before browsing the history, restored by ↓ past the end. */
  draft: string;
}

export const emptyLine = (history: string[] = []): LineState => ({ text: '', cursor: 0, history, at: history.length, draft: '' });

const set = (s: LineState, text: string, cursor = text.length): LineState => ({ ...s, text, cursor: Math.max(0, Math.min(cursor, text.length)) });

/** Apply one key press to the line; undefined when the key isn't for the line editor. */
export function editLine(s: LineState, input: string, key: Key): LineState | undefined {
  const { text, cursor } = s;
  if (key.leftArrow) return set(s, text, cursor - 1);
  if (key.rightArrow) return set(s, text, cursor + 1);
  if (key.home || (key.ctrl && input === 'a')) return set(s, text, 0);
  if (key.end || (key.ctrl && input === 'e')) return set(s, text, text.length);
  if (key.ctrl && input === 'u') return set(s, text.slice(cursor), 0);
  if (key.ctrl && input === 'k') return set(s, text.slice(0, cursor), cursor);
  if (key.ctrl && input === 'w') {
    const start = text.slice(0, cursor).replace(/\S+\s*$/, '').length;
    return set(s, text.slice(0, start) + text.slice(cursor), start);
  }
  // Terminals send backspace as \x7f, which Ink reports as "delete".
  if (key.backspace || key.delete) return cursor ? set(s, text.slice(0, cursor - 1) + text.slice(cursor), cursor - 1) : s;
  if (key.upArrow) {
    if (s.at === 0) return s;
    const draft = s.at === s.history.length ? text : s.draft;
    return { ...set(s, s.history[s.at - 1]!), at: s.at - 1, draft };
  }
  if (key.downArrow) {
    if (s.at >= s.history.length) return s;
    const at = s.at + 1;
    return { ...set(s, at === s.history.length ? s.draft : s.history[at]!), at };
  }
  if (input && !key.ctrl && !key.meta && !key.return && !key.tab && !key.escape) {
    const clean = input.replace(/[\r\n]+/g, ' ');
    return set(s, text.slice(0, cursor) + clean + text.slice(cursor), cursor + clean.length);
  }
  return undefined;
}

/** After running the line: an empty line, with the command at the end of the history (once). */
export function submitLine(s: LineState): LineState {
  const command = s.text.trim();
  const history = command && s.history.at(-1) !== command ? [...s.history, command].slice(-500) : s.history;
  return emptyLine(history);
}
