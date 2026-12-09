import {
  BadGatewayException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ChamadosService } from "../src/chamados/chamados.module";
import { ChamadosQueryDto } from "../src/chamados/chamados.dto";
import {
  N1Scope,
  QueryCache,
  SimHubPages,
} from "../src/simhub/simhub-query.module";
import { OmadaService } from "../src/omada/omada.module";
import { SimHubClient } from "../src/simhub/simhub.client";
import { normalizeWhatsapp } from "../src/contatos/whatsapp";

describe("N1 scope and upstream pagination", () => {
  const request = jest.fn();
  function setup(values: Record<string, unknown> = {}) {
    const config = new ConfigService(values);
    const scope = new N1Scope(config);
    const pages = new SimHubPages(
      { request } as unknown as SimHubClient,
      config,
    );
    const service = new ChamadosService(
      pages,
      new OmadaService(),
      scope,
      new QueryCache(config),
      config,
    );
    return { config, scope, pages, service };
  }
  beforeEach(() => request.mockReset());

  it("shares a filtered scan across sequential and concurrent pagination requests", async () => {
    const { service } = setup();
    const data = Array.from({ length: 21 }, (_, i) => ({
      ticket: String(i),
      status_eace: "Em_analise",
      private_field: "secret",
    }));
    request.mockImplementation(
      async (
        _method: string,
        _path: string,
        options: { params: { page: number } },
      ) => ({
        data: data.slice(
          (options.params.page - 1) * 20,
          options.params.page * 20,
        ),
        total: 21,
        page: options.params.page,
        limit: 20,
        totalPages: 2,
      }),
    );
    const query = (page: number, limit = 5) =>
      Object.assign(new ChamadosQueryDto(), { page, limit });
    const [first, second] = await Promise.all([
      service.list(query(1)),
      service.list(query(2)),
    ]);
    expect(first.data).toMatchObject(
      [0, 1, 2, 3, 4].map((ticket) => ({ ticket: String(ticket) })),
    );
    expect(second.data).toMatchObject(
      [5, 6, 7, 8, 9].map((ticket) => ({ ticket: String(ticket) })),
    );
    expect(JSON.stringify(first)).not.toContain("private_field");
    expect(await service.list(query(3, 10))).toMatchObject({
      total: 21,
      totalPages: 3,
      data: [{ ticket: "20" }],
    });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("reads SimHub without a preconfigured INEP list", async () => {
    const { service } = setup();
    const data = [
      { ticket: "A", escola_inep: "00123456", status_eace: "Em_analise" },
      { ticket: "B", escola_inep: "87654321", status_eace: "Em_analise" },
      { ticket: "C", status_eace: "Em_analise" },
    ];
    request.mockResolvedValue({
      data,
      total: 3,
      page: 1,
      limit: 20,
      totalPages: 1,
    });
    await expect(service.list(new ChamadosQueryDto())).resolves.toMatchObject({
      total: 3,
      data,
    });
    await expect(service.byTicket("B")).resolves.toMatchObject(data[1]!);
    await expect(service.authorizedSchools()).resolves.toEqual([
      "00123456",
      "87654321",
    ]);
    expect(request).toHaveBeenCalledWith("GET", "chamados", {
      params: { page: 1, limit: 20 },
    });
  });

  it("preserves the optional ticket restriction without an INEP list", async () => {
    const { scope, service } = setup({ ACCA_N1_ALLOWED_TICKETS: "A,B" });
    expect(scope.chamado({ ticket: "A", escola_inep: "87654321" })).toBe(true);
    expect(scope.chamado({ ticket: "C", escola_inep: "00123456" })).toBe(false);
    request.mockResolvedValue({
      data: [{ ticket: "C", escola_inep: "00123456" }],
      total: 1,
      page: 1,
      limit: 20,
      totalPages: 1,
    });
    await expect(service.list(new ChamadosQueryDto())).resolves.toMatchObject({
      total: 0,
    });
    await expect(service.byTicket("C")).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.authorizedSchools()).resolves.toEqual([]);
  });

  it("uses one unfiltered snapshot and enforces filters locally even with a legacy filter map", async () => {
    const { service } = setup({
      SIMHUB_CHAMADOS_FILTER_MAP:
        '{"inep":"escola_inep","status":"status_geral","ticket":"ticket","analista_id":"analista_id"}',
    });
    request.mockResolvedValue({
      data: [
        {
          ticket: "A",
          escola_inep: "87654321",
          status_geral: "Aberto",
          analista_id: 7,
          status_eace: "Em_analise",
        },
      ],
      total: 1,
      page: 1,
      limit: 20,
      totalPages: 1,
    });
    const query = Object.assign(new ChamadosQueryDto(), {
      inep: "00123456",
      ticket: "A",
      status: "Aberto",
      analista_id: "7",
    });
    await expect(service.list(query)).resolves.toMatchObject({ total: 0 });
    expect(request).toHaveBeenCalledWith("GET", "chamados", {
      params: {
        page: 1,
        limit: 20,
      },
    });
    query.inep = "87654321";
    await expect(service.list(query)).resolves.toMatchObject({
      total: 1,
      data: [{ ticket: "A" }],
    });
    await expect(service.byTicket("A")).resolves.toMatchObject({ ticket: "A" });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("fails rather than returning partial results at the scan limit", async () => {
    const { service } = setup({
      SIMHUB_MAX_QUERY_PAGES: 1,
    });
    request.mockResolvedValue({
      data: Array.from({ length: 20 }, () => ({
        ticket: "A",
        escola_inep: "00123456",
      })),
      total: 21,
      page: 1,
      limit: 20,
      totalPages: 2,
    });
    await expect(service.list(new ChamadosQueryDto())).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("detects changing totals between upstream pages", async () => {
    const { service } = setup();
    request
      .mockResolvedValueOnce({
        data: Array.from({ length: 20 }, () => ({
          ticket: "A",
          escola_inep: "00123456",
        })),
        total: 21,
        page: 1,
        limit: 20,
        totalPages: 2,
      })
      .mockResolvedValueOnce({
        data: [],
        total: 20,
        page: 2,
        limit: 20,
        totalPages: 1,
      });
    await expect(service.list(new ChamadosQueryDto())).rejects.toBeInstanceOf(
      BadGatewayException,
    );
  });
});

describe("temporary projected-result cache", () => {
  afterEach(() => jest.useRealTimers());
  it("expires by TTL and clones results to avoid shared mutations", async () => {
    jest.useFakeTimers();
    const cache = new QueryCache(
      new ConfigService({ SIMHUB_QUERY_CACHE_TTL_MS: 100 }),
    );
    const load = jest
      .fn()
      .mockResolvedValue({ pessoas: [{ nome: "Original" }] });
    const first = await cache.get<{ pessoas: { nome: string }[] }>("a", load);
    first.pessoas[0]!.nome = "Alterado";
    expect(await cache.get("a", load)).toEqual({
      pessoas: [{ nome: "Original" }],
    });
    expect(load).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(100);
    await cache.get("a", load);
    expect(load).toHaveBeenCalledTimes(2);
  });
  it("coalesces concurrent reads and does not cache errors", async () => {
    const cache = new QueryCache(new ConfigService());
    let finish!: (value: number) => void;
    const load = jest.fn(
      () =>
        new Promise<number>((resolve) => {
          finish = resolve;
        }),
    );
    const first = cache.get("a", load);
    const second = cache.get("a", load);
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(1);
    finish(1);
    await expect(Promise.all([first, second])).resolves.toEqual([1, 1]);
    const failure = jest.fn().mockRejectedValue(new Error());
    await expect(cache.get("b", failure)).rejects.toThrow();
    await expect(cache.get("b", failure)).rejects.toThrow();
    expect(failure).toHaveBeenCalledTimes(2);
  });
  it("evicts the least recently used entry", async () => {
    const cache = new QueryCache(
      new ConfigService({ SIMHUB_CACHE_MAX_ENTRIES: 2 }),
    );
    const load = jest.fn().mockResolvedValue(1);
    await cache.get("a", load);
    await cache.get("b", load);
    await cache.get("a", load);
    await cache.get("c", load);
    await cache.get("b", load);
    expect(load).toHaveBeenCalledTimes(4);
  });
});

describe("WhatsApp E.164 normalization", () => {
  it.each([
    ["(11) 99999-9999", "+5511999999999"],
    ["5511999999999", "+5511999999999"],
    ["+55 (11) 99999-9999", "+5511999999999"],
    ["0055 11 99999-9999", "+5511999999999"],
    ["+1 213 373 4253", "+12133734253"],
    ["(11) 3333-4444", "+551133334444"],
    [null, null],
    [undefined, null],
    [11999999999, null],
    ["", null],
    ["999999999", null],
    ["11999999999 / 11888888888", null],
    ["Ligar 11999999999", null],
    ["+5511999999999 ramal 1", null],
    ["+000000000", null],
    ["x".repeat(81), null],
  ])("normalizes %s", (input, output) =>
    expect(normalizeWhatsapp(input)).toBe(output),
  );
});
