import { expect, test } from '@playwright/test';
import { contaConfirmada, emDias, naBaseDeDados } from './ajuda.js';

// Check-in à porta (decisão 031): o organizador cria uma ligação de porteiro; o porteiro abre-a noutro telemóvel,
// regista uma entrada sem internet e ela chega ao servidor quando a rede volta.

test.beforeEach(({ page }) => {
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) throw new Error(`Erro na consola: ${m.text()}`);
  });
});

test('ligação de porteiro, entrada sem internet e sincronização', async ({ page, browser }) => {
  await contaConfirmada(page, 'Joana');
  await page.getByRole('button', { name: 'Novo projecto' }).click();
  await page.getByLabel('Nome do projecto').fill('Gala da Kianda');
  await page.getByLabel('Data do evento').fill(emDias(40));
  await expect(page.getByText('Há tempo para todas as tarefas nos prazos recomendados.')).toBeVisible();
  await page.getByRole('button', { name: 'Criar projecto' }).click();
  await expect(page.getByRole('heading', { name: 'Gala da Kianda' })).toBeVisible();
  const projecto = /\/projectos\/([^/]+)$/.exec(new URL(page.url()).pathname)![1]!;

  // Um convidado que confirmou com um acompanhante (o passe admite 2 pessoas).
  await naBaseDeDados(
    `insert into guests (project_id, name, plus_ones_allowed, response, plus_ones_confirmed, responded_at)
     values ($1, 'Tio Zeca', 2, 'yes', 1, now())`,
    [projecto],
  );

  await page.getByRole('button', { name: 'Check-in à porta' }).click();
  await expect(page.getByRole('heading', { name: 'Check-in à porta' })).toBeVisible();
  await expect(page.getByText('0 de 2 pessoas entraram')).toBeVisible();
  await page.getByLabel('Nome da ligação').fill('Porta principal');
  await page.getByRole('button', { name: 'Criar ligação' }).click();
  await expect(page.getByText('Ligação criada. O código só aparece agora: anote-o.')).toBeVisible();
  const codigo = (await page.locator('.porta__codigo').textContent())!.trim();
  const ligacao = (await page.locator('.porta__url').textContent())!.trim();
  expect(codigo).toMatch(/^\d{6}$/);
  await expect(page.getByRole('link', { name: 'Enviar ligação por WhatsApp' })).toHaveAttribute('href', /^https:\/\/wa\.me\/\?text=/);

  // O porteiro: outro telemóvel, sem conta.
  const contexto = await browser.newContext();
  const porteiro = await contexto.newPage();
  await porteiro.goto(ligacao);
  // O token sai do endereço logo à entrada.
  await expect(porteiro).toHaveURL(/\/porta$/);
  await porteiro.getByLabel('Código de 6 algarismos').fill(codigo === '000000' ? '111111' : '000000');
  await porteiro.getByRole('button', { name: 'Abrir o check-in' }).click();
  await expect(porteiro.getByText('Código errado.', { exact: false })).toBeVisible();
  await porteiro.getByLabel('Código de 6 algarismos').fill(codigo);
  await porteiro.getByRole('button', { name: 'Abrir o check-in' }).click();
  await expect(porteiro.getByRole('heading', { name: 'Gala da Kianda' })).toBeVisible();
  await expect(porteiro.getByText('0 de 2 pessoas já entraram')).toBeVisible();

  // Sem internet: procura pelo nome e regista as duas pessoas.
  await contexto.setOffline(true);
  await expect(porteiro.getByText(/^Sem internet/)).toBeVisible();
  await porteiro.getByLabel('Para quem não traz o código.').fill('zeca');
  await porteiro.getByRole('button', { name: /Tio Zeca/ }).click();
  await expect(porteiro.getByRole('heading', { name: 'Entrada válida' })).toBeVisible();
  await porteiro.getByLabel('Quantas pessoas entram agora?').selectOption('2');
  await porteiro.getByRole('button', { name: 'Registar entrada' }).click();
  await expect(porteiro.getByText('Tio Zeca: 2 entradas registadas.')).toBeVisible();
  await expect(porteiro.getByText(/1 entrada por enviar/)).toBeVisible();
  await expect(porteiro.getByText('2 de 2 pessoas já entraram')).toBeVisible();

  // Uma segunda leitura do mesmo convite: já entrou.
  await porteiro.getByLabel('Para quem não traz o código.').fill('zeca');
  await porteiro.getByRole('button', { name: /Tio Zeca/ }).click();
  await expect(porteiro.getByRole('heading', { name: 'Já entrou' })).toBeVisible();

  // A rede volta: a entrada é enviada.
  await contexto.setOffline(false);
  await expect(porteiro.getByText(/^Com internet$/)).toBeVisible({ timeout: 20_000 });

  // O organizador vê as entradas.
  await page.getByRole('button', { name: 'Actualizar', exact: true }).click();
  await expect(page.getByText('2 de 2 pessoas entraram')).toBeVisible();
  await expect(page.getByText('1 de 1 convites usados')).toBeVisible();

  // Desligar a ligação: o porteiro deixa de conseguir enviar.
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Desligar' }).click();
  await expect(page.getByText('Desligada')).toBeVisible();
  await contexto.close();
});
