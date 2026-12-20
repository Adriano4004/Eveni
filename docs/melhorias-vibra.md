# Melhorias ao Eveni a partir da análise à Vibra

**Data:** 20/12/2026 · **Estado:** Proposta aprovada em princípio pelo Adriano; cada item exige a sua decisão em `docs/decisoes/` antes do código.
**Origem:** análise à Vibra (vibra.ao), feita por dentro com conta de organizador a 20/12/2026.

---

## Estado e próximos passos (actualizado a 20/12/2026)

**Feito:** `VB-02` código QR por convidado e `VB-03` check-in à porta sem internet (decisão 031).

**Antes de retomar:** resolver o problema do Railway (deploy). Depois, testar num telemóvel verdadeiro a reabertura da página do porteiro já sem internet (não foi possível testar automaticamente).

**Próximos passos, por ordem:**

| # | Item | O que falta | Depende de |
|---|---|---|---|
| 1 | `VB-01` | Nenhuma acção falha em silêncio: rever bloqueios e mensagens | — |
| 2 | `VB-03b` | Secção «Presenças» nos relatórios PDF; PDF com os códigos QR para imprimir (convidados sem telemóvel, imprensa, equipa) | — |
| 3 | `VB-04` | Página pública de cada evento (partilhável no WhatsApp) | — |
| 4 | `VB-05` | Inscrições e bilhetes gratuitos (conferências, fóruns, congressos), reutilizando os passes e o check-in | `DECISÃO-04` |
| 5 | `VB-07` | Receitas no orçamento e resultado do evento | — |
| 6 | `VB-06` | Bilhetes pagos (Multicaixa Express e referência) | `DECISÃO-01`, `DECISÃO-03` |
| 7 | `VB-08`, `VB-09` | Códigos promocionais; transferir um bilhete | `VB-06` |
| 8 | `VB-10`, `VB-11` | Lembretes por WhatsApp e e-mail; modo networking | Opcional |

**Decisões que o Adriano ainda tem de tomar:**
- `DECISÃO-01` — agregador de pagamentos (Multicaixa Express e referência; PayPay sim ou não).
- `DECISÃO-03` — preço da bilhética (comissão por bilhete, só planos pagos, ou ambos).
- `DECISÃO-04` — em que planos entram o check-in, a página do evento e as inscrições.
- Já decidido (decisão 031): o dinheiro dos bilhetes vai directo ao organizador (`DECISÃO-02`, opção a).
- Anti-fraude dos bilhetes pagos: decidido o QR assinado; o QR que muda a cada 30 s ficou de fora, e pode ser reavaliado para festivais.

---

## 0. Instruções para o Claude Code

1. **Este documento não substitui o `CLAUDE.md`.** Todas as regras do `CLAUDE.md` continuam em vigor: língua, Kwanza, datas `dd/mm/aaaa`, segurança, Lei 22/11, fluxo de PR e a secção «O que tens de fazer à mão».
2. **Lê o código actual antes de cada item.** Grande parte do que a Vibra tem já existe no Eveni (ver secção 2). Estende o que existe; não dupliques módulos.
3. **Um item = uma decisão + um ou mais PR pequenos.** Antes de programar um item, faz ao Adriano as perguntas assinaladas com `PERGUNTAR` e regista as respostas num ficheiro novo em `docs/decisoes/` (numeração seguinte à mais alta existente).
4. **Identificadores:** usa o código do item (ex.: `VB-02`) no nome do ramo (`claude/vb-02-check-in`) e no título do PR.
5. **Critérios de aceitação = testes.** Cada `[ ]` tem um teste automático. Em check-in, bilhetes e pagamentos, inclui testes que tentam o uso indevido (QR repetido, compra acima da lotação, webhook falso) e confirmam que falha.
6. **Secção 4 (não construir):** não implementes nada dessa lista, mesmo que pareça útil.
7. **Pagamentos de bilhetes mudam o plano do `CLAUDE.md`**, que os deixava para «mais tarde». Não comeces `VB-06` sem a decisão `DECISÃO-01` e `DECISÃO-02` registadas.

---

## 1. Conclusão da análise

A Vibra é uma plataforma de **bilhética** com check-in, convites e relatórios. Não tem planeamento: tarefas, cronograma, templates, notas operacionais, fornecedores e orçamento previsto. O Eveni tem tudo isso.

