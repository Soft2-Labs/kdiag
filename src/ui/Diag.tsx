import { useEffect, useRef, useState } from 'react';
import { Box, Text, useApp, useInput, useWindowSize } from 'ink';
import { type Kube, errorMessage } from 'k2ools-commons';
import { type Check, type Result, builtinChecks, runChecks } from '../checks.ts';
import { Explainer } from '../explain.ts';
import { type Mode, Session } from '../session.ts';
import { type LineState, editLine, emptyLine, submitLine } from './line.ts';
import { type OutLine, OutputBuffer } from './output.ts';
import { checkRows } from './rows.ts';

interface Props {
  kube: Kube;
  mode: Mode;
  image: string;
  custom: Check[];
  /** Told about the session once it runs, so it is stopped however kdiag exits. */
  onSession: (session: Session) => void;
}

type Focus = 'terminal' | 'checks';

/** Error lines split into rows of `width`, so none of the message is cut off. */
function wrapErrors(lines: OutLine[], width: number): OutLine[] {
  if (width < 10) return lines;
  return lines.flatMap((l) => (l.kind === 'fail' && l.text.length > width ? (l.text.match(new RegExp(`.{1,${width}}`, 'g')) ?? []).map((text) => ({ ...l, text })) : [l]));
}

/** A name in a column of `width`, cut with … if longer, and always followed by a space. */
const fit = (name: string, width: number) => (name.length < width ? name.padEnd(width) : `${name.slice(0, width - 2)}… `);

/** Rows of command output the terminal panel keeps, however many checks there are. */
const MIN_OUTPUT = 8;
type Hint = [keys: string, what: string];

const ICONS: Record<Result['state'], [string, string]> = {
  waiting: ['·', 'gray'],
  running: ['…', 'cyan'],
  ok: ['✔', 'green'],
  fail: ['✖', 'red'],
  unknown: ['⚠', 'yellow'],
};
const OUT_COLORS: Record<OutLine['kind'], string | undefined> = { cmd: 'cyanBright', out: undefined, err: 'yellow', note: 'gray', fail: 'red' };

