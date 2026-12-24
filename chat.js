(() => {
  const form = document.getElementById("chat-form");
  const input = document.getElementById("chat-input");
  const log = document.getElementById("chat-log");
  const status = document.getElementById("chat-status");
  const send = document.getElementById("chat-send");
  const stop = document.getElementById("chat-stop");
  const reset = document.getElementById("chat-reset");
  const examples = document.getElementById("chat-examples");
  let history = [];
  let pending;

  if (location.protocol === "file:") {
    status.textContent = "Para usar o chat, inicie o servidor com node --env-file=.env server.mjs e abra http://127.0.0.1:3000.";
    form.hidden = true;
    examples.hidden = true;
    return;
  }

  function addMessage(role, content) {
    const bubble = document.createElement("p");
    bubble.className = `chat-message ${role}`;
    const label = document.createElement("strong");
    label.textContent = role === "user" ? "Você" : "Guia";
    const text = document.createElement("span");
    text.textContent = content;
    bubble.append(label, text);
    log.append(bubble);
    log.scrollTop = log.scrollHeight;
    return { bubble, text };
  }

  function setBusy(busy) {
    send.disabled = busy;
    stop.hidden = !busy;
    reset.disabled = busy || !history.length;
    input.readOnly = busy;
    for (const button of examples.querySelectorAll("button")) button.disabled = busy;
  }

  async function streamAnswer(response, onText) {
    let buffer = "";
    let answer = "";
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") {
          if (answer.trim()) return answer.trim();
          throw new Error("O modelo enviou uma resposta vazia. Tente novamente.");
        }
        const event = JSON.parse(data);
        const choice = event.choices?.[0];
        if (event.error || choice?.finish_reason === "error") {
          throw new Error("O modelo interrompeu a resposta. Tente novamente.");
        }
        if (typeof choice?.delta?.content === "string") {
          answer += choice.delta.content;
          onText(answer);
        }
      }
    }
    throw new Error("A conexão foi interrompida. Tente novamente.");
  }

  examples.addEventListener("click", event => {
    const question = event.target.closest("button[data-question]")?.dataset.question;
    if (!question || pending) return;
    input.value = question;
    input.focus();
  });

  stop.addEventListener("click", () => pending?.abort());
  reset.addEventListener("click", () => {
    history = [];
    log.replaceChildren();
    input.value = "";
    status.textContent = "";
    setBusy(false);
    input.focus();
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const content = input.value.trim();
    if (pending || !content) return;
    const user = { role: "user", content };
    const question = addMessage(user.role, content);
    let reply;
    pending = new AbortController();
    input.value = "";
    setBusy(true);
    status.textContent = "Consultando a coleção…";

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [...history, user] }),
        signal: pending.signal,
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error || "Inicie o servidor local do guia para usar o chat.");
      }
      if (!response.headers.get("content-type")?.startsWith("text/event-stream")) {
        throw new Error("Inicie o servidor local do guia para usar o chat.");
      }
      const answer = await streamAnswer(response, text => {
        if (!reply) {
          reply = addMessage("assistant", "");
          status.textContent = "Recebendo resposta…";
        }
        const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 32;
        reply.text.textContent = text.replaceAll("**", "");
        if (nearBottom) log.scrollTop = log.scrollHeight;
      });
      history = [...history, user, { role: "assistant", content: answer.slice(0, 3500) }].slice(-8);
      status.textContent = "Resposta concluída.";
    } catch (error) {
      question.bubble.remove();
      reply?.bubble.remove();
      input.value = content;
      status.textContent = pending.signal.aborted ? "Resposta cancelada."
        : error instanceof Error && !(error instanceof TypeError || error instanceof SyntaxError)
          ? error.message : "Não foi possível receber a resposta. Tente novamente.";
    } finally {
      pending = null;
      setBusy(false);
      if (document.activeElement === document.body || document.activeElement === stop) input.focus();
    }
  });
})();
