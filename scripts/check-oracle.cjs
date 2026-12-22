const path = require('node:path');

const columnsByTable = {
  CYPRESS_HUB_SESSION: 'TOKEN_HASH, EVOLOG_USER_ID, EXPIRES_AT_MS',
  CH_PROJECT: 'ID, NAME, DESCRIPTION, REPOSITORY_URL, INTEGRATION_KEY, CREATED_MS',
  CH_SCREEN: 'ID, PROJECT_ID, NAME, ROUTE, SOURCE_DIRECTORY',
  CH_TEST: 'ID, PROJECT_ID, SCREEN_ID, NAME, SPEC_PATH, AVAILABLE, CASE_COUNT',
  CH_SCHEDULE: `ID, PROJECT_ID, CREATED_BY, CREATED_MS, START_MS, RECURRENCE, TEST_ID,
    SCREEN_ID, SETTINGS_JSON, RUN_ENV, RUN_STATUS, STARTED_MS, HEARTBEAT_MS, FINISHED_MS,
    RESULT_JSON, CANCELLED_MS, CANCELLED_BY`,
};

async function main() {
  if (process.env.HUB_DATABASE !== 'oracle') {
    throw new Error('Para verificar o Oracle, configure HUB_DATABASE=oracle no backend.');
  }

  // Use o driver e a mesma configuração da API do backend.
  const backend = path.resolve(__dirname, '..');
  const driver = require(path.join(backend, 'node_modules', 'oracledb'));
  const { AuthConfig } = require(path.join(backend, 'dist', 'auth', 'auth-config.js'));
  const { evologIntegrationKey } = require(path.join(backend, 'dist', 'cypress', 'evolog-project.js'));
  const { oracle } = new AuthConfig();

  let step = 'abrir o pool Oracle';
  try {
    const pool = await driver.createPool(oracle.pool);
    try {
      step = 'conectar ao Oracle';
      const connection = await pool.getConnection();
      try {
        connection.callTimeout = 15000;
        step = `selecionar o schema ${oracle.schema}`;
        connection.currentSchema = oracle.schema;
        for (const [table, columns] of Object.entries(columnsByTable)) {
          step = `consultar ${table}`;
          const target = table === 'CYPRESS_HUB_SESSION' ? `${oracle.schema}.${table}` : table;
          await connection.execute(`SELECT ${columns} FROM ${target} WHERE 1 = 0`);
          console.log(`${table} acessível e com as colunas esperadas.`);
        }

        step = 'verificar o registro inicial do projeto';
        const result = await connection.execute(
          'SELECT ID FROM CH_PROJECT WHERE INTEGRATION_KEY = :keyName',
          { keyName: evologIntegrationKey },
        );
        if (result.rows?.length !== 1) {
          console.error(`Esperado um registro em CH_PROJECT com INTEGRATION_KEY=${evologIntegrationKey}.`);
          process.exitCode = 1;
          return;
        }
      } finally {
        await connection.close();
      }
    } finally {
      await pool.close(5);
    }
  } catch (error) {
    const code = /^(ORA|NJS|DPI)-\d+$/.test(error?.code) ? ` (${error.code})` : '';
    throw new Error(`Falha ao ${step}${code}.`);
  }

  console.log('Conexão, leitura das tabelas e registro inicial do projeto verificados.');
}

main().catch(error => {
  if (error.code === 'MODULE_NOT_FOUND') {
    console.error('Na raiz do cypressHubServer, instale as dependências e compile o backend antes da checagem.');
  } else {
    console.error(error.message);
  }
  process.exitCode = 1;
});
