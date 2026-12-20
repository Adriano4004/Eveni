// Service worker do check-in à porta (decisão 031). Registado só pelo ecrã do porteiro.
// Guarda a página /porta e os ficheiros da aplicação (nomes com hash), para o porteiro reabrir o check-in sem
// internet. Rede primeiro: com rede, vê sempre a versão mais recente. Nunca guarda nada da API.
const CACHE = 'eveni-porta-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (evento) => evento.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (evento) => {
  const pedido = evento.request;
  if (pedido.method !== 'GET') return;
  const url = new URL(pedido.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  const ePorta = pedido.mode === 'navigate' && url.pathname === '/porta';
  const eFicheiro = url.pathname.startsWith('/assets/');
  if (!ePorta && !eFicheiro) return;
  // A página guarda-se sem o endereço completo: o token da ligação nunca fica na cache.
  const chave = ePorta ? '/porta' : pedido;
  evento.respondWith(
    fetch(pedido)
      .then((resposta) => {
        if (resposta.ok) {
          const copia = resposta.clone();
          caches.open(CACHE).then((cache) => cache.put(chave, copia));
        }
        return resposta;
      })
      .catch(() => caches.match(chave).then((guardada) => guardada || Response.error())),
  );
});
