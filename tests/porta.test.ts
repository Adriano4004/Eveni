// Passes de entrada com código QR assinado e check-in à porta (decisão 031).
import { randomUUID, webcrypto } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { criarPasses } from '../src/server/porta/passes.js';
import { aplicarMigracoes, criarBaseDeDados } from '../src/server/db/index.js';
import type { Convidado, InfoRsvp } from '../src/shared/convidados.js';
import { hojeEmLuanda, somarDias } from '../src/shared/datas.js';
import { deBase64Url, lerCodigoPasse, mensagemAssinada, semHifens, type EntradaAEnviar, type EstadoDaPorta, type ListaDaPorta, type ResultadoSincronizacao } from '../src/shared/porta.js';
import { configTeste, limparBaseDeDados, URL_BD_TESTE } from './ajuda.js';
import { cookieDe, criarCliente, PALAVRA_PASSE } from './cliente.js';

const base = criarBaseDeDados(URL_BD_TESTE);
let c: Awaited<ReturnType<typeof criarCliente>>;
const passes = criarPasses(configTeste());

beforeAll(async () => {
  await aplicarMigracoes(base, 'drizzle');
});
beforeEach(async () => {
  await limparBaseDeDados(base.pool);
  c = await criarCliente(base);
});
afterAll(async () => {
  await c.app.close();
  await base.fechar();
});

async function contaConfirmada(email: string, nome: string) {
  const cookie = cookieDe(await c.registar(email, nome));
  expect((await c.post('/api/auth/confirmar-email', { token: c.tokenDoUltimoEmail() }, cookie)).statusCode).toBe(200);
  return { cookie, id: (await c.eu(cookie)).json().id as string };
}

async function novoProjecto(cookie: string, nome = 'Casamento Kianda') {
  const r = await c.post('/api/projectos', { template: 'T01', nome, dataEvento: somarDias(hojeEmLuanda(), 30), local: 'Talatona' }, cookie);
  expect(r.statusCode).toBe(201);
  return r.json().id as string;
}

async function novoConvidado(cookie: string, projecto: string, nome: string, acompanhantes = 0, telemovel?: string) {
  const r = await c.post(`/api/projectos/${projecto}/convidados`, { nome, acompanhantes, ...(telemovel ? { telemovel } : {}) }, cookie);
  expect(r.statusCode).toBe(201);
  return r.json() as Convidado;
}

async function tokenRsvp(cookie: string, projecto: string, convidado: string) {
  const r = await c.post(`/api/projectos/${projecto}/convidados/${convidado}/ligacao`, {}, cookie);
  return new URL(r.json().ligacao).searchParams.get('token')!;
}

const responder = async (token: string, resposta: 'yes' | 'no', acompanhantes = 0) => {
  const r = await c.post('/api/rsvp/responder', { token, resposta, acompanhantes });
  expect(r.statusCode).toBe(200);
  return r.json() as InfoRsvp;
};

// A Ana organiza; o Bruno é editor e a Carla leitora; o Duarte é de fora.
async function cenario() {
  const ana = await contaConfirmada('ana@exemplo.ao', 'Ana Domingos');
  await base.pool.query("update workspaces set plan_code = 'empresarial'");
  const projecto = await novoProjecto(ana.cookie);
  const pessoas: Record<string, { cookie: string; id: string }> = {};
  for (const [email, nome, papel] of [
    ['bruno@exemplo.ao', 'Bruno Neto', 'editor'],
    ['carla@exemplo.ao', 'Carla Lima', 'viewer'],
  ] as const) {
    const pessoa = await contaConfirmada(email, nome);
    const ligacao: string = (await c.post('/api/equipa/convites', { email }, ana.cookie)).json().ligacao;
    await c.post('/api/convites/aceitar', { token: decodeURIComponent(new URL(ligacao).searchParams.get('token')!) }, pessoa.cookie);
    await c.post(`/api/projectos/${projecto}/acessos`, { utilizadorId: pessoa.id, papel }, ana.cookie);
    pessoas[email] = pessoa;
  }
  const duarte = await contaConfirmada('duarte@exemplo.ao', 'Duarte Fora');
  const tio = await novoConvidado(ana.cookie, projecto, 'Tio Zeca', 3, '923456789');
  const prima = await novoConvidado(ana.cookie, projecto, 'Prima Lú');
  return { ana, bruno: pessoas['bruno@exemplo.ao']!, carla: pessoas['carla@exemplo.ao']!, duarte, projecto, tio, prima };
}

