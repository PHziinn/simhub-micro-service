import {
  BadGatewayException,
  Controller,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Query,
} from "@nestjs/common";
import {
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiSecurity,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { ChamadosModule, ChamadosService } from "../chamados/chamados.module";
import { PaginationDto } from "../common/pagination.dto";
import { project } from "../common/projection";
import {
  N1Scope,
  QueryCache,
  SimHubPages,
  SimHubQueryModule,
} from "../simhub/simhub-query.module";
import { ContatoDto, ContatosPageDto, InepParamsDto } from "./contatos.dto";
import { normalizeWhatsapp } from "./whatsapp";

@Injectable()
export class ContatosService {
  constructor(
    private readonly pages: SimHubPages,
    private readonly scope: N1Scope,
    private readonly cache: QueryCache,
    private readonly chamados: ChamadosService,
  ) {}
  private projection(value: Record<string, unknown>) {
    if (!Array.isArray(value.pessoas) || value.pessoas.length > 1000)
      throw new BadGatewayException();
    return {
      ...project(value, ["inep", "escola", "municipio", "uf", "provedor"]),
      pessoas: value.pessoas.map((person) => {
        const result = project(person, [
          "id",
          "titulo",
          "nome",
          "observacao",
          "ordem",
        ]);
        return {
          ...result,
          whatsapp: normalizeWhatsapp(
            (person as Record<string, unknown>).whatsapp,
          ),
        };
      }),
    };
  }
  list(query: PaginationDto) {
    return this.cache.get(`contatos:${query.page}:${query.limit}`, async () => {
      const schools = new Set(await this.chamados.authorizedSchools());
      const data: ReturnType<ContatosService["projection"]>[] = [];
      let total = 0;
      if (schools.size) {
        for await (const value of this.pages.read("agenda-contatos")) {
          if (
            !this.scope.school(value.inep) ||
            !schools.has(value.inep as string)
          )
            continue;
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
    });
  }
  byInep(inep: string) {
    if (!this.scope.school(inep)) throw new NotFoundException();
    return this.cache.get(`contato:${inep}`, async () => {
      if (!(await this.chamados.authorizedSchools()).includes(inep))
        throw new NotFoundException();
      for await (const value of this.pages.read("agenda-contatos")) {
        if (value.inep === inep) return this.projection(value);
      }
      throw new NotFoundException();
    });
  }
}

@ApiTags("Contatos")
@ApiSecurity("acca-key")
@ApiUnauthorizedResponse({ description: "API Key ausente ou inválida" })
@Controller("contatos")
export class ContatosController {
  constructor(private readonly service: ContatosService) {}
  @Get()
  @ApiOperation({
    summary:
      "Consultar responsáveis de escolas com chamados autorizados N1/ACCA",
  })
  @ApiOkResponse({ type: ContatosPageDto })
  list(@Query() query: PaginationDto) {
    return this.service.list(query);
  }

  @Get(":inep")
  @ApiOperation({
    summary: "Consultar responsáveis por INEP",
    description:
      "Relaciona escola_inep dos chamados autorizados com inep da agenda. Preserva a ordem original de pessoas.",
  })
  @ApiOkResponse({ type: ContatoDto })
  @ApiNotFoundResponse({
    description: "Escola sem contatos ou fora do escopo autorizado",
  })
  byInep(@Param() params: InepParamsDto) {
    return this.service.byInep(params.inep);
  }
}

@Module({
  imports: [SimHubQueryModule, ChamadosModule],
  controllers: [ContatosController],
  providers: [ContatosService],
})
export class ContatosModule {}
