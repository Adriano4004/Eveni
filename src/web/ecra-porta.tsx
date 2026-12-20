import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { formatarData, formatarHora } from '../shared/datas.js';
import { mensagens } from '../shared/mensagens.js';
import {
  deBase64Url,
  type EntradaAEnviar,
  lerCodigoPasse,
  type ListaDaPorta,
  mensagemAssinada,
  type PasseNaPorta,
  type ResultadoSincronizacao,
  semHifens,
} from '../shared/porta.js';
import { api, ErroApi, mensagemDeErro } from './api.js';

const q = mensagens.ecras.porta;

// Ecrã do porteiro (decisão 031). Sem conta: ligação + código de 6 algarismos.
//
// Pensado para funcionar sem internet no meio do evento:
// - a lista de passes, o código e as entradas por enviar ficam guardados neste telemóvel (localStorage);
// - cada código QR é verificado aqui: assinatura Ed25519 (quando o browser a suporta), evento e lista;
// - as entradas são enviadas de 10 em 10 segundos quando há rede; o servidor decide os conflitos entre portas;
// - um service worker guarda a página, para reabrir sem rede.

const GUARDADO = 'eveni-porta';
const INTERVALO_ENVIO = 10_000;
const INTERVALO_LISTA = 120_000;

interface Estado {
  token: string;
  codigo: string;
  dispositivo: string;
  lista: ListaDaPorta;
  // Pessoas entradas por passe, segundo o servidor (todas as portas).
  servidor: Record<string, number>;
  pendentes: EntradaAEnviar[];
  // Hora da última entrada registada neste telemóvel, por passe.
  ultimas: Record<string, string>;
}

type Leitura =
  | { tipo: 'valido'; passe: PasseNaPorta; restantes: number; registado: number | null }
  | { tipo: 'jaEntrou'; passe: PasseNaPorta; quando: string | null }
  | { tipo: 'outroEvento' | 'invalido' | 'falsificado' };

function lerGuardado(): Partial<Estado> | null {
  try {
    return JSON.parse(localStorage.getItem(GUARDADO) ?? 'null');
  } catch {
    return null;
  }
}

function guardar(estado: Estado | null) {
  try {
    if (estado) localStorage.setItem(GUARDADO, JSON.stringify(estado));
    else localStorage.removeItem(GUARDADO);
  } catch {
    // Sem espaço ou em modo privado: continua a funcionar enquanto a página estiver aberta.
  }
}

const novoDispositivo = () => `telemovel-${crypto.randomUUID().slice(0, 8)}`;

// Chave pública importada uma vez. null: o browser não verifica Ed25519 (a lista continua a proteger).
async function importarChave(chave: string): Promise<CryptoKey | null> {
  try {
    return await crypto.subtle.importKey('raw', deBase64Url(chave)!, { name: 'Ed25519' }, false, ['verify']);
  } catch {
    return null;
  }
}

