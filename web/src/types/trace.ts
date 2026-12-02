export type NodeName =
  | 'context'
  | 'router'
  | 'react'
  | 'plan-and-execute'
  | 'reflection'
  | 'response';

export type TraceEvent = Record<string, unknown> & {
  type: string;
  node?: NodeName;
};