**O que o Eveni ganha com esta análise:** o que acontece **no dia do evento e à porta** (QR, check-in sem internet, contadores) e a **bilhética** (inscrições gratuitas e, depois, bilhetes pagos), sempre ligada ao projecto e ao orçamento. A Vibra começa no bilhete; o Eveni começa no plano e acaba no bilhete.

---

## 2. O que já existe no Eveni (não refazer)

| Área | Onde | Observação |
|---|---|---|
| Contas, confirmação de e-mail, 2FA, sessões revogáveis | `src/server/contas`, Fase 1 | Equivale à verificação de conta da Vibra |
| Espaço de trabalho, membros, papéis por projecto | `src/server/equipa`, decisão 017 | Mais completo do que a equipa da Vibra |
| Convidados, token de RSVP por convidado, acompanhantes, importação | `src/server/convidados`, decisão 018 | Base para os QR de entrada |
| Mesas e lugares | `ecra-mesas.tsx` | — |
| Orçamento previsto/real e fornecedores | decisão 019 | Falta a **receita** (ver `VB-07`) |
| Relatórios PDF (cliente, interno, cronograma) com marca | decisão 020 | Acrescentar secções; não criar um catálogo novo |
| Página pública de apresentação do Eveni | decisão 028 | Não é a página pública **de cada evento** (ver `VB-04`) |
| Pagamento de planos por transferência | decisões 029 e 030 | É a cobrança da subscrição; bilhetes são outra coisa |

---

## 3. Itens

### Prioridade A — Já, sem pagamentos

#### VB-01 — Nenhuma acção falha em silêncio
Na Vibra, «Criar evento» mostra «Aguarde…» e volta ao início, sem mensagem, quando a conta não está verificada.

- Rever os botões e as rotas que dependem de uma condição: e-mail confirmado, plano, limite de projectos, papel, projecto arquivado.
- O servidor devolve sempre um erro com mensagem em pt-PT (vinda de `src/shared/mensagens.ts`) e, quando existe, o passo seguinte (ex.: «Confirme o seu e-mail» + botão «Reenviar»).
- Estados de carregamento têm limite de tempo e mostram erro se expirarem.

Critérios de aceitação:
- [ ] Cada condição de bloqueio conhecida tem um teste que confirma a mensagem mostrada.
- [ ] Nenhuma rota da API devolve erro sem `message` legível.

#### VB-02 — Código QR de entrada por convidado *(feito: decisão 031)*
- Cada convidado confirmado tem um **passe de entrada** com QR próprio, distinto do token de RSVP (o RSVP pode ser partilhado e alterado; o passe é só para a porta).
- O passe abre-se no link de RSVP depois de confirmar «Vou» e pode ser enviado por WhatsApp (botão, como na decisão 018).
- Acompanhantes: **um passe para o grupo**, que admite o convidado e os acompanhantes confirmados (decisão 031).
- Passes imprimíveis (PDF) para convidados sem telemóvel, imprensa e equipa.
- O QR contém só um identificador aleatório, nunca nome, telemóvel ou e-mail.

Critérios de aceitação:
- [ ] Mudar a resposta para «Não vou» invalida o passe.
- [ ] O QR não permite deduzir dados pessoais nem o ID interno do convidado.

#### VB-03 — Check-in à porta, também sem internet *(feito: decisão 031)*
O ponto mais forte da Vibra. Encaixa directamente no Eveni porque os convidados já existem.

- **Ecrã de check-in** no telemóvel, com a câmara do browser; sem instalar aplicação (aplicação web progressiva com funcionamento offline).
- **Acesso de porteiro:** o dono ou editor gera um link + código de acesso **só ao check-in daquele projecto**, com validade (ex.: até ao fim do dia do evento). Sem criar conta; sem acesso a mais nada.
- Ao abrir com rede, o ecrã descarrega a lista de passes válidos (identificador, nome a mostrar, nº de acompanhantes). **Sem telemóveis nem e-mails.**
- Sem rede: valida no telemóvel e guarda as entradas numa fila; sincroniza quando a rede voltar.
- Cada leitura dá um de quatro resultados, com cor e som: **válido**, **já entrou** (hora e porteiro), **outro evento**, **inválido**.
- Vários porteiros ao mesmo tempo: no servidor, conta a primeira entrada; os conflitos ficam num registo visível ao organizador.
- Procura manual por nome, para quem não traz o QR.

Critérios de aceitação:
- [ ] Com a rede desligada, o ecrã valida passes já descarregados e guarda as entradas.
- [ ] Ao voltar a rede, as entradas sincronizam sem duplicados.
- [ ] Dois telemóveis que lêem o mesmo QR sem rede geram um conflito registado, não duas entradas.
- [ ] O link de porteiro não abre nenhuma outra rota da aplicação (teste de acesso indevido).
- [ ] Depois da validade, o link de porteiro deixa de funcionar.

