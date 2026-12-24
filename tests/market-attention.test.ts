import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeCliCommand } from "../src/cli/command-executor";
import { parseCommandArgv } from "../src/cli/command-parser";
import { readAttention, type MentionDay } from "../src/utils/attention";

// Seven days that end the day before yesterday, seen from the fixed "now" below.
const NOW = Date.parse("2026-03-10T12:00:00Z");
const DATES = ["03-02", "03-03", "03-04", "03-05", "03-06", "03-07", "03-08"].map((d) => `2026-${d}`);

const week = (...values: number[]): MentionDay[] =>
  values.map((value, i) => ({ date: DATES[i]!, value }));

const reply = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

const chart = (series: MentionDay[]) => reply(200, { success: true, data: { kind: "mentions", series } });

const run = (argv: string[], fetchFn: typeof fetch) =>
  executeCliCommand(parseCommandArgv(["market", "attention", ...argv])!, { fetchFn, now: () => NOW });

describe("market attention", () => {
  beforeEach(() => vi.stubEnv("ASSETFEED_API_KEY", "test-key"));
  afterEach(() => vi.unstubAllEnvs());

  it("asks for 7 days of mentions and reports the newest day that arrived", async () => {
    const fetchFn = chart(week(100, 110, 90, 100, 105, 95, 120));
    const result = await run(["--asset", "Bitcoin"], fetchFn);

    const [url, init] = vi.mocked(fetchFn).mock.calls[0]!;
    expect(String(url)).toBe(
      "https://api.assetfeed.com/api/v2/get_chart_data?class=crypto&identifier=bitcoin&kind=mentions&days=7"
    );
    expect(init?.headers).toEqual({ Authorization: "Bearer test-key" });
    expect(result.exitCode).toBe(0);
    expect(result.payload).toMatchObject({
      success: true,
      data: {
        latest: { date: "2026-03-08", mentions: 120 },
        baseline: { days: 6, average: 100 },
        ratio: 1.2,
        spike: false,
      },
    });
  });

  it("holds a gated start on a spike and passes a quiet day", async () => {
    const spike = await run(["--asset", "bitcoin", "--gate"], chart(week(100, 100, 100, 100, 100, 100, 250)));
    expect(spike.exitCode).toBe(8);
    expect(spike.payload).toMatchObject({ success: false, error: { code: "ATTENTION_HOLD", details: { ratio: 2.5 } } });

    const quiet = await run(["--asset", "bitcoin", "--gate"], chart(week(100, 100, 100, 100, 100, 100, 100)));
    expect(quiet.exitCode).toBe(0);
  });

  it("reports a spike without failing when there is no --gate", async () => {
    const result = await run(["--asset", "bitcoin", "--threshold", "1.5"], chart(week(100, 100, 100, 100, 100, 100, 160)));
    expect(result.exitCode).toBe(0);
    expect(result.payload).toMatchObject({ data: { spike: true, threshold: 1.5 } });
  });

  it("counts a day without mentions as zero", () => {
    expect(readAttention("bitcoin", week(100, 100, 0, 100, 100, 100, 100), 2)).toMatchObject({
      latest: { date: "2026-03-08", mentions: 100 },
      baseline: { days: 6, average: 83 },
      spike: false,
    });
  });

  it("does not call anything a spike with too few days, and the gate stays closed", async () => {
    const series = week(100, 100, 100, 900);
    expect(readAttention("bitcoin", series, 2)).toMatchObject({ ratio: null, spike: null });

    const gated = await run(["--asset", "bitcoin", "--gate"], chart(series));
    expect(gated.exitCode).toBe(8);
  });

  it("does not let a value that is not a count pass the gate", async () => {
    for (const bad of ["1e999", "-5", '"100"']) {
      const series = DATES.map((date, i) => `{"date":"${date}","value":${i === 1 ? bad : 100}}`).join(",");
      const fetchFn = vi.fn(
        async () => new Response(`{"success":true,"data":{"series":[${series}]}}`)
      ) as unknown as typeof fetch;
      const result = await run(["--asset", "bitcoin", "--gate"], fetchFn);
      expect(result.exitCode, bad).toBe(6);
      expect(result.payload).toMatchObject({ error: { message: "AssetFeed request failed (HTTP 200): unexpected response" } });
    }

    const holes = await run(["--asset", "bitcoin", "--gate"], reply(200, { success: true, data: { series: [null] } }));
    expect(holes.exitCode).toBe(6);
    expect(holes.payload).toMatchObject({ error: { message: "AssetFeed request failed (HTTP 200): unexpected response" } });
  });

  it("needs a key and passes API errors through", async () => {
    const limited = await run(
      ["--asset", "bitcoin", "--gate"],
      reply(429, { success: false, error: { code: "rate_limited", message: "Try later" } })
    );
    expect(limited.exitCode).toBe(6);
    expect(limited.payload).toMatchObject({ error: { message: "AssetFeed request failed (HTTP 429): Try later" } });

    vi.stubEnv("ASSETFEED_API_KEY", "");
    const fetchFn = chart([]);
    const noKey = await run(["--asset", "bitcoin"], fetchFn);
    expect(noKey.exitCode).toBe(3);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("rejects a missing coin or a threshold of 1 or less", () => {
    expect(() => parseCommandArgv(["market", "attention"])).toThrow("--asset");
    expect(() => parseCommandArgv(["market", "attention", "--asset", "bitcoin", "--threshold", "1"])).toThrow(
      "--threshold"
    );
  });
});
