import { OnApplicationShutdown, ServiceUnavailableException } from '@nestjs/common';
import oracledb, { Connection, Pool, PoolAttributes } from 'oracledb';
import { Session, SessionStore } from './session-store';

export class OracleSessionStore implements SessionStore, OnApplicationShutdown {
  private readonly table: string;
  private pool?: Promise<Pool>;

  constructor(schema: string, private readonly options: PoolAttributes) {
    if (!/^[A-Z][A-Z0-9_]{0,29}$/.test(schema)) throw new Error('ORACLE_SESSION_SCHEMA inválido.');
    this.table = schema + '.CYPRESS_HUB_SESSION';
  }

  async has(tokenHash: string, now: Date): Promise<boolean> {
    return Boolean(await this.userId(tokenHash, now));
  }

  async userId(tokenHash: string, now: Date): Promise<string | undefined> {
    return this.withConnection(async connection => {
      const result = await connection.execute<[string]>(
        `SELECT EVOLOG_USER_ID FROM ${this.table} WHERE TOKEN_HASH = :tokenHash AND EXPIRES_AT_MS > :now`,
        { tokenHash, now: now.getTime() },
      );
      return result.rows?.[0]?.[0];
    });
  }

  async replace(session: Session, now: Date, previousHash?: string): Promise<void> {
    await this.withConnection(async connection => {
      await connection.execute(
        `DELETE FROM ${this.table} WHERE EXPIRES_AT_MS <= :now OR TOKEN_HASH = :previousHash`,
        { now: now.getTime(), previousHash: previousHash ?? null },
        { autoCommit: false },
      );
      await connection.execute(
        `INSERT INTO ${this.table} (TOKEN_HASH, EVOLOG_USER_ID, EXPIRES_AT_MS)
         VALUES (:tokenHash, :evologUserId, :expiresAtMs)`,
        { tokenHash: session.tokenHash, evologUserId: session.evologUserId, expiresAtMs: session.expiresAt.getTime() },
        { autoCommit: true },
      );
    });
  }

  async remove(tokenHash: string): Promise<void> {
    await this.withConnection(async connection => {
      await connection.execute(
        `DELETE FROM ${this.table} WHERE TOKEN_HASH = :tokenHash`,
        { tokenHash },
        { autoCommit: true },
      );
    });
  }

  async onApplicationShutdown(): Promise<void> {
    const pool = await this.pool?.catch(() => undefined);
    await pool?.close(5);
  }

  private async withConnection<T>(operation: (connection: Connection) => Promise<T>): Promise<T> {
    try {
      const pool = await (this.pool ??= oracledb.createPool(this.options).catch(error => {
        this.pool = undefined;
        throw error;
      }));
      const connection = await pool.getConnection();
      try {
        connection.callTimeout = 5000;
        return await operation(connection);
      } finally {
        await connection.close();
      }
    } catch {
      throw new ServiceUnavailableException('Banco de sessões indisponível.');
    }
  }
}
