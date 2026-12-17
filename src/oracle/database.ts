import { ConflictException, HttpException, Injectable, OnApplicationShutdown, ServiceUnavailableException } from '@nestjs/common';
import driver, { BindParameters, Connection, Pool } from 'oracledb';
import { AuthConfig } from '../auth/auth-config';

export class Query {
  constructor(private readonly connection: Connection) {}

  async rows<T>(sql: string, values: BindParameters = {}): Promise<T[]> {
    const result = await this.connection.execute<T>(sql, values, {
      outFormat: driver.OUT_FORMAT_OBJECT,
      fetchTypeHandler: column => column.dbType === driver.DB_TYPE_CLOB ? { type: driver.STRING } : undefined,
    });
    return result.rows ?? [];
  }

  async write(sql: string, values: BindParameters): Promise<number> {
    const result = await this.connection.execute(sql, values, { autoCommit: false });
    return result.rowsAffected ?? 0;
  }
}

@Injectable()
export class OracleDatabase implements OnApplicationShutdown {
  private pool?: Promise<Pool>;

  constructor(private readonly config: AuthConfig) {}

  async transaction<T>(work: (query: Query) => Promise<T>): Promise<T> {
    const options = this.config.oracle!;
    try {
      const pool = await (this.pool ??= driver.createPool(options.pool).catch(error => {
        this.pool = undefined;
        throw error;
      }));
      const connection = await pool.getConnection();
      try {
        connection.callTimeout = 15000;
        connection.currentSchema = options.schema;
        const result = await work(new Query(connection));
        await connection.commit();
        return result;
      } finally {
        // Ao devolver a conexão, o driver desfaz transações que ficaram abertas.
        await connection.close();
      }
    } catch (error) {
      if (error instanceof HttpException) throw error;
      if ([1, 2291, 2292].includes((error as driver.DBError).errorNum ?? 0)) {
        throw new ConflictException('Registro duplicado ou vínculo inválido. Atualize a lista.');
      }
      throw new ServiceUnavailableException('Banco Oracle do Hub indisponível.');
    }
  }

  async onApplicationShutdown() {
    const pool = await this.pool?.catch(() => undefined);
    await pool?.close(5);
  }
}

