import { createServer } from "node:http";
import { createHistorySummarizer } from "./agents/history-summarizer.ts";
import { createStrategyRegistry } from "./agents/index.ts";
import { createStrategyRouter } from "./agents/strategy-router.ts";
import { createChatApp } from "./http/server.ts";
import { createLearningReflector } from "./memory/learning-reflector.ts";
import { SqliteMemoryStore } from "./memory/memory-store.ts";
import { readContextBudgets } from "./context/context-builder.ts";
import { createChatService } from "./services/chat.ts";
import { primarySeed } from "./services/seed-data.ts";
import { SqliteConversationStore } from "./store/sqlite-conversation-store.ts";
import { SqliteOpsStore } from "./store/sqlite-ops-store.ts";
import { SqliteRequestStore } from "./store/sqlite-request-store.ts";

function configuredPort(): number {
  const port = Number(process.env.PORT ?? "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }
  return port;
}

async function startServer(): Promise<void> {
  const port = configuredPort();
  const store = new SqliteOpsStore();
  // Same OPSPILOT_DB resolution as the ops store: conversations live in the same local database.
  const conversations = new SqliteConversationStore();
  const requests = new SqliteRequestStore();
  // Semantic memory: same database; the embedding model loads lazily on the first recall/remember.
  const memories = new SqliteMemoryStore();
  // Background learning after each turn with userId (feature 011); uses the default chat model.
  const reflector = createLearningReflector({ memories });
  // Per-section context limits (feature 014), read once from the environment at the edge.
  const contextBudgets = readContextBudgets(process.env);
  const closeStores = (): void => {
    memories.close();
    requests.close();
    conversations.close();
    store.close();
  };
  let server: ReturnType<typeof createServer> | undefined;

  try {
    await store.seed(primarySeed);
    const chatService = createChatService({
      strategies: createStrategyRegistry(store),
      conversations,
      memories,
      reflector,
      // History summarization (feature 013): same provider as the chat, with its own timeout.
      summarizer: createHistorySummarizer(),
      contextBudgets,
      // Strategy routing (feature 015): uses the chat model settings and its own 15 s timeout; a
      // request that names a strategy skips it, and any routing failure falls back to react.
      router: createStrategyRouter(),
    });
    const httpServer = createServer(createChatApp({ chatService, requestStore: requests }));
    server = httpServer;
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        httpServer.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        httpServer.off("error", onError);
        resolve();
      };
      httpServer.once("error", onError);
      httpServer.once("listening", onListening);
      httpServer.listen(port);
    });
  } catch (error) {
    closeStores();
    throw error;
  }

  if (!server) {
    closeStores();
    throw new Error("HTTP server was not initialized.");
  }
  server.on("error", (error) => {
    console.error("OpsPilot HTTP server error.", error);
    process.exitCode = 1;
  });

  console.info(`OpsPilot chat API listening on port ${port}.`);
  console.info(
    `Context budgets (estimated tokens): summary ${contextBudgets.summary}, ` +
      `window ${contextBudgets.window}, memories ${contextBudgets.memories}.`,
  );

  let closing = false;
  const shutdown = (): void => {
    if (closing) {
      return;
    }
    closing = true;
    server.close((serverError) => {
      void (async () => {
        try {
          // Let a pending learning finish (bounded); one still running afterwards is safely lost.
          await reflector.drain(2000);
          closeStores();
          if (serverError) {
            throw serverError;
          }
        } catch (error) {
          console.error("Failed to shut down OpsPilot cleanly.", error);
          process.exitCode = 1;
        }
      })();
    });
  };

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

void startServer().catch((error: unknown) => {
  console.error("Failed to start OpsPilot chat API.", error);
  process.exitCode = 1;
});