import { randomBytes, randomInt } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { acessoPorta, criarLigacaoPorta, sincronizarPorta } from '../../shared/esquemas.js';
import { mensagens } from '../../shared/mensagens.js';
import type {
  ConflitoPorta,
  EstadoDaPorta,
  EstadoEntrada,
  EstadoLigacaoPorta,
  LigacaoPorta,
  LigacaoPortaCriada,
  ListaDaPorta,
  PasseNaPorta,
  ResultadoSincronizacao,
} from '../../shared/porta.js';
import type { EstadoProjecto, PapelNoProjecto } from '../../shared/projectos.js';
import type { Config } from '../config.js';
import type { criarGuardas } from '../contas/acesso.js';
import { type BaseDeDados, emTransaccao } from '../db/index.js';
import { ErroHttp, validar } from '../erros.js';
import { auditar } from '../contas/auditoria.js';
import { projectoParaAlterar } from '../projectos/alterar.js';
import { contarTentativas, LIMITES, limitar, registarTentativa } from '../seguranca/limites.js';
import { bytesParaUuid, criarPasses } from './passes.js';

// Check-in à porta (decisão 031).
//
// O organizador (dono ou editor) cria ligações de porteiro: cada uma abre o ecrã de check-in de um só projecto,
// sem conta, com um código de 6 algarismos dado à parte. O porteiro descarrega a lista dos passes (só nome,
// mesa e quantas pessoas admite: nunca telemóveis nem e-mails), lê os códigos QR mesmo sem internet e envia
// as entradas quando houver rede.
//
// Regra das entradas: um passe admite o convidado e os acompanhantes confirmados. As entradas somam-se até esse
// número; a que passar dele fica guardada como conflito (para o organizador ver) e não conta. Com vários
// porteiros sem rede, ganha a primeira a chegar ao servidor.

const m = mensagens.porta;
const mp = mensagens.projectos;

const idProjecto = z.object({ id: z.uuid() });
const idLigacao = z.object({ id: z.uuid(), ligacao: z.uuid() });

// Ligações activas ao mesmo tempo por projecto: chega para várias portas; trava abusos.
export const MAX_LIGACOES_ACTIVAS = 20;

// Até quando vale uma ligação: até ao meio-dia (hora de Luanda) do dia seguinte ao evento.
const EXPIRA_SQL = "((p.event_date + 1)::timestamp + time '12:00') at time zone 'Africa/Luanda'";

interface LinhaLigacao {
  id: string;
  label: string;
  expires_at: Date;
  revoked_at: Date | null;
  created_at: Date;
}

const estadoDaLigacao = (l: LinhaLigacao, agora: Date): EstadoLigacaoPorta => (l.revoked_at ? 'revogada' : l.expires_at <= agora ? 'expirada' : 'activa');

// Passes de um projecto (convidados que confirmaram), com as pessoas que já entraram.
async function listarPasses(cliente: pg.Pool | pg.PoolClient, projectoId: string): Promise<PasseNaPorta[]> {
  const { rows } = await cliente.query<{ pass_key: string; name: string; mesa: string | null; admite: number; entrou: number }>(
    `select g.pass_key, g.name, t.name as mesa, 1 + g.plus_ones_confirmed as admite,
            coalesce((select sum(c.people) from checkins c
                       where c.guest_id = g.id and c.pass_key = g.pass_key and not c.conflict), 0)::int as entrou
       from guests g left join event_tables t on t.id = g.table_id
      where g.project_id = $1 and g.response = 'yes'
      order by lower(g.name), g.id`,
    [projectoId],
  );
  return rows.map((r) => ({ chave: r.pass_key.replaceAll('-', ''), nome: r.name, mesa: r.mesa, admite: r.admite, entrou: r.entrou }));
}