export function EcraPorta({ token: tokenDaLigacao }: { token: string }) {
  const [estado, setEstadoInterno] = useState<Estado | null>(() => {
    const g = lerGuardado();
    // Reabrir sem a ligação (ex.: sem rede, depois de fechar o separador) usa o que ficou guardado.
    if (g?.lista && g.codigo && g.token && (!tokenDaLigacao || g.token === tokenDaLigacao)) return g as Estado;
    return null;
  });
  const [erro, setErro] = useState<string>();
  const [online, setOnline] = useState(navigator.onLine);
  const [conflitos, setConflitos] = useState(0);
  const estadoRef = useRef(estado);
  const token = tokenDaLigacao || estado?.token || '';

  const setEstado = (novo: Estado | null | ((e: Estado) => Estado)) => {
    const valor = typeof novo === 'function' ? (estadoRef.current ? novo(estadoRef.current) : null) : novo;
    estadoRef.current = valor;
    guardar(valor);
    setEstadoInterno(valor);
  };

  useEffect(() => {
    // A página e o leitor de QR alternativo ficam guardados para reabrir sem rede.
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    import('jsqr').catch(() => undefined);
    const mudou = () => setOnline(navigator.onLine);
    addEventListener('online', mudou);
    addEventListener('offline', mudou);
    return () => {
      removeEventListener('online', mudou);
      removeEventListener('offline', mudou);
    };
  }, []);

  async function abrir(codigo: string) {
    const lista = await api<ListaDaPorta>('POST', '/api/porta/lista', { token, codigo });
    const anterior = estadoRef.current;
    const mesmo = anterior?.token === token;
    setEstado({
      token,
      codigo,
      dispositivo: mesmo ? anterior.dispositivo : novoDispositivo(),
      lista,
      servidor: Object.fromEntries(lista.passes.map((p) => [p.chave, p.entrou])),
      pendentes: mesmo ? anterior.pendentes : [],
      ultimas: mesmo ? anterior.ultimas : {},
    });
  }

  // Envia as entradas por enviar e traz as das outras portas.
  const aEnviar = useRef(false);
  async function enviar() {
    const e = estadoRef.current;
    if (!e || aEnviar.current || !navigator.onLine) return;
    aEnviar.current = true;
    const lote = e.pendentes.slice(0, 200);
    try {
      const r = await api<ResultadoSincronizacao>('POST', '/api/porta/entradas', { token: e.token, codigo: e.codigo, dispositivo: e.dispositivo, entradas: lote });
      const tratados = new Set(r.resultados.map((x) => x.id));
      const recusadas = r.resultados.filter((x) => x.estado !== 'aceite').length;
      if (recusadas > 0) setConflitos((n) => n + recusadas);
      setEstado((actual) => ({
        ...actual,
        pendentes: actual.pendentes.filter((p) => !tratados.has(p.id)),
        servidor: Object.fromEntries(actual.lista.passes.map((p) => [p.chave, r.entradas[p.chave] ?? 0])),
      }));
      setErro(undefined);
    } catch (falha) {
      // Sem rede: tenta de novo mais tarde. Ligação desligada ou expirada: avisa.
      if (falha instanceof ErroApi && falha.estado !== 0 && falha.estado !== 429) setErro(falha.message);
    } finally {
      aEnviar.current = false;
    }
  }

  async function actualizarLista() {
    const e = estadoRef.current;
    if (!e || !navigator.onLine) return;
    try {
      const lista = await api<ListaDaPorta>('POST', '/api/porta/lista', { token: e.token, codigo: e.codigo });
      setEstado((actual) => ({ ...actual, lista, servidor: Object.fromEntries(lista.passes.map((p) => [p.chave, p.entrou])) }));
    } catch (falha) {
      if (falha instanceof ErroApi && falha.estado !== 0 && falha.estado !== 429) setErro(falha.message);
    }
  }

  useEffect(() => {
    if (!estado) return;
    enviar();
    const envio = setInterval(enviar, INTERVALO_ENVIO);
    const lista = setInterval(actualizarLista, INTERVALO_LISTA);
    addEventListener('online', enviar);
    return () => {
      clearInterval(envio);
      clearInterval(lista);
      removeEventListener('online', enviar);
    };
  }, [estado?.token, estado?.codigo]);

  if (!token) {
    return (
      <main className="cartao">
        <h1>{q.titulo}</h1>
        <p className="aviso">{q.semLigacao}</p>
      </main>
    );
  }
  if (!estado) return <EntrarNaPorta aoEntrar={abrir} />;

  return (
    <CheckIn
      estado={estado}
      online={online}
      erro={erro}
      conflitos={conflitos}
      registar={(passe, pessoas) => {
        const quando = new Date().toISOString();
        setEstado((e) => ({
          ...e,
          pendentes: [...e.pendentes, { id: crypto.randomUUID(), chave: passe.chave, pessoas, quando, offline: !navigator.onLine }],
          ultimas: { ...e.ultimas, [passe.chave]: quando },
        }));
        setTimeout(enviar, 0);
      }}
      actualizar={actualizarLista}
      sair={() => {
        if (!confirm(q.confirmarSair(estado.pendentes.length))) return;
        setEstado(null);
      }}
    />
  );
}

