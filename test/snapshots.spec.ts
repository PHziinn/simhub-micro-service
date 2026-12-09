import {
  BadGatewayException,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { QueryCache } from "../src/simhub/simhub-query.module";

describe("local SimHub snapshots", () => {
  const createCache = () =>
    new QueryCache(
      new ConfigService({
        SIMHUB_SNAPSHOT_REFRESH_MS: 1000,
        SIMHUB_SNAPSHOT_MAX_AGE_MS: 5000,
      }),
    );
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Logger.prototype, "log").mockImplementation();
    jest.spyOn(Logger.prototype, "warn").mockImplementation();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("shares the initial load and isolates caller mutations", async () => {
    const cache = createCache();
    const load = jest.fn().mockResolvedValue([{ ticket: "A" }]);
    const values = await Promise.all(
      Array.from({ length: 40 }, () =>
        cache.snapshot<{ ticket: string }[]>("chamados", load),
      ),
    );
    values[0]![0]!.ticket = "changed";
    expect(await cache.snapshot("chamados", load)).toEqual([{ ticket: "A" }]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(cache.hasUsableSnapshots()).toBe(true);
  });

  it("refreshes without user requests and atomically replaces the copy", async () => {
    const cache = createCache();
    let finish!: (value: { ticket: string }[]) => void;
    const load = jest
      .fn()
      .mockResolvedValueOnce([{ ticket: "old" }])
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
    await cache.snapshot("chamados", load);
    jest.advanceTimersByTime(1000);
    const refresh = cache.tick();
    await Promise.resolve();
    expect(await cache.snapshot("chamados", load)).toEqual([{ ticket: "old" }]);
    await cache.tick();
    expect(load).toHaveBeenCalledTimes(2);
    finish([{ ticket: "new" }]);
    await refresh;
    expect(await cache.snapshot("chamados", load)).toEqual([{ ticket: "new" }]);
  });

  it("preserves the last copy on failures, stops serving when too old, and recovers", async () => {
    const cache = createCache();
    const load = jest
      .fn()
      .mockResolvedValueOnce(["old"])
      .mockRejectedValue(new ServiceUnavailableException({ retryAfter: 30 }));
    await cache.snapshot("chamados", load);
    jest.advanceTimersByTime(1000);
    await cache.tick();
    for (let i = 0; i < 40; i++)
      expect(await cache.snapshot("chamados", load)).toEqual(["old"]);
    expect(load).toHaveBeenCalledTimes(2);
    expect(cache.hasUsableSnapshots()).toBe(true);
    jest.advanceTimersByTime(4000);
    await expect(cache.snapshot("chamados", load)).rejects.toMatchObject({
      status: 503,
    });
    expect(() => cache.hasUsableSnapshots()).toThrow(
      ServiceUnavailableException,
    );
    load.mockResolvedValue(["recovered"]);
    jest.advanceTimersByTime(300000);
    await cache.tick();
    expect(await cache.snapshot("chamados", load)).toEqual(["recovered"]);
    expect(cache.hasUsableSnapshots()).toBe(true);
  });

  it("backs off cold failures and retries without retaining an error as data", async () => {
    const cache = createCache();
    const load = jest
      .fn()
      .mockRejectedValueOnce(new BadGatewayException())
      .mockResolvedValue([]);
    await expect(cache.snapshot("chamados", load)).rejects.toMatchObject({
      status: 502,
    });
    await expect(cache.snapshot("chamados", load)).rejects.toMatchObject({
      status: 503,
    });
    expect(load).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1000);
    await cache.tick();
    expect(await cache.snapshot("chamados", load)).toEqual([]);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("runs resource refreshes in sequence", async () => {
    const cache = createCache();
    const order: string[] = [];
    const chamados = jest.fn(async () => {
      order.push("chamados");
      return [];
    });
    const contatos = jest.fn(async () => {
      order.push("contatos");
      return [];
    });
    await cache.snapshot("chamados", chamados);
    await cache.snapshot("contatos", contatos);
    order.length = 0;
    jest.advanceTimersByTime(1000);
    await cache.tick();
    expect(order).toEqual(["chamados", "contatos"]);
  });

  it("runs the background timer and stops it on shutdown", async () => {
    const cache = createCache();
    const load = jest.fn().mockResolvedValue([]);
    await cache.snapshot("chamados", load);
    cache.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(1000);
    expect(load).toHaveBeenCalledTimes(2);
    await cache.onModuleDestroy();
    await jest.advanceTimersByTimeAsync(5000);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("clearing during a refresh prevents the old task from repopulating the store", async () => {
    const cache = createCache();
    let finish!: (value: string[]) => void;
    const load = jest
      .fn()
      .mockResolvedValueOnce(["old"])
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
    await cache.snapshot("chamados", load);
    jest.advanceTimersByTime(1000);
    const refresh = cache.tick();
    await Promise.resolve();
    cache.clear();
    finish(["obsolete"]);
    await refresh;
    const replacement = jest.fn().mockResolvedValue(["new"]);
    expect(await cache.snapshot("chamados", replacement)).toEqual(["new"]);
    expect(replacement).toHaveBeenCalledTimes(1);
  });
});
