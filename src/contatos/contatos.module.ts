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
  private projection(value: Record<string, unknown>): Record<string, unknown> {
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
  private snapshot() {
    return this.cache.snapshot("contatos", async () => {
      const schools = new Set(await this.chamados.authorizedSchools());
      const data: Record<string, unknown>[] = [];
      if (schools.size) {
        for await (const value of this.pages.read("agenda-contatos")) {
          if (
            !this.scope.school(value.inep) ||
            !schools.has(value.inep as string)
          )
            continue;
          data.push(this.projection(value));
        }
      }
      return data;
    });
  }
  private async authorizedSnapshot() {
    // Reapply the current school relation even when the contact copy is older.
    const schools = new Set(await this.chamados.authorizedSchools());
    if (!schools.size) return [];
    return (await this.snapshot()).filter((value) =>
      schools.has(String(value.inep)),
    );
  }
  async list(query: PaginationDto) {
    const data = await this.authorizedSnapshot();
    return {
      data: data.slice(
        (query.page - 1) * query.limit,
        query.page * query.limit,
      ),
      total: data.length,
      page: query.page,
      limit: query.limit,
      totalPages: Math.ceil(data.length / query.limit),
    };
  }
  async byInep(inep: string) {
    if (!this.scope.school(inep)) throw new NotFoundException();
    if (!(await this.chamados.authorizedSchools()).includes(inep))
      throw new NotFoundException();
    const value = (await this.authorizedSnapshot()).find(
      (value) => value.inep === inep,
    );
    if (!value) throw new NotFoundException();
    return value;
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
