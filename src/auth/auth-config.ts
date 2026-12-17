import { Injectable } from '@nestjs/common';
import type { PoolAttributes } from 'oracledb';

@Injectable()
export class AuthConfig {
  readonly mode = process.env.HUB_AUTH_MODE ?? 'local';
  readonly origin = process.env.FRONTEND_ORIGIN ?? 'http://localhost:4200';
  readonly secure = new URL(this.origin).protocol === 'https:';
  readonly cookieName = this.secure ? '__Host-hub-session' : 'hub-session';
  readonly validatorUrl?: URL;
  readonly validatorToken?: string;
  readonly oracle?: { schema: string; pool: PoolAttributes };

  constructor() {
    if (!['local', 'evolog'].includes(this.mode)) {
      throw new Error('HUB_AUTH_MODE deve ser local ou evolog.');
    }
    const production = process.env.NODE_ENV === 'production';
    const host = process.env.HOST ?? '127.0.0.1';
    const loopbackHost = ['localhost', '127.0.0.1', '::1'].includes(host);
    const database = process.env.HUB_DATABASE ?? 'postgres';
    if (!['postgres', 'oracle'].includes(database)) throw new Error('HUB_DATABASE deve ser postgres ou oracle.');
    if (database === 'oracle' && (this.mode !== 'evolog' || process.env.CYPRESS_EXECUTION_MODE !== 'remote')) {
      throw new Error('O Hub Oracle requer HUB_AUTH_MODE=evolog e CYPRESS_EXECUTION_MODE=remote.');
    }
    const store = database === 'oracle' ? 'oracle' : process.env.HUB_SESSION_STORE ?? 'postgres';
    if (!['postgres', 'oracle'].includes(store)) throw new Error('HUB_SESSION_STORE deve ser postgres ou oracle.');
    if (this.mode === 'local') {
      if (production || !loopbackHost) {
        throw new Error('Configure HUB_AUTH_MODE=evolog fora do desenvolvimento em loopback.');
      }
      return;
    }

    const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(this.origin).hostname);
    if (!this.secure && (production || !isLoopback || !loopbackHost)) {
      throw new Error('Configure FRONTEND_ORIGIN com HTTPS para o login Evolog.');
    }
    const url = URL.parse(process.env.EVOLOG_AUTH_URL ?? '');
    const token = process.env.EVOLOG_AUTH_TOKEN?.trim();
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !token) {
      throw new Error('Configure EVOLOG_AUTH_URL (HTTPS) e EVOLOG_AUTH_TOKEN.');
    }
    this.validatorUrl = url;
    this.validatorToken = token;

    if (store === 'oracle') {
      const schema = process.env.ORACLE_SESSION_SCHEMA?.trim().toUpperCase();
      const user = process.env.ORACLE_SESSION_USER?.trim();
      const password = process.env.ORACLE_SESSION_PASSWORD;
      const connectString = process.env.ORACLE_SESSION_CONNECT_STRING?.trim();
      const target = URL.parse(connectString ?? '');
      if (!schema || !/^[A-Z][A-Z0-9_]{0,29}$/.test(schema) || !user || !password || !target || target.protocol !== 'tcps:' || !target.hostname
        || target.username || target.password || target.search || target.hash || !/^\/[\w.-]+$/.test(target.pathname)) {
        throw new Error('Configure o schema, a conta e o destino TCPS do Oracle de sessões.');
      }
      this.oracle = {
        schema,
        pool: {
          user, password, connectString,
          poolMin: 0, poolMax: 5, queueMax: 50, queueTimeout: 5000,
          connectTimeout: 5, transportConnectTimeout: 5, sslServerDNMatch: true, sslAllowWeakDNMatch: false,
          walletLocation: process.env.ORACLE_SESSION_WALLET_LOCATION,
          walletPassword: process.env.ORACLE_SESSION_WALLET_PASSWORD,
        },
      };
    }
  }
}
