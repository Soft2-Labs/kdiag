import { useState } from 'react';
import type { Kube, Target } from 'k2ools-commons';
import { Picker } from 'k2ools-commons/ui';
import type { Check } from '../checks.ts';
import type { Mode, Session } from '../session.ts';
import { Diag } from './Diag.tsx';

interface Props {
  kube: Kube;
  query?: string;
  /** Pods matching the query, or none for a standalone pod in `namespace`. */
  targets: Target[];
  namespace: string;
  image: string;
  custom: Check[];
  reverse: boolean;
  onSession: (session: Session) => void;
}

/** Pick a pod when the query matched several, then diagnose from it (or from a standalone pod). */
export function App({ kube, query, targets, namespace, image, custom, reverse, onSession }: Props) {
  const [target, setTarget] = useState(targets.length === 1 ? targets[0] : undefined);
  if (query && !target) return <Picker tool="kdiag" targets={targets} query={query} context={kube.context} onPick={setTarget} />;
  const mode: Mode = target ? { kind: 'ephemeral', target } : { kind: 'standalone', namespace };
  return <Diag kube={kube} mode={mode} image={image} custom={custom} reverse={reverse} onSession={onSession} />;
}