// Entradas aceites por passe actual (só os que têm alguma).
async function entradasPorPasse(cliente: pg.PoolClient, projectoId: string): Promise<Record<string, number>> {
  const { rows } = await cliente.query<{ pass_key: string; n: number }>(
    `select g.pass_key, sum(c.people)::int as n
       from checkins c join guests g on g.id = c.guest_id and g.pass_key = c.pass_key
      where c.project_id = $1 and not c.conflict and g.response = 'yes'
      group by g.pass_key`,
    [projectoId],
  );
  return Object.fromEntries(rows.map((r) => [r.pass_key.replaceAll('-', ''), r.n]));
}

// Entradas e ligações de porteiro de um projecto, para a exportação de dados (Lei n.º 22/11).
export async function exportarPorta(cliente: pg.Pool | pg.PoolClient, projectoId: string) {
  const { rows: ligacoes } = await cliente.query<LinhaLigacao>(
    'select id, label, expires_at, revoked_at, created_at from door_links where project_id = $1 order by created_at',
    [projectoId],
  );
  const { rows: entradas } = await cliente.query<{ id: string; guest_id: string; people: number; scanned_at: Date; offline: boolean; conflict: boolean; label: string | null }>(
    `select c.id, c.guest_id, c.people, c.scanned_at, c.offline, c.conflict, d.label
       from checkins c left join door_links d on d.id = c.door_link_id
      where c.project_id = $1 order by c.scanned_at, c.id`,
    [projectoId],
  );
  return {
    ligacoesPorteiro: ligacoes.map((l) => ({ id: l.id, nome: l.label, expiraEm: l.expires_at.toISOString(), revogadaEm: l.revoked_at?.toISOString() ?? null, criadaEm: l.created_at.toISOString() })),
    entradas: entradas.map((e) => ({ id: e.id, convidadoId: e.guest_id, pessoas: e.people, quando: e.scanned_at.toISOString(), semInternet: e.offline, conflito: e.conflict, porteiro: e.label })),
  };
}

