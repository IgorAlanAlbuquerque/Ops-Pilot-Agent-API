import assert from "node:assert/strict";
import test from "node:test";
import { looksLikeSecret } from "./secret-guard.ts";

test("keywords and credential shapes are recognized as secrets", () => {
  const secrets = [
    "minha senha é Hunter2!",
    "o password do grafana é x",
    "meu token do pagerduty é abc",
    "api key: 123",
    "API_KEY=zzz",
    "chave de api do datadog",
    "segredo do vault",
    "credencial do banco",
    "Bearer abc.def",
    "-----BEGIN OPENSSH PRIVATE KEY-----",
    "AKIAIOSFODNN7EXAMPLE",
    `ghp_${"a".repeat(36)}`,
    `sk-${"A1".repeat(12)}`,
    "xoxb-123456789012-abc",
    "eyJhbGciOi.eyJzdWIiOi.SflKxwRJ",
    "Q7w9E2r4T6y8U1i3O5p7A9s2D4f6G8h0J1k3",
    `O usuário cuida do checkout e o token dele é ghp_${"b".repeat(36)}`,
  ];
  for (const text of secrets) {
    assert.equal(looksLikeSecret(text), true, text);
  }
});

test("ordinary durable facts are not treated as secrets", () => {
  for (const text of [
    "O usuário se chama Igor",
    "O usuário prefere respostas curtas",
    "O usuário é responsável pelo serviço de pagamentos",
    "O usuário trabalha no time de SRE desde 2021",
  ]) {
    assert.equal(looksLikeSecret(text), false, text);
  }
});
