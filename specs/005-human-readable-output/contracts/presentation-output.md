# Presentation Contract

## Arena CLI

Each result is printed as a separate block with the strategy, answer, metrics, and full ordered trace:

```text
Resultados da Arena

=== Estratégia: react ===

Resposta
Há dois alertas críticos disparando.

Métricas
- Chamadas de LLM: 3
- Latência: 125 ms

Trace
1. [Ação] Ferramenta: list_alerts
   Argumentos: {
     "status": "firing"
   }
2. [Observação] Checkout possui um alerta crítico disparando.
3. [Resposta] Há dois alertas críticos disparando.
```

- Every requested strategy gets its own block.
- Trace events remain in order and retain their content. Action entries show the tool and arguments.
- Empty traces show a clear no-events message.
- Long traces are not silently truncated.

## Benchmark CLI

The benchmark output is a titled aligned table with exactly five semantic columns:

```text
Resultado do benchmark

Cenário | Estratégia       | Acerto | Chamadas de LLM | Latência (ms)
--------+------------------+--------+-----------------+--------------
C1      | react            | Sim    | 3               | 125
C1      | plan-and-execute | Erro   | —               | —
```

- The columns continue to represent scenario, strategy, accuracy, model-call count, and latency.
- Values `Sim`, `Não`, and `Erro` distinguish correct, incorrect, and failed execution.
- `—` means unavailable; it does not mean zero.
- Existing error diagnostics remain available separately and no score/value is recalculated by the formatter.
- Empty results still print the title and headers.

## Chat API answer

The successful response remains:

```json
{
  "answer": "**Resumo**\nHá dois alertas críticos disparando.\n\n**Recomendação**\nComece pelo alerta mais antigo do Checkout.",
  "trace": [],
  "metrics": {
    "llmCalls": 3,
    "latencyMs": 125
  }
}
```

- Only the text organization of `answer` changes; the response continues to contain `answer`, `trace`, and `metrics`.
- Start with the conclusion. Use labeled findings/recommendation sections when they add value; do not add empty headings.
- Match the request language and only state facts supported by the operational observations.
- Do not duplicate raw trace or metrics in `answer`.
