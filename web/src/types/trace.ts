export type NodeName =
  | 'context'
  | 'router'
  | 'react'
  | 'plan-and-execute'
  | 'team'
  | 'reflection'
  | 'response';

export type TraceEvent = Record<string, unknown> & {
  type: string;
  node?: NodeName;
};