#### VB-03b — Contadores no dia do evento
- No projecto, no dia do evento: esperados, entrados, em falta, por mesa e por tipo de passe.
- Actualização periódica quando há rede (sem necessidade de tempo real ao segundo).
- Os relatórios PDF «para o cliente» e «interno» ganham uma secção **«Presenças»** (esperados *vs.* entrados, hora de pico). Não criar relatórios novos.

#### VB-04 — Página pública de cada evento
- Página partilhável por projecto (URL legível, imagem de capa, data, local, descrição), com Open Graph para pré-visualização no WhatsApp.
- Por omissão, **desligada**. O organizador activa-a e escolhe o que mostra.
- Eventos privados (casamento, aniversário) nunca aparecem em listagens nem em motores de pesquisa (`noindex`).
- É o ponto de entrada das inscrições (`VB-05`).

---

### Prioridade B — Inscrições e bilhetes

#### VB-05 — Inscrições e bilhetes gratuitos
Serve directamente T01, T03, T05 e T06 (conferências, congressos, fóruns), onde a entrada é gratuita mas é preciso controlar a lotação.

- **Tipos de entrada** por projecto: nome, quantidade, limite por pessoa, período de inscrição, visível/oculto.
- Inscrição na página pública **sem criar conta**: nome, telemóvel, e-mail (só o necessário, regra da decisão 018).
- Cada inscrição gera um passe com QR (o mesmo modelo de `VB-02`), válido no check-in (`VB-03`).
- **Nunca acima da lotação:** desconto do inventário feito numa transacção da base de dados, nunca confiando no browser.
- Lista de inscritos no projecto, junto da lista de convidados, com origem («convidado» ou «inscrição»).
- Limitação de pedidos e protecção anti-robô no formulário público. `PERGUNTAR` qual (ex.: desafio simples sem serviços externos).

Critérios de aceitação:
- [ ] 50 inscrições simultâneas para os últimos 10 lugares resultam em exactamente 10 passes.
- [ ] A mesma pessoa (telemóvel ou e-mail) não ultrapassa o limite por pessoa.
- [ ] O formulário público resiste a pedidos repetidos (limitação de pedidos testada).

#### VB-06 — Bilhetes pagos
**Bloqueado até `DECISÃO-01` e `DECISÃO-02`.** Até lá, preparar só a estrutura testada com um fornecedor simulado.

- Mesmo modelo de `VB-05`, com preço em Kwanza.
- **Reserva durante o pagamento:** os lugares ficam presos durante N minutos (`PERGUNTAR`; sugestão 15) e são libertados se o pagamento não chegar.
- Pagamento por **Multicaixa Express e referência**, através de um agregador licenciado, atrás de uma interface `FornecedorPagamentos` (criar, consultar estado, receber webhook), para se poder trocar de agregador.
- **Webhooks idempotentes** e com assinatura verificada. Nenhum passe é emitido sem confirmação do lado do servidor.
- Estados do pagamento: `iniciado`, `pendente`, `pago`, `falhado`, `expirado`, `reembolsado`.
- Separado dos pagamentos de planos (decisões 029/030): tabelas e ecrãs próprios.

Critérios de aceitação:
- [ ] O mesmo webhook recebido 3 vezes emite um só passe.
- [ ] Um webhook com assinatura inválida é rejeitado e registado.
- [ ] Uma reserva expirada liberta os lugares.

#### VB-07 — Receita no orçamento *(o que a Vibra não tem)*
- O orçamento passa a ter **receitas** além de custos: bilhetes, patrocínios, contribuições.
- A receita prevista dos bilhetes calcula-se a partir dos tipos de entrada (preço × quantidade); a real, a partir das vendas confirmadas. Os reembolsos abatem.
- Taxas do agregador e comissão do Eveni aparecem como custo próprio.
- Resultado do evento: receita real − custo real, e previsão com base no ritmo de vendas.
- Os relatórios PDF mostram receitas e resultado.

Critérios de aceitação:
- [ ] Cada venda confirmada actualiza a receita real do projecto.
- [ ] Um reembolso reverte a receita correspondente.
- [ ] Projectos sem bilhética continuam a ver o orçamento exactamente como hoje.

