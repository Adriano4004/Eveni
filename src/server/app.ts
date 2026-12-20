import { existsSync } from 'node:fs';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import fastifyStatic from '@fastify/static';
import Fastify from 'fastify';
import { mensagens } from '../shared/mensagens.js';
import type { Config } from './config.js';
import { criarGuardas } from './contas/acesso.js';
import { registarRotasAdmin } from './admin/rotas.js';
import { registarRotasPagamentos } from './pagamentos/rotas.js';
import { registarRotasConfirmacao } from './contas/confirmacao.js';
import { registarRotasDados } from './contas/dados.js';
import { registarRotasPalavraPasse } from './contas/palavra-passe.js';
import { registarRotasContas } from './contas/rotas.js';
import { registarRotasConvidados } from './convidados/rotas.js';
import { registarRotasMesas } from './convidados/mesas.js';
import { registarRotasRsvp } from './convidados/rsvp.js';
import { registarRotasPorta } from './porta/rotas.js';
import { criarEnvioDeEmail, type EnviarEmail } from './email/index.js';
import type { BaseDeDados } from './db/index.js';
import { ErroHttp } from './erros.js';
import { registarRotasEquipa } from './equipa/rotas.js';
import { registarRotasFornecedores } from './fornecedores/rotas.js';
import { registarRotasOrcamento } from './projectos/orcamento.js';
import { registarRotasProjectos } from './projectos/rotas.js';
import { registarRotasMarca } from './relatorios/marca.js';
import { registarRotasRelatorios } from './relatorios/rotas.js';
import { protegerOrigem } from './seguranca/origem.js';

export interface Dependencias {
  config: Config;
  base: BaseDeDados;
  // Substituível nos testes, para verificar os e-mails sem os enviar.
  enviarEmail?: EnviarEmail;
  // Pasta com os ecrãs já compilados (vite build). Opcional nos testes.
  pastaWeb?: string;
}

export function esconderTokens(url: string): string {
  return url.replace(/([?&]token=)[^&#]*/gi, '$1[escondido]');
}

export function eRotaDeEcra(metodo: string, url: string): boolean {
  if (metodo !== 'GET' && metodo !== 'HEAD') return false;
  const caminho = url.split('?')[0] ?? '';
  if (caminho === '/api' || caminho.startsWith('/api/')) return false;
  const ultimo = caminho.split('/').pop() ?? '';
  return !ultimo.includes('.');
}

export async function criarApp({ config, base, pastaWeb, enviarEmail = criarEnvioDeEmail(config) }: Dependencias) {
  const app = Fastify({
    logger:
      config.NODE_ENV === 'test'
        ? false
        : {
            level: 'info',
            // As ligações enviadas por e-mail ou WhatsApp levam um token no endereço (?token=...): nunca nos logs.
            serializers: {
              req: (pedido: { method: string; url: string; ip?: string }) => ({
                method: pedido.method,
                url: esconderTokens(pedido.url),
                ip: pedido.ip,
              }),
            },
          },
    // Confiar só nos proxies do alojamento (TRUST_PROXY_HOPS), para que um cliente não consiga
    // falsificar o IP com o cabeçalho X-Forwarded-For (importante para a limitação de pedidos).
    trustProxy: (_endereco: string, salto: number) => salto < config.TRUST_PROXY_HOPS,
  });

  // Definido antes de qualquer rota ou plugin: as rotas registadas antes disto usariam o tratamento
  // de erros por omissão do Fastify (em inglês).
  // Nunca expor detalhes internos (stack traces, erros da base de dados) ao cliente.
  app.setErrorHandler((erro: { statusCode?: number; message: string }, pedido, resposta) => {
    // Erros criados pelo próprio Eveni já trazem uma mensagem pensada para o utilizador.
    if (erro instanceof ErroHttp) {
      return resposta.code(erro.statusCode).send({ mensagem: erro.message, ...(erro.campos ? { campos: erro.campos } : {}) });
    }
    const codigo = erro.statusCode ?? 500;
    if (codigo >= 500) {
      pedido.log.error(erro);
      return resposta.code(codigo).send({ mensagem: mensagens.erros.interno });
    }
    // As mensagens internas do Fastify vêm em inglês e com detalhes técnicos: não as mostrar.
    pedido.log.info({ err: erro }, 'pedido recusado');
    const mensagem = codigo === 429 ? mensagens.erros.demasiadosPedidos : codigo === 404 ? mensagens.erros.naoEncontrado : mensagens.erros.pedidoInvalido;
    return resposta.code(codigo).send({ mensagem });
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        styleSrc: ["'self'"],
        scriptSrc: ["'self'"],
        connectSrc: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        objectSrc: ["'none'"],
      },
    },
    hsts: config.APP_ENV === 'local' ? false : { maxAge: 31536000, includeSubDomains: true },
  });

  await app.register(cookie);
  protegerOrigem(app, config);
  const guardas = criarGuardas(config, base);
  registarRotasContas(app, config, base, enviarEmail, guardas);
  registarRotasConfirmacao(app, config, base, enviarEmail, guardas);
  registarRotasPalavraPasse(app, config, base, enviarEmail, guardas);
  registarRotasDados(app, config, base, enviarEmail, guardas);
  registarRotasProjectos(app, base, guardas);
  registarRotasEquipa(app, config, base, enviarEmail, guardas);
  registarRotasConvidados(app, config, base, guardas);
  registarRotasRsvp(app, config, base);
  registarRotasPorta(app, config, base, guardas);
  registarRotasMesas(app, base, guardas);
  registarRotasOrcamento(app, base, guardas);
  registarRotasFornecedores(app, base, guardas);
  registarRotasRelatorios(app, base, guardas);
  registarRotasMarca(app, base, guardas);
  registarRotasAdmin(app, config, base, enviarEmail, guardas);
  registarRotasPagamentos(app, config, base, enviarEmail, guardas);

  app.get('/health', async (_pedido, resposta) => {
    const bdOk = await base.verificar();
    if (!bdOk) {
      return resposta.code(503).send({ estado: 'erro', baseDeDados: 'indisponivel', mensagem: mensagens.health.servicoIndisponivel });
    }
    return { estado: 'ok', baseDeDados: 'ok', ambiente: config.APP_ENV };
  });

  if (pastaWeb && existsSync(pastaWeb)) {
    await app.register(fastifyStatic, { root: pastaWeb, wildcard: false });
    // Rotas de ecrã (sem extensão, fora da API) devolvem a aplicação web; o React trata da navegação.
    // Ficheiros em falta (ex.: /assets/antigo.js depois de um deploy) dão 404, não HTML.
    app.setNotFoundHandler((pedido, resposta) => {
      if (eRotaDeEcra(pedido.method, pedido.url)) {
        return resposta.sendFile('index.html');
      }
      return resposta.code(404).send({ mensagem: mensagens.erros.naoEncontrado });
    });
  } else {
    app.setNotFoundHandler((_pedido, resposta) => resposta.code(404).send({ mensagem: mensagens.erros.naoEncontrado }));
  }

  return app;
}
