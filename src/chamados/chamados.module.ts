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
  private projection(value: Record<string, unknown>): Record<string, unknown> {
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
  private snapshot() {
    return this.cache.snapshot("chamados", async () => {
      const data: Record<string, unknown>[] = [];
      for await (const value of this.pages.read("chamados")) {
        if (this.scope.chamado(value)) data.push(this.projection(value));
      }
      return data;
    });
  }
  async list(query: ChamadosQueryDto) {
    const matches = (await this.snapshot()).filter(
      (value) =>
        value.status_eace === "Em_analise" && this.matches(value, query),
    );
    return {
      data: matches.slice(
        (query.page - 1) * query.limit,
        query.page * query.limit,
      ),
      total: matches.length,
      page: query.page,
      limit: query.limit,
      totalPages: Math.ceil(matches.length / query.limit),
    };
  }
  async byTicket(ticket: string) {
    const value = (await this.snapshot()).find(
      (value) => String(value.ticket) === ticket,
    );
    if (!value) throw new NotFoundException();
    return value;
  }
  async authorizedSchools(): Promise<string[]> {
    const schools = new Set<string>();
    for (const value of await this.snapshot()) {
      if (this.scope.school(value.escola_inep))
        schools.add(value.escola_inep as string);
    }
    return [...schools];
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
      "Retorna somente chamados com status_eace igual a Em_analise. Filtros exatos combinados por AND. Totais e paginação referem-se somente aos chamados em análise no escopo autorizado. status corresponde a status_geral.",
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
