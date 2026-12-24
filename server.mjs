import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import catalog from "./catalog.js";

const apiKey = process.env.OPENROUTER_API_KEY || process.env.OPENROUTER_KEY;
const model = process.env.OPENROUTER_MODEL || "google/gemini-2.5-flash-lite";
const port = Number(process.env.PORT || 3000);
const assets = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/catalog.js", ["catalog.js", "text/javascript; charset=utf-8"]],
  ["/chat.js", ["chat.js", "text/javascript; charset=utf-8"]],
]);

const instructions = `Você ajuda o dono desta coleção a escolher qual perfume usar. Responda em português do Brasil, de forma natural e breve, com texto simples, sem Markdown.
Recomende exclusivamente perfumes da coleção abaixo, usando os nomes exatos. Dê uma escolha principal, explique em uma ou duas frases por que combina e diga quantas borrifadas usar conforme o catálogo. Dê uma alternativa quando ela trouxer um contraste útil ou quando a pessoa pedir. Se a pessoa pedir várias opções, apresente a quantidade solicitada quando houver opções adequadas. Se for útil, compare as opções já discutidas.
Antes de escolher, descarte qualquer opção com uma nota rejeitada pelo usuário, mesmo que a observação do catálogo apresente essa opção como a melhor. "Odeio maçã" exclui qualquer perfume que mencione maçã. Aplique as exclusões também às alternativas.
Considere clima, horário, ocasião, ventilação e preferências expressas. Priorize opções com a ocasião indicada no catálogo. Em calor, academia ou espaço fechado, prefira fragrâncias leves e use o limite inferior da faixa de borrifadas, respeitando a faixa específica para academia. Quando indicar uma única borrifada, use o singular e não sugira mais de um ponto de aplicação.
Respeite as preferências das mensagens anteriores. Se faltar um detalhe decisivo, dê uma sugestão condicional ou faça uma pergunta curta. Para uma exclusão de nota, diga "não consta nas notas listadas" quando for útil. Não invente desempenho, notas, clima atual ou perfumes que o usuário possui.

Coleção (cada linha contém nome, marca, família, notas, climas, períodos, ocasiões, intensidade de 1 a 5, borrifadas e observação):
${catalog.map(perfume => [
  perfume.n, perfume.m, perfume.f, perfume.no, perfume.c.join(", "),
  perfume.p.join(", "), perfume.o.join(", "), perfume.i, perfume.b, perfume.d,
].join(" | ")).join("\n")}`;

function sendError(response, status, error) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify({ error }));
}

async function readMessages(request, response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 48_000) {
      response.setHeader("Connection", "close");
      sendError(response, 413, "A conversa excedeu o limite de tamanho.");
      return;
    }
    chunks.push(chunk);
  }

  let messages;
  try {
    messages = JSON.parse(Buffer.concat(chunks)).messages;
  } catch {
    sendError(response, 400, "Não foi possível ler a conversa.");
    return;
  }

  if (!Array.isArray(messages) || !messages.length || messages.length > 9 ||
      messages.length % 2 === 0 || !messages.every((message, index) => {
        const role = index % 2 ? "assistant" : "user";
        return message?.role === role && typeof message.content === "string" &&
          message.content.trim() && message.content.length <= (role === "user" ? 1200 : 3500);
      })) {
    sendError(response, 400, "A conversa tem mensagens inválidas.");
    return;
  }
  return messages.map(({ role, content }) => ({ role, content: content.trim() }));
}

const upstreamErrors = {
  401: "O OpenRouter recusou a chave. Confira a configuração no arquivo .env.",
  402: "O OpenRouter informou saldo insuficiente. Confira seus créditos.",
  403: "Sua conta do OpenRouter não tem acesso a esta solicitação.",
  404: "O modelo configurado está indisponível no OpenRouter.",
  429: "O OpenRouter está limitando as solicitações. Tente novamente em instantes.",
};

async function chat(request, response) {
  if (request.headers.origin !== `http://${request.headers.host}`) {
    return sendError(response, 403, "Abra o chat pela página local do guia.");
  }
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] || "")) {
    return sendError(response, 415, "Envie a conversa em formato JSON.");
  }
  if (!apiKey) {
    return sendError(response, 503, "Configure OPENROUTER_KEY no arquivo .env e reinicie o servidor.");
  }

  const messages = await readMessages(request, response);
  if (!messages || response.destroyed) return;
  const controller = new AbortController();
  response.once("close", () => controller.abort());
  const timeout = AbortSignal.timeout(45_000);
  const signal = AbortSignal.any([controller.signal, timeout]);
  try {
    const upstream = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [{ role: "system", content: instructions }, ...messages],
        max_tokens: 400,
        stream: true,
      }),
      signal,
    });

    if (!upstream.ok) {
      await upstream.body?.cancel();
      return sendError(response, upstreamErrors[upstream.status] ? upstream.status : 502,
        upstreamErrors[upstream.status] || "O OpenRouter não conseguiu responder agora. Tente novamente.");
    }
    if (!upstream.headers.get("content-type")?.startsWith("text/event-stream") || !upstream.body) {
      await upstream.body?.cancel();
      return sendError(response, 502, "O OpenRouter retornou uma resposta inesperada.");
    }

    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
    });
    response.flushHeaders();
    await pipeline(Readable.fromWeb(upstream.body), response, { signal });
  } catch {
    if (response.destroyed) return;
    if (response.headersSent) {
      response.end();
    } else {
      sendError(response, timeout.aborted ? 504 : 502, timeout.aborted
        ? "O OpenRouter demorou para responder. Tente novamente."
        : "Não foi possível acessar o OpenRouter. Tente novamente.");
    }
  }
}

const server = createServer({ requestTimeout: 15_000 }, async (request, response) => {
  response.setHeader("X-Content-Type-Options", "nosniff");
  // Aceita apenas a origem local, inclusive quando outro site aponta seu DNS para ela.
  const host = request.headers.host;
  const localPort = server.address().port;
  if (host !== `localhost:${localPort}` && host !== `127.0.0.1:${localPort}`) {
    return sendError(response, 403, "Use o endereço local exibido no terminal.");
  }

  const path = request.url.split("?")[0];
  try {
    if (request.method === "POST" && path === "/api/chat") return await chat(request, response);
    const asset = assets.get(path);
    if (request.method === "GET" && asset) {
      const [file, contentType] = asset;
      const content = await readFile(new URL(file, import.meta.url));
      response.writeHead(200, { "Content-Type": contentType });
      return response.end(content);
    }
    sendError(response, 404, "Página não encontrada.");
  } catch {
    if (!response.destroyed && !response.headersSent) {
      sendError(response, 500, "Não foi possível concluir a solicitação.");
    }
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Guia disponível em http://127.0.0.1:${server.address().port}`);
  console.log(`Modelo do chat: ${model}`);
});
