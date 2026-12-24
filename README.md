# Qual perfume usar hoje

## Chat da coleção

Com Node.js 22.9 ou mais recente, execute na pasta do projeto:

```powershell
node --env-file=.env server.mjs
```

Abra [http://127.0.0.1:3000](http://127.0.0.1:3000) e expanda **Chat da coleção**. Experimente “Vou a um casamento à tarde, com 28 °C. Quero algo fresco e discreto.” Você pode continuar com “E se for em um salão fechado?”.

O servidor lê `OPENROUTER_KEY` ou `OPENROUTER_API_KEY` do arquivo `.env`. Para trocar o modelo ou a porta, defina `OPENROUTER_MODEL` ou `PORT` nesse mesmo arquivo e reinicie o servidor. O modelo padrão é `google/gemini-2.5-flash-lite`.

O catálogo fica em `catalog.js`. Cada pergunta envia ao OpenRouter o catálogo e até quatro trocas recentes da conversa aberta.

O **Histórico de conversas** guarda as trocas concluídas no navegador. Escolha uma conversa para reler as mensagens e continuar, ou clique em **Nova conversa** para começar do zero. O histórico fica associado ao endereço e ao perfil do navegador usados para acessar o guia.

O catálogo também abre diretamente pelo `index.html`. O chat precisa do servidor Node.js, que escuta apenas no computador local. Serviços de hospedagem estática, como GitHub Pages, exibem o catálogo, e o chat exige um backend.
