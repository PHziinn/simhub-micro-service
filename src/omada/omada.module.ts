import { Injectable, Module } from "@nestjs/common";
import { project } from "../common/projection";

@Injectable()
export class OmadaService {
  summary(value: unknown) {
    if (value === null || value === undefined) return null;
    return project(value, [
      "gwOnline",
      "gwTotal",
      "apOnline",
      "apTotal",
      "swOnline",
      "swTotal",
    ]);
  }
}

// The supplied SimHub contract exposes Omada through chamados.omada_resumo.
@Module({ providers: [OmadaService], exports: [OmadaService] })
export class OmadaModule {}
