import { createServer } from "node:http";
import { createStrategyRegistry } from "./agents/index.ts";
import { createChatApp } from "./http/server.ts";
import { createChatService } from "./services/chat.ts";
import { primarySeed } from "./services/seed-data.ts";
import { SqliteConversationStore } from "./store/sqlite-conversation-store.ts";
import { SqliteOpsStore } from "./store/sqlite-ops-store.ts";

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
  const closeStores = (): void => {
    conversations.close();
    store.close();
  };
  let server: ReturnType<typeof createServer> | undefined;

  try {
    await store.seed(primarySeed);
    const chatService = createChatService({
      strategies: createStrategyRegistry(store),
      conversations,
    });
    const httpServer = createServer(createChatApp({ chatService }));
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

  let closing = false;
  const shutdown = (): void => {
    if (closing) {
      return;
    }
    closing = true;
    server.close((serverError) => {
      void (async () => {
        try {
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