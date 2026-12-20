# 031 — Passes de entrada com código QR e check-in à porta

**Data:** 20/12/2026 · **Estado:** Em vigor. Decisões do Adriano a 20/12/2026. Primeiro passo da bilhética (ver `docs/melhorias-vibra.md`, itens VB-02 e VB-03).

## Decisões do Adriano

| Tema | Decisão |
|---|---|
| Por onde começar | Código QR para os convidados e check-in à porta, antes de inscrições e bilhetes pagos |
| Acompanhantes | **Um código QR por grupo**: admite o convidado e os acompanhantes confirmados; o porteiro regista quantos entram |
| Protecção contra falsificação | **Código QR assinado digitalmente** |
| Dinheiro dos bilhetes pagos (para mais tarde) | Directo ao organizador; o Eveni cobra a sua taxa à parte e não guarda dinheiro de terceiros |

## Como funciona

### O código QR do convidado
- Aparece na página de RSVP quando o convidado responde **"Vou"** (e o projecto está activo). Diz quantas pessoas admite.
- O código leva o projecto e uma chave aleatória do passe (`guests.pass_key`), **assinados com Ed25519** pelo servidor. Não leva nome, telemóvel nem o id do convidado.
- A chave privada deriva de `SESSION_SECRET`: **nada a configurar no Railway**. Mudar `SESSION_SECRET` invalida todos os códigos já enviados (como as ligações de RSVP).
- Quando o convidado passa a "Não vou" (ele ou o organizador), a chave muda: o código antigo deixa de valer. Mudar só o número de acompanhantes mantém o código.
- O organizador pode pedir um código novo para um convidado (`/passe/novo`), por exemplo se o código foi partilhado.

### Ligações de porteiro
- O dono ou um editor cria uma ligação por porta ou por porteiro (ecrã **Check-in à porta** do projecto).
- Cada ligação tem um **código de 6 algarismos**, mostrado uma só vez. Envia-se a ligação por WhatsApp e diz-se o código à parte.
- Guardam-se só os hashes do token e do código. 10 códigos errados por hora bloqueiam aquela ligação.
- Vale até às 12h00 (hora de Luanda) do dia seguinte ao evento, ou até ser desligada. Máximo de 20 activas por projecto.
- Os leitores do projecto vêem os contadores, não as ligações.

### Ecrã do porteiro (`/porta`)
- Sem conta. Descarrega a lista de passes do evento: **só nome, mesa e quantas pessoas admite**, nunca contactos.
- Lê o código com a câmara do telemóvel (leitor do browser no Android; **jsQR** quando não existe, por exemplo no iPhone). Procura pelo nome para quem não traz o código.
- Verifica no próprio telemóvel, **sem internet**: assinatura, evento e lista. Resultados: entrada válida, já entrou, código de outro evento, código inválido, código não emitido pelo Eveni.
- As entradas ficam guardadas no telemóvel e são enviadas de 10 em 10 segundos quando há rede. A página fica guardada (service worker) para reabrir sem rede.

### Regra das entradas
- Um passe admite N pessoas; as entradas somam-se até N.
- A entrada que ultrapassa N fica registada como **conflito** (não conta) e aparece ao organizador em "Entradas recusadas".
- Entre leituras feitas sem rede, conta a mais antiga; entre porteiros, a primeira a chegar ao servidor.
- Cada entrada tem um id criado no telemóvel: reenviar (rede que caiu a meio) não duplica.
- Um relógio de telemóvel adiantado não põe entradas no futuro.

## Escolhas técnicas
- **Ed25519** (`node:crypto` no servidor, Web Crypto no browser): assinatura curta (64 bytes), o código QR fica pequeno e lê-se bem.
- **jsQR 1.4.0** (Apache-2.0, sem dependências): só para browsers sem `BarcodeDetector`; carregado à parte, só no ecrã do porteiro.
- Novas tabelas `door_links` e `checkins`; nova coluna `guests.pass_key` (migração 0019, reversão em `drizzle/reverter/`).
- Entram na exportação de dados (Lei n.º 22/11) e apagam-se com o projecto ou o convidado.

## Fora desta decisão (próximos passos)
- Inscrições e bilhetes gratuitos (VB-05) e bilhetes pagos (VB-06), que reutilizam os passes e o check-in.
- PDF com os códigos QR para imprimir.
- Secção "Presenças" nos relatórios PDF.
