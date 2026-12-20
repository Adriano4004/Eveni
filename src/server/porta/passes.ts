import { createHash, createHmac, createPrivateKey, createPublicKey, hkdfSync, sign, timingSafeEqual, verify } from 'node:crypto';
import QRCode from 'qrcode';
import { lerCodigoPasse, mensagemAssinada, PREFIXO_PASSE } from '../../shared/porta.js';
import type { Config } from '../config.js';

// Passes de entrada e ligações de porteiro (decisão 031).
//
// O código QR de um passe leva o projecto e a chave do passe (guests.pass_key), assinados com Ed25519.
// - A chave privada deriva de SESSION_SECRET e nunca sai do servidor. Mudar SESSION_SECRET invalida todos os
//   códigos QR já enviados (como as ligações de RSVP).
// - O telemóvel do porteiro recebe só a chave pública: confirma, mesmo sem internet, que o código foi emitido
//   pelo Eveni e para este evento. Um código inventado ou alterado não passa.
// - A chave do passe é aleatória (122 bits): não se adivinha nem se deduz do convidado.

// Prefixo PKCS#8 de uma chave privada Ed25519 a partir da semente de 32 bytes (RFC 8410).
const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');

const uuidParaBytes = (uuid: string) => Buffer.from(uuid.replaceAll('-', ''), 'hex');
export const bytesParaUuid = (hex: string) => `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;

export function criarPasses(config: Config) {
  const semente = Buffer.from(hkdfSync('sha256', config.SESSION_SECRET, 'eveni', 'passes-ed25519', 32));
  const privada = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, semente]), format: 'der', type: 'pkcs8' });
  const publica = createPublicKey(privada);
  // Os últimos 32 bytes do SPKI são a chave pública "crua", a que o browser importa.
  const publicaCrua = publica.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
  // Chave para os códigos das ligações de porteiro (HMAC): separada da do RSVP e da dos passes.
  const chaveCodigos = Buffer.from(hkdfSync('sha256', config.SESSION_SECRET, 'eveni', 'porta-codigos', 32));

  return {
    chavePublica: publicaCrua,

    // Texto do código QR: EVN1.<projecto+chave>.<assinatura>
    codigo(projectoId: string, passKey: string): string {
      const conteudo = Buffer.concat([uuidParaBytes(projectoId), uuidParaBytes(passKey)]);
      const assinatura = sign(null, mensagemAssinada(conteudo), privada);
      return `${PREFIXO_PASSE}.${conteudo.toString('base64url')}.${assinatura.toString('base64url')}`;
    },

    // Devolve projecto e chave do passe se o código for válido e assinado pelo Eveni; null caso contrário.
    ler(codigo: string): { projectoId: string; passKey: string } | null {
      const lido = lerCodigoPasse(codigo);
      if (!lido) return null;
      const conteudo = Buffer.from(lido.conteudo);
      if (!verify(null, mensagemAssinada(conteudo), publica, Buffer.from(lido.assinatura))) return null;
      return { projectoId: bytesParaUuid(lido.projectoHex), passKey: bytesParaUuid(lido.chaveHex) };
    },

    // Imagem SVG do código QR, pronta a pôr num <img>. Correcção de erros "M": lê-se num ecrã partido ou com brilho.
    async imagem(projectoId: string, passKey: string): Promise<string> {
      const svg = await QRCode.toString(this.codigo(projectoId, passKey), { type: 'svg', margin: 2, errorCorrectionLevel: 'M' });
      return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
    },

    hashToken: (token: string) => createHash('sha256').update(token).digest('hex'),

    hashCodigo: (ligacaoId: string, codigo: string) => createHmac('sha256', chaveCodigos).update(`${ligacaoId}:${codigo}`).digest('hex'),

    codigoCerto(ligacaoId: string, codigo: string, guardado: string): boolean {
      const esperado = Buffer.from(this.hashCodigo(ligacaoId, codigo), 'hex');
      const recebido = Buffer.from(guardado, 'hex');
      return esperado.length === recebido.length && timingSafeEqual(esperado, recebido);
    },
  };
}

export type Passes = ReturnType<typeof criarPasses>;
