const assert = require('node:assert/strict');
const { mkdir, mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const { test } = require('node:test');
const { discoverSpecs } = require('../dist/cypress/discover-specs');
const { countSpecTests } = require('../dist/cypress/count-spec-tests');

test('conta cada it declarado e expande matrizes sem executar a spec', () => {
  const source = [
    "const fields = ['nome', 'CPF'];",
    "throw new Error('não executar');",
    "describe('Motorista', () => {",
    "  it('abre', () => { [1, 2, 3].forEach(check); });",
    "  fields.forEach((field) => it(field + ' obrigatório', () => {}));",
    "  describeNonProduction('alterações', () => {",
    "    ['editar', 'remover', 'incluir'].forEach((action) => specify(action, () => {}));",
    "    it.skip('pendente', () => {});",
    "  });",
    "});",
  ].join('\n');
  assert.equal(countSpecTests('motorista.cy.js', source), 7);
  assert.equal(countSpecTests('dynamic.cy.js', 'getCases().forEach(name => it(name, () => {}));'), null);
  assert.equal(countSpecTests('empty.cy.js', '// it("exemplo")'), 0);
  assert.equal(countSpecTests('tabs.cy.js',
    "[['a', [1, 2]], ['b', [3, 4, 5]]].forEach(([tab, columns]) => { it(tab, () => {}); columns.forEach(col => it(col, () => {})); });"), 7);
});

test('descobre specs por pasta e mantém specs de API sem tela', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'hub-cypress-fixture-'));
  try {
    for (const relative of [
      'cypress/e2e/modETMS/relatórios/cargas/filtroPorData.cy.js',
      'cypress/e2e/modETMS/relatórios/cargas/consulta.cy.ts',
      'cypress/e2e/modETMS/relatórios/cargas/dados.json',
      'cypress/e2e/sentry-API/entregas.cy.js',
      'cypress/e2e/.cache/temporario.cy.js',
    ]) {
      const path = join(fixture, relative);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, 'throw new Error("Spec executada durante a descoberta")');
    }

    const specs = await discoverSpecs(fixture);
    assert.equal(specs.length, 3);
    assert.ok(specs.every(({ caseCount }) => caseCount === 0));
    const interfaceSpecs = specs.filter((spec) => spec.screenDirectory);
    assert.equal(interfaceSpecs.length, 2);
    assert.ok(interfaceSpecs.every((spec) => spec.screenDirectory === 'cypress/e2e/modETMS/relatórios/cargas'));
    assert.equal(specs.find((spec) => spec.name === 'Filtro Por Data').screenName, 'Cargas');
    assert.equal(specs.find((spec) => spec.name === 'Entregas').screenDirectory, null);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test('lista títulos, grupos e linhas de cada spec sem executar o arquivo', () => {
  const { inspectSpec } = require('../dist/cypress/count-spec-tests');
  const source = [
    "throw new Error('não executar');",
    "describe('Cargas', () => {",
    "  [['Nota'], ['CT-e']].forEach(([nome]) => it(`Filtro ${nome}`, () => {}));",
    "  it.skip('Excel', () => {});",
    "  it(getTitle(), () => {});",
    "  [{ nome: 'Cancelados' }].forEach(({ nome }) => it('Card ' + nome, () => {}));",
    "});",
  ].join('\n');
  const { cases } = inspectSpec('cargas.cy.js', source);
  assert.deepEqual(cases.map(item => item.name), ['Filtro Nota', 'Filtro CT-e', 'Excel', 'Título dinâmico', 'Card Cancelados']);
  assert.equal(cases[0].line, 3);
  assert.equal(cases[0].suite, 'Cargas');
  assert.equal(cases[3].dynamic, true);
});
