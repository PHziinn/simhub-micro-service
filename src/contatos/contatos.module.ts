import { Controller, Get, Injectable, Module, Query } from "@nestjs/common";
import { ApiOperation, ApiSecurity, ApiTags } from "@nestjs/swagger";
import { PaginationDto } from "../common/pagination.dto";
import { asRecord, paginated, project } from "../common/projection";
import { BadGatewayException } from "@nestjs/common";
import { SimHubClient } from "../simhub/simhub.client";
import { SimHubModule } from "../simhub/simhub.module";

@Injectable()
export class ContatosService {
  constructor(private readonly client: SimHubClient) {}
  async list(query: PaginationDto) {
    const response = await this.client.request<unknown>(
      "GET",
      "agenda-contatos",
      { params: { page: query.page, limit: query.limit } },
    );
    return paginated(response, (value) => {
      const pessoas = asRecord(value).pessoas;
      if (!Array.isArray(pessoas) || pessoas.length > 1000)
        throw new BadGatewayException();
      return {
        ...project(value, ["inep", "escola", "municipio", "uf", "provedor"]),
        pessoas: pessoas.map((person) =>
          project(person, ["id", "titulo", "nome", "whatsapp", "ordem"]),
        ),
      };
    });
  }
}

@ApiTags("Contatos")
@ApiSecurity("acca-key")
@Controller("contatos")
export class ContatosController {
  constructor(private readonly service: ContatosService) {}
  @Get()
  @ApiOperation({
    summary: "Consultar responsáveis das escolas na agenda do SimHub",
  })
  list(@Query() query: PaginationDto) {
    return this.service.list(query);
  }
}

@Module({
  imports: [SimHubModule],
  controllers: [ContatosController],
  providers: [ContatosService],
})
export class ContatosModule {}
