import { OmadaService } from "../src/omada/omada.module";

describe("Omada equipment snapshots", () => {
  const service = new OmadaService();
  const summary = {
    gwOnline: 0,
    gwTotal: 1,
    apOnline: 0,
    apTotal: 1,
    swOnline: 0,
    swTotal: 0,
  };
  const now = "2026-11-30T15:00:00.000Z";
  const chamado = {
    escola_inep: "00123456",
    status_omada: "Nao_Normalizado",
    status_geral: "Conectada",
    sincronizado_em: now,
    omada_resumo: summary,
  };
  beforeEach(() => jest.spyOn(Date, "now").mockReturnValue(Date.parse(now)));
  afterEach(() => jest.restoreAllMocks());

  it.each([
    [summary, "OFFLINE"],
    [{ ...summary, gwOnline: 1 }, "PARTIAL"],
    [{ ...summary, gwOnline: 1, apOnline: 1 }, "ONLINE"],
    [{ ...summary, gwOnline: 1, apTotal: 0 }, "ONLINE"],
    [{ ...summary, gwTotal: 0, apTotal: 0 }, "UNKNOWN"],
    [null, "UNKNOWN"],
    [undefined, "UNKNOWN"],
    [[], "UNKNOWN"],
    [{}, "UNKNOWN"],
    [{ gwOnline: 0, gwTotal: 1 }, "UNKNOWN"],
    [{ ...summary, gwOnline: "1" }, "UNKNOWN"],
    [{ ...summary, gwOnline: -1 }, "UNKNOWN"],
    [{ ...summary, gwOnline: 2 }, "UNKNOWN"],
    [{ ...summary, gwTotal: 1.5 }, "UNKNOWN"],
    [{ ...summary, gwTotal: Infinity }, "UNKNOWN"],
    [{ ...summary, gwOnline: true }, "UNKNOWN"],
  ])("derives %s as %s using only registered counts", (input, expected) => {
    expect(service.equipmentStatus(input)).toBe(expected);
  });

  it.each([
    null,
    undefined,
    "invalid",
    "2026-02-30T15:00:00Z",
    "2026-11-30T24:00:00Z",
    "2026-11-30 15:00:00",
    "2026-11-30T15:00:00",
  ])(
    "does not present untrusted or expired time %s as current",
    (sincronizado_em) => {
      expect(
        service.status(
          "T",
          { ...chamado, sincronizado_em, updated_at: now },
          300000,
        ),
      ).toMatchObject({
        stale: true,
        equipment_status: "UNKNOWN",
        source_updated_at: now,
      });
    },
  );

  it.each(["2026-11-30T15:00:01.000Z", "2026-11-30T14:54:59.999Z"])(
    "marks future or expired samples %s as stale",
    (sincronizado_em) => {
      expect(
        service.status(
          "T",
          { ...chamado, sincronizado_em, updated_at: now },
          300000,
        ),
      ).toMatchObject({
        stale: true,
        equipment_status: "UNKNOWN",
        source_updated_at: sincronizado_em,
      });
    },
  );

  it("accepts the freshness boundary and normalizes offsets", () => {
    expect(
      service.status(
        "T",
        { ...chamado, sincronizado_em: "2026-11-30T11:55:00-03:00" },
        300000,
      ),
    ).toMatchObject({
      stale: false,
      equipment_status: "OFFLINE",
      source_updated_at: "2026-11-30T14:55:00.000Z",
      consulted_at: now,
    });
  });

  it("returns null timestamps when no trustworthy source time exists", () => {
    expect(
      service.status("T", { ...chamado, sincronizado_em: null }, 300000),
    ).toMatchObject({
      stale: true,
      equipment_status: "UNKNOWN",
      source_updated_at: null,
    });
  });

  it("keeps raw status as context without overriding equipment counts", () => {
    expect(service.status("T", chamado, 300000)).toMatchObject({
      ticket: "T",
      inep: "00123456",
      status_geral: "Conectada",
      status_omada: "Nao_Normalizado",
      equipment_status: "OFFLINE",
      stale: false,
    });
    expect(
      service.status("T", { ...chamado, omada_resumo: null }, 300000),
    ).toMatchObject({ equipment_status: "UNKNOWN", stale: false });
  });

  it.each([[], "invalid", { gwOnline: "1" }, { ...summary, gwOnline: 5 }])(
    "does not expose malformed summaries %s as valid counts",
    (omada_resumo) => {
      expect(
        service.status("T", { ...chamado, omada_resumo }, 300000),
      ).toMatchObject({ equipment_status: "UNKNOWN", omada_resumo: null });
    },
  );
});
