import type { PasseDoConvidado } from './porta.js';
// Convidados de um projecto (decisão 018): tipos da API, telemóveis e leitura de listas coladas do Excel.
// Partilhado entre o servidor e os ecrãs.

export const MAX_ACOMPANHANTES = 10;
// Travão contra abusos, não um limite de plano.
export const MAX_CONVIDADOS_POR_PROJECTO = 2000;
export const MAX_LINHAS_IMPORTACAO = 500;

export const RESPOSTAS = ['pending', 'yes', 'no'] as const;
export type Resposta = (typeof RESPOSTAS)[number];

export interface Convidado {
  id: string;
  nome: string;
  // +<indicativo><número>, ex.: +244923456789.
  telemovel: string | null;
  email: string | null;
  acompanhantes: number;
  resposta: Resposta;
  acompanhantesConfirmados: number;
  respondidoEm: string | null;
  // Mesa onde está sentado (null = ainda sem mesa).
  mesaId: string | null;
}

export const MAX_MESAS_POR_PROJECTO = 200;
export const MAX_LUGARES_POR_MESA = 100;

export interface Mesa {
  id: string;
  nome: string;
  lugares: number;
}

// Lugares que um convidado ocupa na mesa (decisão 018): ele e os acompanhantes. Quem confirmou conta com os
// acompanhantes confirmados; quem ainda não respondeu conta com todos os permitidos (reserva-se o lugar);
// quem não vai não ocupa lugar.
export function lugaresDoConvidado(c: Pick<Convidado, 'resposta' | 'acompanhantes' | 'acompanhantesConfirmados'>): number {
  if (c.resposta === 'no') return 0;
  return 1 + (c.resposta === 'yes' ? c.acompanhantesConfirmados : c.acompanhantes);
}

// Lugares ocupados em cada mesa, por id da mesa.
export function ocupacaoDasMesas(convidados: Pick<Convidado, 'mesaId' | 'resposta' | 'acompanhantes' | 'acompanhantesConfirmados'>[]): Map<string, number> {
  const ocupacao = new Map<string, number>();
  for (const c of convidados) {
    if (c.mesaId) ocupacao.set(c.mesaId, (ocupacao.get(c.mesaId) ?? 0) + lugaresDoConvidado(c));
  }
  return ocupacao;
}

export interface TotaisConvidados {
  convidados: number;
  vao: number;
  naoVao: number;
  semResposta: number;
  // Quem disse que vai, mais os acompanhantes confirmados.
  pessoas: number;
}

export interface ListaConvidados {
  projecto: { id: string; nome: string; dataEvento: string };
  // Dono ou editor, com o projecto activo.
  podeAlterar: boolean;
  convidados: Convidado[];
  // Pela ordem em que foram criadas.
  mesas: Mesa[];
  totais: TotaisConvidados;
}

export interface ResultadoImportacao {
  importados: number;
  // Linhas ignoradas por já existir um convidado com o mesmo telemóvel ou e-mail (na lista ou na colagem).
  repetidos: { linha: number; nome: string }[];
}

export function calcularTotais(convidados: Pick<Convidado, 'resposta' | 'acompanhantesConfirmados'>[]): TotaisConvidados {
  const vao = convidados.filter((c) => c.resposta === 'yes');
  return {
    convidados: convidados.length,
    vao: vao.length,
    naoVao: convidados.filter((c) => c.resposta === 'no').length,
    semResposta: convidados.filter((c) => c.resposta === 'pending').length,
    pessoas: vao.reduce((soma, c) => soma + 1 + c.acompanhantesConfirmados, 0),
  };
}

// Telemóvel num só formato, para detectar repetidos: +<indicativo><número>.
// Um número angolano (9 dígitos, começa por 9, ou por 2 se for fixo) pode vir sem indicativo. Os de outros países têm de o trazer
// (com + ou 00). Devolve null se não for um número válido.
export function normalizarTelemovel(texto: string): string | null {
  const limpo = texto.trim().replace(/[\s.\-()]/g, '');
  if (/^[29]\d{8}$/.test(limpo)) return `+244${limpo}`;
  if (/^244[29]\d{8}$/.test(limpo)) return `+${limpo}`;
  const comMais = limpo.startsWith('00') ? `+${limpo.slice(2)}` : limpo;
  return /^\+[1-9]\d{7,14}$/.test(comMais) ? comMais : null;
}

// Para mostrar: +244 923 456 789. Outros países ficam como estão.
export function formatarTelemovel(telemovel: string): string {
  const angolano = /^\+244(\d{3})(\d{3})(\d{3})$/.exec(telemovel);
  return angolano ? `+244 ${angolano[1]} ${angolano[2]} ${angolano[3]}` : telemovel;
}