#### VB-08 — Códigos promocionais
- Percentagem ou valor fixo; validade; limite total e por pessoa; restrito a tipos de entrada.
- Etiqueta opcional por código (ex.: nome de um parceiro) para saber de onde vêm as vendas, **sem** comissões pagas pela plataforma.

#### VB-09 — Transferir um bilhete
- O titular passa o bilhete a outra pessoa (telemóvel ou e-mail).
- 5 minutos para anular; depois, o QR antigo deixa de valer e é gerado um novo.

---

### Prioridade C — Opcional

#### VB-10 — Lembrete e bilhete por mensagem
- Lembrete 24 h antes e aviso de alteração de data, hora ou local.
- Por WhatsApp (link/botão, como hoje) e por e-mail. Atenção ao limite da Resend (`CLAUDE.md`, secção 13): separar e-mails de conta e e-mails para convidados.

#### VB-11 — Modo networking
- Em eventos corporativos, lista dos presentes **só com nome e foto**, e só de quem aceitou aparecer. Nunca contactos.

---

## 4. Não construir

| Não construir | Porquê |
|---|---|
| Catálogo de relatórios (a Vibra tem 8) e relatórios agendados por e-mail | Os 3 PDF actuais chegam; acrescenta-se secções (`VB-03b`, `VB-07`) |
| Campanhas de marketing por e-mail/SMS em massa | Na Vibra o envio ainda é simulado; o Eveni fica pelas mensagens do próprio evento |
| Guardar contactos de quem começou uma compra e não a concluiu | Risco perante a Lei 22/11 |
| Marketplace público de descoberta de eventos | Exige tráfego e moderação; cada evento tem a sua página (`VB-04`) |
| Afiliados com comissão paga pela plataforma | Contabilidade e disputas; basta a etiqueta nos códigos (`VB-08`) |
| Módulo de patrocinadores | Basta uma rubrica de receita (`VB-07`) e logótipos na página do evento |
| Aprovação manual de cada organizador | Não escala; usar as verificações que já existem |
| Carteira com saldo e levantamentos dentro do Eveni | Depende de `DECISÃO-02`; por omissão, o Eveni não guarda dinheiro de terceiros |

---

## 5. Decisões em aberto (do Adriano)

- **DECISÃO-01 — Agregador de pagamentos** para Multicaixa Express e referência (e se o PayPay entra).
- **DECISÃO-02 — Quem recebe o dinheiro dos bilhetes.** *Decidido a 20/12/2026: opção (a).*
  - (a) O agregador paga directamente ao organizador; o Eveni cobra a sua taxa à parte. **Recomendado.**
  - (b) O Eveni recebe e depois transfere (como a Vibra). Implica obrigações de intermediário de pagamentos: assunto jurídico, fora do código.
- **DECISÃO-03 — Preço da bilhética.** Comissão por bilhete (referência de mercado: 5% pagos pelo comprador, sem mensalidade), só nos planos pagos, ou ambos.
- **DECISÃO-04 — Em que planos entram** o check-in, a página do evento e as inscrições gratuitas.

---

## 6. Ordem sugerida

1. `VB-01`
2. `VB-02` → `VB-03` → `VB-03b` (valor imediato para casamentos e conferências, sem pagamentos)
3. `VB-04` → `VB-05`
4. Decisões 01 a 03 → `VB-06` → `VB-07`
5. `VB-08`, `VB-09`
6. `VB-10`, `VB-11` se o Adriano quiser

Cada passo termina como manda o `CLAUDE.md`: testes a passar, PR com «O que tens de fazer à mão», verificação no staging.

---

## 7. Modelo de dados indicativo

Adaptar ao esquema Drizzle existente; nomes em inglês no código.

- `entry_types` — tipos de entrada por projecto (nome, preço em cêntimos, quantidade, limite por pessoa, período).
- `entry_passes` — passe de entrada: projecto, origem (`guest` | `registration` | `ticket`), referência ao convidado ou à inscrição, token aleatório do QR (guardado em hash), estado, acompanhantes admitidos.
- `registrations` — inscrições/compras públicas (nome, telemóvel, e-mail, consentimento).
- `ticket_orders` e `ticket_payments` — só em `VB-06`; separados das tabelas de pagamento de planos.
- `checkins` — passe, porteiro, dispositivo, hora, origem (`online` | `offline`), conflito.
- `door_access_links` — acesso de porteiro por projecto (token em hash, código, validade, criado por).
- `promo_codes` — regras e contadores (`VB-08`).
- Orçamento: acrescentar o tipo `receita` às linhas existentes (`VB-07`), com migração reversível.
