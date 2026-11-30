import { Injectable, Module } from "@nestjs/common";
import { project } from "../common/projection";

export type EquipmentStatus = "ONLINE" | "OFFLINE" | "PARTIAL" | "UNKNOWN";

@Injectable()
export class OmadaService {
  summary(value: unknown) {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return null;
    return project(value, [
      "gwOnline",
      "gwTotal",
      "apOnline",
      "apTotal",
      "swOnline",
      "swTotal",
    ]);
  }

  equipmentStatus(value: unknown): EquipmentStatus {
    const counts = this.counts(value);
    if (!counts || counts.total === 0) return "UNKNOWN";
    if (counts.online === 0) return "OFFLINE";
    return counts.online === counts.total ? "ONLINE" : "PARTIAL";
  }

  private counts(value: unknown): { online: number; total: number } | null {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return null;
    const summary = value as Record<string, unknown>;
    let online = 0;
    let total = 0;
    for (const type of ["gw", "ap", "sw"]) {
      const count = summary[`${type}Online`];
      const registered = summary[`${type}Total`];
      // Missing/invalid counts are not evidence that equipment is offline.
      if (
        typeof count !== "number" ||
        typeof registered !== "number" ||
        !Number.isSafeInteger(count) ||
        !Number.isSafeInteger(registered) ||
        count < 0 ||
        registered < 0 ||
        count > registered
      )
        return null;
      online += count;
      total += registered;
    }
    return Number.isSafeInteger(online) && Number.isSafeInteger(total)
      ? { online, total }
      : null;
  }

  status(ticket: string, chamado: Record<string, unknown>, maxAgeMs: number) {
    const now = Date.now();
    const synced = this.timestamp(chamado.sincronizado_em);
    // updated_at can describe a ticket edit, so it cannot establish freshness.
    const sourceUpdatedAt = synced ?? this.timestamp(chamado.updated_at);
    const age = synced === null ? NaN : now - Date.parse(synced);
    const stale = !Number.isFinite(age) || age < 0 || age > maxAgeMs;
    const projected = this.summary(chamado.omada_resumo);
    const summary = this.counts(projected) ? projected : null;
    return {
      ticket,
      inep: chamado.escola_inep,
      status_omada:
        typeof chamado.status_omada === "string" ? chamado.status_omada : null,
      status_geral:
        typeof chamado.status_geral === "string" ? chamado.status_geral : null,
      equipment_status: stale
        ? ("UNKNOWN" as const)
        : this.equipmentStatus(summary),
      omada_resumo: summary,
      stale,
      source_updated_at: sourceUpdatedAt,
      consulted_at: new Date(now).toISOString(),
    };
  }

  private timestamp(value: unknown): string | null {
    // Never interpret a timezone-less source timestamp in the server timezone.
    if (
      typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
        value,
      )
    )
      return null;
    const time = Date.parse(value);
    const local = Date.parse(value.slice(0, 19) + "Z");
    if (
      !Number.isFinite(time) ||
      !Number.isFinite(local) ||
      new Date(local).toISOString().slice(0, 19) !== value.slice(0, 19)
    )
      return null;
    return new Date(time).toISOString();
  }
}

// The supplied SimHub contract exposes Omada through chamados.omada_resumo.
@Module({ providers: [OmadaService], exports: [OmadaService] })
export class OmadaModule {}