export function registarRotasPorta(app: FastifyInstance, config: Config, base: BaseDeDados, guardas: ReturnType<typeof criarGuardas>) {
  const { pool } = base;
  const passes = criarPasses(config);
  const travar = (utilizadorId: string) => limitar(pool, `porta:${utilizadorId}`, LIMITES.alterarPorta);

  // -------------------------------------------------------------------------------------------------------
  // Organizador

  app.get('/api/projectos/:id/porta', { preHandler: guardas.exigirSessao }, async (pedido): Promise<EstadoDaPorta> => {
    const parametros = idProjecto.safeParse(pedido.params);
    if (!parametros.success) throw new ErroHttp(404, mp.naoEncontrado);
    const projectoId = parametros.data.id;
    const { rows } = await pool.query<{ id: string; name: string; event_date: string; status: EstadoProjecto; papel: PapelNoProjecto | null }>(
      'select p.id, p.name, p.event_date, p.status, papel_no_projecto(p.id, $2) as papel from projects p where p.id = $1',
      [projectoId, pedido.sessao!.utilizadorId],
    );
    const projecto = rows[0];
    if (!projecto?.papel) throw new ErroHttp(404, mp.naoEncontrado);
    const podeAlterar = projecto.papel !== 'viewer' && projecto.status === 'active';

    const agora = new Date();
    // Os leitores vêem os contadores, não as ligações (com elas abre-se o check-in).
    const { rows: ligacoes } = podeAlterar
      ? await pool.query<LinhaLigacao>('select id, label, expires_at, revoked_at, created_at from door_links where project_id = $1 order by created_at desc', [projectoId])
      : { rows: [] as LinhaLigacao[] };
    const lista = await listarPasses(pool, projectoId);
    const { rows: conflitos } = await pool.query<{ id: string; name: string; people: number; scanned_at: Date; label: string | null }>(
      `select c.id, g.name, c.people, c.scanned_at, d.label
         from checkins c join guests g on g.id = c.guest_id left join door_links d on d.id = c.door_link_id
        where c.project_id = $1 and c.conflict
        order by c.scanned_at desc, c.id limit 50`,
      [projectoId],
    );
    return {
      projecto: { id: projecto.id, nome: projecto.name, dataEvento: projecto.event_date },
      podeAlterar,
      ligacoes: ligacoes.map(
        (l): LigacaoPorta => ({ id: l.id, nome: l.label, expiraEm: l.expires_at.toISOString(), criadaEm: l.created_at.toISOString(), estado: estadoDaLigacao(l, agora) }),
      ),
      contadores: {
        convidadosConfirmados: lista.length,
        pessoasEsperadas: lista.reduce((t, p) => t + p.admite, 0),
        convidadosEntrados: lista.filter((p) => p.entrou > 0).length,
        pessoasEntradas: lista.reduce((t, p) => t + p.entrou, 0),
      },
      conflitos: conflitos.map((c): ConflitoPorta => ({ id: c.id, convidado: c.name, pessoas: c.people, quando: c.scanned_at.toISOString(), porteiro: c.label })),
    };
  });

  app.post('/api/projectos/:id/porta/ligacoes', { preHandler: guardas.exigirEmailConfirmado }, async (pedido, resposta) => {
    const parametros = idProjecto.safeParse(pedido.params);
    if (!parametros.success) throw new ErroHttp(404, mp.naoEncontrado);
    const projectoId = parametros.data.id;
    const { utilizadorId } = pedido.sessao!;
    await travar(utilizadorId);
    const { nome } = validar(criarLigacaoPorta, pedido.body);
    const token = randomBytes(24).toString('base64url');
    const codigo = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const criada = await emTransaccao(pool, async (cliente): Promise<LigacaoPortaCriada> => {
      await projectoParaAlterar(cliente, projectoId, utilizadorId);
      const { rows: projectos } = await cliente.query<{ expira: Date }>(`select ${EXPIRA_SQL} as expira from projects p where p.id = $1`, [projectoId]);
      const expira = projectos[0]!.expira;
      if (expira <= new Date()) throw new ErroHttp(409, m.eventoPassou);
      const { rows: activas } = await cliente.query<{ n: number }>(
        'select count(*)::int as n from door_links where project_id = $1 and revoked_at is null and expires_at > now()',
        [projectoId],
      );
      if (activas[0]!.n >= MAX_LIGACOES_ACTIVAS) throw new ErroHttp(409, m.limiteLigacoes(MAX_LIGACOES_ACTIVAS));
      const { rows } = await cliente.query<{ id: string }>(
        `insert into door_links (project_id, label, token_hash, code_hash, expires_at, created_by) values ($1, $2, $3, '', $4, $5) returning id`,
        [projectoId, nome, passes.hashToken(token), expira, utilizadorId],
      );
      const id = rows[0]!.id;
      // O HMAC do código inclui o id da ligação: o mesmo código noutra ligação tem outro hash.
      await cliente.query('update door_links set code_hash = $2 where id = $1', [id, passes.hashCodigo(id, codigo)]);
      await auditar(cliente, 'porta.ligacao_criada', { utilizadorId, ip: pedido.ip, detalhes: { projectoId, ligacaoId: id, nome } });
      return { id, ligacao: `${config.APP_URL}/porta?token=${token}`, codigo, expiraEm: expira.toISOString() };
    });
    return resposta.code(201).send(criada);
  });

  app.post('/api/projectos/:id/porta/ligacoes/:ligacao/revogar', { preHandler: guardas.exigirEmailConfirmado }, async (pedido, resposta) => {
    const parametros = idLigacao.safeParse(pedido.params);
    if (!parametros.success) throw new ErroHttp(404, m.ligacaoNaoEncontrada);
    const { id: projectoId, ligacao } = parametros.data;
    const { utilizadorId } = pedido.sessao!;
    await travar(utilizadorId);
    await emTransaccao(pool, async (cliente) => {
      await projectoParaAlterar(cliente, projectoId, utilizadorId);
      const { rows } = await cliente.query(
        'update door_links set revoked_at = coalesce(revoked_at, clock_timestamp()) where id = $1 and project_id = $2 returning id',
        [ligacao, projectoId],
      );
      if (rows.length === 0) throw new ErroHttp(404, m.ligacaoNaoEncontrada);
      await auditar(cliente, 'porta.ligacao_desligada', { utilizadorId, ip: pedido.ip, detalhes: { projectoId, ligacaoId: ligacao } });
    });
    return resposta.code(204).send();
  });

  // Novo código QR para um convidado (ex.: o código foi partilhado com quem não devia). O antigo deixa de valer;
  // as entradas já feitas com ele deixam de contar para o novo.
  app.post('/api/projectos/:id/convidados/:convidado/passe/novo', { preHandler: guardas.exigirEmailConfirmado }, async (pedido, resposta) => {
    const parametros = z.object({ id: z.uuid(), convidado: z.uuid() }).safeParse(pedido.params);
    if (!parametros.success) throw new ErroHttp(404, mensagens.convidados.naoEncontrado);
    const { id: projectoId, convidado } = parametros.data;
    const { utilizadorId } = pedido.sessao!;
    await travar(utilizadorId);
    await emTransaccao(pool, async (cliente) => {
      await projectoParaAlterar(cliente, projectoId, utilizadorId);
      const { rows } = await cliente.query(
        'update guests set pass_key = gen_random_uuid(), updated_at = clock_timestamp() where id = $1 and project_id = $2 returning id',
        [convidado, projectoId],
      );
      if (rows.length === 0) throw new ErroHttp(404, mensagens.convidados.naoEncontrado);
      await auditar(cliente, 'porta.passe_novo', { utilizadorId, ip: pedido.ip, detalhes: { projectoId, convidadoId: convidado } });
    });
    return resposta.code(204).send();
  });

  // -------------------------------------------------------------------------------------------------------
  // Porteiro (sem conta: ligação + código)

  // Valida a ligação e o código. Códigos errados contam por ligação: 10 por hora.
  async function abrirPorta(ip: string, token: string, codigo: string) {
    await limitar(pool, `porta-ip:${ip}`, LIMITES.portaPorIp);
    const { rows } = await pool.query<{
      id: string;
      label: string;
      code_hash: string;
      expires_at: Date;
      revoked_at: Date | null;
      project_id: string;
      name: string;
      event_date: string;
      location: string | null;
      status: EstadoProjecto;
    }>(
      `select d.id, d.label, d.code_hash, d.expires_at, d.revoked_at, p.id as project_id, p.name, p.event_date, p.location, p.status
         from door_links d join projects p on p.id = d.project_id where d.token_hash = $1`,
      [passes.hashToken(token)],
    );
    const ligacao = rows[0];
    if (!ligacao) throw new ErroHttp(404, m.ligacaoInvalida);
    if (ligacao.revoked_at) throw new ErroHttp(410, m.ligacaoRevogada);
    if (ligacao.expires_at <= new Date()) throw new ErroHttp(410, m.ligacaoExpirada);
    const chaveTentativas = `porta-codigo:${ligacao.id}`;
    const { max, janela } = LIMITES.codigosPortaErrados;
    if ((await contarTentativas(pool, chaveTentativas, janela)) >= max) throw new ErroHttp(429, m.demasiadosCodigos);
    if (!passes.codigoCerto(ligacao.id, codigo, ligacao.code_hash)) {
      await registarTentativa(pool, chaveTentativas, janela);
      throw new ErroHttp(401, m.codigoErrado);
    }
    if (ligacao.status !== 'active') throw new ErroHttp(409, m.projectoFechado);
    return ligacao;
  }

  app.post('/api/porta/lista', async (pedido): Promise<ListaDaPorta> => {
    const { token, codigo } = validar(acessoPorta, pedido.body);
    const ligacao = await abrirPorta(pedido.ip, token, codigo);
    return {
      ligacao: { id: ligacao.id, nome: ligacao.label, expiraEm: ligacao.expires_at.toISOString() },
      evento: { id: ligacao.project_id, nome: ligacao.name, dataEvento: ligacao.event_date, local: ligacao.location },
      chavePublica: passes.chavePublica,
      passes: await listarPasses(pool, ligacao.project_id),
      geradaEm: new Date().toISOString(),
    };
  });

  app.post('/api/porta/entradas', async (pedido): Promise<ResultadoSincronizacao> => {
    const dados = validar(sincronizarPorta, pedido.body);
    const ligacao = await abrirPorta(pedido.ip, dados.token, dados.codigo);
    const projectoId = ligacao.project_id;
    return emTransaccao(pool, async (cliente) => {
      // Em partilha: arquivar o projecto ao mesmo tempo espera.
      await cliente.query('select id from projects where id = $1 for share', [projectoId]);
      const resultados: ResultadoSincronizacao['resultados'] = [];

      // Entradas já recebidas (reenvio depois de a rede cair): devolve-se o que ficou, sem duplicar.
      const ids = dados.entradas.map((e) => e.id);
      const { rows: antigas } = await cliente.query<{ id: string; project_id: string; conflict: boolean }>(
        'select id, project_id, conflict from checkins where id = any($1::uuid[])',
        [ids],
      );
      const jaRecebidas = new Map(antigas.map((a) => [a.id, a]));

      // As mais antigas primeiro: entre leituras sem rede, ganha a que aconteceu antes.
      const novas = dados.entradas.filter((e) => !jaRecebidas.has(e.id)).sort((a, b) => Date.parse(a.quando) - Date.parse(b.quando));
      for (const e of dados.entradas) {
        const antiga = jaRecebidas.get(e.id);
        if (antiga) resultados.push({ id: e.id, estado: antiga.project_id !== projectoId ? 'invalida' : antiga.conflict ? 'conflito' : 'aceite' });
      }
      const vistos = new Set<string>();
      for (const e of novas) {
        if (vistos.has(e.id)) continue;
        vistos.add(e.id);
        const { rows: convidados } = await cliente.query<{ id: string; pass_key: string; admite: number }>(
          `select id, pass_key, 1 + plus_ones_confirmed as admite from guests
            where project_id = $1 and pass_key = $2 and response = 'yes' for update`,
          [projectoId, bytesParaUuid(e.chave)],
        );
        const convidado = convidados[0];
        let estado: EstadoEntrada;
        if (!convidado) {
          estado = 'invalida';
        } else {
          const { rows: soma } = await cliente.query<{ n: number }>(
            'select coalesce(sum(people), 0)::int as n from checkins where guest_id = $1 and pass_key = $2 and not conflict',
            [convidado.id, convidado.pass_key],
          );
          const conflito = soma[0]!.n + e.pessoas > convidado.admite;
          // Um relógio de telemóvel adiantado não põe entradas no futuro. "on conflict": o mesmo id a chegar por dois
          // pedidos ao mesmo tempo (reenvio) fica uma só vez, com o resultado do primeiro.
          const { rows: inseridas } = await cliente.query<{ conflict: boolean }>(
            `insert into checkins (id, project_id, guest_id, pass_key, people, door_link_id, device, scanned_at, offline, conflict)
             values ($1, $2, $3, $4, $5, $6, $7, least($8::timestamptz, clock_timestamp()), $9, $10)
             on conflict (id) do nothing returning conflict`,
            [e.id, projectoId, convidado.id, convidado.pass_key, e.pessoas, ligacao.id, dados.dispositivo, e.quando, e.offline, conflito],
          );
          if (inseridas[0]) {
            estado = conflito ? 'conflito' : 'aceite';
          } else {
            const { rows: existente } = await cliente.query<{ project_id: string; conflict: boolean }>('select project_id, conflict from checkins where id = $1', [e.id]);
            estado = existente[0]?.project_id !== projectoId ? 'invalida' : existente[0].conflict ? 'conflito' : 'aceite';
          }
        }
        resultados.push({ id: e.id, estado });
      }
      return { resultados, entradas: await entradasPorPasse(cliente, projectoId) };
    });
  });
}
