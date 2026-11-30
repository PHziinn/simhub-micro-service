import "reflect-metadata";
import { NotasService } from "../src/notas/notas.module";
import { PrismaService } from "../src/database/prisma.service";
import { SimHubClient } from "../src/simhub/simhub.client";
import { ChamadosService } from "../src/chamados/chamados.module";
import { QueryCache } from "../src/simhub/simhub-query.module";

describe("Note operation persistence and delivery", () => {
  function setup() {
    const rows = new Map<
      string,
      {
        id: string;
        key: string;
        requestHash: string;
        ticketId: string;
        status: string;
      }
    >();
    const create = jest.fn(async ({ data }) => {
      if (rows.has(data.key)) throw { code: "P2002" };
      const row = { ...data, id: "operation-1", status: "PENDING" };
      rows.set(data.key, row);
      return { ...row };
    });
    const update = jest.fn(async ({ data }) => {
      const row = [...rows.values()][0]!;
      Object.assign(row, data);
      return { ...row };
    });
    const prisma = {
      noteOperation: {
        create,
        update,
        findUniqueOrThrow: jest.fn(async ({ where }) => ({
          ...rows.get(where.key)!,
        })),
      },
    } as unknown as PrismaService;
    const send = jest.fn().mockResolvedValue({ token: "private" });
    const client = { request: send } as unknown as SimHubClient;
    const chamados = {
      byTicket: jest.fn().mockResolvedValue({ id: 1183 }),
    } as unknown as ChamadosService;
    const cache = { clear: jest.fn() } as unknown as QueryCache;
    const makeService = () => new NotasService(prisma, client, chamados, cache);
    return {
      service: makeService(),
      makeService,
      rows,
      send,
      create,
      update,
      cache,
    };
  }
  const ticket = "20260091481";
  const body = { nota: "Contato realizado.", idempotency_key: "unique-note" };

  it("reserves before delivery and sends only nota to the internal ID", async () => {
    const { service, rows, send, cache } = setup();
    send.mockImplementationOnce(async () => {
      expect(rows.get(body.idempotency_key)?.status).toBe("PENDING");
      return {};
    });
    expect(await service.add(ticket, body)).toEqual({
      operationId: "operation-1",
      status: "SUCCEEDED",
      duplicate: false,
    });
    expect(send).toHaveBeenCalledWith("POST", "chamados/1183/notas", {
      data: { nota: body.nota },
    });
    expect(rows.get(body.idempotency_key)).toMatchObject({
      ticketId: ticket,
      status: "SUCCEEDED",
    });
    expect(JSON.stringify([...rows.values()])).not.toContain(body.nota);
    expect(cache.clear).toHaveBeenCalled();
  });

  it("deduplicates concurrent requests and replays a persisted receipt in another instance", async () => {
    const { service, makeService, send } = setup();
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => service.add(ticket, body)),
    );
    expect(
      results.filter((r) => r.status === "fulfilled").length,
    ).toBeGreaterThan(0);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await makeService().add(ticket, body)).toEqual({
      operationId: "operation-1",
      status: "SUCCEEDED",
      duplicate: true,
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([{ ...body, nota: "Outro texto" }, body])(
    "rejects key collisions with changed content or ticket %#",
    async (changed) => {
      const { service, send } = setup();
      await service.add(ticket, body);
      await expect(
        service.add(changed === body ? "20260091482" : ticket, changed),
      ).rejects.toMatchObject({ status: 409 });
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["PENDING", "UNCERTAIN"])(
    "blocks persisted %s operations",
    async (status) => {
      const { service, rows, send, makeService } = setup();
      await service.add(ticket, body);
      rows.get(body.idempotency_key)!.status = status;
      await expect(makeService().add(ticket, body)).rejects.toMatchObject({
        status: 409,
      });
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it("records uncertain delivery and blocks another instance from resending", async () => {
    const { service, makeService, rows, send } = setup();
    send.mockRejectedValueOnce(new Error("timeout"));
    await expect(service.add(ticket, body)).rejects.toThrow("timeout");
    expect(rows.get(body.idempotency_key)?.status).toBe("UNCERTAIN");
    await expect(makeService().add(ticket, body)).rejects.toMatchObject({
      status: 409,
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("blocks replay if storing success and uncertainty both fail after delivery", async () => {
    const { service, makeService, rows, send, update } = setup();
    update.mockRejectedValue(new Error("database unavailable"));
    await expect(service.add(ticket, body)).rejects.toThrow(
      "database unavailable",
    );
    expect(rows.get(body.idempotency_key)?.status).toBe("PENDING");
    await expect(makeService().add(ticket, body)).rejects.toMatchObject({
      status: 409,
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("does not send when reserving the key fails", async () => {
    const { service, send, create } = setup();
    create.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(service.add(ticket, body)).rejects.toThrow(
      "database unavailable",
    );
    expect(send).not.toHaveBeenCalled();
  });
});