async function criarLigacao(cookie: string, projecto: string, nome = 'Porta principal') {
  const r = await c.post(`/api/projectos/${projecto}/porta/ligacoes`, { nome }, cookie);
  if (r.statusCode !== 201) return { r, token: '', codigo: '', id: '' };
  const corpo = r.json();
  return { r, token: new URL(corpo.ligacao).searchParams.get('token')!, codigo: corpo.codigo as string, id: corpo.id as string };
}

const lista = (token: string, codigo: string, ip?: string) => c.post('/api/porta/lista', { token, codigo }, undefined, ip);
const enviar = (token: string, codigo: string, entradas: EntradaAEnviar[], dispositivo = 'telemovel-1') =>
  c.post('/api/porta/entradas', { token, codigo, dispositivo, entradas });
const entrada = (chave: string, pessoas = 1, quando = new Date().toISOString()): EntradaAEnviar => ({ id: randomUUID(), chave, pessoas, quando, offline: false });

const chaveDoQr = (qrTexto: string) => lerCodigoPasse(qrTexto)!.chaveHex;
const passKey = async (convidado: string) => semHifens((await base.pool.query<{ pass_key: string }>('select pass_key from guests where id = $1', [convidado])).rows[0]!.pass_key);

describe('o código QR do passe', () => {
  const projecto = randomUUID();
  const chave = randomUUID();

  it('lê-se de volta; alterado, de outro segredo ou inventado, não', () => {
    const codigo = passes.codigo(projecto, chave);
    expect(codigo).toMatch(/^EVN1\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{86}$/);
    expect(passes.ler(codigo)).toEqual({ projectoId: projecto, passKey: chave });
    // Trocar a chave mantendo a assinatura: recusado.
    const outro = passes.codigo(projecto, randomUUID());
    expect(passes.ler(`${outro.split('.').slice(0, 2).join('.')}.${codigo.split('.')[2]}`)).toBeNull();
    // Assinado com outro segredo: recusado.
    expect(criarPasses(configTeste({ SESSION_SECRET: 'y'.repeat(32) })).ler(codigo)).toBeNull();
    for (const mau of ['', 'EVN1', 'EVN1..', `EVN2${codigo.slice(4)}`, `${codigo}x`, codigo.replace('.', '..'), 'x'.repeat(500)]) expect(passes.ler(mau)).toBeNull();
  });

  it('o browser verifica a assinatura com a chave pública (Web Crypto, como no telemóvel do porteiro)', async () => {
    const codigo = passes.codigo(projecto, chave);
    const lido = lerCodigoPasse(codigo)!;
    const publica = await webcrypto.subtle.importKey('raw', deBase64Url(passes.chavePublica)!, { name: 'Ed25519' }, false, ['verify']);
    expect(await webcrypto.subtle.verify({ name: 'Ed25519' }, publica, lido.assinatura, mensagemAssinada(lido.conteudo))).toBe(true);
    const adulterado = mensagemAssinada(lido.conteudo);
    adulterado[10]! ^= 1;
    expect(await webcrypto.subtle.verify({ name: 'Ed25519' }, publica, lido.assinatura, adulterado)).toBe(false);
  });

  it('não contém nome, telemóvel nem o id do convidado', async () => {
    const { ana, projecto: p, tio } = await cenario();
    const info = await responder(await tokenRsvp(ana.cookie, p, tio.id), 'yes', 2);
    const svg = Buffer.from(info.passe!.qr.split(',')[1]!, 'base64').toString();
    expect(svg).not.toContain('Zeca');
    expect(svg).not.toContain('923456789');
    expect(svg).not.toContain(tio.id);
  });
});