/** The diagnostics screen: connectivity checks on top, a terminal into the diagnostics container below. */
export function Diag({ kube, mode, image, custom, onSession }: Props) {
  const { exit } = useApp();
  const { rows, columns } = useWindowSize();
  const [session, setSession] = useState<Session>();
  const [failed, setFailed] = useState(false);
  const [checks, setChecks] = useState<Check[]>([]);
  const [results, setResults] = useState<Record<string, Result>>({});
  const [checking, setChecking] = useState(false);
  const [line, setLine] = useState<LineState>(emptyLine());
  const [focus, setFocus] = useState<Focus>('terminal');
  const [selected, setSelected] = useState(0);
  const [scroll, setScroll] = useState(0);
  const [running, setRunning] = useState<AbortController>();
  const [, setTick] = useState(0);
  const out = useRef(new OutputBuffer()).current;
  const redraw = () => setTick((t) => t + 1);
  const namespace = mode.kind === 'ephemeral' ? mode.target.namespace : mode.namespace;

  // Start the container, then run the checks.
  useEffect(() => {
    let cancelled = false;
    out.add(`kdiag uses ${image}`, 'note');
    Session.start(kube, mode, image, (text) => {
      if (out.lines.at(-1)?.text === text) return;
      out.add(text, 'note');
      redraw();
    })
      .then(async (s) => {
        onSession(s);
        if (cancelled) return s.stop();
        setSession(s);
        const where = s.kind === 'ephemeral' ? `ephemeral container ${s.container} in pod ${s.pod}` : `pod ${s.pod}`;
        out.add(`ready: ${where}${s.restricted ? ' (restricted Pod Security: no ping)' : ''}`, 'note');
        out.add('type a command (curl, dig, nc, ping, wget, …) and press enter; ctrl+c stops it', 'note');
        const [local, others] = await Promise.all([
          kube.core.listNamespacedService({ namespace }).then((l) => l.items, () => []),
          kube.core.listServiceForAllNamespaces().then((l) => l.items, () => []),
        ]);
        const all = [...builtinChecks(namespace, local, others), ...custom];
        setChecks(all);
        void check(s, all);
      })
      .catch((err) => {
        out.add(errorMessage(err), 'fail');
        out.add('press q or esc to quit', 'note');
        setFailed(true);
        redraw();
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function check(s: Session, list: Check[]) {
    setChecking(true);
    setResults(Object.fromEntries(list.map((c) => [c.id, { state: 'waiting', detail: '' }])));
    const explainer = new Explainer(kube, { namespace: s.namespace, name: s.pod });
    await runChecks(
      list,
      (command, output, signal) => s.run(command, output, signal),
      (id, result) => setResults((r) => ({ ...r, [id]: result })),
      { explain: (c, r) => explainer.explain(c, r) },
    );
    setChecking(false);
  }

  async function execute(command: string) {
    if (!session) return;
    if (command === 'exit' || command === 'quit') return exit();
    if (command === 'clear') {
      out.clear();
      return redraw();
    }
    out.add(`$ ${command}`, 'cmd');
    const abort = new AbortController();
    setRunning(abort);
    try {
      const code = await session.run(
        command,
        (text, stream) => {
          out.chunk(text, stream);
          redraw();
        },
        abort.signal,
        { tty: true },
      );
      out.flush();
      if (code !== 0 && !abort.signal.aborted) out.add(`exit ${code}`, 'fail');
    } catch (err) {
      out.flush();
      out.add(errorMessage(err), 'fail');
    }
    setRunning(undefined);
  }

  useInput((input, key) => {
    if (key.ctrl && input === 'c') return running ? running.abort() : exit();
    if (key.ctrl && input === 'd') return exit();
    if (failed || !session) return key.escape || input === 'q' ? exit() : undefined;
    if (key.ctrl && input === 'r') return void (checking || check(session, checks));
    if (key.ctrl && input === 'l') {
      out.clear();
      return redraw();
    }
    if (key.tab) return setFocus(focus === 'terminal' ? 'checks' : 'terminal');

    if (focus === 'checks') {
      if (key.upArrow) return setSelected(Math.max(0, selected - 1));
      if (key.downArrow) return setSelected(Math.min(checks.length - 1, selected + 1));
      if (input === 'r') return void (checking || check(session, checks));
      if (input === 'q' || key.escape) return exit();
      if (key.return && checks[selected]) {
        setLine({ ...emptyLine(line.history), text: checks[selected]!.run, cursor: checks[selected]!.run.length });
        return setFocus('terminal');
      }
      return;
    }

    const page = Math.max(1, outputHeight - 1);
    if (key.pageUp) return setScroll(Math.min(Math.max(0, out.lines.length - outputHeight), scroll + page));
    if (key.pageDown) return setScroll(Math.max(0, scroll - page));
    if (key.escape) return setLine(emptyLine(line.history));
    // A pasted line arrives in one piece, ending in a newline: run it as if enter were pressed.
    const pasted = !key.return && /[\r\n]/.test(input) ? editLine(line, input.split(/[\r\n]/)[0]!, key) : undefined;
    if (key.return || pasted) {
      const current = pasted ?? line;
      const command = current.text.trim();
      if (!command || running) return pasted && setLine(pasted);
      setLine(submitLine(current));
      setScroll(0);
      return void execute(command);
    }
    const next = editLine(line, input, key);
    if (next) setLine(next);
  });

  // Layout: header (3 rows), checks panel, terminal panel, keys (1 row).
  const checkLines = checkRows(checks, results);
  // The checks get the room they need, as long as the terminal keeps at least MIN_OUTPUT rows.
  const checksHeight = Math.max(1, Math.min(checkLines.length || 1, Math.max(Math.floor((rows - 4) / 2) - 2, rows - 4 - 2 - 3 - MIN_OUTPUT)));
  const clipped = checkLines.length > checksHeight;
  const visibleChecks = clipped ? checksHeight - 1 : checksHeight;
  const outputHeight = Math.max(1, rows - 4 - (checksHeight + 2) - 3);
  const selectedRow = checkLines.findIndex((r) => r.kind === 'check' && r.index === selected);
  const checksTop = focus === 'checks' ? Math.max(0, Math.min(selectedRow - Math.floor(visibleChecks / 2), checkLines.length - visibleChecks)) : 0;
  const hidden = checkLines.length - visibleChecks;
  // Errors are wrapped to the panel's width (they say what to do); other lines are cut at its edge.
  const end = out.lines.length - scroll;
  const shown = wrapErrors(out.lines.slice(Math.max(0, end - outputHeight), end), columns - 4).slice(-outputHeight);
  const nameWidth = Math.min(34, Math.max(8, ...checks.map((c) => c.name.length)) + 2);
  const counts = Object.values(results).reduce<Record<string, number>>((n, r) => ({ ...n, [r.state]: (n[r.state] ?? 0) + 1 }), {});
  const summary = checks.length ? [`${counts.ok ?? 0} ok`, counts.fail ? `${counts.fail} failing` : '', counts.unknown ? `${counts.unknown} unknown` : '', checking ? 'checking…' : ''].filter(Boolean).join(' · ') : '';
  const prompt = session ? `${session.pod}${session.kind === 'ephemeral' ? `/${session.container}` : ''} $ ` : '';

  const hints: Hint[] =
    focus === 'checks'
      ? [['↑ ↓', 'select'], ['enter', 'edit in terminal'], ['r', 'check again'], ['tab', 'terminal'], ['q', 'quit']]
      : [['enter', 'run'], ['↑ ↓', 'history'], ['pgup pgdn', 'scroll'], ['tab', 'checks'], ['ctrl+r', 'check again'], ['ctrl+c', running ? 'stop command' : 'quit']];

  return (
    <Box flexDirection="column" height={rows}>
      <Box borderStyle="round" borderColor="cyanBright" paddingX={1}>
        <Text wrap="truncate-end">
          <Text bold inverse color="cyanBright"> kdiag </Text> › {mode.kind === 'ephemeral' ? `${namespace}/${mode.target.kind === 'pod' ? mode.target.name : `${mode.target.kind}/${mode.target.name}`}` : `namespace ${namespace}`}
          {' · '}
          {session ? (session.kind === 'ephemeral' ? `ephemeral container ${session.container}` : `standalone pod ${session.pod}`) : failed ? <Text color="red">failed</Text> : <Text color="yellow">starting…</Text>}
          {' · ctx '}
          {kube.context}
        </Text>
      </Box>

      <Box flexDirection="column" borderStyle="single" borderColor={focus === 'checks' ? 'cyanBright' : 'gray'} paddingX={1} height={checksHeight + 2}>
        {checkLines.length === 0 ? (
          <Text dimColor>{failed ? 'no checks: the diagnostics container did not start' : 'connectivity checks start once the diagnostics container runs'}</Text>
        ) : (
          checkLines.slice(checksTop, checksTop + visibleChecks).map((row, i) =>
            row.kind === 'group' ? (
              <Text key={i} bold color="cyanBright" wrap="truncate-end">
                {row.title}
                {row.first && summary ? <Text dimColor color="white">{`  ${summary}`}</Text> : ''}
              </Text>
            ) : row.kind === 'why' ? (
              <Text key={i} wrap="truncate-end" dimColor>
                {'     ↳ '}{row.text}
              </Text>
            ) : (
              <Text key={i} wrap="truncate-end" inverse={focus === 'checks' && row.index === selected}>
                {' '}
                <Text color={ICONS[row.result.state][1]}>{ICONS[row.result.state][0]}</Text> {fit(row.check.name, nameWidth)}
                <Text color={row.result.state === 'fail' ? 'red' : row.result.state === 'unknown' ? 'yellow' : undefined} dimColor={row.result.state === 'ok'}>
                  {row.result.detail}
                </Text>
              </Text>
            ),
          )
        )}
        {clipped ? <Text dimColor>{`  … ${hidden} more: tab, then ↑ ↓`}</Text> : null}
      </Box>

      <Box flexDirection="column" borderStyle="single" borderColor={focus === 'terminal' ? 'cyanBright' : 'gray'} paddingX={1} flexGrow={1}>
        <Box flexDirection="column" height={outputHeight}>
          {shown.map((l, i) => (
            <Text key={i} color={OUT_COLORS[l.kind]} bold={l.kind === 'cmd'} wrap="truncate-end">
              {l.text || ' '}
            </Text>
          ))}
        </Box>
        <Text wrap="truncate-end">
          <Text color="green">{prompt}</Text>
          {running ? (
            <Text dimColor>running… ctrl+c stops it</Text>
          ) : session ? (
            <>
              {line.text.slice(0, line.cursor)}
              <Text inverse>{line.text[line.cursor] ?? ' '}</Text>
              {line.text.slice(line.cursor + 1)}
            </>
          ) : (
            ''
          )}
          {scroll ? <Text color="yellow">{`   ↑ ${scroll} lines up`}</Text> : ''}
        </Text>
      </Box>

      <Text wrap="truncate-end">
        {' '}
        {hints.map(([keys, what]) => (
          <Text key={keys}>
            <Text bold color="yellowBright">{keys}</Text> {what}
            {'  '}
          </Text>
        ))}
      </Text>
    </Box>
  );
}
