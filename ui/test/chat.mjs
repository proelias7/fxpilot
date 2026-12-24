// Página que imita o campo de mensagem do app do Claude, para os testes de chat.rs que usam o teclado.
// `node ui/test/chat.mjs` serve em http://127.0.0.1:13990: / para `sends_to_the_test_window` e /?draft para
// `refuses_a_draft`. Abra com `msedge --app=<url>` só a do teste: o Edge não expõe o campo de uma janela coberta.
// Cada evento sai como uma linha JSON. Como no app, o Enter é ignorado enquanto a imagem sobe (3 s).
import { createServer } from 'node:http';

const PAGE = `<!doctype html><meta charset="utf-8"><title>fxpilot chat test</title>
<div class="tiptap ProseMirror" contenteditable="true" role="textbox" aria-multiline="true"
  style="border:1px solid;min-height:80px;white-space:pre-wrap"></div>
<script>
const box = document.querySelector('.ProseMirror');
const draft = location.search === '?draft';
const log = (event) => fetch('/log', { method: 'POST', body: JSON.stringify({ window: draft ? 'draft' : 'test', ...event }) });
let images = [], uploading = false;
if (draft) { document.title = 'fxpilot chat draft'; box.textContent = 'meu rascunho'; }
box.addEventListener('paste', (e) => {
  e.preventDefault();
  const file = [...e.clipboardData.files].find((f) => f.type.startsWith('image/'));
  if (file) {
    images.push({ type: file.type, size: file.size });
    uploading = true;
    setTimeout(() => (uploading = false), 3000);
    log({ pasted: 'image', size: file.size });
  } else {
    const text = e.clipboardData.getData('text/plain');
    document.execCommand('insertText', false, text);
    log({ pasted: 'text', text });
  }
});
box.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  if (uploading) return log({ enter: 'ignored' });
  if (!box.textContent && !images.length) return log({ enter: 'empty' });
  log({ sent: { text: box.innerText, images } });
  box.textContent = ''; images = [];
});
addEventListener('beforeunload', () => navigator.sendBeacon('/log', JSON.stringify({ window: draft ? 'draft' : 'test', left: box.innerText })));
box.focus();
</script>`;

createServer((req, res) => {
  if (req.method !== 'POST') return res.setHeader('content-type', 'text/html; charset=utf-8').end(PAGE);
  let body = '';
  req.on('data', (part) => (body += part)).on('end', () => {
    console.log(body);
    res.end();
  });
}).listen(13990, '127.0.0.1');