describe('passe na página de RSVP', () => {
  it('aparece quando o convidado vai, com quantas pessoas admite; desaparece quando deixa de ir', async () => {
    const { ana, projecto, tio } = await cenario();
    const token = await tokenRsvp(ana.cookie, projecto, tio.id);
    expect((await c.post('/api/rsvp/ver', { token })).json().passe).toBeNull();

    const vou = await responder(token, 'yes', 2);
    expect(vou.passe).toMatchObject({ admite: 3 });
    expect(vou.passe!.qr).toMatch(/^data:image\/svg\+xml;base64,/);
    const chave1 = await passKey(tio.id);

    // Mudar só os acompanhantes mantém o mesmo código.
    await responder(token, 'yes', 1);
    expect(await passKey(tio.id)).toBe(chave1);

    // Deixar de ir troca a chave: o código antigo deixa de valer.
    expect((await responder(token, 'no')).passe).toBeNull();
    const chave2 = await passKey(tio.id);
    expect(chave2).not.toBe(chave1);
    await responder(token, 'yes');
    expect(await passKey(tio.id)).toBe(chave2);
  });

  it('o organizador marcar "Não vai" também troca a chave', async () => {
    const { ana, projecto, tio } = await cenario();
    await responder(await tokenRsvp(ana.cookie, projecto, tio.id), 'yes');
    const antes = await passKey(tio.id);
    const r = await c.post(`/api/projectos/${projecto}/convidados/${tio.id}`, { nome: 'Tio Zeca', telemovel: '923456789', acompanhantes: 3, resposta: 'no' }, ana.cookie);
    expect(r.statusCode).toBe(200);
    expect(await passKey(tio.id)).not.toBe(antes);
  });

  it('com o projecto arquivado não há passe', async () => {
    const { ana, projecto, tio } = await cenario();
    const token = await tokenRsvp(ana.cookie, projecto, tio.id);
    await responder(token, 'yes');
    await base.pool.query("update projects set status = 'archived' where id = $1", [projecto]);
    expect((await c.post('/api/rsvp/ver', { token })).json().passe).toBeNull();
  });
});

