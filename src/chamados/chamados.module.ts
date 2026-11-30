import {
  Controller,
  Get,
  Header,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Query,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  ApiNotFoundResponse,
  ApiBadGatewayResponse,
  ApiServiceUnavailableResponse,
  ApiOkResponse,
  ApiOperation,
  ApiSecurity,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { project } from "../common/projection";
import { OmadaModule, OmadaService } from "../omada/omada.module";
import {
  N1Scope,
  QueryCache,
  SimHubPages,
  SimHubQueryModule,
} from "../simhub/simhub-query.module";
import {
  ChamadoDto,
  ChamadosPageDto,
  ChamadosQueryDto,
  TicketParamsDto,
} from "./chamados.dto";
import { OmadaStatusDto } from "../omada/omada.dto";

@Injectable()
export class ChamadosService {
  constructor(
    private readonly pages: SimHubPages,
    private readonly omada: OmadaService,
    private readonly scope: N1Scope,
    private readonly cache: QueryCache,
    private readonly config: ConfigService,
  ) {}
  private projection(value: Record<string, unknown>) {
    return {
      ...project(value, [
        "id",
        "ticket",
        "escola_inep",
        "escola_nome",
        "cidade",
        "uf",
        "regional",
        "provedor",
        "status_eace",
        "status_omada",
        "prioridade",
        "analista_id",
        "falha",
        "analise_inicial",
        "devolutiva_tecnica",
        "ultima_nota_texto",
        "status_geral",
        "tem_whatsapp",
        "sincronizado_em",
        "updated_at",
      ]),
      omada_resumo: this.omada.summary(value.omada_resumo),
    };
  }
  private matches(value: Record<string, unknown>, query: ChamadosQueryDto) {
    return (
      this.scope.chamado(value) &&
      (query.inep === undefined || value.escola_inep === query.inep) &&
      (query.ticket === undefined || String(value.ticket) === query.ticket) &&
      (query.analista_id === undefined ||
        String(value.analista_id) === query.analista_id) &&
      (query.status === undefined || value.status_geral === query.status)
    );
  }
  private upstreamFilters(query: ChamadosQueryDto) {
    // Empty by default: forwarding guessed filters can silently broaden upstream queries.
    const mapping = JSON.parse(
      this.config.get<string>("SIMHUB_CHAMADOS_FILTER_MAP", "{}"),
    ) as Record<string, string>;
    const result: Record<string, string> = {};
    for (const key of ["inep", "analista_id", "ticket", "status"] as const) {
      if (mapping[key] && query[key] !== undefined)
        result[mapping[key]] = query[key];
    }
    return result;
  }
  list(query: ChamadosQueryDto) {
    const filters = {
      inep: query.inep,
      analista_id: query.analista_id,
      ticket: query.ticket,
      status: query.status,
    };
    return this.cache.get(
      `chamados:${JSON.stringify([query.page, query.limit, filters])}`,
      async () => {
        const data: ReturnType<ChamadosService["projection"]>[] = [];
        let total = 0;
        if (
          this.scope.enabled() &&
          (!query.inep || this.scope.school(query.inep))
        ) {
          for await (const value of this.pages.read(
            "chamados",
            this.upstreamFilters(query),
          )) {
            if (!this.matches(value, query)) continue;
            if (
              total >= (query.page - 1) * query.limit &&
              data.length < query.limit
            )
              data.push(this.projection(value));
            total++;
          }
        }
        return {
          data,
          total,
          page: query.page,
          limit: query.limit,
          totalPages: Math.ceil(total / query.limit),
        };
      },
    );
  }
  byTicket(ticket: string) {
    if (!this.scope.enabled()) throw new NotFoundException();
    return this.cache.get(`chamado:${ticket}`, async () => {
      const query = Object.assign(new ChamadosQueryDto(), { ticket });
      for await (const value of this.pages.read(
        "chamados",
        this.upstreamFilters(query),
      )) {
        if (this.matches(value, query)) return this.projection(value);
      }
      throw new NotFoundException();
    });
  }
  authorizedSchools(): Promise<string[]> {
    return this.cache.get("chamados:authorized-schools", async () => {
      if (!this.scope.enabled()) return [];
      const schools = new Set<string>();
      for await (const value of this.pages.read("chamados")) {
        if (this.scope.chamado(value)) schools.add(value.escola_inep as string);
      }
      return [...schools];
    });
  }
  async omadaStatus(ticket: string) {
    const chamado = await this.byTicket(ticket);
    // Recompute on every request, including cache hits, so old samples expire.
    return this.omada.status(
      ticket,
      chamado,
      this.config.get<number>("OMADA_STATUS_MAX_AGE_MS", 300000),
    );
  }
}

@ApiTags("Chamados")
@ApiSecurity("acca-key")
@ApiUnauthorizedResponse({ description: "API Key ausente ou inválida" })
@Controller("chamados")
export class ChamadosController {
  constructor(private readonly service: ChamadosService) {}
  @Get()
  @ApiOperation({
    summary: "Consultar chamados autorizados N1/ACCA",
    description:
      "Filtros exatos combinados por AND. Totais e paginação referem-se somente ao escopo autorizado. status corresponde a status_geral.",
  })
  @ApiOkResponse({ type: ChamadosPageDto })
  list(@Query() query: ChamadosQueryDto) {
    return this.service.list(query);
  }

  @Get(":ticket")
  @ApiOperation({ summary: "Consultar chamado autorizado pelo ticket" })
  @ApiOkResponse({ type: ChamadoDto })
  @ApiNotFoundResponse({
    description: "Chamado não encontrado no escopo autorizado",
  })
  byTicket(@Param() params: TicketParamsDto) {
    return this.service.byTicket(params.ticket);
  }

  @Get(":ticket/omada")
  @Header("Cache-Control", "no-store")
  @ApiOperation({
    summary: "Consultar estado dos equipamentos Omada pelo ticket autorizado",
    description:
      "Snapshot do SimHub, sem acesso à controladora. ONLINE não confirma internet. Dados vencidos ou sem sincronizado_em confiável produzem UNKNOWN e stale=true. Não equivale ao POST Omada da ACCA.",
  })
  @ApiOkResponse({ type: OmadaStatusDto })
  @ApiNotFoundResponse({
    description: "Chamado não encontrado no escopo autorizado",
  })
  @ApiBadGatewayResponse({
    description:
      "Falha de comunicação ou resposta inválida do SimHub; não significa OFFLINE",
  })
  @ApiServiceUnavailableResponse({
    description: "Consulta ou autenticação SimHub indisponível",
  })
  omadaStatus(@Param() params: TicketParamsDto) {
    return this.service.omadaStatus(params.ticket);
  }
}

@Module({
  imports: [SimHubQueryModule, OmadaModule],
  controllers: [ChamadosController],
  providers: [ChamadosService],
  exports: [ChamadosService],
})
export class ChamadosModule {}