function EntrarNaPorta({ aoEntrar }: { aoEntrar: (codigo: string) => Promise<void> }) {
  const idCodigo = useId();
  const [codigo, setCodigo] = useState('');
  const [aEntrar, setAEntrar] = useState(false);
  const [erro, setErro] = useState<string>();
  return (
    <main className="cartao">
      <h1>{q.titulo}</h1>
      <form
        className="formulario"
        onSubmit={async (ev) => {
          ev.preventDefault();
          setAEntrar(true);
          setErro(undefined);
          try {
            await aoEntrar(codigo.trim());
          } catch (falha) {
            setErro(mensagemDeErro(falha));
          } finally {
            setAEntrar(false);
          }
        }}
      >
        <div className="campo">
          <label htmlFor={idCodigo}>{q.codigo}</label>
          <input
            id={idCodigo}
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            maxLength={6}
            required
            value={codigo}
            onChange={(ev) => setCodigo(ev.target.value.replace(/\D/g, ''))}
          />
          <p className="campo__ajuda">{q.codigoAjuda}</p>
        </div>
        {erro && (
          <p className="formulario__erro" role="alert">
            {erro}
          </p>
        )}
        <button className="botao" type="submit" disabled={aEntrar}>
          {aEntrar ? q.aEntrar : q.entrar}
        </button>
      </form>
    </main>
  );
}

