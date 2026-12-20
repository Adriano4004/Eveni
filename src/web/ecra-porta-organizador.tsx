import { useEffect, useState } from 'react';
import { formatarDataEHora } from '../shared/datas.js';
import { mensagens } from '../shared/mensagens.js';
import type { EstadoDaPorta, LigacaoPortaCriada } from '../shared/porta.js';
import { api, mensagemDeErro } from './api.js';
import { Campo } from './Campo.js';
import { Formulario } from './Formulario.js';
import { navegar } from './navegacao.js';

const q = mensagens.ecras.portaOrganizador;

// Check-in à porta, visto pelo organizador (decisão 031): contadores do dia, ligações de porteiro e entradas
// recusadas. Os leitores vêem só os números.
export function EcraPortaOrganizador({ id }: { id: string }) {
  const [estado, setEstado] = useState<EstadoDaPorta>();
  const [erro, setErro] = useState<string>();
  const [criada, setCriada] = useState<LigacaoPortaCriada>();
  const [copiada, setCopiada] = useState(false);
  const caminho = `/api/projectos/${encodeURIComponent(id)}/porta`;

  const carregar = () =>
    api<EstadoDaPorta>('GET', caminho)
      .then(setEstado)
      .catch((falha) => setErro(mensagemDeErro(falha)));

  useEffect(() => {
    carregar();
    // No dia do evento, os números mexem: actualiza de 30 em 30 segundos.
    const intervalo = setInterval(carregar, 30_000);
    return () => clearInterval(intervalo);
  }, [id]);

  const voltar = (
    <button className="botao botao--secundario botao--compacto" type="button" onClick={() => navegar(`/projectos/${encodeURIComponent(id)}`)}>
      {q.voltar}
    </button>
  );

  if (!estado) {
    return (
      <main className="cartao">
        {voltar}
        {erro ? (
          <p className="formulario__erro" role="alert">
            {erro}
          </p>
        ) : (
          <p className="a-carregar">{q.carregar}</p>
        )}
      </main>
    );
  }

  const { contadores } = estado;
  return (
    <main className="cartao cartao--largo">
      {voltar}
      <h1>{q.titulo}</h1>
      <p className="cartao__subtitulo">{estado.projecto.nome}</p>
      <p className="campo__ajuda">{q.explicacao}</p>
      {erro && (
        <p className="formulario__erro" role="alert">
          {erro}
        </p>
      )}

      <section className="seccao" aria-labelledby="titulo-contadores">
        <h2 id="titulo-contadores">{q.contadores}</h2>
        <p className="porta__contador">{q.entraram(contadores.pessoasEntradas, contadores.pessoasEsperadas)}</p>
        <p className="campo__ajuda">{q.convites(contadores.convidadosEntrados, contadores.convidadosConfirmados)}</p>
        <button className="botao botao--secundario botao--compacto" type="button" onClick={carregar}>
          {q.actualizar}
        </button>
      </section>

      <section className="seccao" aria-labelledby="titulo-ligacoes">
        <h2 id="titulo-ligacoes">{q.ligacoes}</h2>
        {!estado.podeAlterar ? (
          <p className="aviso">{q.soLeitura}</p>
        ) : (
          <>
            <p className="campo__ajuda">{q.ligacoesTexto}</p>
            {criada && (
              <div className="porta__criada" role="status">
                <p className="sucesso">{q.criada}</p>
                <dl className="detalhes">
                  <div>
                    <dt>{q.codigo}</dt>
                    <dd className="porta__codigo">{criada.codigo}</dd>
                  </div>
                  <div>
                    <dt>{q.ligacao}</dt>
                    <dd className="porta__url">{criada.ligacao}</dd>
                  </div>
                </dl>
                <p className="campo__ajuda">{q.expira(formatarDataEHora(new Date(criada.expiraEm)))}</p>
                <div className="botoes-lado-a-lado">
                  <a
                    className="botao"
                    href={`https://wa.me/?text=${encodeURIComponent(q.textoWhatsApp(estado.projecto.nome, criada.ligacao))}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {q.partilhar}
                  </a>
                  <button
                    className="botao botao--secundario"
                    type="button"
                    onClick={() => navigator.clipboard?.writeText(criada.ligacao).then(() => setCopiada(true))}
                  >
                    {copiada ? q.copiada : q.copiar}
                  </button>
                </div>
              </div>
            )}
            <Formulario
              botao={q.criar}
              aEnviar={q.aCriar}
              limparAoEnviar
              enviar={async (dados) => {
                setCopiada(false);
                setCriada(await api<LigacaoPortaCriada>('POST', `${caminho}/ligacoes`, dados));
                await carregar();
              }}
            >
              {(erros) => <Campo nome="nome" autoComplete="off" rotulo={q.nome} ajuda={q.nomeAjuda} erro={erros.nome} />}
            </Formulario>

            {estado.ligacoes.length === 0 ? (
              <p className="campo__ajuda">{q.semLigacoes}</p>
            ) : (
              <ul className="lista-simples">
                {estado.ligacoes.map((l) => (
                  <li key={l.id} className="lista-simples__linha">
                    <span>
                      <strong>{l.nome}</strong> · <span className={`etiqueta etiqueta--porta-${l.estado}`}>{q.estado[l.estado]}</span>
                      <br />
                      <span className="campo__ajuda">{q.expira(formatarDataEHora(new Date(l.expiraEm)))}</span>
                    </span>
                    {l.estado === 'activa' && (
                      <button
                        className="botao botao--perigo botao--compacto"
                        type="button"
                        onClick={async () => {
                          if (!confirm(q.confirmarDesligar(l.nome))) return;
                          try {
                            await api('POST', `${caminho}/ligacoes/${l.id}/revogar`);
                            await carregar();
                          } catch (falha) {
                            setErro(mensagemDeErro(falha));
                          }
                        }}
                      >
                        {q.desligar}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>

      <section className="seccao" aria-labelledby="titulo-conflitos">
        <h2 id="titulo-conflitos">{q.conflitos}</h2>
        <p className="campo__ajuda">{q.conflitosTexto}</p>
        {estado.conflitos.length === 0 ? (
          <p className="campo__ajuda">{q.semConflitos}</p>
        ) : (
          <ul className="lista-simples">
            {estado.conflitos.map((c) => (
              <li key={c.id}>{q.conflito({ ...c, quando: formatarDataEHora(new Date(c.quando)) })}</li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
