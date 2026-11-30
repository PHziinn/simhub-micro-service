import { Controller, Get, Injectable, Module, Query } from "@nestjs/common";
import { ApiOperation, ApiSecurity, ApiTags } from "@nestjs/swagger";
import { PaginationDto } from "../common/pagination.dto";
import { asRecord, paginated, project } from "../common/projection";
import { OmadaModule, OmadaService } from "../omada/omada.module";
import { SimHubClient } from "../simhub/simhub.client";
import { SimHubModule } from "../simhub/simhub.module";

@Injectable()
export class ChamadosService {
  constructor(
    private readonly client: SimHubClient,
    private readonly omada: OmadaService,
  ) {}
  async list(query: PaginationDto) {
    const response = await this.client.request<unknown>("GET", "chamados", {
      params: { page: query.page, limit: query.limit },
    });
    return paginated(response, (value) => ({
      ...project(value, [
        "id",
        "ticket",
        "escola_inep",
        "escola_nome",
        "regional",
        "provedor",
        "uf",
        "cidade",
        "status_eace",
        "prioridade",
        "status_omada",
        "aberto_em",
        "resolvido_em",
        "previsao_fechamento",
        "falha",
        "analise_inicial",
        "devolutiva_tecnica",
        "fase",
        "status_geral",
        "updated_at",
      ]),
      omada_resumo: this.omada.summary(asRecord(value).omada_resumo),
    }));
  }
}

@ApiTags("Chamados")
@ApiSecurity("acca-key")
@Controller("chamados")
export class ChamadosController {
  constructor(private readonly service: ChamadosService) {}
  @Get()
  @ApiOperation({ summary: "Consultar chamados do SimHub com resumo Omada" })
  list(@Query() query: PaginationDto) {
    return this.service.list(query);
  }
}

@Module({
  imports: [SimHubModule, OmadaModule],
  controllers: [ChamadosController],
  providers: [ChamadosService],
})
export class ChamadosModule {}
