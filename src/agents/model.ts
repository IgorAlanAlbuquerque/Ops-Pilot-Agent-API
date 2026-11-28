import { ChatOpenAI } from "@langchain/openai";

export function createModel(): ChatOpenAI {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  const modelName = process.env.OPENROUTER_MODEL?.trim();

  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY is required to create the reasoning model.");
  }
  if (!modelName) {
    throw new Error("OPENROUTER_MODEL is required to create the reasoning model.");
  }

  return new ChatOpenAI({
    modelName,
    apiKey,
    configuration: { baseURL: "https://openrouter.ai/api/v1" },
    temperature: 0,
  });
}
