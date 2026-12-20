// Passes de entrada e check-in à porta (decisão 031). Partilhado entre o servidor e o browser do porteiro:
// só usa o que existe nos dois (Uint8Array, atob, TextEncoder), nunca Buffer.

export const PREFIXO_PASSE = 'EVN1';

// O que é assinado: o prefixo (versão do formato) seguido dos 32 bytes (projecto + chave do passe).
export function mensagemAssinada(conteudo: Uint8Array): Uint8Array<ArrayBuffer> {
  const prefixo = new TextEncoder().encode(PREFIXO_PASSE);
  const tudo = new Uint8Array(prefixo.length + conteudo.length);
  tudo.set(prefixo);
  tudo.set(conteudo, prefixo.length);
  return tudo;
}

export function deBase64Url(texto: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(texto)) return null;
  try {
    const normal = texto.replaceAll('-', '+').replaceAll('_', '/');
    const binario = atob(normal + '='.repeat((4 - (normal.length % 4)) % 4));
    return Uint8Array.from(binario, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

const paraHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export interface CodigoLido {
  conteudo: Uint8Array<ArrayBuffer>;
  assinatura: Uint8Array<ArrayBuffer>;
  // Projecto e chave do passe, em hexadecimal sem hífenes (32 caracteres cada).
  projectoHex: string;
  chaveHex: string;
}

// Lê a forma de um código QR de passe (sem verificar a assinatura). null se não for um passe do Eveni.
export function lerCodigoPasse(codigo: string): CodigoLido | null {
  if (codigo.length > 200) return null;
  const partes = codigo.trim().split('.');
  if (partes.length !== 3 || partes[0] !== PREFIXO_PASSE) return null;
  const conteudo = deBase64Url(partes[1]!);
  const assinatura = deBase64Url(partes[2]!);
  if (!conteudo || conteudo.length !== 32 || !assinatura || assinatura.length !== 64) return null;
  return { conteudo, assinatura, projectoHex: paraHex(conteudo.subarray(0, 16)), chaveHex: paraHex(conteudo.subarray(16)) };
}

export const semHifens = (uuid: string) => uuid.replaceAll('-', '');

// ---------------------------------------------------------------------------------------------------------
// API do porteiro

export interface PasseNaPorta {
  // Chave do passe, em hexadecimal sem hífenes.
  chave: string;
  nome: string;
  mesa: string | null;
  // Quantas pessoas o passe admite (o convidado e os acompanhantes confirmados).
  admite: number;
  // Quantas já entraram (só entradas aceites; os conflitos não contam).
  entrou: number;
}

export interface ListaDaPorta {
  ligacao: { id: string; nome: string; expiraEm: string };
  evento: { id: string; nome: string; dataEvento: string; local: string | null };
  // Chave pública Ed25519 (32 bytes, base64url) para verificar os códigos sem internet.
  chavePublica: string;
  passes: PasseNaPorta[];
  geradaEm: string;
}

export interface EntradaAEnviar {
  // Gerado no telemóvel (UUID): reenviar a mesma entrada não a duplica.
  id: string;
  chave: string;
  pessoas: number;
  // Instante da leitura, no relógio do telemóvel (ISO 8601).
  quando: string;
  // Lida sem internet.
  offline: boolean;
}

export type EstadoEntrada = 'aceite' | 'conflito' | 'invalida';

export interface ResultadoSincronizacao {
  resultados: { id: string; estado: EstadoEntrada }[];
  // Pessoas entradas por passe (só os passes com entradas), segundo o servidor, já com as de outros porteiros.
  entradas: Record<string, number>;
}

// ---------------------------------------------------------------------------------------------------------
// API do organizador

export type EstadoLigacaoPorta = 'activa' | 'expirada' | 'revogada';

export interface LigacaoPorta {
  id: string;
  nome: string;
  expiraEm: string;
  criadaEm: string;
  estado: EstadoLigacaoPorta;
}

export interface LigacaoPortaCriada {
  id: string;
  ligacao: string;
  // Mostrado uma só vez: só se guarda o hash.
  codigo: string;
  expiraEm: string;
}

export interface ConflitoPorta {
  id: string;
  convidado: string;
  pessoas: number;
  quando: string;
  porteiro: string | null;
}

export interface EstadoDaPorta {
  projecto: { id: string; nome: string; dataEvento: string };
  podeAlterar: boolean;
  ligacoes: LigacaoPorta[];
  contadores: {
    convidadosConfirmados: number;
    pessoasEsperadas: number;
    convidadosEntrados: number;
    pessoasEntradas: number;
  };
  conflitos: ConflitoPorta[];
}

export interface PasseDoConvidado {
  // Imagem do código QR (data URL SVG).
  qr: string;
  admite: number;
}