function CheckIn({
  estado,
  online,
  erro,
  conflitos,
  registar,
  actualizar,
  sair,
}: {
  estado: Estado;
  online: boolean;
  erro?: string;
  conflitos: number;
  registar: (passe: PasseNaPorta, pessoas: number) => void;
  actualizar: () => void;
  sair: () => void;
}) {
  const { lista } = estado;
  const [leitura, setLeitura] = useState<Leitura>();
  const [camera, setCamera] = useState(false);
  const [pesquisa, setPesquisa] = useState('');
  const idPesquisa = useId();
  const chavePublica = useMemo(() => importarChave(lista.chavePublica), [lista.chavePublica]);

  const porChave = useMemo(() => new Map(lista.passes.map((p) => [p.chave, p])), [lista.passes]);
  const pendentesPorChave = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of estado.pendentes) m.set(p.chave, (m.get(p.chave) ?? 0) + p.pessoas);
    return m;
  }, [estado.pendentes]);
  const entrou = (p: PasseNaPorta) => (estado.servidor[p.chave] ?? p.entrou) + (pendentesPorChave.get(p.chave) ?? 0);
  const totalEsperado = lista.passes.reduce((t, p) => t + p.admite, 0);
  const totalEntrou = lista.passes.reduce((t, p) => t + Math.min(entrou(p), p.admite), 0);

  function avaliar(passe: PasseNaPorta): Leitura {
    const restantes = passe.admite - entrou(passe);
    if (restantes <= 0) {
      const ultima = estado.ultimas[passe.chave];
      return { tipo: 'jaEntrou', passe, quando: ultima ? formatarHora(new Date(ultima)) : null };
    }
    return { tipo: 'valido', passe, restantes, registado: null };
  }

  function entrarJa(passe: PasseNaPorta, pessoas: number) {
    registar(passe, pessoas);
    setLeitura({ tipo: 'valido', passe, restantes: 0, registado: pessoas });
  }

  async function lido(texto: string) {
    setCamera(false);
    const codigo = lerCodigoPasse(texto);
    if (!codigo) return setLeitura({ tipo: 'invalido' });
    const chave = await chavePublica;
    if (chave) {
      const ok = await crypto.subtle.verify({ name: 'Ed25519' }, chave, codigo.assinatura, mensagemAssinada(codigo.conteudo)).catch(() => false);
      if (!ok) return setLeitura({ tipo: 'falsificado' });
    }
    if (codigo.projectoHex !== semHifens(lista.evento.id)) return setLeitura({ tipo: 'outroEvento' });
    const passe = porChave.get(codigo.chaveHex);
    if (!passe) return setLeitura({ tipo: 'invalido' });
    const avaliacao = avaliar(passe);
    // Convite de uma só pessoa: regista logo, para a fila andar.
    if (avaliacao.tipo === 'valido' && passe.admite === 1) return entrarJa(passe, 1);
    setLeitura(avaliacao);
  }

  const termo = pesquisa.trim().toLocaleLowerCase('pt-PT');
  const encontrados = termo.length < 2 ? [] : lista.passes.filter((p) => p.nome.toLocaleLowerCase('pt-PT').includes(termo)).slice(0, 20);

  return (
    <main className="cartao porta">
      <p className="cartao__subtitulo">{q.titulo}</p>
      <h1>{lista.evento.nome}</h1>
      <p className="campo__ajuda">
        {formatarData(lista.evento.dataEvento)} · {lista.ligacao.nome}
      </p>

      <p className="porta__contador" role="status">
        {q.contadores(totalEntrou, totalEsperado)}
      </p>
      <p className={online ? 'porta__rede porta__rede--online' : 'porta__rede porta__rede--offline'}>
        {online ? q.online : q.offline}
        {estado.pendentes.length > 0 && ` · ${q.porEnviar(estado.pendentes.length)}`}
      </p>
      {erro && (
        <p className="formulario__erro" role="alert">
          {erro}
        </p>
      )}
      {conflitos > 0 && <p className="aviso aviso--alerta">{q.conflitos(conflitos)}</p>}

      {leitura ? (
        <ResultadoDaLeitura
          leitura={leitura}
          entrou={leitura.tipo === 'valido' || leitura.tipo === 'jaEntrou' ? entrou(leitura.passe) : 0}
          registar={entrarJa}
          proximo={() => {
            setLeitura(undefined);
            setCamera(true);
          }}
        />
      ) : camera ? (
        <>
          <Leitor aoLer={lido} />
          <button className="botao botao--secundario" type="button" onClick={() => setCamera(false)}>
            {q.pararCamera}
          </button>
        </>
      ) : (
        <button className="botao porta__ler" type="button" onClick={() => setCamera(true)}>
          {q.lerCodigo}
        </button>
      )}

      <section className="seccao" aria-labelledby={`${idPesquisa}-titulo`}>
        <h2 id={`${idPesquisa}-titulo`}>{q.procurar}</h2>
        <div className="campo">
          <label htmlFor={idPesquisa}>{q.procurarAjuda}</label>
          <input id={idPesquisa} type="search" value={pesquisa} onChange={(ev) => setPesquisa(ev.target.value)} />
        </div>
        {termo.length >= 2 && encontrados.length === 0 && <p className="campo__ajuda">{q.semResultados}</p>}
        <ul className="porta__lista">
          {encontrados.map((p) => (
            <li key={p.chave}>
              <button
                type="button"
                className="porta__pessoa"
                onClick={() => {
                  setPesquisa('');
                  setCamera(false);
                  setLeitura(avaliar(p));
                }}
              >
                <strong>{p.nome}</strong>
                <span>
                  {q.admite(p.admite)} · {q.jaEntraram(Math.min(entrou(p), p.admite), p.admite)}
                  {p.mesa ? ` · ${q.mesa(p.mesa)}` : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      <p className="campo__ajuda">{q.lista(lista.passes.length, formatarHora(new Date(lista.geradaEm)))}</p>
      <div className="botoes-lado-a-lado">
        <button className="botao botao--secundario botao--compacto" type="button" onClick={actualizar} disabled={!online}>
          {q.actualizar}
        </button>
        <button className="botao botao--secundario botao--compacto" type="button" onClick={sair}>
          {q.sair}
        </button>
      </div>
    </main>
  );
}

function ResultadoDaLeitura({
  leitura,
  entrou,
  registar,
  proximo,
}: {
  leitura: Leitura;
  entrou: number;
  registar: (passe: PasseNaPorta, pessoas: number) => void;
  proximo: () => void;
}) {
  const idPessoas = useId();
  const [pessoas, setPessoas] = useState(leitura.tipo === 'valido' ? leitura.restantes : 1);
  const r = q.resultado;

  let conteudo: ReactNode;
  let classe: string;
  if (leitura.tipo === 'valido') {
    const { passe } = leitura;
    classe = 'porta__resultado--valido';
    conteudo = (
      <>
        <h2>{r.valido}</h2>
        <p className="porta__nome">{passe.nome}</p>
        <p>
          {q.admite(passe.admite)} · {q.jaEntraram(Math.min(entrou, passe.admite), passe.admite)}
          {passe.mesa ? ` · ${q.mesa(passe.mesa)}` : ''}
        </p>
        {leitura.registado !== null ? (
          <p className="sucesso" role="status">
            {q.registado(passe.nome, leitura.registado)}
          </p>
        ) : (
          <>
            {leitura.restantes > 1 && (
              <div className="campo">
                <label htmlFor={idPessoas}>{q.quantasEntram}</label>
                <select id={idPessoas} value={pessoas} onChange={(ev) => setPessoas(Number(ev.target.value))}>
                  {Array.from({ length: leitura.restantes }, (_, i) => i + 1).map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <button className="botao" type="button" onClick={() => registar(passe, Math.min(pessoas, leitura.restantes))}>
              {q.registar}
            </button>
          </>
        )}
      </>
    );
  } else if (leitura.tipo === 'jaEntrou') {
    classe = 'porta__resultado--alerta';
    conteudo = (
      <>
        <h2>{r.jaEntrou}</h2>
        <p className="porta__nome">{leitura.passe.nome}</p>
        <p>{q.jaEntrouTexto(leitura.quando)}</p>
      </>
    );
  } else {
    classe = 'porta__resultado--erro';
    conteudo = (
      <>
        <h2>{r[leitura.tipo]}</h2>
        <p>{q.explicacao[leitura.tipo]}</p>
      </>
    );
  }

  return (
    <section className={`porta__resultado ${classe}`} aria-live="assertive">
      {conteudo}
      <button className="botao botao--secundario" type="button" onClick={proximo}>
        {q.proximo}
      </button>
    </section>
  );
}

type LerQr = (dados: Uint8ClampedArray, largura: number, altura: number, opcoes?: { inversionAttempts?: 'dontInvert' }) => { data: string } | null;

// O jsQR é um módulo CommonJS: a função pode vir em "default" ou ser o próprio módulo.
async function carregarJsQr(): Promise<LerQr> {
  const modulo = (await import('jsqr')) as unknown as { default?: LerQr | { default?: LerQr } };
  const d = modulo.default;
  return (typeof d === 'function' ? d : (d?.default ?? (modulo as unknown as LerQr))) as LerQr;
}

// Câmara traseira e leitura contínua do código QR. Usa o leitor do browser (BarcodeDetector, Android) e,
// quando não existe (ex.: iPhone), o jsQR. Pára na primeira leitura.
function Leitor({ aoLer }: { aoLer: (texto: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [falhou, setFalhou] = useState(false);

  useEffect(() => {
    let parar = false;
    let fluxo: MediaStream | undefined;
    const canvas = document.createElement('canvas');
    const contexto = canvas.getContext('2d', { willReadFrequently: true });

    (async () => {
      try {
        fluxo = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      } catch {
        setFalhou(true);
        return;
      }
      if (parar || !video.current) return;
      video.current.srcObject = fluxo;
      await video.current.play().catch(() => undefined);

      type Detector = { detect: (fonte: HTMLVideoElement) => Promise<{ rawValue: string }[]> };
      const Nativo = (globalThis as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
      const nativo = Nativo ? new Nativo({ formats: ['qr_code'] }) : null;
      const jsQR = nativo ? null : await carregarJsQr();

      while (!parar && video.current) {
        const v = video.current;
        if (v.readyState >= 2) {
          let texto: string | undefined;
          if (nativo) {
            texto = (await nativo.detect(v).catch(() => []))[0]?.rawValue;
          } else if (jsQR && contexto) {
            // Imagem reduzida: chega para ler e poupa o processador de um telemóvel modesto.
            const escala = Math.min(1, 640 / v.videoWidth);
            canvas.width = Math.round(v.videoWidth * escala);
            canvas.height = Math.round(v.videoHeight * escala);
            contexto.drawImage(v, 0, 0, canvas.width, canvas.height);
            texto = jsQR(contexto.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, { inversionAttempts: 'dontInvert' })?.data;
          }
          if (texto) {
            navigator.vibrate?.(80);
            aoLer(texto);
            return;
          }
        }
        await new Promise((r) => setTimeout(r, 200));
      }
    })();

    return () => {
      parar = true;
      for (const pista of fluxo?.getTracks() ?? []) pista.stop();
    };
  }, []);

  if (falhou) return <p className="aviso">{q.semCamera}</p>;
  return (
    <div className="porta__camera">
      <video ref={video} muted playsInline aria-label={q.apontar} />
      <p className="campo__ajuda">{q.apontar}</p>
    </div>
  );
}
