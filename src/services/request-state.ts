import type {
  ModelSummary,
  RequestStateAggregate,
  RequestStateRecord,
  RequestStateResponse,
  RouteSummary,
  SinceDuration,
} from "../models/request-state.ts";
import { sinceDurationToMilliseconds } from "../models/request-state.ts";
import type { RequestStore } from "../models/request-store.ts";

function nearestRank(durations: readonly number[], percentile: number): number | null {
  if (durations.length === 0) {
    return null;
  }

  const sorted = [...durations].sort((left, right) => left - right);
  const index = Math.ceil(percentile * sorted.length) - 1;
  return sorted[index] ?? null;
}

export function aggregateRequestState(
  records: readonly RequestStateRecord[],
): RequestStateAggregate {
  let cost: number | null = 0;
  let promptTokens = 0;
  let requestsWithPromptTokens = 0;

  for (const record of records) {
    if (record.promptTokens !== null) {
      promptTokens += record.promptTokens;
      requestsWithPromptTokens += 1;
    }
    if (record.modelUsed === null || !record.modelUsed.endsWith(":free")) {
      cost = null;
    }
  }

  const durations = records.map((record) => record.durationMs);
  return {
    total: records.length,
    errors: records.filter((record) => record.status === "error").length,
    promptTokens,
    requestsWithPromptTokens,
    cost,
    p50DurationMs: nearestRank(durations, 0.5),
    p95DurationMs: nearestRank(durations, 0.95),
  };
}

function compareGroupKeys(left: string | null, right: string | null): number {
  if (left === null) {
    return right === null ? 0 : 1;
  }
  if (right === null) {
    return -1;
  }
  return left < right ? -1 : left > right ? 1 : 0;
}

function groupByKey<Key extends string>(
  records: readonly RequestStateRecord[],
  selectKey: (record: RequestStateRecord) => Key | null,
): Array<{ key: Key | null; records: RequestStateRecord[] }> {
  const grouped = new Map<Key | null, RequestStateRecord[]>();
  for (const record of records) {
    const key = selectKey(record);
    const bucket = grouped.get(key);
    if (bucket) {
      bucket.push(record);
    } else {
      grouped.set(key, [record]);
    }
  }

  return [...grouped.entries()]
    .sort(([left], [right]) => compareGroupKeys(left, right))
    .map(([key, groupRecords]) => ({ key, records: groupRecords }));
}

export function aggregateRequestGroups(records: readonly RequestStateRecord[]): {
  byRoute: RouteSummary[];
  byModel: ModelSummary[];
} {
  const byRoute = groupByKey(records, (record) => record.route).map(({ key, records: group }) => ({
    route: key,
    ...aggregateRequestState(group),
  }));
  const byModel = groupByKey(records, (record) => record.modelUsed).map(
    ({ key, records: group }) => ({
      model: key,
      ...aggregateRequestState(group),
    }),
  );
  return { byRoute, byModel };
}

export function createRequestStateService(options: {
  requestStore: Pick<RequestStore, "listInRange">;
  now: () => Date;
}): {
  get(since: SinceDuration): Promise<RequestStateResponse>;
} {
  return {
    async get(since) {
      const toDate = options.now();
      const to = toDate.toISOString();
      const from = new Date(toDate.getTime() - sinceDurationToMilliseconds(since)).toISOString();
      const records = await options.requestStore.listInRange(from, to);
      return {
        summary: {
          since,
          from,
          to,
          ...aggregateRequestState(records),
        },
        ...aggregateRequestGroups(records),
      };
    },
  };
}