describe('ligações de porteiro (organizador)', () => {
  it('o dono e o editor criam; a leitora e quem é de fora não', async () => {
    const { ana, bruno, carla, duarte, projecto } = await cenario();
    const daAna = await criarLigacao(ana.cookie, projecto);
    expect(daAna.r.statusCode).toBe(201);
    expect(daAna.codigo).toMatch(/^\d{6}$/);
    expect(daAna.r.json().ligacao).toMatch(/^http:\/\/localhost:3000\/porta\?token=/);
    expect((await criarLigacao(bruno.cookie, projecto)).r.statusCode).toBe(201);
    expect((await criarLigacao(carla.cookie, projecto)).r.statusCode).toBe(403);
    expect((await criarLigacao(duarte.cookie, projecto)).r.statusCode).toBe(404);
    // Nem o token nem o código ficam guardados.
    const { rows } = await base.pool.query<{ token_hash: string; code_hash: string }>('select token_hash, code_hash from door_links');
    for (const l of rows) {
      expect(l.token_hash).not.toContain(daAna.token);
      expect(l.code_hash).not.toBe(daAna.codigo);
      expect(l.code_hash).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('a leitora vê os contadores mas não as ligações; quem é de fora não vê nada', async () => {
    const { ana, carla, duarte, projecto } = await cenario();
    await criarLigacao(ana.cookie, projecto);
    const daAna: EstadoDaPorta = (await c.get(`/api/projectos/${projecto}/porta`, ana.cookie)).json();
    expect(daAna.ligacoes).toHaveLength(1);
    expect(daAna.podeAlterar).toBe(true);
    const daCarla = await c.get(`/api/projectos/${projecto}/porta`, carla.cookie);
    expect(daCarla.statusCode).toBe(200);
    expect(daCarla.json().ligacoes).toEqual([]);
    expect(daCarla.json().podeAlterar).toBe(false);
    expect((await c.get(`/api/projectos/${projecto}/porta`, duarte.cookie)).statusCode).toBe(404);
  });

  it('evento já passado ou projecto arquivado: não se criam ligações', async () => {
    const { ana, projecto } = await cenario();
    await base.pool.query('update projects set event_date = $2 where id = $1', [projecto, somarDias(hojeEmLuanda(), -3)]);
    expect((await criarLigacao(ana.cookie, projecto)).r.statusCode).toBe(409);
    await base.pool.query("update projects set event_date = $2, status = 'archived' where id = $1", [projecto, somarDias(hojeEmLuanda(), 3)]);
    expect((await criarLigacao(ana.cookie, projecto)).r.statusCode).toBe(409);
  });

  it('desligar uma ligação de outro projecto dá 404', async () => {
    const { ana, projecto } = await cenario();
    const outro = await novoProjecto(ana.cookie, 'Outro');
    const l = await criarLigacao(ana.cookie, projecto);
    expect((await c.post(`/api/projectos/${outro}/porta/ligacoes/${l.id}/revogar`, {}, ana.cookie)).statusCode).toBe(404);
    expect((await c.post(`/api/projectos/${projecto}/porta/ligacoes/${l.id}/revogar`, {}, ana.cookie)).statusCode).toBe(204);
  });
});

describe('acesso do porteiro', () => {
  it('com ligação e código certos recebe a lista: sem telemóveis nem e-mails, só quem vai', async () => {
    const { ana, projecto, tio, prima } = await cenario();
    await responder(await tokenRsvp(ana.cookie, projecto, tio.id), 'yes', 2);
    await responder(await tokenRsvp(ana.cookie, projecto, prima.id), 'no');
    const l = await criarLigacao(ana.cookie, projecto);
    const r = await lista(l.token, l.codigo);
    expect(r.statusCode).toBe(200);
    const dados: ListaDaPorta = r.json();
    expect(dados.passes).toEqual([{ chave: await passKey(tio.id), nome: 'Tio Zeca', mesa: null, admite: 3, entrou: 0 }]);
    expect(dados.chavePublica).toBe(passes.chavePublica);
    expect(r.body).not.toContain('923456789');
    expect(r.body).not.toContain('+244');
  });

  it('token errado, ligação desligada ou expirada: recusado', async () => {
    const { ana, projecto } = await cenario();
    const l = await criarLigacao(ana.cookie, projecto);
    expect((await lista('nao-existe', l.codigo)).statusCode).toBe(404);
    await base.pool.query("update door_links set expires_at = now() - interval '1 minute' where id = $1", [l.id]);
    expect((await lista(l.token, l.codigo)).statusCode).toBe(410);
    await base.pool.query("update door_links set expires_at = now() + interval '1 day', revoked_at = now() where id = $1", [l.id]);
    expect((await lista(l.token, l.codigo)).statusCode).toBe(410);
  });

  it('código errado: 401; ao fim de 10 erros na hora, nem o certo entra (por ligação)', async () => {
    const { ana, projecto } = await cenario();
    const l = await criarLigacao(ana.cookie, projecto);
    const outra = await criarLigacao(ana.cookie, projecto, 'Porta lateral');
    const errado = l.codigo === '000000' ? '111111' : '000000';
    for (let i = 0; i < 10; i++) expect((await lista(l.token, errado, `203.0.113.${i}`)).statusCode).toBe(401);
    expect((await lista(l.token, l.codigo)).statusCode).toBe(429);
    // A outra ligação continua a funcionar.
    expect((await lista(outra.token, outra.codigo)).statusCode).toBe(200);
    // O código de uma ligação não serve noutra.
    if (outra.codigo !== l.codigo) expect((await lista(outra.token, l.codigo)).statusCode).toBe(401);
  });

  it('projecto arquivado: o check-in fecha', async () => {
    const { ana, projecto } = await cenario();
    const l = await criarLigacao(ana.cookie, projecto);
    await base.pool.query("update projects set status = 'archived' where id = $1", [projecto]);
    expect((await lista(l.token, l.codigo)).statusCode).toBe(409);
  });
});

describe('entradas', () => {
  async function preparado() {
    const cen = await cenario();
    await responder(await tokenRsvp(cen.ana.cookie, cen.projecto, cen.tio.id), 'yes', 2); // admite 3
    await responder(await tokenRsvp(cen.ana.cookie, cen.projecto, cen.prima.id), 'yes'); // admite 1
    const l = await criarLigacao(cen.ana.cookie, cen.projecto);
    return { ...cen, l, tioChave: await passKey(cen.tio.id), primaChave: await passKey(cen.prima.id) };
  }

  it('um passe de grupo admite até ao número confirmado; o excesso fica como conflito e não conta', async () => {
    const { l, tioChave } = await preparado();
    const r1: ResultadoSincronizacao = (await enviar(l.token, l.codigo, [entrada(tioChave, 2)])).json();
    expect(r1.resultados[0]!.estado).toBe('aceite');
    expect(r1.entradas[tioChave]).toBe(2);
    const r2: ResultadoSincronizacao = (await enviar(l.token, l.codigo, [entrada(tioChave, 2)])).json();
    expect(r2.resultados[0]!.estado).toBe('conflito');
    expect(r2.entradas[tioChave]).toBe(2);
    const r3: ResultadoSincronizacao = (await enviar(l.token, l.codigo, [entrada(tioChave, 1)])).json();
    expect(r3.resultados[0]!.estado).toBe('aceite');
    expect(r3.entradas[tioChave]).toBe(3);
  });

  it('reenviar a mesma entrada (rede que caiu) não a duplica', async () => {
    const { l, primaChave } = await preparado();
    const e = entrada(primaChave);
    expect((await enviar(l.token, l.codigo, [e])).json().resultados[0].estado).toBe('aceite');
    const outraVez: ResultadoSincronizacao = (await enviar(l.token, l.codigo, [e])).json();
    expect(outraVez.resultados[0]!.estado).toBe('aceite');
    expect(outraVez.entradas[primaChave]).toBe(1);
    expect((await base.pool.query('select count(*)::int as n from checkins')).rows[0].n).toBe(1);
  });

  it('chave desconhecida, de outro projecto ou de um passe substituído: inválida e não fica registada', async () => {
    const { ana, projecto, l, tio, tioChave } = await preparado();
    const outro = await novoProjecto(ana.cookie, 'Outro evento');
    const estranho = await novoConvidado(ana.cookie, outro, 'Estranho');
    await responder(await tokenRsvp(ana.cookie, outro, estranho.id), 'yes');
    const deOutro = await passKey(estranho.id);
    // Passe substituído pelo organizador: a chave antiga deixa de valer.
    expect((await c.post(`/api/projectos/${projecto}/convidados/${tio.id}/passe/novo`, {}, ana.cookie)).statusCode).toBe(204);
    const r: ResultadoSincronizacao = (await enviar(l.token, l.codigo, [entrada('0'.repeat(32)), entrada(deOutro), entrada(tioChave)])).json();
    expect(r.resultados.map((x) => x.estado)).toEqual(['invalida', 'invalida', 'invalida']);
    expect((await base.pool.query('select count(*)::int as n from checkins')).rows[0].n).toBe(0);
  });

  it('dois porteiros sem rede leram o mesmo convite: ganha a leitura mais antiga, a outra é conflito', async () => {
    const { l, primaChave } = await preparado();
    const antes = new Date(Date.now() - 60_000).toISOString();
    const depois = new Date(Date.now() - 30_000).toISOString();
    const deB = { ...entrada(primaChave, 1, depois), offline: true };
    const deA = { ...entrada(primaChave, 1, antes), offline: true };
    // Chegam no mesmo envio (ex.: reencaminhadas), por ordem trocada.
    const r: ResultadoSincronizacao = (await enviar(l.token, l.codigo, [deB, deA])).json();
    const porId = Object.fromEntries(r.resultados.map((x) => [x.id, x.estado]));
    expect(porId[deA.id]).toBe('aceite');
    expect(porId[deB.id]).toBe('conflito');
  });

  it('20 leituras do mesmo convite ao mesmo tempo, de telemóveis diferentes: entra uma pessoa', async () => {
    const { l, primaChave } = await preparado();
    const respostas = await Promise.all(Array.from({ length: 20 }, (_, i) => enviar(l.token, l.codigo, [entrada(primaChave)], `telemovel-${i}`)));
    const estados = respostas.map((r) => (r.json() as ResultadoSincronizacao).resultados[0]!.estado);
    expect(estados.filter((e) => e === 'aceite')).toHaveLength(1);
    expect(estados.filter((e) => e === 'conflito')).toHaveLength(19);
  });

  it('uma leitura com o relógio do telemóvel no futuro fica com a hora do servidor', async () => {
    const { l, primaChave } = await preparado();
    await enviar(l.token, l.codigo, [entrada(primaChave, 1, new Date(Date.now() + 86_400_000).toISOString())]);
    const { rows } = await base.pool.query<{ futuro: boolean }>('select scanned_at > now() + interval \'1 minute\' as futuro from checkins');
    expect(rows[0]!.futuro).toBe(false);
  });

  it('o organizador vê os contadores e os conflitos', async () => {
    const { ana, carla, projecto, l, tioChave, primaChave } = await preparado();
    await enviar(l.token, l.codigo, [entrada(tioChave, 2), entrada(primaChave), entrada(primaChave)]);
    const estado: EstadoDaPorta = (await c.get(`/api/projectos/${projecto}/porta`, ana.cookie)).json();
    expect(estado.contadores).toEqual({ convidadosConfirmados: 2, pessoasEsperadas: 4, convidadosEntrados: 2, pessoasEntradas: 3 });
    expect(estado.conflitos).toHaveLength(1);
    expect(estado.conflitos[0]).toMatchObject({ convidado: 'Prima Lú', pessoas: 1, porteiro: 'Porta principal' });
    expect((await c.get(`/api/projectos/${projecto}/porta`, carla.cookie)).json().contadores.pessoasEntradas).toBe(3);
  });

  it('a leitora e quem é de fora não pedem um código QR novo', async () => {
    const { carla, duarte, projecto, tio } = await preparado();
    expect((await c.post(`/api/projectos/${projecto}/convidados/${tio.id}/passe/novo`, {}, carla.cookie)).statusCode).toBe(403);
    expect((await c.post(`/api/projectos/${projecto}/convidados/${tio.id}/passe/novo`, {}, duarte.cookie)).statusCode).toBe(404);
  });

  it('pedidos mal formados são recusados sem tocar na base de dados', async () => {
    const { l, tioChave } = await preparado();
    for (const mau of [
      { ...entrada(tioChave), pessoas: 0 },
      { ...entrada(tioChave), pessoas: 12 },
      { ...entrada(tioChave), chave: 'xyz' },
      { ...entrada(tioChave), id: 'nao-uuid' },
      { ...entrada(tioChave), quando: 'ontem' },
    ]) {
      expect((await enviar(l.token, l.codigo, [mau as EntradaAEnviar])).statusCode).toBe(400);
    }
    expect((await enviar(l.token, l.codigo, Array.from({ length: 201 }, () => entrada(tioChave)))).statusCode).toBe(400);
  });
});

describe('exportação de dados', () => {
  it('inclui as entradas e as ligações de porteiro, sem token nem código', async () => {
    const { ana, projecto, tio } = await cenario();
    await responder(await tokenRsvp(ana.cookie, projecto, tio.id), 'yes');
    const l = await criarLigacao(ana.cookie, projecto);
    await enviar(l.token, l.codigo, [entrada(await passKey(tio.id))]);
    const r = await c.post('/api/conta/exportar', { palavraPasse: PALAVRA_PASSE }, ana.cookie);
    expect(r.statusCode).toBe(200);
    const porta = r.json().projectos[0].porta;
    expect(porta.ligacoesPorteiro).toHaveLength(1);
    expect(porta.entradas).toHaveLength(1);
    expect(r.body).not.toContain(l.token);
  });
});