// Uma linha da colagem, ainda por validar (texto tal como veio). `linha` conta a partir de 1, como no Excel.
export interface LinhaColada {
  linha: number;
  nome: string;
  telemovel: string;
  email: string;
  acompanhantes: string;
}

// Parte uma linha pelo separador, respeitando as aspas de CSV ("Silva, João" fica numa só célula; "" é uma aspa).
function partirLinha(linha: string, separador: string): string[] {
  const celulas: string[] = [];
  let actual = '';
  let entreAspas = false;
  for (let i = 0; i < linha.length; i++) {
    const ch = linha[i]!;
    if (entreAspas) {
      if (ch === '"' && linha[i + 1] === '"') {
        actual += '"';
        i++;
      } else if (ch === '"') entreAspas = false;
      else actual += ch;
    } else if (ch === '"' && actual.trim() === '') {
      entreAspas = true;
      actual = '';
    } else if (ch === separador) {
      celulas.push(actual.trim());
      actual = '';
    } else actual += ch;
  }
  celulas.push(actual.trim());
  return celulas;
}

type Coluna = Exclude<keyof LinhaColada, 'linha'>;
const ORDEM_POR_OMISSAO: Coluna[] = ['nome', 'telemovel', 'email', 'acompanhantes'];

// Reconhece a coluna pelo título (sem acentos nem maiúsculas).
function colunaDoTitulo(titulo: string): Coluna | null {
  const t = titulo
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim();
  // Só títulos de coluna exactos: um convidado chamado "Nome…" na primeira linha não é um título.
  if (/^nome( (do|da) convidad[oa]| completo)?$/.test(t)) return 'nome';
  if (/telem|telef|contacto|whatsapp|numero|celular/.test(t)) return 'telemovel';
  if (/e-?mail|correio/.test(t)) return 'email';
  if (/acompanh|\+ ?1|^extra/.test(t)) return 'acompanhantes';
  return null;
}

// Lê linhas copiadas do Excel (colunas separadas por tabulação) ou de um CSV (";" ou ",").
// A primeira linha pode ter títulos: nesse caso a ordem das colunas vem deles. Linhas vazias são ignoradas.
export function lerColagem(texto: string): LinhaColada[] {
  const linhas = texto.replace(/\r\n?/g, '\n').split('\n');
  const separador = texto.includes('\t') ? '\t' : texto.includes(';') ? ';' : ',';
  const partir = (l: string) => partirLinha(l, separador);

  let ordem: (Coluna | null)[] = ORDEM_POR_OMISSAO;
  let inicio = 0;
  const primeira = linhas.findIndex((l) => l.trim() !== '');
  if (primeira >= 0) {
    const titulos = partir(linhas[primeira]!).map(colunaDoTitulo);
    if (titulos.includes('nome')) {
      ordem = titulos;
      inicio = primeira + 1;
    }
  }

  const resultado: LinhaColada[] = [];
  for (let i = inicio; i < linhas.length; i++) {
    if (linhas[i]!.trim() === '') continue;
    const celulas = partir(linhas[i]!);
    const linha: LinhaColada = { linha: i + 1, nome: '', telemovel: '', email: '', acompanhantes: '' };
    ordem.forEach((coluna, j) => {
      if (coluna && !linha[coluna]) linha[coluna] = celulas[j] ?? '';
    });
    resultado.push(linha);
  }
  return resultado;
}

// Ligação de RSVP de um convidado: só para o dono e os editores, que a partilham (ex.: por WhatsApp).
export interface LigacaoRsvp {
  ligacao: string;
}

// Página pública de RSVP: o que o convidado vê. Só o necessário: nada de outros convidados, da equipa
// ou do espaço de trabalho.
export interface InfoRsvp {
  evento: string;
  dataEvento: string;
  local: string | null;
  convidado: string;
  // Quantos acompanhantes pode levar.
  acompanhantes: number;
  resposta: Resposta;
  acompanhantesConfirmados: number;
  // Pode responder ou mudar a resposta até ao dia do evento (inclusive), se o projecto estiver activo.
  aberto: boolean;
  // Código QR de entrada (decisão 031): só quando a resposta é "Vou" e o projecto está activo.
  passe: PasseDoConvidado | null;
}

// Texto da mensagem de WhatsApp com a ligação de RSVP.
// Endereço wa.me: para o número do convidado se o tiver, senão o WhatsApp pede para escolher o contacto.
export function enderecoWhatsapp(telemovel: string | null, texto: string): string {
  const numero = telemovel ? telemovel.replace(/^\+/, '') : '';
  return `https://wa.me/${numero}?text=${encodeURIComponent(texto)}`;
}
