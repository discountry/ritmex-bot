/**
 * Daily mention counts for one coin from AssetFeed (https://assetfeed.com/market-data/api?utm_source=github&utm_medium=pr&utm_campaign=integrations&utm_content=ritmex-bot),
 * used to see whether attention on it jumped before a market-making strategy is started.
 */

const CHART_URL = "https://api.assetfeed.com/api/v2/get_chart_data";
const WINDOW_DAYS = 7;
/** Fewer earlier days than this is too little to call anything usual. */
const MIN_BASELINE_DAYS = 4;

export const DEFAULT_SPIKE_THRESHOLD = 2;

export interface MentionDay {
  date: string;
  value: number;
}

function isMentionDay(day: unknown): day is MentionDay {
  const { date, value } = (day ?? {}) as Partial<MentionDay>;
  return typeof date === "string" && typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export interface AttentionReading {
  asset: string;
  source: "AssetFeed";
  latest: { date: string; mentions: number } | null;
  baseline: { days: number; average: number | null };
  ratio: number | null;
  threshold: number;
  /** null when there are too few days to compare */
  spike: boolean | null;
}

export async function fetchMentions(
  asset: string,
  apiKey: string,
  timeoutMs: number,
  fetchFn: typeof fetch = fetch
): Promise<MentionDay[]> {
  const query = new URLSearchParams({
    class: "crypto",
    identifier: asset,
    kind: "mentions",
    days: String(WINDOW_DAYS),
  });
  const response = await fetchFn(`${CHART_URL}?${query}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(timeoutMs),
  }).catch((error: unknown) => {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new Error("AssetFeed request timeout");
    }
    throw error;
  });
  const body = (await response.json().catch(() => null)) as {
    success?: boolean;
    data?: { series?: MentionDay[] };
    error?: { code?: string; message?: string };
  } | null;
  const series = body?.data?.series;
  if (!response.ok || body?.success !== true || !Array.isArray(series) || !series.every(isMentionDay)) {
    const reason = body?.error?.message ?? body?.error?.code ?? "unexpected response";
    throw new Error(`AssetFeed request failed (HTTP ${response.status}): ${reason}`);
  }
  return series;
}

/** Compares the newest counted day with the average of the days before it. */
export function readAttention(asset: string, series: MentionDay[], threshold: number): AttentionReading {
  const counted = [...series].sort((a, b) => a.date.localeCompare(b.date));
  const latest = counted.at(-1) ?? null;
  const earlier = counted.slice(0, -1);
  const average =
    earlier.length >= MIN_BASELINE_DAYS
      ? earlier.reduce((sum, day) => sum + day.value, 0) / earlier.length
      : null;
  const ratio = latest && average ? latest.value / average : null;

  return {
    asset,
    source: "AssetFeed",
    latest: latest ? { date: latest.date, mentions: latest.value } : null,
    baseline: { days: earlier.length, average: average === null ? null : Math.round(average) },
    ratio: ratio === null ? null : Number(ratio.toFixed(2)),
    threshold,
    spike: ratio === null ? null : ratio >= threshold,
  };
}
