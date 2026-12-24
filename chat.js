(() => {
  const panel = document.querySelector(".chat");
  const form = document.getElementById("chat-form");
  const input = document.getElementById("chat-input");
  const log = document.getElementById("chat-log");
  const status = document.getElementById("chat-status");
  const send = document.getElementById("chat-send");
  const stop = document.getElementById("chat-stop");
  const reset = document.getElementById("chat-reset");
  const examples = document.getElementById("chat-examples");
  const historyPanel = document.getElementById("chat-history");
  const historySelect = document.getElementById("chat-conversations");
  const storageStatus = document.getElementById("chat-storage-status");
  const storagePrefix = "perfume-chat:conversation:";
  const activeKey = "perfume-chat:active";
  const conversations = new Map();
  let active;
  let pending;

  if (location.protocol === "file:") {
    status.textContent = "Para usar o chat, inicie o servidor com node --env-file=.env server.mjs e abra http://127.0.0.1:3000.";
    form.hidden = true;
    examples.hidden = true;
    historyPanel.hidden = true;
    return;
  }

  function warnStorage() {
    storageStatus.textContent = "O armazenamento local está indisponível ou cheio. Mensagens novas podem ficar disponíveis apenas nesta aba.";
    storageStatus.hidden = false;
  }

  function readConversation(key) {
    const raw = localStorage.getItem(key);
    if (!raw) return;
    try {
      const { messages, updated } = JSON.parse(raw);
      if (Number.isFinite(updated) && Array.isArray(messages) && messages.length &&
          messages.length % 2 === 0 && messages.every((message, index) =>
            message?.role === (index % 2 ? "assistant" : "user") &&
            typeof message.content === "string" && message.content.trim())) {
        return { messages, updated };
      }
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error;
    }
  }

  function updateHistory() {
    const placeholder = new Option(conversations.size ? "Selecione uma conversa" : "Nenhuma conversa salva", "");
    placeholder.disabled = true;
    historySelect.replaceChildren(placeholder);
    const sorted = [...conversations].sort(([, first], [, second]) => second.updated - first.updated);
    for (const [id, { messages }] of sorted) {
      const question = messages[0].content.replace(/\s+/g, " ");
      const title = question.length > 64 ? `${question.slice(0, 63)}…` : question;
      historySelect.add(new Option(title, id));
    }
    historySelect.value = active || "";
    historySelect.disabled = Boolean(pending) || !conversations.size;
  }

  function selectConversation(id) {
    active = conversations.has(id) ? id : "";
    try {
      sessionStorage.setItem(activeKey, active);
    } catch {
      // O histórico pode continuar disponível se apenas o armazenamento da aba falhar.
    }
    log.replaceChildren();
    for (const message of conversations.get(active)?.messages ?? []) {
      addMessage(message.role, message.role === "assistant"
        ? message.content.replaceAll("**", "") : message.content);
    }
    log.scrollTop = log.scrollHeight;
    input.value = "";
    status.textContent = "";
    setBusy(false);
    updateHistory();
  }

  async function saveExchange(user, answer) {
    const previous = conversations.get(active);
    let id = active || crypto.randomUUID();
    const conversation = {
      updated: Date.now(),
      messages: [...(previous?.messages ?? []), user, { role: "assistant", content: answer }],
    };
    function persist() {
      const saved = readConversation(storagePrefix + id);
      if (saved && JSON.stringify(saved.messages) !== JSON.stringify(previous?.messages)) {
        // Preserva as duas conversas se outra aba continuou a mesma conversa.
        conversations.set(id, saved);
        id = crypto.randomUUID();
      }
      localStorage.setItem(storagePrefix + id, JSON.stringify(conversation));
    }
    try {
      if (navigator.locks) {
        await navigator.locks.request(storagePrefix + id, persist);
      } else {
        persist();
      }
      storageStatus.hidden = true;
    } catch {
      warnStorage();
    }
    conversations.set(id, conversation);
    active = id;
    try {
      sessionStorage.setItem(activeKey, id);
    } catch {
      // A conversa ainda pode ser reaberta pelo seletor.
    }
    updateHistory();
  }

  let selected;
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key?.startsWith(storagePrefix)) continue;
      const conversation = readConversation(key);
      if (conversation) conversations.set(key.slice(storagePrefix.length), conversation);
    }
  } catch {
    warnStorage();
  }
  try {
    selected = sessionStorage.getItem(activeKey);
  } catch {
    // Usa a conversa atualizada mais recentemente.
  }
  const latest = [...conversations].sort(([, first], [, second]) => second.updated - first.updated)[0]?.[0];
  selectConversation(selected === "" || conversations.has(selected) ? selected : latest);

  function addMessage(role, content) {
    const bubble = document.createElement("p");
    bubble.className = `chat-message ${role}`;
    const label = document.createElement("strong");
    label.textContent = role === "user" ? "Você" : "Guia";
    const text = document.createElement("span");
    text.textContent = content;
    bubble.append(label, text);
    log.append(bubble);
    return { bubble, text };
  }

  function setBusy(busy) {
    send.disabled = busy;
    stop.hidden = !busy;
    reset.disabled = busy || !active;
    historySelect.disabled = busy || !conversations.size;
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
    selectConversation("");
    input.focus();
  });
  historySelect.addEventListener("change", () => selectConversation(historySelect.value));
  panel.addEventListener("toggle", () => {
    if (panel.open) log.scrollTop = log.scrollHeight;
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const content = input.value.trim();
    if (pending || !content) return;
    const user = { role: "user", content };
    const question = addMessage(user.role, content);
    log.scrollTop = log.scrollHeight;
    let reply;
    pending = new AbortController();
    input.value = "";
    setBusy(true);
    status.textContent = "Consultando a coleção…";

    try {
      const messages = (conversations.get(active)?.messages ?? []).slice(-8).map(message => ({
        role: message.role,
        content: message.role === "assistant" ? message.content.slice(0, 3500) : message.content,
      }));
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [...messages, user] }),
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
        const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 32;
        if (!reply) {
          reply = addMessage("assistant", "");
          status.textContent = "Recebendo resposta…";
        }
        reply.text.textContent = text.replaceAll("**", "");
        if (nearBottom) log.scrollTop = log.scrollHeight;
      });
      await saveExchange(user, answer);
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
